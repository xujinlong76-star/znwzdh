/**
 * 插件市场路由 · 分段 4/5：上架与互动（更新 / 审核 / 安装 / 星标 / 举报）
 *
 * 自 routes/plugins.ts 按**原声明顺序**切出（连续区间），未做主题重排——
 * 路由顺序会影响路由表，保序切分让「改造前后 app.printRoutes() 逐字节一致」成立。
 * 本文件由 plugins.ts 的 pluginRoutes 直接调用（不经 register：register 会把路由
 * 延后到父级 ready 之后，改变注册顺序）。
 */
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { indexSitesBatch } from "../../index-site.ts";
import { indexPluginsBatch, indexItemFromManifest, removePluginIndex } from "../../index-plugin.ts";
import { guardedFetch } from "@navhub/ai";
import {
  executeAutoAuditAndPublish,
  } from "../../ai-plugin-auditor.ts";
import { randomUUID } from "node:crypto";
import { ADMIN_NOTIFICATION_IDENTITY } from "../../notifications.ts";
import {
  validatePluginManifestWithCatalog,
  summarizePluginManifest,
  parseSiteUrl,
  } from "@navhub/core";
import { safeDecodeParam,
  badRequest,
  conflict,
  forbidden,
  requestIdentityOf,
  identityTrusted,
  notFound,
  unauthorized,
} from "../shared.ts";
import {
  extractPluginIdentity,
  publicPlugin,
  } from "../plugin-presentation.ts";
import type { AppContext } from "../../context.ts";
import { sendError } from "../../error-envelope.ts";

/**
 * GitHub blob 链接转 raw 链接（`github.com/<owner>/<repo>/blob/<branch>/<path>`
 * → `raw.githubusercontent.com/<owner>/<repo>/<branch>/<path>`）。
 *
 * 主机名必须用 URL 解析判定（`parseSiteUrl`），不用子串 includes：子串
 * 匹配会被 `github.com.evil.com` 或查询串里的 `github.com/` 绕过，旧实现
 * 还会把首次出现的子串换成 raw 域、把请求送到攻击者主机。非 blob 链接
 * 或非 github.com 主机返回 null（调用方保留原 URL，照常走 SSRF 守卫取数）。
 */
export function toRawGithubUrl(raw: string): string | null {
  const u = parseSiteUrl(raw);
  if (!u || u.hostname.toLowerCase() !== "github.com") return null;
  if (!u.pathname.includes("/blob/")) return null;
  return `https://raw.githubusercontent.com${u.pathname.replace("/blob/", "/")}${u.search}${u.hash}`;
}

// 注册插件路由分片四：发布与互动
export const pluginRoutesPart4: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  /**
   * 外部离线包一键导入 (Direct Import)
   * 直接标记为 published，重名冲突返回 409
   */
  app.post(
    "/api/plugins/import",
    { config: { scope: "admin" } },
        async (req, reply) => {
      const body = (req.body ?? {}) as {
        manifest?: unknown;
        installNow?: boolean;
        slug?: string;
        url?: string;
      } & Record<string, unknown>;

      let manifestInput = body.manifest ?? body;
      if (typeof body.url === "string" && body.url.trim()) {
        let fetchUrl = body.url.trim();
        // GitHub blob 链接转 raw 链接：必须用解析出的主机名判定，子串
        // includes("github.com/") 会被 github.com.evil.com 这类主机绕过
        // （CodeQL js/incomplete-url-substring-sanitization；旧实现把
        // 首次出现的 github.com/ 换成 raw 域，绕过后仍会去攻击者主机取内容）。
        const rawUrl = toRawGithubUrl(fetchUrl);
        if (rawUrl) fetchUrl = rawUrl;
        const res = await guardedFetch(fetchUrl, { timeoutMs: 8000 });
        if (res.status < 200 || res.status >= 300) {
          return badRequest(reply, `从远程 URL 读取插件失败: HTTP ${res.status}`);
        }
        try {
          manifestInput = JSON.parse(res.body);
        } catch {
          return badRequest(reply, "远程 URL 返回的内容不是合法的 JSON 清单");
        }
      }
      const validated = validatePluginManifestWithCatalog(manifestInput);
      if (!validated.ok) {
        return sendError(reply, 400, undefined, "插件清单校验失败", validated.errors);
      }

      // 重名检查：如果已有同名插件，返回 409
      const existingList = await ctx.repo.listPlugins({ q: validated.manifest.name, limit: 10 });
      if (existingList.items.some((p) => p.name === validated.manifest.name)) {
        return conflict(reply, `已存在同名插件: ${validated.manifest.name}`);
      }

      const callerAuth = (req as { auth?: { actor?: string; kind?: string } }).auth;
      const actorName = callerAuth?.actor || requestIdentityOf(req as never) || "admin";
      const actorKind = callerAuth?.kind || "token";

      try {
        const imported = await ctx.repo.createPlugin(
          {
            manifest: validated.manifest,
            author: validated.manifest.author || "匿名作者",
            authorKind: actorKind,
            ownerIdentity: requestIdentityOf(req as never) || "admin",
            source: "import",
            status: "published",
            slug: body.slug,
          },
          {
            actor: actorName,
            actorKind,
            ip: req.ip,
          }
        );

        // 直接上架：与审核 approve 同一条索引路径（失败只记 notes，不影响导入结果）
        await indexPluginsBatch(ctx, [indexItemFromManifest(imported.slug, imported.manifest)]);

        let installResult = null;
        if (body.installNow) {
          const identity = requestIdentityOf(req as never) || "admin";
          // 批 B：身份合并后旧 id 仍合法——立即安装落到 canonical 身份上，
          // 否则旧身份导入会另起孤儿安装行（与 /install 路由同口径）。
          const who = await ctx.repo.resolveIdentity(identity);
          installResult = await ctx.repo.installPlugin(imported.slug, who, {
            actor: actorName,
            actorKind,
            ip: req.ip,
          });
        }

        reply.code(201);
        return {
          ...publicPlugin(imported),
          ok: true,
          install: installResult,
          summary: summarizePluginManifest(imported.manifest),
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return conflict(reply, message);
      }
    }
  );

  /**
   * 更新插件版本/清单 (PUT / PATCH)
   * 状态自动重置为 pending，清空 published_at
   */
  const updateHandler = async (req: any, reply: any) => {
    const { slug } = req.params as { slug: string };
    const body = (req.body ?? {}) as { manifest?: unknown } & Record<string, unknown>;
    const manifestInput = body.manifest ?? body;

    const validated = validatePluginManifestWithCatalog(manifestInput);
    if (!validated.ok) {
      return sendError(reply, 400, undefined, "插件清单格式不合法", validated.errors);
    }

    const callerAuth = req.auth;
    try {
      const updated = await ctx.repo.updatePlugin(
        slug,
        validated.manifest,
        {
          actor: callerAuth?.actor || "editor",
          actorKind: callerAuth?.kind,
          ip: req.ip,
        }
      );
      // 更新回到待审：摘掉旧版本语义向量，重新过审时按新内容重建
      await removePluginIndex(ctx, slug);
      return {
        ...publicPlugin(updated, { ownerView: true }),
        ok: true,
        summary: summarizePluginManifest(updated.manifest),
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return badRequest(reply, message);
    }
  };

  // 插件清单可直接进入市场并被安装，编辑/覆盖属于供应链写操作；
  // 作者自助发版走 /versions（带归属校验），这里只允许管理面。
  app.put("/api/plugins/:slug", { config: { scope: "admin" } }, updateHandler);
  app.patch("/api/plugins/:slug", { config: { scope: "admin" } }, updateHandler);

  /**
   * 作者自助提交新版本：仅归属作者或管理员；类型不可变、版本号严格递增。
   * 提交后回到 pending，旧语义向量立即失效，避免未审内容被检索命中。
   */
  app.post(
    "/api/plugins/:slug/versions",
    { config: { scope: "public", rateLimit: { max: 10, timeWindow: "1 hour" } } },
    async (req, reply) => {
      const slug = safeDecodeParam((req.params as { slug: string }).slug);
      const body = (req.body ?? {}) as { manifest?: unknown; changelog?: unknown } & Record<string, unknown>;
      const manifestInput = body.manifest ?? body;
      const validated = validatePluginManifestWithCatalog(manifestInput);
      if (!validated.ok) {
        return sendError(reply, 400, undefined, "插件清单格式不合法", validated.errors);
      }

      const plugin = await ctx.repo.getPluginBySlug(slug);
      if (!plugin) return notFound(reply, `插件不存在: ${slug}`);
      if (!identityTrusted(ctx, req as never)) return unauthorized(reply, "需要 Bearer token");
      const identity = extractPluginIdentity(req);
      const callerAuth = (req as { auth?: { actor?: string; kind?: string; scopes?: string[] } }).auth;
      // 开放模式的匿名身份也带 admin scope，不能据此绕过归属校验；
      // 管理员更新走 PUT /api/plugins/:slug，本接口只服务作者自助提交。
      const isAdmin = Boolean(callerAuth?.scopes?.includes("admin")) && callerAuth?.kind !== "anonymous";
      if (!identity) return badRequest(reply, "缺少用户身份标识");
      if (!plugin.ownerIdentity || (plugin.ownerIdentity !== identity && !isAdmin)) {
        return forbidden(reply, "只有插件作者可以提交新版本");
      }

      const changelog = typeof body.changelog === "string" ? body.changelog.trim().slice(0, 2000) : null;
      const q = req.query as Record<string, string | undefined>;
      const shouldAutoAudit = (body as { autoAudit?: boolean }).autoAudit === true || q?.autoAudit === "true" || q?.autoAudit === "1";

      try {
        const updated = await ctx.repo.submitPluginVersion(slug, validated.manifest, changelog, {
          actor: callerAuth?.actor || identity,
          actorKind: callerAuth?.kind ?? "owner",
          ip: req.ip,
        });
        await removePluginIndex(ctx, slug);

        // 若请求要求由 AI 自动审核，则执行全链路严审并自动批准上架
        if (shouldAutoAudit) {
          try {
            const { plugin: auditedPlugin, audit } = await executeAutoAuditAndPublish(ctx, updated, {
              actorIp: req.ip,
              identity: identity || undefined,
            });
            reply.code(200);
            return {
              ...publicPlugin(auditedPlugin, { ownerView: true }),
              ok: true,
              summary: summarizePluginManifest(auditedPlugin.manifest),
              audit,
            };
          } catch (auditErr) {
            console.error("[versions route] executeAutoAuditAndPublish failed:", auditErr);
          }
        }

        reply.code(202);
        return {
          ...publicPlugin(updated, { ownerView: true }),
          ok: true,
          summary: summarizePluginManifest(updated.manifest),
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return badRequest(reply, message);
      }
    }
  );

  /* ------------------------------------------------------------------ *
   * 管理员审核工作流 (Review Workflow)
   * ------------------------------------------------------------------ */

  /**
   * 审核插件：approve（上架）、reject（驳回）、delist（下架）、quarantine（隔离）
   * 重复 approve 返回 409
   *
   * R4-4（2026-11-16）：举报取消静默自动下架后，隔离只能由管理员人工决定。
   * 仓库层 quarantinePlugin 早已存在，但此前没有任何路由或管理入口调用它，
   * quarantined 状态实际不可达（「已隔离」标签与「审核解封并上架」按钮是死入口）。
   * 本路由把 quarantine 接到现有的审核通道上：published → quarantined，写
   * plugin.quarantine 审计、通知作者、摘掉语义索引，与 delist 同口径。
   *
   * 设计决策：审核态变更**刻意不写入 `events`**。events 是用户行为时间序列
   * （画像、活跃度、行为分析都从它聚合），管理员的上架/驳回属于管理动作，
   * 混进去会污染用户侧统计。可追溯性由 `audit_logs`（action='plugin.review'）
   * 承担——`GET /api/me/activity` 读的也是它，用户能看到与自己相关的审核记录。
   */
  const reviewHandler = async (req: any, reply: any) => {
    const { slug } = req.params as { slug: string };
    const body = z
      .object({
        action: z.enum(["approve", "reject", "delist", "quarantine"]),
        note: z.string().max(500).nullable().optional(),
      })
      .safeParse(req.body ?? {});

    if (!body.success) {
      return badRequest(reply, "请指定合法的审核操作（approve / reject / delist / quarantine）");
    }

    const callerAuth = req.auth;
    const transitionId = randomUUID();
    try {
      const result = await ctx.repo.withTransaction(async () => {
        await ctx.repo.raw(
          "SELECT id FROM plugins WHERE slug = ?" + ctx.repo.rowLockClause,
          [slug],
        );
        const existing = await ctx.repo.getPluginBySlug(slug);
        if (!existing) return { status: "missing" as const };
        if (body.data.action === "approve" && existing.status === "published" && !existing.pendingVersion) {
          return { status: "duplicate" as const };
        }
        if (body.data.action === "quarantine" && existing.status !== "published") {
          return {
            status: "invalid" as const,
            message: `插件当前状态为 ${existing.status}，只有已上架插件可以隔离`,
          };
        }
        // quarantine 走仓库层 quarantinePlugin（与 reviewPlugin 分开：隔离是人工
        // 处置，不经过 approve/reject/delist 的状态机分支）。
        const reviewed = body.data.action === "quarantine"
          ? await ctx.repo.quarantinePlugin(slug, body.data.note ?? "管理员人工隔离", {
              actor: callerAuth?.actor || "admin",
              actorKind: callerAuth?.kind || "admin",
              ip: req.ip,
            })
          : await ctx.repo.reviewPlugin(slug, body.data.action, body.data.note ?? null, {
              actor: callerAuth?.actor || "admin",
              actorKind: callerAuth?.kind || "admin",
              ip: req.ip,
            });
        // Shadow release 审核可保持 published；待审版本的消费同样是一次转换。
        const changed = existing.status !== reviewed.status || existing.version !== reviewed.version ||
          existing.pendingVersion !== reviewed.pendingVersion;
        const owner = existing.ownerIdentity ? await ctx.repo.resolveIdentity(existing.ownerIdentity) : null;
        if (changed && owner && owner !== ADMIN_NOTIFICATION_IDENTITY) {
          const kind = { approve: "plugin_approved", reject: "plugin_rejected", delist: "plugin_delisted", quarantine: "plugin_quarantined" }[body.data.action];
          const title = { approve: "插件审核已通过", reject: "插件审核未通过", delist: "插件已下架", quarantine: "插件已被隔离" }[body.data.action];
          // C-4：通知体写成人话（不再是 {"pluginId":…} 原始 JSON），并带插件链接——
          // 已上架链公开详情页，非已上架链作者预览页（/marketplace/<slug>/preview，
          // 绝不链向公开 404）。审核备注是管理员写给作者的理由，驳回/下架/隔离时一并带上。
          const reviewedVersion = existing.pendingVersion ?? existing.version;
          const note = typeof body.data.note === "string" && body.data.note.trim() ? body.data.note.trim() : null;
          const pluginName = reviewed.name || reviewed.slug;
          const bodyText =
            body.data.action === "approve"
              ? `「${pluginName}」v${reviewedVersion} 已通过审核并上架，现在可以在市场中找到了。`
              : body.data.action === "reject"
                ? `「${pluginName}」v${reviewedVersion} 未通过审核${note ? `，原因：${note}` : ""}。修改后可以重新提交。`
                : body.data.action === "quarantine"
                  ? `「${pluginName}」v${reviewedVersion} 已被管理员隔离${note ? `，原因：${note}` : ""}。处理完成后会重新上架。`
                  : `「${pluginName}」v${reviewedVersion} 已被管理员下架${note ? `，原因：${note}` : ""}。`;
          const link =
            body.data.action === "approve"
              ? `/marketplace/${encodeURIComponent(reviewed.slug)}`
              : `/marketplace/${encodeURIComponent(reviewed.slug)}/preview`;
          await ctx.repo.emitNotification({
            identity: owner,
            idempotencyKey: `plugin:${reviewed.id}:review:${existing.pendingVersion ?? existing.version}:${transitionId}`,
            kind,
            title,
            body: bodyText,
            link,
          });
        }
        return { status: "reviewed" as const, plugin: reviewed };
      });
      if (result.status === "missing") return notFound(reply, `插件不存在: ${slug}`);
      if (result.status === "duplicate") return conflict(reply, "该插件已处于上架状态，请勿重复通过");
      if (result.status === "invalid") return badRequest(reply, result.message);
      const reviewed = result.plugin;
      // 上架 -> 建/重建语义索引；驳回/下架/隔离 -> 摘掉向量（检索仍以 published 为准）
      if (body.data.action === "approve") {
        await indexPluginsBatch(ctx, [indexItemFromManifest(reviewed.slug, reviewed.manifest)]);
      } else {
        await removePluginIndex(ctx, slug);
      }
      return {
        ok: true,
        plugin: reviewed,
        action: body.data.action,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return badRequest(reply, message);
    }
  };

  app.post("/api/plugins/:slug/review", { config: { scope: "admin" } }, reviewHandler);
  app.patch("/api/plugins/:slug/review", { config: { scope: "admin" } }, reviewHandler);

  /**
   * 撤销一次驳回（B6）：仅管理员。
   *
   * 语义（仓库层 undoPluginReject 写死）：
   * - 撤销后：驳回的是待审新版本 → 该版本恢复待审（pending_* 回填，仍 published）；
   *   驳回的是未上架插件 → status 恢复为驳回前状态（pending/delisted/quarantined）。
   * - 已有更新版本提交（新 pending）或状态已离开 rejected 时返回 409，不覆盖新提交。
   * - 成功一次后快照清空，重复撤销返回 409；无驳回记录也返回 409。
   * - 记审计 `plugin.review.undo_reject`，并通知作者（kind=plugin_reject_undone）。
   * - 恢复的只是待审态/驳回前态，未产生新发布版本，不建语义索引、不发更新提醒。
   */
  app.post(
    "/api/plugins/:slug/review/undo-reject",
    { config: { scope: "admin" } },
    async (req, reply) => {
      const { slug } = req.params as { slug: string };
      const callerAuth = (req as { auth?: { actor?: string; kind?: string } }).auth;
      const transitionId = randomUUID();
      try {
        const result = await ctx.repo.withTransaction(async () => {
          await ctx.repo.raw(
            "SELECT id FROM plugins WHERE slug = ?" + ctx.repo.rowLockClause,
            [slug],
          );
          const existing = await ctx.repo.getPluginBySlug(slug);
          if (!existing) return { status: "missing" as const };
          const restoredVersion = existing.rejectedVersion ?? existing.version;
          const undone = await ctx.repo.undoPluginReject(slug, {
            actor: callerAuth?.actor || "admin",
            actorKind: callerAuth?.kind || "admin",
            ip: req.ip,
          });
          const owner = existing.ownerIdentity ? await ctx.repo.resolveIdentity(existing.ownerIdentity) : null;
          if (owner && owner !== ADMIN_NOTIFICATION_IDENTITY) {
            const isVersionUndo = existing.rejectedPrevStatus === "published";
            await ctx.repo.emitNotification({
              identity: owner,
              idempotencyKey: `plugin:${undone.id}:undo-reject:${transitionId}`,
              kind: "plugin_reject_undone",
              title: "插件驳回已撤销",
              body: isVersionUndo
                ? `「${undone.name}」v${restoredVersion} 的驳回已撤销，该版本已重新进入待审。`
                : `「${undone.name}」的驳回已撤销，已恢复到驳回前状态。`,
              link: `/marketplace/${encodeURIComponent(undone.slug)}/preview`,
            });
          }
          return { status: "undone" as const, plugin: undone, restoredVersion };
        });
        if (result.status === "missing") return notFound(reply, `插件不存在: ${slug}`);
        return {
          ok: true,
          plugin: publicPlugin(result.plugin, { ownerView: true }),
          action: "undo_reject",
          restoredVersion: result.restoredVersion,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (message.startsWith("没有可撤销的驳回") || message.startsWith("无法撤销驳回")) {
          return conflict(reply, message);
        }
        return badRequest(reply, message);
      }
    },
  );

  /* ------------------------------------------------------------------ *
   * 安装、卸载生命周期
   * ------------------------------------------------------------------ */

  /**
   * 安装插件
   * site-pack 服务端增量落库并标记 source=plugin:<slug>
   * 未上架插件拒绝安装（409），缺失 identity 返回 400
   */
  app.post(
    "/api/plugins/:slug/install",
    { config: { scope: "public", rateLimit: { max: process.env.NAVHUB_E2E_ADMIN_SEED === "1" ? 10_000 : 30, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const { slug } = req.params as { slug: string };
      if (!identityTrusted(ctx, req as never)) return unauthorized(reply, "需要 Bearer token");
      const identity = extractPluginIdentity(req);
      if (!identity) {
        return badRequest(reply, "缺少用户身份标识 (anonId/userId/identity)");
      }
      // 批 B：身份合并后旧 id 仍合法——安装/冲突检测/事件归属一律落到
      // canonical 身份上，否则合并后旧身份重装会另起孤儿行、install_count 虚增。
      const who = await ctx.repo.resolveIdentity(identity);

      const plugin = await ctx.repo.getPluginBySlug(slug);
      if (!plugin) return notFound(reply, `插件不存在: ${slug}`);
      if (plugin.status !== "published") {
        return conflict(reply, `插件当前处于 ${plugin.status} 状态，未上架插件不可安装`);
      }

            const q = (req.query ?? {}) as Record<string, string | undefined>;
      const body = (req.body ?? {}) as {
        version?: string;
        selectedSites?: string[];
        acknowledgeConflicts?: boolean;
      };
      const targetVersion = q.version?.trim() || (typeof body.version === "string" ? body.version.trim() : undefined);
      const selectedSites = Array.isArray(body.selectedSites) ? body.selectedSites.map(String) : undefined;

      // 安装时冲突检测（D 批）：有冲突且用户未确认时 409 返回冲突清单，不安装、
      // 不静默覆盖；用户确认（acknowledgeConflicts）后才继续安装。
      // 检测本身也会抛错：组合包成员失效时 resolveBundleMembers 抛
      // 「组合包暂不可安装」、请求了不存在的历史版本时抛「找不到版本……」——
      // 这些都是客户端可理解的拒绝原因，应返回 400 而不是漏到 Fastify
      // 默认处理变 500（F4 组合包测试：成员下架后新用户安装应 400）。
      if (body.acknowledgeConflicts !== true) {
        let conflicts;
        try {
          conflicts = await ctx.repo.detectInstallConflicts(slug, who, {
            version: targetVersion,
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return badRequest(reply, message);
        }
        if (conflicts.length > 0) {
          return conflict(reply, "安装存在冲突，请确认后继续", { conflicts });
        }
      }

      const callerAuth = (req as { auth?: { actor?: string; kind?: string } }).auth;
      try {
        const result = await ctx.repo.installPlugin(
          slug,
          who,
          {
            actor: callerAuth?.actor || who,
            actorKind: callerAuth?.kind || "identity",
            ip: req.ip,
          },
          {
            version: targetVersion,
            selectedSites,
          },
        );
        // 新建站点进检索向量索引（失败只记日志，绝不影响已提交的安装结果）
        if (result.applied.createdSiteIds.length > 0) {
          try {
            // 一次 IN 查询取回整批站点，避免逐条 getSite 的 N+1
            const siteMap = await ctx.repo.getSitesByIds(result.applied.createdSiteIds);
            const sites = result.applied.createdSiteIds
              .map((id) => siteMap.get(id))
              .filter((s): s is NonNullable<typeof s> => !!s)
              .map((s) => ({ id: s.id, title: s.title, description: s.description ?? null, url: s.url }));
            await indexSitesBatch(ctx, sites);
          } catch (indexErr) {
            console.error("[plugins] install indexSitesBatch failed:", indexErr);
          }
        }
        // 服务端漏斗：重复安装/升级不计入“新安装”，避免转化率虚高
        if (!result.alreadyInstalled) {
          void ctx.repo.recordEvent("plugin_install_success", {
            identity: who,
            meta: { slug, kind: plugin.kind, version: plugin.version },
          }).catch((err) => console.error("[plugins] install event failed:", err));
        }
        return {
          ok: true,
          ...result,
          plugin: publicPlugin(result.plugin as never),
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return badRequest(reply, message);
      }
    }
  );

  /**
   * 真实回滚到历史版本（B-1）
   * 时间轴「回滚此版本」不再只调 install(version)——那条路只新增不删除、
   * 还把版本号写成旧版。rollback 先移除新版独有站点再按目标清单安装，
   * 安装记录版本与实际内容一致；目标版本必须低于已安装版本。
   */
  app.post(
    "/api/plugins/:slug/rollback",
    { config: { scope: "public", rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const { slug } = req.params as { slug: string };
      if (!identityTrusted(ctx, req as never)) return unauthorized(reply, "需要 Bearer <redacted>");
      const identity = extractPluginIdentity(req);
      if (!identity) {
        return badRequest(reply, "缺少用户身份标识 (anonId/userId/identity)");
      }
      // 批 B：回滚按 canonical 身份找安装记录——合并后旧身份回滚不再 404。
      const who = await ctx.repo.resolveIdentity(identity);
      const plugin = await ctx.repo.getPluginBySlug(slug);
      if (!plugin) return notFound(reply, `插件不存在: ${slug}`);
      if (plugin.status !== "published") {
        return conflict(reply, `插件当前处于 ${plugin.status} 状态，未上架插件不可回滚`);
      }
      const q = (req.query ?? {}) as Record<string, string | undefined>;
      const body = (req.body ?? {}) as { version?: string };
      const targetVersion = q.version?.trim() || (typeof body.version === "string" ? body.version.trim() : undefined);
      if (!targetVersion) {
        return badRequest(reply, "缺少回滚目标版本 (version)");
      }
      const callerAuth = (req as { auth?: { actor?: string; kind?: string } }).auth;
      try {
        const result = await ctx.repo.rollbackPlugin(
          slug,
          who,
          targetVersion,
          {
            actor: callerAuth?.actor || who,
            actorKind: callerAuth?.kind || "identity",
            ip: req.ip,
          },
        );
        // 回滚补回的站点进检索向量索引（失败只记日志，绝不影响已提交的回滚结果）
        if (result.applied.createdSiteIds.length > 0) {
          try {
            const siteMap = await ctx.repo.getSitesByIds(result.applied.createdSiteIds);
            const sites = result.applied.createdSiteIds
              .map((id) => siteMap.get(id))
              .filter((s): s is NonNullable<typeof s> => !!s)
              .map((s) => ({ id: s.id, title: s.title, description: s.description ?? null, url: s.url }));
            await indexSitesBatch(ctx, sites);
          } catch (indexErr) {
            console.error("[plugins] rollback indexSitesBatch failed:", indexErr);
          }
        }
        void ctx.repo.recordEvent("plugin_rollback", {
          identity: who,
          meta: { slug, from: result.rolledBackFrom, to: result.rolledBackTo, sitesRemoved: result.sitesRemoved },
        }).catch((err) => console.error("[plugins] rollback event failed:", err));
        return {
          ok: true,
          ...result,
          plugin: publicPlugin(result.plugin as never),
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return badRequest(reply, message);
      }
    }
  );

  /**
   * 卸载插件 (DELETE & POST)
   * removeSites: true 可选将插件带来的站点软删除
   */
  const uninstallHandler = async (req: any, reply: any) => {
    const { slug } = req.params as { slug: string };
    // 卸载会按 identity 找安装记录，并默认把该用户「由插件带入」的站点**软删除**
    // （removeSites 缺省为 true）。无票自称他人身份 =  anyone 可以清空他人的库。
    if (!identityTrusted(ctx, req as never)) return unauthorized(reply, "需要 Bearer token");
    const identity = extractPluginIdentity(req);
    if (!identity) {
      return badRequest(reply, "缺少用户身份标识 (anonId/userId/identity)");
    }
    // 批 B：卸载按 canonical 身份找安装记录——合并后旧身份卸载不再 404，
    // 也不把 canonical 名下的站点误删逻辑走错身份。
    const who = await ctx.repo.resolveIdentity(identity);

    const q = (req.query ?? {}) as Record<string, string>;
    const body = (req.body ?? {}) as { removeSites?: boolean };
    const removeSites = q.removeSites !== undefined ? q.removeSites === "true" : body.removeSites !== undefined ? Boolean(body.removeSites) : true;

    const callerAuth = req.auth;
    try {
      const result = await ctx.repo.uninstallPlugin(
        slug,
        who,
        { removeSites },
        {
          actor: callerAuth?.actor || who,
          actorKind: callerAuth?.kind || "identity",
          ip: req.ip,
        }
      );
      if (result.removed) {
        void ctx.repo.recordEvent("plugin_uninstall", {
          identity: who,
          meta: { slug, version: result.plugin.version },
        }).catch((err) => console.error("[plugins] uninstall event failed:", err));
      }
      return {
        ok: true,
        ...result,
        plugin: publicPlugin(result.plugin as never),
        sitesRemoved: result.removedSites,
        categoriesRemoved: result.removedCategories,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return badRequest(reply, message);
    }
  };

  app.delete(
    "/api/plugins/:slug/install",
    { config: { scope: "public", rateLimit: { max: 30, timeWindow: "1 minute" } } },
    uninstallHandler,
  );
  app.post(
    "/api/plugins/:slug/uninstall",
    { config: { scope: "public", rateLimit: { max: 30, timeWindow: "1 minute" } } },
    uninstallHandler,
  );

  /**
   * 禁用 / 启用已安装插件（D 批）
   * 禁用只停运行效果（版本与数据不动，卸载同机制由客户端同步停用），
   * 不必卸载；启用恢复。作用在「自己的安装记录」上，身份即权限边界。
   * store 层幂等：重复禁用/启用返回 disabled 状态与 changed=false。
   */
  const disableEnableHandler = (enable: boolean) => async (req: any, reply: any) => {
    const { slug } = req.params as { slug: string };
    if (!identityTrusted(ctx, req as never)) return unauthorized(reply, "需要 Bearer token");
    const identity = extractPluginIdentity(req);
    if (!identity) {
      return badRequest(reply, "缺少用户身份标识 (anonId/userId/identity)");
    }
    // 批 B：禁用/启用按 canonical 身份找安装记录。
    const who = await ctx.repo.resolveIdentity(identity);
    const plugin = await ctx.repo.getPluginBySlug(slug);
    if (!plugin) return notFound(reply, `插件不存在: ${slug}`);
    const callerAuth = req.auth;
    try {
      const result = enable
        ? await ctx.repo.enablePluginInstall(slug, who, {
            actor: callerAuth?.actor || who,
            actorKind: callerAuth?.kind || "identity",
            ip: req.ip,
          })
        : await ctx.repo.disablePluginInstall(slug, who, {
            actor: callerAuth?.actor || who,
            actorKind: callerAuth?.kind || "identity",
            ip: req.ip,
          });
      // 扁平契约（store 层返回 { plugin, install, changed }，路由只吐客户端
      // 需要的字段）：disabled 由安装记录的 disabledAt 派生，不另设状态位。
      return {
        ok: true,
        slug: result.plugin.slug,
        version: result.plugin.version,
        disabled: result.install.disabledAt !== null,
        disabledAt: result.install.disabledAt,
        changed: result.changed,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return badRequest(reply, message);
    }
  };

  app.post(
    "/api/plugins/:slug/disable",
    { config: { scope: "public", rateLimit: { max: 30, timeWindow: "1 minute" } } },
    disableEnableHandler(false),
  );
  app.post(
    "/api/plugins/:slug/enable",
    { config: { scope: "public", rateLimit: { max: 30, timeWindow: "1 minute" } } },
    disableEnableHandler(true),
  );

  /* ------------------------------------------------------------------ *
   * 社区互动：星标与举报
   * ------------------------------------------------------------------ */

  /**
   * 点亮星标（幂等）
   */
  app.post(
    "/api/plugins/:slug/star",
    { config: { scope: "public", rateLimit: { max: 60, timeWindow: "1 hour" } } },
    async (req, reply) => {
      const { slug } = req.params as { slug: string };
      if (!identityTrusted(ctx, req as never)) return unauthorized(reply, "需要 Bearer token");
      const identity = extractPluginIdentity(req);
      if (!identity) return badRequest(reply, "缺少用户身份标识");

      try {
        // 批 B：星标按 canonical 身份记——合并后旧身份点星不再另起一行。
        const who = await ctx.repo.resolveIdentity(identity);
        const result = await ctx.repo.starPlugin(slug, who);
        return { ok: true, ...result };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return badRequest(reply, message);
      }
    }
  );

  /**
   * 取消星标（幂等）
   */
  app.delete(
    "/api/plugins/:slug/star",
    { config: { scope: "public", rateLimit: { max: 60, timeWindow: "1 hour" } } },
    async (req, reply) => {
      const { slug } = req.params as { slug: string };
      if (!identityTrusted(ctx, req as never)) return unauthorized(reply, "需要 Bearer token");
      const identity = extractPluginIdentity(req);
      if (!identity) return badRequest(reply, "缺少用户身份标识");

      try {
        // 批 B：取消星标按 canonical 身份找记录——合并后旧身份取消不再 404。
        const who = await ctx.repo.resolveIdentity(identity);
        const result = await ctx.repo.unstarPlugin(slug, who);
        return { ok: true, ...result };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return badRequest(reply, message);
      }
    }
  );

  /**
   * 作者档案写入（D 批）：POST /api/plugins/author/profile
   * ownerKey 由调用方身份派生（requestIdentityOf），写不了别人的档案。
   * 校验在 store 层与 manifest 同口径（头像 emoji/短文本、链接 http(s) 绝对地址、
   * 超长报错不截断）；空字符串按「未填」清掉旧值。
   * 用户域写面（不进 PUBLIC_INSTANCE_WRITE_ROUTES），但登记进
   * ANON_WRITE_SNAPSHOT（route-policy.test.ts）并附理由注释。
   */
  app.post(
    "/api/plugins/author/profile",
    { config: { scope: "public", rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (req, reply) => {
      if (!identityTrusted(ctx, req as never)) return unauthorized(reply, "需要 Bearer <redacted>");
      const identity = requestIdentityOf(req as never);
      if (!identity) return badRequest(reply, "缺少用户身份标识");
      const body = (req.body ?? {}) as Record<string, unknown>;
      try {
        const profile = await ctx.repo.upsertPluginAuthorProfile(identity, {
          displayName: typeof body.displayName === "string" ? body.displayName : null,
          bio: typeof body.bio === "string" ? body.bio : null,
          avatar: typeof body.avatar === "string" ? body.avatar : null,
          links:
            body.links && typeof body.links === "object"
              ? {
                  homepage: typeof (body.links as Record<string, unknown>).homepage === "string" ? String((body.links as Record<string, unknown>).homepage) : undefined,
                  github: typeof (body.links as Record<string, unknown>).github === "string" ? String((body.links as Record<string, unknown>).github) : undefined,
                  x: typeof (body.links as Record<string, unknown>).x === "string" ? String((body.links as Record<string, unknown>).x) : undefined,
                }
              : undefined,
          donateUrl: typeof body.donateUrl === "string" ? body.donateUrl : null,
        });
        return { ok: true, profile };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return badRequest(reply, message);
      }
    },
  );

};
