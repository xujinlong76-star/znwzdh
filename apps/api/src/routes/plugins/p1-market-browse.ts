/**
 * 插件市场路由 · 分段 1/5：市场浏览（列表 / 搜索 / 我的 / 作者）
 *
 * 自 routes/plugins.ts 按**原声明顺序**切出（连续区间），未做主题重排——
 * 路由顺序会影响路由表，保序切分让「改造前后 app.printRoutes() 逐字节一致」成立。
 * 本文件由 plugins.ts 的 pluginRoutes 直接调用（不经 register：register 会把路由
 * 延后到父级 ready 之后，改变注册顺序）。
 */
import type { FastifyPluginAsync } from "fastify";
import { seedPluginDefs } from "../../seed-plugins.ts";
import { searchPluginsSemantic } from "../../plugins-search.ts";
import { getPluginSyncJobStatus, jobsRunnerEnabled, runPluginSyncJobInline } from "./plugin-job-status.ts";
import { handlePluginSeedSync } from "../../jobs/tasks/plugin-seed-sync.task.ts";
import {
  summarizePluginManifest,
  comparePluginVersions,
  } from "@navhub/core";
import { safeDecodeParam,
  badRequest,
  identityTrusted,
  notFound,
  requestIdentityOf,
  unauthorized,
} from "../shared.ts";
import {
  extractPluginIdentity,
  pluginIdentity,
  publicPlugin,
  } from "../plugin-presentation.ts";
import { pluginOwnerKey } from "@navhub/store";
import type { AppContext } from "../../context.ts";

// 注册插件路由分片一：市场浏览与搜索
export const pluginRoutesPart1: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  /* ------------------------------------------------------------------ *
   * 公开查询与校验
   * ------------------------------------------------------------------ */

  /**
   * 插件市场列表查询（默认仅返回 published 插件）
   *
   * 带身份时逐条标注 installed / installedVersion / starred（与详情页同口径）：
   * 列表页卡片只认这一份数据——以前列表从不带身份，装完重取也拿不到已装态，
   * 卡片按钮永远翻不过来，星标刷新就丢。一次 listPluginInstallsByIdentity
   * 查全量安装、一次 listStarredPluginIdsByIdentity 查全量星标，不逐条查库。
   * 无身份时三字段恒为 false/null，不谎称未装也不漏标。
   * 响应已是 per-identity：maxAge 0（private, no-cache）+ Vary 身份头，
   * 与 /api/search 同口径，不进共享缓存。
   */
  // 进程内短 TTL 缓存 + 并发去重（30s）：匿名访问插件市场首页会并发发出 5–6 个 /api/plugins 请求，
  // 缓存汇总结果可将单次 0.8s+ JSON 解析压至毫秒级；测试环境与带身份/星标/全量清单请求绕过。
  const PLUGINS_LIST_CACHE_TTL_MS = 30_000;
  const PLUGINS_LIST_CACHE_MAX = 64;
  const pluginsListCache = new Map<string, { at: number; data: unknown }>();
  const pluginsListInflight = new Map<string, Promise<unknown>>();

  app.get(
    "/api/plugins",
    { config: { scope: "public", cache: { maxAge: 0, vary: ["x-navhub-anon-id", "x-navhub-user-id", "authorization", "cookie"] } } },
    async (req) => {
      const q = req.query as Record<string, string | string[] | undefined>;
      const kind = typeof q.kind === "string" ? q.kind.trim() : undefined;
      const rawSearch = typeof q.q === "string" ? q.q.trim() : undefined;
      const sort = (typeof q.sort === "string" ? q.sort.trim() : "") || "new";
      const limit = q.limit ? Math.min(100, Math.max(1, parseInt(String(q.limit), 10) || 24)) : 24;
      const offset = q.offset ? Math.max(0, parseInt(String(q.offset), 10) || 0) : 0;
      const featured = q.featured === "true" ? true : q.featured === "false" ? false : undefined;
      const ownerKey = ((typeof q.ownerKey === "string" ? q.ownerKey : typeof q.author === "string" ? q.author : "") ?? "").trim() || undefined;
      // R2A-1：搜索框占位符教的 #标签 现在是真的——q 里的 #xxx 解析为标签过滤
      // （多标签 AND），剩余文本仍按名称/描述 LIKE；?tag= 参数同口径。
      // 只剩 #标签时不带 q，避免 "#深色" 本身去 LIKE 名称/描述返回 0。
      const hashTags = rawSearch ? [...rawSearch.matchAll(/#([^\s#]+)/g)].map((m) => m[1]!).filter(Boolean) : [];
      const paramTags = Array.isArray(q.tag) ? q.tag.map(String) : typeof q.tag === "string" ? [q.tag] : [];
      const tags = [...new Set([...hashTags, ...paramTags.map((t) => t.trim())])].filter(Boolean);
      const search = rawSearch ? rawSearch.replace(/#[^\s#]+/g, " ").trim() || undefined : undefined;
      // 星标筛选（F-2）：只返回调用方已星标的插件。星标是 per-identity 数据，
      // 无身份时没有“别人的星标”可读，诚实返回空页而不是退回全量
      // （退回全量等于“星标视图”只是通用市场的换皮）。
      const starredOnly = q.starred === "true" || q.starred === "1";

      const identity = pluginIdentity(ctx, req);
      const includeManifest = q.manifest === "1" || q.manifest === "true";

      const canCacheAnon =
        process.env.NODE_ENV !== "test" &&
        !identity &&
        !starredOnly &&
        !includeManifest;
      const cacheKey = canCacheAnon
        ? JSON.stringify([kind ?? "", rawSearch ?? "", sort, limit, offset, featured ?? null, ownerKey ?? "", tags])
        : "";
      if (canCacheAnon) {
        const hit = pluginsListCache.get(cacheKey);
        if (hit && Date.now() - hit.at < PLUGINS_LIST_CACHE_TTL_MS) {
          return hit.data;
        }
        const pending = pluginsListInflight.get(cacheKey);
        if (pending) {
          return pending;
        }
      }

      const loadListPayload = async () => {
        // 批 B：身份合并后旧 id 仍是一枚合法身份——用户态读写（星标/安装）
        // 一律落到 canonical 身份上，否则合并前的星标与安装在旧身份视角下
        // 「消失」，写入又另起孤儿行。归属比较（isOwner / mine / 发布
        // ownerIdentity）仍用原始 identity，不在此列。
        const who = identity ? await ctx.repo.resolveIdentity(identity) : null;
        let starredIds = new Set<string>();
        if (who) {
          starredIds = new Set(await ctx.repo.listStarredPluginIdsByIdentity(who));
        }
        if (starredOnly && starredIds.size === 0) {
          return { items: [], total: 0, limit, offset };
        }

        const res = await ctx.repo.listPlugins({
          status: "published",
          kind: kind || undefined,
          q: search || undefined,
          tags: tags.length > 0 ? tags : undefined,
          featured,
          ownerKey,
          ids: starredOnly ? [...starredIds] : undefined,
          sort,
          limit,
          offset,
        });

        const installedById = new Map<string, { version: string; installedAt: number }>();
        if (who) {
          for (const item of await ctx.repo.listPluginInstallsByIdentity(who)) {
            installedById.set(item.plugin.id, {
              version: item.install.version,
              installedAt: item.install.installedAt,
            });
          }
        }

        /**
         * 列表瘦身（2026-10 实测）：一页 24 条的响应 **1.16MB**，其中 730KB 是
         * site-pack 的 manifest（单个约 34KB，内含最多 200 个站点 + 20 个分类）。
         *
         * 客户端在列表页从不读 site-pack 的 manifest：
         *  - 卡片只用 `summary`（siteCount / categoryCount / hosts）；
         *  - 详情页与安装弹窗都走 `/api/plugins/:slug` 拿完整清单；
         *  - 安装动作由服务端按 slug 读库，不需要浏览器上传清单。
         * 只有「复制 JSON 清单」这类外部工具场景需要，
         * 它们显式带 `?manifest=1` 即可拿回全量——默认精简、按需完整。
         */
        const items = res.items.map((plugin) => {
          const item: Record<string, unknown> = {
            ...publicPlugin(plugin),
            summary: summarizePluginManifest(plugin.manifest),
          };
          const installed = installedById.get(plugin.id);
          item.installed = Boolean(installed);
          item.installedVersion = installed ? installed.version : null;
          item.starred = starredIds.has(plugin.id);
          if (!includeManifest && plugin.kind === "site-pack") delete item.manifest;
          return item;
        });

        return {
          items,
          total: res.total,
          limit,
          offset,
        };
      };

      if (!canCacheAnon) {
        return loadListPayload();
      }
      const promise = loadListPayload()
        .then((data) => {
          if (pluginsListCache.size >= PLUGINS_LIST_CACHE_MAX) {
            const oldest = pluginsListCache.keys().next().value;
            if (oldest !== undefined) pluginsListCache.delete(oldest);
          }
          pluginsListCache.set(cacheKey, { at: Date.now(), data });
          return data;
        })
        .finally(() => {
          pluginsListInflight.delete(cacheKey);
        });
      pluginsListInflight.set(cacheKey, promise);
      return promise;
    }
  );

  /**
   * 我的插件（作者中心）：按发布身份列出全部状态，含待审说明与待审变更日志。
   * 身份从 query/body identity 或网关注入的 anonId/userId 解析。
   */
  app.get(
    "/api/plugins/mine",
    { config: { scope: "public", cache: { maxAge: 0 } } },
    async (req, reply) => {
      if (!identityTrusted(ctx, req as never)) return unauthorized(reply, "需要 Bearer token");
      const identity = extractPluginIdentity(req);
      if (!identity) return badRequest(reply, "缺少用户身份标识 (identity/anonId)");
      const q = req.query as Record<string, string | undefined>;
      const limit = q.limit ? Math.min(100, Math.max(1, parseInt(q.limit, 10) || 24)) : 24;
      const offset = q.offset ? Math.max(0, parseInt(q.offset, 10) || 0) : 0;
      // stats 是全量聚合（状态计数与安装/星标/remix 合计一次 SQL 算全）：
      // 修前前端只能对当页 items 求和，作者插件 >100 时计数恒偏小。
      const [res, stats] = await Promise.all([
        ctx.repo.listPluginsByOwner(identity, { sort: "updated", limit, offset }),
        ctx.repo.getOwnerPluginStats(identity),
      ]);
      return {
        items: res.items.map((plugin) => ({
          ...publicPlugin(plugin, { ownerView: true }),
          summary: summarizePluginManifest(plugin.manifest),
          editable: true,
        })),
        total: res.total,
        limit,
        offset,
        stats,
      };
    }
  );

  /**
   * 公开作者页：只暴露 published 插件与聚合计数；ownerKey 为身份不可逆哈希。
   */
  app.get(
    "/api/plugins/author/:key",
    { config: { scope: "public", cache: { maxAge: 0 } } },
    async (req, reply) => {
      const key = ((req.params as { key: string }).key ?? "").trim();
      if (!/^[a-f0-9]{8,64}$/i.test(key)) return badRequest(reply, "作者 key 格式不合法");
      const q = req.query as Record<string, string | undefined>;
      const limit = q.limit ? Math.min(100, Math.max(1, parseInt(q.limit, 10) || 24)) : 24;
      const offset = q.offset ? Math.max(0, parseInt(q.offset, 10) || 0) : 0;
      // stats 改走服务端聚合：修前对 listPluginsByOwnerKey(key, { limit: 100 })
      // 的 items 求和，作者插件 >100 时安装/星标恒偏小（total 本身正确）。
      const [res, stats, profile] = await Promise.all([
        ctx.repo.listPluginsByOwnerKey(key, { limit, offset }),
        ctx.repo.getAuthorPluginStats(key),
        ctx.repo.getPluginAuthorProfile(key),
      ]);
      if (res.total === 0) return notFound(reply, "作者不存在或暂无已上架插件");
      // isOwner：调用方身份的哈希与作者 key 一致时，前端展示「编辑我的档案」入口
      // （身份即权限边界；档案写入同样以调用方身份派生 ownerKey）。
      // 注意：key 是身份的哈希，不是原始 identity，直接比对恒为 false。
      const callerIdentity = requestIdentityOf(req as never);
      return {
        ownerKey: key,
        author: stats.author ?? "匿名作者",
        authorKind: stats.authorKind ?? null,
        // 作者档案（D 批）：未填过为 null，前端只渲染真实填过的内容
        profile,
        isOwner: callerIdentity != null && pluginOwnerKey(callerIdentity) === key,
        stats: {
          plugins: stats.plugins,
          installs: stats.installs,
          stars: stats.stars,
        },
        items: res.items.map((plugin) => ({
          ...publicPlugin(plugin),
          summary: summarizePluginManifest(plugin.manifest),
        })),
        total: res.total,
        limit,
        offset,
      };
    }
  );

  /**
   * 插件语义检索：描述需求即可找到（模型不可用时自动关键词回退，degraded 标注）
   */
  app.get(
    "/api/plugins/search",
    { config: { scope: "public", cache: { maxAge: 0 } } },
    async (req, _reply) => {
      const q = req.query as Record<string, string | undefined>;
      return await searchPluginsSemantic(ctx, {
        q: q.q?.trim() ?? "",
        kind: q.kind?.trim() || undefined,
        limit: q.limit ? parseInt(q.limit, 10) || undefined : undefined,
      });
    }
  );

  /**
   * 管理员查询全量/按状态筛选插件
   */
  app.get(
    "/api/admin/plugins",
    { config: { scope: "admin" } },
    async (req) => {
      const q = req.query as Record<string, string | undefined>;
      const status = q.status?.trim();
      const kind = q.kind?.trim();
      const search = q.q?.trim();
      const sort = q.sort?.trim() || "new";
      const limit = q.limit ? Math.min(100, Math.max(1, parseInt(q.limit, 10) || 24)) : 24;
      const offset = q.offset ? Math.max(0, parseInt(q.offset, 10) || 0) : 0;
      const featured = q.featured === "true" ? true : q.featured === "false" ? false : undefined;
      // 待审新版本筛选（C-2）：只看已上架插件里挂了 pendingVersion 的行
      const hasPendingVersion = q.hasPendingVersion === "true" ? true : undefined;

      const res = await ctx.repo.listPlugins({
        status: status || undefined,
        kind: kind || undefined,
        q: search || undefined,
        featured,
        hasPendingVersion,
        sort,
        limit,
        offset,
      });

      const pendingRes = await ctx.repo.listPlugins({ status: "pending", limit: 1 });
      // 待审新版本计数（C-2）：已上架插件里 pendingVersion 非空的有多少，
      // 管理端据此显示「待审新版本 N 个」，不再只数全新待审插件。
      const pendingVersionRes = await ctx.repo.listPlugins({ status: "published", hasPendingVersion: true, limit: 1 });

      const items = res.items.map((plugin) => ({
        ...publicPlugin(plugin, { ownerView: true }),
        summary: summarizePluginManifest(plugin.manifest),
      }));

      return {
        items,
        total: res.total,
        pending: pendingRes.total,
        pendingVersionCount: pendingVersionRes.total,
        limit,
        offset,
      };
    }
  );

  /**
   * 插件生态大盘遥测数据
   */
  app.get(
    "/api/admin/plugins/metrics",
    { config: { scope: "admin" } },
    async (_req, _reply) => {
      const telemetry = await ctx.repo.getPluginTelemetry();
      return telemetry;
    }
  );

  /** 市场漏斗：浏览 → 安装点击 → 安装成功 → 卸载/举报（按日） */
  app.get(
    "/api/admin/plugins/funnel",
    { config: { scope: "admin", cache: { maxAge: 0 } } },
    async (req, _reply) => {
      const q = req.query as Record<string, string | undefined>;
      const days = q.days ? Math.min(90, Math.max(1, parseInt(q.days, 10) || 30)) : 30;
      return await ctx.repo.getPluginFunnel(days);
    }
  );

  /** 治理告警：待审 SLA、插件举报、评价举报（只读建议） */
  app.get(
    "/api/admin/plugins/governance",
    { config: { scope: "admin", cache: { maxAge: 0 } } },
    async (_req, _reply) => {
      return { alerts: await ctx.repo.getPluginGovernanceAlerts(), generatedAt: Date.now() };
    }
  );


  /** 获取官方内置插件资源库同步状态与可用版本统计 */
  app.get(
    "/api/admin/plugins/seed-status",
    { config: { scope: "admin" } },
    async () => {
      const defs = seedPluginDefs();
      let needUpdateCount = 0;
      let missingCount = 0;
      let upToDateCount = 0;

      // P1-4A：批量取插件建 Map，消除逐种子 getPluginBySlug 的 N+1
      const existingBySlug = new Map(
        (await ctx.repo.getPluginsBySlugs(defs.map((d) => d.slug))).map((p) => [p.slug, p]),
      );
      for (const def of defs) {
        const existing = existingBySlug.get(def.slug);
        const manifest = def.manifest as { version?: string };
        if (!existing) {
          missingCount++;
        } else if (manifest?.version && comparePluginVersions(manifest.version, existing.version) > 0) {
          needUpdateCount++;
        } else {
          upToDateCount++;
        }
      }

      return {
        ok: true,
        catalogVersion: "2026.10",
        totalCatalog: defs.length,
        missingCount,
        needUpdateCount,
        upToDateCount,
        hasAvailableUpdates: missingCount > 0 || needUpdateCount > 0,
      };
    }
  );

  /**
   * 官方插件资源库在线无损热同步 (Official Seed Catalog Hot-Sync)
   * 支持管理员在 Web 端一键把代码库最新内置插件同步至数据库，新包自动上架，已有包升级版本，非破坏性保护用户自定义数据。
   *
   * B3 异步化：请求内只入队（202 + jobId），真正的同步由 `plugin_seed_sync`
   * 任务在 Runner 里执行（apps/api/src/jobs/tasks/plugin-seed-sync.task.ts）。
   * 旧实现在请求内循环全部种子定义逐个建/改插件、返回 200 + 全量结果——
   * 种子数增长后单次请求越来越长，超时/中断会丢一半进度。
   * 在途二次提交返回同一个 jobId（deduplicated: true），不另起任务。
   * 进度与结果见 GET /api/admin/plugins/seed-sync/status/:jobId；
   * 取消 / 重试复用通用 POST /api/jobs/:id/cancel|retry。
   */
  app.post(
    "/api/admin/plugins/seed-sync",
    { config: { scope: "admin" } },
    async (req, reply) => {
      const jobId = await ctx.repo.withTransaction(async () => {
        const createdId = await ctx.repo.enqueueJobIfAbsent("plugin_seed_sync", {});
        if (createdId) {
          await ctx.repo.auditStrict({
            actor: req.auth.actor,
            actorKind: req.auth.kind,
            action: "plugin.seed_sync_queued",
            target: "catalog",
            diff: { jobId: createdId },
            ip: req.ip,
          });
        }
        return createdId;
      });
      let deduplicated = false;
      let id = jobId;
      if (!id) {
        // 已有在途任务：把它的 id 找回来（enqueueJobIfAbsent 只回 null，不回既有 id）
        const rows = await ctx.repo.raw(
          "SELECT id FROM jobs WHERE kind = ? AND status IN ('pending', 'running', 'retrying', 'cancelling') LIMIT 1",
          ["plugin_seed_sync"],
        );
        id = rows[0] ? String((rows[0] as { id: unknown }).id) : "";
        deduplicated = true;
      }
      if (!id) {
        // 正常情况下到不了：enqueueJobIfAbsent 回 null 当且仅当已有在途任务
        reply.code(500);
        return { error: "ENQUEUE_FAILED", message: "种子同步任务入队失败，未执行任何写入" };
      }
      // Runner 关闭（NAVHUB_JOBS_ENABLED=0）时入队任务无人认领：请求内跑完
      // 再回 202，状态端点直接给终态（去重命中的 pending 任务同理）
      if (!jobsRunnerEnabled()) {
        await runPluginSyncJobInline(ctx, "plugin_seed_sync", id, (run) => handlePluginSeedSync(ctx, run));
      }
      const statusUrl = `/api/admin/plugins/seed-sync/status/${id}`;
      reply.code(202);
      reply.header("Location", statusUrl);
      reply.header("Retry-After", "2");
      return {
        ok: true,
        jobId: id,
        statusUrl,
        deduplicated,
        retryAfterMs: 2000,
        message: "已入队：官方种子同步将在后台执行（进度见 statusUrl）",
      };
    }
  );

  /**
   * 查询种子同步进度（B3 异步化）。
   *
   * 只认 `plugin_seed_sync` 类型的任务：其它任务的 id 一律 404，避免这个端点变成
   * 「任意任务状态查询器」（任务 payload 里可能有内部路径）。
   * 结果取自任务落盘的事件行（kind='plugin_seed_sync' 的最新 meta，见任务侧），
   * 未终态时 result 为 null；取消的任务不留结果（取消 ≠ 完成，见 backup 口径）。
   */
  app.get(
    "/api/admin/plugins/seed-sync/status/:jobId",
    { config: { scope: "admin" } },
    async (req, reply) => {
      return getPluginSyncJobStatus(ctx, reply, "plugin_seed_sync", (req.params as { jobId: string }).jobId);
    }
  );

  /** 评价治理列表：默认全部状态，支持 status=visible|hidden 过滤 */
  app.get(
    "/api/admin/plugin-reviews",
    { config: { scope: "admin", cache: { maxAge: 0 } } },
    async (req, _reply) => {
      const q = req.query as Record<string, string | undefined>;
      const limit = q.limit ? Math.min(100, Math.max(1, parseInt(q.limit, 10) || 30)) : 30;
      const offset = q.offset ? Math.max(0, parseInt(q.offset, 10) || 0) : 0;
      const status = q.status === "visible" || q.status === "hidden" ? q.status : undefined;
      const res = await ctx.repo.listPluginReviewsForAdmin({ status, limit, offset });
      return { ...res, limit, offset };
    }
  );

  /** 隐藏/恢复评价（管理台）；隐藏后立即退出公开列表与评分统计 */
  app.patch(
    "/api/admin/plugin-reviews/:id",
    { config: { scope: "admin" } },
    async (req, reply) => {
      const id = (req.params as { id: string }).id;
      const body = (req.body ?? {}) as { action?: string; note?: string };
      if (body.action !== "hide" && body.action !== "restore") {
        return badRequest(reply, "action 必须为 hide 或 restore");
      }
      try {
        const review = await ctx.repo.moderatePluginReview(
          id,
          body.action,
          typeof body.note === "string" ? body.note : null,
          { actor: req.auth.actor, actorKind: req.auth.kind, ip: req.ip },
        );
        return { ok: true, review };
      } catch (err) {
        if (err instanceof Error && err.message.includes("状态已变化")) {
          reply.code(409);
          return { error: "REVIEW_STATE_CONFLICT", message: err.message };
        }
        if (err instanceof Error && err.message === "评价不存在") return notFound(reply, err.message);
        reply.code(500);
        return { error: "REVIEW_MODERATION_FAILED", message: "审核操作未完成，状态与审计记录均未提交" };
      }
    }
  );

  /** 编辑精选开关（管理台） */
  app.patch(
    "/api/plugins/:slug/featured",
    { config: { scope: "admin" } },
    async (req, reply) => {
      const slug = safeDecodeParam((req.params as { slug: string }).slug);
      const body = (req.body ?? {}) as { featured?: unknown; rank?: unknown };
      if (typeof body.featured !== "boolean") return badRequest(reply, "featured 必须为布尔值");
      const rank = typeof body.rank === "number" && Number.isFinite(body.rank) ? body.rank : 0;
      try {
        const plugin = await ctx.repo.setPluginFeatured(slug, body.featured, rank, {
          actor: req.auth.actor,
          actorKind: req.auth.kind,
          ip: req.ip,
        });
        return { ok: true, plugin: publicPlugin(plugin) };
      } catch (err) {
        if (err instanceof Error && err.message.startsWith("插件不存在")) return notFound(reply, err.message);
        reply.code(500);
        return { error: "PLUGIN_FEATURED_UPDATE_FAILED", message: "精选状态更新失败，状态与审计记录均未提交" };
      }
    }
  );
};
