/**
 * 插件市场路由 · 分段 5/5：短链与订阅源（shortlinks / taps / 审计）
 *
 * 自 routes/plugins.ts 按**原声明顺序**切出（连续区间），未做主题重排——
 * 路由顺序会影响路由表，保序切分让「改造前后 app.printRoutes() 逐字节一致」成立。
 * 本文件由 plugins.ts 的 pluginRoutes 直接调用（不经 register：register 会把路由
 * 延后到父级 ready 之后，改变注册顺序）。
 */
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { removePluginIndex } from "../../index-plugin.ts";
import { extractManifestUrls } from "../../ai-plugin-auditor.ts";
import { assertUrlShape, DEFAULT_GUARD, isBlockedIp, resolveAndCheck, SsrfBlockedError } from "@navhub/ai";
import { isIP } from "node:net";
import { randomBytes } from "node:crypto";
import { getPluginSyncJobStatus, jobsRunnerEnabled, runPluginSyncJobInline } from "./plugin-job-status.ts";
import { handlePluginTapSync } from "../../jobs/tasks/plugin-tap-sync.task.ts";
import {
  httpUrl,
  isInternalShortLinkTarget,
  isSafeUrl,
  type PluginManifest,
} from "@navhub/core";
import { badRequest,
  conflict,
  isAdminScope,
  notFound,
  } from "../shared.ts";
import {
  pluginIdentity,
  } from "../plugin-presentation.ts";
import type { AppContext } from "../../context.ts";

/**
 * 精选订阅源：2026-11-10 审计实测，原先写死的三条 navhub-org/community-taps
 * 外链（featured.json / ai-agents.json / homelab.json）全部返回 404——源根本
 * 不存在，却以「官方严选」名义展示给用户订阅，订阅必然失败。已全部摘除；
 * 之后要恢复精选源，先把真实清单文件发布到可访问的地址、验证 200 再加回来。
 */
export const FEATURED_TAPS: Array<{
  id: string;
  name: string;
  description: string;
  url: string;
  isFeatured: boolean;
  author: string;
}> = [];

// 注册插件路由分片五：短链与点击统计
export const pluginRoutesPart5: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;
  /**
   * 违规举报（理由不能为空）
   */
  app.post(
    "/api/plugins/:slug/report",
    { config: { scope: "public", rateLimit: { max: 5, timeWindow: "1 hour" } } },
    async (req, reply) => {
      const { slug } = req.params as { slug: string };
      const body = (req.body ?? {}) as { reason?: string };
      const reason = (body.reason ?? "").trim();

      if (!reason) {
        return badRequest(reply, "请填写举报理由（不可为空）");
      }
      if (reason.length > 500) {
        return badRequest(reply, "举报理由长度不能超过 500 字");
      }

      const identity = pluginIdentity(ctx, req) || undefined;
      // 批 B：举报归属按 canonical 身份记——合并后旧身份重复举报仍能去重，
      // 不会在旧 id 下另起一行。
      const who = identity ? await ctx.repo.resolveIdentity(identity) : undefined;
      const callerAuth = (req as { auth?: { actor?: string; kind?: string } }).auth;
      try {
                const result = await ctx.repo.reportPlugin(
          slug,
          {
            reason,
            identity: who,
          },
          {
            actor: callerAuth?.actor || who || "anonymous",
            actorKind: callerAuth?.kind,
            ip: req.ip,
          }
        );
        if (result.quarantined) {
          try {
            await removePluginIndex(ctx, slug);
          } catch {
            // 索引清理失败不阻断
          }
        }
        // R4-4/R4-8：重复举报计数不变，文案如实区分“已受理”与“已举报过”，
        // 不再谎报成功。quarantined 恒为 false（取消静默自动下架），
        // 上面分支保留作兼容，不再触发。
        return {
          ok: true,
          message: result.deduplicated ? "您已举报过该插件" : "举报已受理",
          ...result,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return badRequest(reply, message);
      }
    }
  );

  /* ------------------------------------------------------------------ *
   * 分享短链 (Short Links)
   * ------------------------------------------------------------------ */

  /**
   * 创建插件分享短链：只允许 /marketplace/ 内部目标，防开放重定向。
   * 前端用返回的 path 拼 origin 生成可复制链接。
   */
  app.post(
    "/api/shortlinks",
    { config: { scope: "public", rateLimit: { max: 30, timeWindow: "1 hour" } } },
    async (req, reply) => {
      const body = (req.body ?? {}) as { slug?: unknown; target?: unknown; install?: unknown };
      const slug = typeof body.slug === "string" ? body.slug.trim() : "";
      let target = typeof body.target === "string" ? body.target.trim() : "";
      if (slug) {
        const plugin = await ctx.repo.getPluginBySlug(slug);
        if (!plugin || plugin.status !== "published") return notFound(reply, `插件未上架或不存在: ${slug}`);
        // 分享深链保留 ?install=1：接收方落地即弹安装确认（与长链兜底一致）
        target = `/marketplace/${encodeURIComponent(plugin.slug)}${body.install === true ? "?install=1" : ""}`;
      }
      if (!isInternalShortLinkTarget(target)) {
        return badRequest(reply, "短链目标必须是站内 /marketplace/ 路径");
      }
      try {
        const link = await ctx.repo.createShortLink({ target, pluginSlug: slug || null });
        return { ok: true, code: link.code, path: `/s/${link.code}`, target: link.target };
      } catch (err) {
        return badRequest(reply, err instanceof Error ? err.message : "创建短链失败");
      }
    }
  );

  /** 解析短链并累计点击（Next /s/[code] 与外部调用共用） */
  app.get(
    "/api/shortlinks/:code",
    { config: { scope: "public", cache: { maxAge: 0 } } },
    async (req, reply) => {
      const code = (req.params as { code: string }).code;
      const link = await ctx.repo.resolveShortLink(code);
      if (!link) return notFound(reply, "短链不存在或已失效");
      return { code: link.code, target: link.target, clicks: link.clicks };
    }
  );

  /* ------------------------------ 开放生态 2.0: Taps 远程订阅源 ------------------------------ */



  /**
   * 获取已配置的远程插件市场订阅源 (Taps)。
   *
   * 原先是 `public`，与同一组里的 POST / DELETE / sync（全部 `write`）不一致：
   * 匿名访客能读出管理员配置的第三方源 URL 清单。Taps 只服务于「订阅源管理中心」
   * 这一个管理面弹窗——市场列表本身读的是已导入的插件，不会实时拉取订阅清单——
   * 而这些 URL 常带访问凭据（GitHub raw 的 `?token=` 一类），属于不该外发的配置。
   */
  app.get(
    "/api/plugins/taps/public",
    { config: { scope: "public" } },
    async () => {
      const taps = (await ctx.repo.getSystemState<any[]>("plugins:taps")) ?? [];
      const publicItems = taps.map((t) => ({
        id: t.id,
        name: t.name,
        description: t.description,
        pluginCount: t.pluginCount ?? 0,
        lastSyncedAt: t.lastSyncedAt ?? null,
      }));
      return { ok: true, items: publicItems, featuredTaps: FEATURED_TAPS };
    }
  );

  app.get(
    "/api/plugins/taps",
    { config: { scope: "admin" } },
    async () => {
      const taps = (await ctx.repo.getSystemState<any[]>("plugins:taps")) ?? [];
      return { ok: true, items: taps, featuredTaps: FEATURED_TAPS };
    }
  );

  /** 添加远程插件市场订阅源 (Taps) */
  app.post(
    "/api/plugins/taps",
    { config: { scope: "admin" } },
    async (req, reply) => {
      const body = z.object({
        name: z.string().min(1).max(50),
        url: httpUrl().max(500),
        description: z.string().max(200).optional(),
      }).safeParse(req.body ?? {});

      if (!body.success) {
        return badRequest(reply, "参数无效", body.error.issues);
      }

      // 安全校验：防止 SSRF（协议、凭据、高危内网端口、IPv4/IPv6 映射及 nip.io 泛解析私网域名）
      const cleanUrl = body.data.url.trim();
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(cleanUrl);
        assertUrlShape(cleanUrl);
      } catch (err) {
        return badRequest(reply, err instanceof Error ? err.message : "Taps 源地址格式不合法");
      }
      const rawHost = parsedUrl.hostname.replace(/^\[|\]$/g, "").toLowerCase();
      const safeCheck = isSafeUrl(cleanUrl, false);
      if (
        !safeCheck.safe ||
        (isIP(rawHost) !== 0 && isBlockedIp(rawHost)) ||
        rawHost.includes("::")
      ) {
        return badRequest(reply, "禁止添加私有网络地址或本地回环作为 Taps 插件源");
      }
      // SEC-10：主机名只做字符串层校验不够——127.0.0.1.nip.io 这类解析到
      // 内网的域名会放行。创建时即做 DNS 解析后判定（复用 resolveAndCheck，
      // 与取数侧 guardedFetch 同口径）。只有「解析到受保护地址」才拒绝；
      // 解析失败（域名不存在/解析超时）不拦截——该源本就无法同步，真正
      // 的取数仍由消费侧 guardedFetch（plugin-tap-sync）在同步时逐跳
      // 复检并拦截；在创建时因 DNS 失败就拒绝，会把离线夹具域名与解析
      // 抖动都误判为非法（plugins-api.test.ts:963 的 plugins.navhub.org
      // 即因此 400）。消费侧 plugin-tap-sync 已走 guardedFetch，这里
      // 是创建时的第一道防线。
      try {
        await resolveAndCheck(parsedUrl, { ...DEFAULT_GUARD, timeoutMs: 5_000 });
      } catch (err) {
        if (err instanceof SsrfBlockedError && err.reason === "blocked-ip") {
          return badRequest(
            reply,
            `订阅源主机解析后命中受保护地址：${err.message}`,
          );
        }
        // DNS 失败不是放行信号：不同步即无取数，取数时仍过 guardedFetch。
      }

      const taps = (await ctx.repo.getSystemState<any[]>("plugins:taps")) ?? [];
      if (taps.some((t) => t.url.toLowerCase() === cleanUrl.toLowerCase())) {
        return conflict(reply, "已存在相同 URL 的 Taps 订阅源");
      }

      const newTap = {
        id: `tap-${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`,
        name: body.data.name.trim(),
        url: cleanUrl,
        description: body.data.description?.trim(),
        enabled: true,
        pluginCount: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };

      taps.push(newTap);
      await ctx.repo.setSystemState("plugins:taps", taps);
      const redactedUrl = (() => {
        try {
          const u = new URL(newTap.url);
          return u.search ? `${u.origin}${u.pathname}?<redacted>` : u.href;
        } catch {
          return "<redacted>";
        }
      })();
      await ctx.repo.audit({
        ip: req.ip,
        actor: req.auth.actor,
        actorKind: req.auth.kind,
        action: "plugin.tap_create",
        target: newTap.id,
        diff: { ...newTap, url: redactedUrl },
      });

      return { ok: true, tap: newTap };
    }
  );

  /** 移除远程插件订阅源 */
  app.delete(
    "/api/plugins/taps/:id",
    { config: { scope: "admin" } },
    async (req, reply) => {
      const id = (req.params as { id: string }).id;
      const taps = (await ctx.repo.getSystemState<any[]>("plugins:taps")) ?? [];
      const filtered = taps.filter((t) => t.id !== id);
      if (filtered.length === taps.length) {
        return notFound(reply, "订阅源不存在");
      }
      await ctx.repo.setSystemState("plugins:taps", filtered);
      await ctx.repo.audit({
        ip: req.ip,
        actor: req.auth.actor,
        actorKind: req.auth.kind,
        action: "plugin.tap_delete",
        target: id,
      });
      return { ok: true };
    }
  );

  /**
   * 同步远程插件订阅源并更新本地索引
   *
   * B3 异步化：请求内只校验订阅源存在并入队（202 + jobId），真正的同步由
   * `plugin_tap_sync` 任务在 Runner 里执行（apps/api/src/jobs/tasks/plugin-tap-sync.task.ts）。
   * 旧实现在请求内拉一次远端清单、逐条校验导入（上限 500 条）、批量入索引、
   * 回写订阅源状态——清单长度来自远端，单次请求能拖成几分钟，超时/中断会丢一半进度。
   * 在途去重按 (kind, tapId)：同一订阅源的二次提交返回同一个 jobId，
   * 不同订阅源可并行。进度与结果见 GET /api/plugins/taps/sync/status/:jobId；
   * 取消 / 重试复用通用 POST /api/jobs/:id/cancel|retry。
   * 远端拉取/解析失败在旧实现里是 400 响应；任务里没有响应可回，改为抛错——
   * Runner 落 failed 终态，error 原文进状态端点（见执行体注释）。
   */
  app.post(
    "/api/plugins/taps/:id/sync",
    { config: { scope: "admin" } },
    async (req, reply) => {
      const id = (req.params as { id: string }).id;
      const taps = (await ctx.repo.getSystemState<any[]>("plugins:taps")) ?? [];
      const targetTap = taps.find((t) => t.id === id);
      if (!targetTap) {
        return notFound(reply, "订阅源不存在");
      }

      // 在途去重（按 tapId，不是整个 kind）：payload 里找同源的在途任务
      const liveRows = await ctx.repo.raw(
        "SELECT id, payload FROM jobs WHERE kind = ? AND status IN ('pending', 'running', 'retrying', 'cancelling')",
        ["plugin_tap_sync"],
      );
      let existingId = "";
      for (const row of liveRows) {
        try {
          const payload = JSON.parse(String((row as { payload: unknown }).payload ?? "null")) as {
            tapId?: unknown;
          } | null;
          if (payload && typeof payload === "object" && payload.tapId === id) {
            existingId = String((row as { id: unknown }).id);
            break;
          }
        } catch {
          // 脏行跳过：去重漏判只会多起一个任务，不影响正确性。
        }
      }

      let jobId = existingId;
      let deduplicated = existingId !== "";
      if (!jobId) {
        jobId = await ctx.repo.enqueueJob("plugin_tap_sync", { tapId: id });
        void ctx.repo
          .audit({
            ip: req.ip,
            actor: req.auth.actor,
            actorKind: req.auth.kind,
            action: "plugin.tap_sync_queued",
            target: id,
            diff: { jobId, tapId: id },
          })
          .catch(() => {
            // 审计/遥测类写库失败即丢弃。
          });
      }
      // Runner 关闭（NAVHUB_JOBS_ENABLED=0）时入队任务无人认领：请求内跑完
      // 再回 202，状态端点直接给终态（去重命中的 pending 任务同理）
      if (!jobsRunnerEnabled()) {
        await runPluginSyncJobInline(ctx, "plugin_tap_sync", jobId, (run) =>
          handlePluginTapSync(ctx, run, { tapId: id }),
        );
      }
      const statusUrl = `/api/plugins/taps/sync/status/${jobId}`;
      reply.code(202);
      reply.header("Location", statusUrl);
      reply.header("Retry-After", "2");
      return {
        ok: true,
        jobId,
        statusUrl,
        deduplicated,
        retryAfterMs: 2000,
        message: `已入队：订阅源「${targetTap.name}」的同步将在后台执行（进度见 statusUrl）`,
      };
    }
  );

  /**
   * 查询订阅源同步进度（B3 异步化）。
   *
   * 只认 `plugin_tap_sync` 类型的任务：其它任务的 id 一律 404，避免这个端点变成
   * 「任意任务状态查询器」（任务 payload 里可能有内部路径）。
   * 结果取自任务落盘的事件行（kind='plugin_tap_sync' 的最新 meta，见任务侧），
   * 未终态时 result 为 null；取消的任务不留结果（取消 ≠ 完成，见 backup 口径）。
   */
  app.get(
    "/api/plugins/taps/sync/status/:jobId",
    { config: { scope: "admin" } },
    async (req, reply) => {
      return getPluginSyncJobStatus(ctx, reply, "plugin_tap_sync", (req.params as { jobId: string }).jobId);
    }
  );

  /* ------------------------------ 开放生态 2.0: 插件安全沙盒扫描 ------------------------------ */

  /** 插件全自动安全扫描评估与作者认证 */
  app.get(
    "/api/plugins/:slug/audit",
    { config: { scope: "public" } },
    async (req, reply) => {
      const slug = (req.params as { slug: string }).slug;
      const plugin = await ctx.repo.getPluginBySlug(slug);
      if (!plugin) return notFound(reply, "插件不存在");

      // 状态门禁（A-1）：非 published 仅作者/管理员可见，普通访客直接 404；
      // 与详情页（p2-detail-and-tools.ts）同一口径。未审插件的静态评分
      // 不得对外亮出（此前待审包直接返回 score/level）。
      const identity = pluginIdentity(ctx, req);
      const isOwner = Boolean(identity && plugin.ownerIdentity && identity === plugin.ownerIdentity);
      if (plugin.status !== "published") {
        const isAdmin = isAdminScope(ctx, req as never);
        if (!isAdmin && !isOwner) {
          return notFound(reply, `插件未上架或不存在: ${slug}`);
        }
      }

      const manifest = plugin.manifest as PluginManifest;
      const checks: Array<{ name: string; passed: boolean; detail: string }> = [];
      let deductions = 0;

      // 1. 作者认证检查
      // 严格认证判定：必须基于数据库权威信任标记，绝不信任 manifest.author 任意文本
      const isVerifiedAuthor = Boolean(
        Boolean(plugin.authorVerified) ||
        plugin.source === "seed" ||
        plugin.ownerIdentity === "seed" ||
        plugin.ownerIdentity === "official" ||
        (plugin.authorKind === "token" && plugin.ownerIdentity?.startsWith("admin:"))
      );
      checks.push({
        name: "开发者认证 (Author Authenticity)",
        passed: isVerifiedAuthor,
        detail: isVerifiedAuthor ? "官方已认证或已授权凭据作者" : "社区自建未签名作者（建议仔细甄别）",
      });
      if (!isVerifiedAuthor) deductions += 10;

      // 2. URL 协议安全性扫描：与 AI 审核共用同一提取器（全 kind 覆盖、
      // 不截断）。旧手写提取查的是 search-pack 的 payload.endpoint，
      // 而清单结构是 engines[].searchUrl，引擎 URL 恒扫不到（P0-1）。
      const urls: string[] = extractManifestUrls(manifest);

      let allHttps = true;
      let dangerousScheme = false;
      let internalHost = false;

      for (const u of urls) {
        const lower = u.trim().toLowerCase();
        if (
          lower.startsWith("javascript:") ||
          lower.startsWith("vbscript:") ||
          lower.startsWith("data:") ||
          lower.startsWith("file:")
        ) {
          dangerousScheme = true;
        }
        if (lower.startsWith("http://")) {
          allHttps = false;
        }
        try {
          const parsed = new URL(u);
          const rawHost = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
          const safeCheck = isSafeUrl(u, false);
          if (!safeCheck.safe || (isIP(rawHost) !== 0 && isBlockedIp(rawHost))) {
            internalHost = true;
          }
        } catch {
          // not a valid URL format
        }
      }

      checks.push({
        name: "协议加密性 (HTTPS Enforcement)",
        passed: allHttps,
        detail: allHttps ? "所有外链与资源图标均强制采用 HTTPS 加密传输" : "检测到包含明文 HTTP 未加密外链",
      });
      if (!allHttps) deductions += 15;

      checks.push({
        name: "代码注入与 XSS 防护 (Script Injection Guard)",
        passed: !dangerousScheme,
        detail: !dangerousScheme ? "未检出危险伪协议 (javascript:, data: 等)" : "严重威胁：检测到恶意伪协议注入",
      });
      if (dangerousScheme) deductions += 50;

      checks.push({
        name: "内网穿透防护 (Anti-SSRF Guard)",
        passed: !internalHost,
        detail: !internalHost ? "所有链接均指向公网合法域名，无内网渗透特征" : "严重威胁：检测到包含私有内网或回环地址",
      });
      if (internalHost) deductions += 50;

      let parsedNote: any = null;
      if (plugin.reviewNote) {
        try {
          parsedNote = JSON.parse(plugin.reviewNote);
        } catch {
          // not json
        }
      }

      /**
       * 有没有真正的审理报告，决定这份数据能说什么、不能说什么。
       *
       * 上面这四项是**确实跑过**的静态检查，扣分本身是真的；假的地方在于
       * 「100 - 扣分」会被前端当成完整安全分并亮出「安全」徽章，好像合规、
       * 相关性、外链存活也都测过一样（它们没跑）。所以无报告时：
       *  - 只给 security 一维，其余显式 null（不是 0，0 是「测了且不及格」）；
       *  - level 不允许出现 safe，最高只能到 low_risk；
       *  - decision 固定 pending_review，不再用 status 反推「approve」。
       */
      const hasAuditNote = parsedNote !== null && typeof parsedNote.score === "number";

      if (!hasAuditNote) {
        const staticScore = Math.max(0, 100 - deductions);
        return {
          ok: true,
          report: {
            slug,
            score: staticScore,
            level: staticScore >= 85 ? "low_risk" : staticScore >= 60 ? "medium_risk" : "high_risk",
            decision: "pending_review",
            aiRationale: `本次仅完成 ${checks.length} 项静态清单检查（作者签名、协议、伪协议注入、内网穿透），未做模型合规研判与外链探活，结论待人工或 AI 复核。`,
            dimensionScores: { security: staticScore, availability: null, compliance: null, relevance: null },
            linkSurvivalRate: null,
            model: "none",
            llmSource: null,
            llmReviewed: false,
            reviewSkipped: "not_audited",
            scoreBasis: "static_only",
            verifiedAuthor: isVerifiedAuthor,
            checks: checks.map((c) => ({ ...c, skipped: false })),
            auditedAt: plugin.reviewedAt || plugin.updatedAt || Date.now(),
          },
        };
      }

      return {
        ok: true,
        report: {
          slug,
          score: parsedNote.score,
          level: parsedNote.level,
          decision: parsedNote.decision ?? "pending_review",
          aiRationale: parsedNote.rationale,
          dimensionScores: parsedNote.dimensionScores,
          linkSurvivalRate: parsedNote.linkSurvivalRate,
          model: parsedNote.model,
          // 旧审核记录没有 llmSource：如实回 null，不猜测当时用了谁的模型
          llmSource: parsedNote.llmSource ?? null,
          llmReviewed: parsedNote.llmReviewed === true,
          // 旧报告里没有这几个字段，缺省按「不确定 = 保守」解释：说没审理，而不是谎称审过
          reviewSkipped: parsedNote.reviewSkipped ?? (parsedNote.llmReviewed === true ? null : "error"),
          // scoreBasis 同理：没有标注时不能冒充「全维度已测」
          scoreBasis: parsedNote.scoreBasis ?? "static_plus_probe",
          quota: parsedNote.quota ?? null,
          verifiedAuthor: isVerifiedAuthor,
          checks: checks.map((c) => ({ ...c, skipped: false })),
          auditedAt: parsedNote.auditedAt || plugin.reviewedAt || Date.now(),
        },
      };
    }
  );
};
