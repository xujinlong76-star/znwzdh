/**
 * NavHub 中枢服务（Fastify）——装配与横切关注点。
 *
 * 业务路由已按域拆分至 ./routes/*.ts（P1-3 拆分，OpenAPI 由 onRoute hook 同源收集，register 顺序即原路由顺序；现 71 个路由插件）。
 * 本文件只保留：
 *   - Fastify 实例与横切插件装配（cors / rate-limit）
 *   - 指标采集 hook（数据与文本渲染在 ./metrics.ts）
 *   - 全局错误兜底 / OpenAPI 收集 / 响应缓存 / 鉴权（onRoute / onSend / onRequest）
 *   - 按原顺序 register 各域路由
 *
 * 设计原则：
 *  - 所有响应都带 capability 信息，让前端能如实提示「语义检索是否可用」，
 *    而不是在缺模型时静默返回更差的结果。
 *  - 写操作全部走 zod 校验 + 审计落库。
 *  - MCP 与 REST 共用同一套仓储与检索引擎（见 packages/mcp）。
 */
import Fastify from "fastify";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import { createHash } from "node:crypto";
import { evaluateInstanceRead, evaluateInstanceWrite, type AuthzRequirement } from "@navhub/core";
import type { AppContext } from "./context.ts";
import { assertIdentitySecurity } from "./security-readiness.ts";
import { INTERNAL_TOKEN_HEADER, isInternalTraffic } from "./internal-traffic.ts";
import { buildOpenApiDoc, renderDocsHtml, type RouteEntry } from "./openapi.ts";
import { assertProductionCors, normalizeOriginAllowlist, normalizeOriginEntry } from "./cors-origins.ts";
/** 启动期守卫转出：既有测试/调用方仍从 server.ts 导入（实现已迁 cors-origins.ts）。 */
export { assertProductionCors };
import { installOutboundObserver, recordHttpMetric } from "./metrics.ts";
import { parseTraceparent } from "./trace-context.ts";
import { invalidateSnapshotCache } from "./storage.ts";
import { buildErrorEnvelope, isRetryableStatus, normalizeErrorBody, sendError, type RateLimitQuota } from "./error-envelope.ts";
import {
  ANONYMOUS_IDENTITY,
  OPEN_MODE_SCOPES,
  bearerOf,
  hashToken,
  parseScopes,
  scopeSatisfies,
  secureEqual,
  KNOWN_ROUTE_SCOPES,
  type AuthIdentity,
  type RouteScope,
} from "./auth.ts";
import { healthRoutes } from "./routes/health.ts";
import {
  identityOf,
  hasCrossIdentityBody,
  isUserDomainWritePath,
  userDomainWriteAllowed,
  userDomainWritePolicyFor,
} from "./routes/shared.ts";
import { verifyIdentityHeaders } from "./identity-signature.ts";
import { searchRoutes } from "./routes/search.ts";
import { siteRoutes } from "./routes/sites.ts";
import { trashRoutes } from "./routes/trash.ts";
import { categoryRoutes } from "./routes/categories.ts";
import { tagRoutes } from "./routes/tags.ts";
import { facetRoutes } from "./routes/facets.ts";
import { relationRoutes } from "./routes/relations.ts";
import { taxonomyRoutes } from "./routes/taxonomy.ts";
import { collectionRoutes } from "./routes/collections.ts";
import { recipeRoutes } from "./routes/recipes.ts";
import { visualRoutes } from "./routes/visual.ts";
import { aliasRoutes } from "./routes/aliases.ts";
import { favoriteRoutes } from "./routes/favorites.ts";
import { publicPageRoutes } from "./routes/public-pages.ts";
import { customSiteRoutes } from "./routes/custom-sites.ts";
import { wantedSearchRoutes } from "./routes/wanted-searches.ts";
import { rankRoutes } from "./routes/rank.ts";
import { historyRoutes } from "./routes/history.ts";
import { profileRoutes } from "./routes/profile.ts";
import { meRoutes } from "./routes/me.ts";
import { meSceneRoutes } from "./routes/me-scenes.ts";
import { vaultRoutes } from "./routes/vault.ts";
import { crdtRoutes } from "./routes/crdt.ts";
import { identityRoutes } from "./routes/identity.ts";
import { auditRoutes } from "./routes/audit.ts";
import { statsRoutes } from "./routes/stats.ts";
import { submissionRoutes } from "./routes/submissions.ts";
import { siteReportRoutes } from "./routes/site-reports.ts";
import { pluginRoutes } from "./routes/plugins.ts";
import { pluginAuditRoutes } from "./routes/plugin-audit.ts";
import { pluginOverlapRoutes } from "./routes/plugin-overlap.ts";
import { jobRoutes } from "./routes/jobs.ts";
import { enrichRoutes } from "./routes/enrich.ts";
import { aiConfigRoutes } from "./routes/ai-config.ts";
import { telemetryRoutes } from "./routes/telemetry.ts";
import { clientErrorRoutes } from "./routes/errors.ts";
import { navsphereRoutes } from "./routes/navsphere.ts";
import { videoRoutes } from "./routes/videos.ts";
import { tokenRoutes } from "./routes/tokens.ts";
import { workspacesRoutes } from "./routes/workspaces.ts";
import { healthAuditRoutes } from "./routes/health-audit.ts";
import { linkHealthRoutes } from "./routes/link-health.ts";
import { importHealthRoutes } from "./routes/import-health.ts";
import { graphRoutes } from "./routes/graph.ts";
import { archiveRoutes } from "./routes/archive.ts";
import { backupRoutes } from "./routes/backup.ts";
import { copilotRoutes } from "./routes/copilot.ts";
import { aiFindRoutes } from "./routes/ai-find.ts";
import { aiChatRoutes } from "./routes/ai-chat.ts";
import { videoBiliSummaryRoutes } from "./routes/video-bili-summary.ts";
import { newsletterRoutes } from "./routes/newsletter.ts";
import { askRoutes } from "./routes/ask.ts";
import { compareRoutes } from "./routes/compare.ts";
import { sitePriceRoutes } from "./routes/site-prices.ts";
import { verifyRoutes } from "./routes/verify.ts";
import { compareSnapshotsRoutes } from "./routes/compare-snapshots.ts";
import { compareShareRoutes } from "./routes/compare-share.ts";
import { scenesRoutes } from "./routes/scenes.ts";
import { sceneReviewRoutes } from "./routes/scene-reviews.ts";
import { hotlistRoutes } from "./routes/hotlist.ts";
import { dramaCalendarRoutes } from "./routes/drama-calendar.ts";
import { dramaRankingsRoutes } from "./routes/drama-rankings.ts";
import { dramaUnifiedRoutes } from "./routes/drama-unified.ts";
import { accountRoutes } from "./routes/account.ts";
import { assetRoutes } from "./routes/assets.ts";
import { screenshotRoutes } from "./routes/screenshots.ts";
import { similarRoutes } from "./routes/similar.ts";
import { crawlSourcesRoutes } from "./routes/crawl-sources.ts";
import { crawlOperationsRoutes } from "./routes/crawl-operations.ts";
import { authBetterRoutes } from "./routes/auth-better.ts";
declare module "fastify" {
  interface FastifyInstance {
    /** 注册期 onRoute 收集的完整路由表（只读快照，与 /api/openapi.json 同源） */
    routeInventory: readonly RouteEntry[];
  }
}

/**
 * 鉴权失败审计的节流窗口：同一 IP + 同一失败动作，在这个间隔内只记一条。
 * 失败路径是未认证的，不节流会让"刷失败请求"变成撑爆 audit_logs 的新攻击面。
 */
const AUTH_FAIL_AUDIT_THROTTLE_MS = 10_000;
const AUTH_FAIL_AUDIT_AT = new Map<string, number>();
const AUTH_SUCCESS_AUDIT_THROTTLE_MS = 60_000;
const AUTH_SUCCESS_AUDIT_AT = new Map<string, number>();

/** 开放模式警告只在进程里打一次：测试里反复 buildServer 不应刷屏。 */
let OPEN_MODE_WARNED = false;


/**
 * R25（2026-12-05 安全审计）：路由 scope 缺省即 public 是 fail-open 默认。
 * 本文件选「启动时对未显式声明 scope 的非白名单路由抛错」而非「默认改 read」：
 * 54 条未声明路由逐条核过——用户域路由靠 handler 里的 identityTrusted /
 * userDomainWriteAllowed 把关（改 read 会把鉴权模式下的匿名访客整片 401，
 * 包括 /api/search、/api/favorites、/api/me 这些公开产品面），公开读路由
 * （/api/search、/api/rank/*、/api/health）与匿名设计路由（投稿、事件上报）
 * 本来就该匿名可达。默认改 read 等于先锁死公开面、再逐条加回 public，
 * 风险面与工作量都更大；启动闸门则在不改变任何运行时行为的前提下，
 * 让新增路由漏写 scope 时启动即失败（白名单只认方法+路径精确匹配，
 * 前缀匹配会放过新路由，故不用前缀）。
 *
 * 白名单条目 = 审计时逐条确认的未声明路由（2026-12-05 共 57 条，见
 * security-fix-2026-12-05-w2.md；2026-12-25 金库同步 3 条已显式声明
 * scope 后移除，现 54 条）：分组注释写清每条「为什么可以匿名」。
 * 新增路由必须显式声明 scope；旧路由补声明后必须从白名单移除（只减
 * 不增，assertAllowlistFresh 在启动期双向执行，残留即拒启动）。
 */
const SCOPE_DEFAULT_ALLOWLIST: ReadonlySet<string> = new Set([
  // 收藏：handler 内 identityTrusted + userDomainWriteAllowed 双闸
  "GET /api/favorites/version",
  "GET /api/favorites",
  "POST /api/favorites",
  "DELETE /api/favorites/:siteId",
  "PATCH /api/favorites/:siteId",
  "DELETE /api/favorites",
  "POST /api/favorites/folders",
  "DELETE /api/favorites/folders/:id",
  "PATCH /api/favorites/folders/:id",
  // 健康探针：编排器/负载均衡无票 curl，设计上就是公开面
  "GET /api/health",
  "GET /api/ready",
  // 搜索历史：handler 内 identityTrusted + userDomainWriteAllowed 双闸
  "GET /api/search-history",
  "DELETE /api/search-history/:id",
  "DELETE /api/search-history",
  "POST /api/search-history/batch-delete",
  // 身份同步：handler 内 identityAllowed + owner 绑定（无 owner 实例令牌需 write）
  "POST /api/users/sync",
  // 个人中心：每条 handler 先过 identityTrusted（401），写方法另有插件级
  // onRequest userDomainWriteAllowed（只读令牌 403）
  "GET /api/me",
  "GET /api/me/settings",
  "PATCH /api/me/settings",
  "PATCH /api/me/profile",
  "POST /api/me/diagnostics",
  "GET /api/me/plugins",
  "GET /api/me/export",
  "POST /api/me/import",
  "POST /api/me/prune",
  "GET /api/me/visits",
  "POST /api/me/sessions/check",
  "POST /api/me/tokens",
  "GET /api/me/tokens",
  "DELETE /api/me/tokens/:id",
  "GET /api/me/notifications/unread-count",
  "GET /api/me/notifications",
  "POST /api/me/notifications/:id/read",
  "POST /api/me/notifications/read-all",
  "GET /api/me/sessions",
  "DELETE /api/me/sessions/:id",
  "GET /api/me/llm-usage",
  "GET /api/me/activity",
  "POST /api/me/favorites/sync",
  "GET /api/me/export/bookmarks.html",
  "DELETE /api/me",
  "POST /api/me/merge",
  // 画像：handler 内 identityTrusted + userDomainWriteAllowed 双闸
  "GET /api/profile",
  "DELETE /api/profile",
  "DELETE /api/profile/signals/:kind",
  // 榜单：纯公开读（热度/新品/相似），不含任何身份字段
  "GET /api/rank/trending",
  "GET /api/rank/new",
  "GET /api/rank/similar/:siteId",
  // 场景投稿我的列表：handler 内 identityTrusted
  "GET /api/scenes/submissions/mine",
  // 检索：公开读；POST 仅用 identityTrusted 做个性化（画像），不做门禁
  "GET /api/search/hotwords",
  "GET /api/search",
  "POST /api/search",
  // 投稿：匿名可投是产品设计（另有 IP 限流与状态机）
  "POST /api/submissions",
  // 事件上报：匿名点击上报是产品设计（带身份时 handler 内核对 identityTrusted）
  "POST /api/events",
]);

/**
 * 启动期显式 scope 闸门（R25）：未显式声明 scope 且不在白名单的路由拒绝启动。
 * HEAD 是 Fastify 按 GET 自动生成的孪生路由（继承 GET 的 scope 声明），
 * 不单独要求声明，故跳过。
 */
export function assertExplicitScopes(routeEntries: readonly RouteEntry[]): void {
  for (const entry of routeEntries) {
    if (entry.method === "HEAD") continue;
    if (entry.scopeExplicit) continue;
    if (SCOPE_DEFAULT_ALLOWLIST.has(entry.method + " " + entry.url)) continue;
    throw new Error(
      `路由 ${entry.method} ${entry.url} 未显式声明 scope：` +
        `请在注册时写 config.scope（public/read/write/admin），` +
        `或确认其公开属性后登记进 server.ts 的 SCOPE_DEFAULT_ALLOWLIST。`,
    );
  }
}

/**
 * 启动期白名单新鲜度闸门（R25 双向）：白名单每条必须仍对应一条未显式声明
 * scope 的真实路由。旧路由补上显式声明或被删除后忘了删白名单条目，条目就
 * 成了过期残留——「只减不增」此前只有注释、没有执行，残留会永久掩盖口径
 * 漂移（下次有人删显式声明时，白名单会静默把路由放回隐式 public）。
 * 故残留即拒绝启动并逐条点名。
 *
 * 只允许在完整路由表处调用（buildServer 装配完成点）：合成局部清单必然
 * 缺条目，拿局部表判残留会把全部白名单误报。assertExplicitScopes 因此
 * 保持单向、与本函数分开，局部清单单测不受影响。
 * 多方法数组注册在 onRoute 里是逗号拼接（"GET,HEAD"），须展开逐方法对账；
 * HEAD 是 GET 的自动孪生，不单独算一条真实路由，故跳过。
 */
export function assertAllowlistFresh(
  routeEntries: readonly RouteEntry[],
  allowlist: ReadonlySet<string> = SCOPE_DEFAULT_ALLOWLIST,
): void {
  const undeclared = new Set<string>();
  const explicit = new Set<string>();
  for (const entry of routeEntries) {
    for (const rawMethod of entry.method.split(",")) {
      const method = rawMethod.trim().toUpperCase();
      if (!method || method === "HEAD") continue;
      const key = `${method} ${entry.url}`;
      if (entry.scopeExplicit) explicit.add(key);
      else undeclared.add(key);
    }
  }
  const stale = [...allowlist].filter((key) => !undeclared.has(key));
  if (stale.length === 0) return;
  const detail = stale
    .map((key) => `${key}（${explicit.has(key) ? "已显式声明 scope" : "路由不存在"}）`)
    .join("、");
  throw new Error(
    `SCOPE_DEFAULT_ALLOWLIST 有 ${stale.length} 条过期残留：${detail}。` +
      `白名单只减不增：请从 server.ts 的 SCOPE_DEFAULT_ALLOWLIST 删除这些条目。`,
  );
}

/**
 * 个人令牌越权的统一拒绝文案。
 * 开放模式与鉴权模式两条分支共用一份，避免文案/语义漂移。
 */
const PERSONAL_WRITE_DENIED_MESSAGE =
  "个人令牌只能写自己的用户域数据（收藏/历史/画像/金库/工作区）；实例级写操作需要实例令牌或管理员凭据";

/**
 * 构建 Fastify 服务：装配日志脱敏、限流、安全头与全部路由；生产 + 鉴权 + 无身份签名时拒绝启动。
 * @param ctx 应用上下文
 * @returns Fastify 实例
 */
export async function buildServer(ctx: AppContext) {
  // 生产 + 鉴权 + 无身份签名 = 任意持票人可冒充其他 userId；在装配路由前直接拒绝启动。
  assertIdentitySecurity(ctx.config);

  // CORS 白名单唯一解析口径（cors-origins.ts）：loadConfig 已归一化，这里对绕过
  // loadConfig 手工装配的 ctx 再过一遍，装配期三处消费共用同一列表。
  const corsOrigins = normalizeOriginAllowlist(ctx.config.corsOrigins);

  // R31：生产 CORS 只列站点源，禁止 *（见 assertProductionCors）。
  assertProductionCors(corsOrigins);

  // R04：开放模式启动警告（单一显式 opt-out 的合并见 security-fix 笔记待定项——
  // 需改 config.ts 与 security-readiness.ts，不在本轮文件范围内）。
  // 匿名默认 scope 已是 []（auth.ts），但开放模式本身仍等于「直连 :8787 者
  // 不受 scope 门槛约束」，必须让运维在启动第一屏看到这句话。
  if (!ctx.config.authRequired && process.env.NODE_ENV !== "test" && !OPEN_MODE_WARNED) {
    OPEN_MODE_WARNED = true;
    console.warn(
      "[navhub] 警告：开放模式（NAVHUB_AUTH_REQUIRED=0）——直连 :8787 的调用方不受 scope 门槛约束，" +
        "请勿把 8787 暴露到公网；公网部署请设 NAVHUB_AUTH_REQUIRED=1 并配置 ≥32 字符的 NAVHUB_IDENTITY_SECRET。" +
        (ctx.config.identitySecret ? "" : "当前未配身份签名密钥，用户域身份完全依赖调用方自称。"),
    );
  }

  // 测试里默认静音，避免日志淹没断言输出；生产用 NAVHUB_LOG_LEVEL 控制
  const logLevel = process.env.NAVHUB_LOG_LEVEL ?? (process.env.VITEST ? "silent" : "info");
  // 信任 X-Forwarded-For：取值由 ctx.config.trustProxy 统一解析（见 config.ts trustProxyMode）。
  // 默认关闭：直连公网时伪造 XFF 就能逐请求换限流桶。docker/docker-compose.yml 也默认 0
  //（它把 8787 直接 publish，前面不必然有反代）。
  // 前面有可信反代时优先给**网段列表**（如 "loopback, 172.16.0.0/12"）而不是 1：
  // `1` 采信的是客户端自报的最左值，`网段列表` 采信的是代理实际看到的那一跳。
  // 不开启时 req.ip 会退化成代理地址，按 IP 的限流（300/min、投稿 5/hour）会整站共享一桶——按部署拓扑二选一。
  const app = Fastify({
    logger: {
      level: logLevel,
      // 日志脱敏：请求头里的 Bearer / Cookie / 身份签名绝不能进日志聚合。
      // Fastify 默认不打印 body，这里把已知的敏感 header 一并兜住。
      redact: {
        paths: [
          "req.headers.authorization",
          "req.headers.cookie",
          "req.headers['x-navhub-identity-signature']",
          "req.headers['x-navhub-identity-signature-v2']",
          "req.headers['x-navhub-identity-signature-v3']",
          "req.headers['x-navhub-anon-signature']",
          "req.headers['x-navhub-anon-signature-v2']",
          "req.headers['x-navhub-anon-signature-v3']",
          // 限流豁免凭据：泄露它等于拿到「不吃按 IP 额度」的通道，绝不能进日志聚合。
          "req.headers['x-navhub-internal-token']",
          "res.headers['set-cookie']",
        ],
        censor: "[redacted]",
      },
    },
    bodyLimit: 4 * 1024 * 1024,
    trustProxy: ctx.config.trustProxy,
    /**
     * 版本前缀别名（升级方案 P2「统一错误包络与版本」）。
     *
     * `/api/v1/*` 在路由前重写为 `/api/*`：两套路径共享同一条路由、同一份
     * scope 策略与缓存头，不会出现「v1 少了一道鉴权」这类漂移。旧路径继续可用，
     * 新客户端可以直接写 v1；退役旧路径属于下一个大版本的事，不是这次改动的开关。
     */
    rewriteUrl: (req) => {
      const url = req.url ?? "";
      return url.startsWith("/api/v1/") ? "/api/" + url.slice("/api/v1/".length) : url;
    },
  });

  // 容错 JSON 解析：当客户端或代理携带 Content-Type: application/json 却发了空体时，
  // 默认 Fastify 会抛出 FST_ERR_CTP_EMPTY_JSON_BODY。这里优雅降级为 {}，增强系统健壮性。
  app.addContentTypeParser(
    "application/json",
    { parseAs: "string" },
    (_req, body, done) => {
      if (!body || typeof body !== "string" || body.trim() === "") {
        done(null, {});
        return;
      }
      try {
        done(null, JSON.parse(body));
      } catch (err) {
        const error = err as Error & { statusCode?: number };
        error.statusCode = 400;
        done(error, undefined);
      }
    }
  );

  // CORS：credentials:true 不能配 origin:*（浏览器会拒绝），* 时退为不带凭据
  const allowAll = corsOrigins.includes("*");
  await app.register(cors, {
    origin: allowAll ? true : corsOrigins,
    credentials: !allowAll,
  });
  // 全局按 IP 限流。`allowList` 第一眼看上去像「开后门」，实际是在补一个自己踩自己的洞：
  // web 层所有 SSR/RSC 取数在部署拓扑上共用一个出口 IP，抓取式扫 1126 个收录页
  // ≈ 750 次/分钟，是 300/min 额度的 2.5 倍 → 429 → 详情页 `hubGetProbe` 判 failed
  // → 渲染带 `noindex, follow` 的降级壳，而这份壳会被 ISR 缓存（实测见 docs/seo/ISR-ROUTES.md 5.9，
  // 豁免前后的收录面 A/B 见 5.10）。
  // 判据是共享凭据头 `x-navhub-internal-token`（未配置 NAVHUB_INTERNAL_TOKEN 时恒不豁免）；
  // 不用内网 IP 段做判据，因为 `NAVHUB_TRUST_PROXY=1` 时 XFF 可由客户端自报。
  // 注意：浏览器侧的 /api/hub/* 代理**不许**带这个头 —— 带上等于把全站访客标成内部流量。
  await app.register(rateLimit, {
    max: ctx.config.rateLimitMax,
    timeWindow: "1 minute",
    // 限流豁免：内部流量（Web 层服务端取数）不计入按 IP 额度
    allowList: (req) =>
      isInternalTraffic(
        req.headers[INTERNAL_TOKEN_HEADER] as string | string[] | undefined,
        ctx.config.internalToken
      ),
    // B9：超限不再抛插件默认的英文 Error（"Rate limit exceeded, retry in ..."）。
    // errorResponseBuilder 把限流器当时的真实状态（max/ttl 毫秒）挂在错误对象上，
    // setErrorHandler 再把它渲染进统一包络的 quota 字段；秒数口径与插件下发的
    // retry-after / x-ratelimit-reset 头一致（ceil(ttl/1000)，见 @fastify/rate-limit
    // 的 applyRateLimit）。message 用中文，客户端不用解析英文文案猜等待时间。
    errorResponseBuilder: (_req, context) => {
      const retryAfterSeconds = Math.max(1, Math.ceil(context.ttl / 1000));
      const err = new Error("请求过于频繁，请稍后再试");
      (err as Error & { statusCode: number }).statusCode = 429;
      (err as Error & { quota: RateLimitQuota }).quota = {
        limit: context.max,
        remaining: 0,
        resetAfterSeconds: retryAfterSeconds,
        retryAfterSeconds,
      };
      return err;
    },
  });

  /* ---------------------------- 安全响应头（升级 #7 纵深，不引入 helmet 依赖） ---------------------------- */

  /**
   * 最小安全头集合（等价 helmet 核心子集，手写零依赖）：
   *  - nosniff：防 MIME 嗅探把 JSON 当脚本执行
   *  - SAMEORIGIN：管理后台默认不允许被 iframe 嵌（防点击劫持）
   *  - PERMISSIONS-POLICY：关掉不需要的浏览器能力面
   *  - HSTS：仅当 publicUrl 为 https 时下发（http 下发反而锁死本地调试）
   */
  app.addHook("onSend", async (_req, reply, payload) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("x-frame-options", "SAMEORIGIN");
    reply.header("referrer-policy", "no-referrer");
    reply.header("permissions-policy", "camera=(), microphone=(), geolocation=()");
    // 应用处理耗时（不含网络）：`Server-Timing: app;dur=12.3`。
    // 浏览器 DevTools 的 Timing 面板会直接展示，RUM 也能采集，
    // 是「快照缓存是否真的生效」最直接的证据。
    const started = (_req as unknown as { __startHr?: bigint }).__startHr;
    if (started !== undefined) {
      const durMs = Number(process.hrtime.bigint() - started) / 1e6;
      reply.header("server-timing", "app;dur=" + durMs.toFixed(1));
    }
    if (ctx.config.publicUrl.startsWith("https://")) {
      reply.header("strict-transport-security", "max-age=31536000; includeSubDomains");
    }
    return payload;
  });

  /* ---------------------------- 请求 ID 透传（升级 #6 可观测性地基） ---------------------------- */

  /**
   * x-request-id 透传：客户端可自带（链路追踪/压测关联），缺失则服务端生成。
   * 响应头原样回传，便于日志 ↔ 指标 ↔ 错误上报三方对账。
   * Fastify 原生 req.id 即随机 id，此处只做「外部可关联」的别名，不替换内部调度。
   */
  app.addHook("onRequest", async (req, reply) => {
    const incoming = String(req.headers["x-request-id"] ?? "").trim();
    const rid = incoming.length > 0 ? incoming.slice(0, 128) : req.id;
    (req as unknown as { requestId: string }).requestId = rid;
    // W3C traceparent 透传（§6.3）：上游带了合法 traceparent 时，把 traceId
    // 挂进请求日志子字段，BFF ↔ API ↔ MCP 三跳按同一 traceId 对账。
    // 缺失/畸形不挂字段也不自造 traceId（见 trace-context.ts 行为约定）。
    const trace = parseTraceparent(req.headers["traceparent"]);
    if (trace) {
      (req as unknown as { traceId: string }).traceId = trace.traceId;
    }
    // 让每行日志都带同一个 requestId：否则日志里只有进程内随机 reqId，
    // 客户端/反代拿 x-request-id 对不上任何一条记录。
    req.log = req.log.child(trace ? { requestId: rid, traceId: trace.traceId } : { requestId: rid });
    reply.header("x-request-id", rid);
    // Server-Timing 的起点：在 onSend 里算出「应用处理耗时」，
    // 让浏览器 DevTools / Lighthouse / RUM 都能把慢请求归因到服务端。
    (req as unknown as { __startHr?: bigint }).__startHr = process.hrtime.bigint();
  });

  /* ---------------------------- 指标采集（Prometheus） ---------------------------- */

  /**
   * 采集状态与文本渲染都在 ./metrics.ts（不引入 prom-client，避免为一个端点加依赖）。
   * 这里只挂 hook——/api/metrics 自身不计入，避免自反馈噪音。
   *
   * 出站请求（富化、探活、订阅源、动态 REST 工具）不走 HTTP hook，它们在
   * packages/ai 的 guardedFetch 里发生，所以在这里装一次观察者；重复调用无害。
   */
  installOutboundObserver();
  app.addHook("onResponse", async (req, reply) => {
    const route = (req.routeOptions?.url as string | undefined) ?? "unmatched";
    if (route !== "/api/metrics") {
      recordHttpMetric(route, req.method, reply.statusCode, Number(reply.elapsedTime ?? 0));
    }

    /**
     * 快照缓存失效：任何「会改变导航数据」的成功写请求都让快照缓存作废。
     *
     * 为什么放在这一层而不是各路由里：写入口有 20+ 个（站点 CRUD、类目移动/合并、
     * 标签、专题、投稿审核、富化、回收站、NavSphere 兼容写入），逐个加失效
     * 必然会漏。这里用前缀白名单一次覆盖，且只在 2xx/3xx 时失效——
     * 失败的写不应该白白触发一次全量重建。
     *
     * 刻意排除：/api/events（点击上报，高频）、/api/search（POST 查询）、
     * 收藏/画像/金库/CRDT/任务（不影响导航快照）。
     */
    if (req.method !== "GET" && req.method !== "HEAD" && reply.statusCode < 400) {
      const SNAPSHOT_MUTATING_PREFIXES = [
        "/api/sites",
        "/api/categories",
        "/api/storage",
        "/api/enrich",
        "/api/submissions",
        "/api/trash",
        "/api/collections",
        "/api/relations",
        "/api/tags",
        "/api/facets",
        "/api/taxonomy",
        "/api/plugins",
        // 体检一键应用会改站点的 url/title/status（P2-1）：漏了它，快照最长
        // 30s 内还是旧值，前台「应用修复」后刷新看不到变化。
        "/api/admin/audit",
      ];
      const url = req.url ?? "";
      if (SNAPSHOT_MUTATING_PREFIXES.some((p) => url.startsWith(p))) {
        invalidateSnapshotCache();
      }
    }
  });

  // 全局错误兜底：统一错误信封，避免 Fastify 默认 HTML 泄漏栈。
  // 包络由 error-envelope.ts 统一构造（M13）：`error`/`code` 是同一份机器码，
  // `message` 是人话；`details` 仅在框架给出校验明细时出现。`error` 此前是
  // 人话——与 404 处理器的机器码不一致，M13 起统一为机器码，人话只放 message。
  app.setErrorHandler((err, req, reply) => {
    // 必须走 req.log（onRequest 里已挂上 requestId 子字段）：根 logger 那行
    // 既没有对外 x-request-id 也没有内部 reqId，报错恰恰在链路尽头断掉。
    req.log.error(err);
    // Keyset 游标无效是客户端错误（M12）：仓储层抛 InvalidKeysetCursorError
    // （按 name 判定，避免跨包 instanceof 不稳），这里映射成 400
    // INVALID_CURSOR，不让它冒泡成 500。
    const invalidCursor = (err as { name?: unknown }).name === "InvalidKeysetCursorError";
    // 站点去重守卫冲突是客户端错误（2026-12-02 去重 v4）：仓储层抛
    // SiteUrlConflictError（同样按 name 判定），映射成 409 SITE_URL_CONFLICT，
    // details 带已存在站点 id，调用方据此提示「已收录」。
    const urlConflict = (err as { name?: unknown }).name === "SiteUrlConflictError";
    const status = invalidCursor
      ? 400
      : urlConflict
        ? 409
        : typeof (err as { statusCode?: unknown }).statusCode === "number"
          ? (err as { statusCode: number }).statusCode
          : 500;
    const safeStatus = status >= 400 && status < 600 ? status : 500;
    const rawCode = (err as { code?: unknown }).code;
    const message = safeStatus === 500 ? "内部错误" : (err as Error).message;
    const details = urlConflict
      ? {
          existingSiteId: (err as { existingSiteId?: unknown }).existingSiteId,
          existingUrl: (err as { existingUrl?: unknown }).existingUrl,
        }
      : (err as { validation?: unknown }).validation;
    // B9：限流器抛出的错误自带当时的配额状态（见上方 errorResponseBuilder），
    // 透传进包络的 quota 字段；Retry-After 头插件已下发，这里只在缺失时按
    // quota 补一个，保证客户端总能拿到等待秒数。
    const quota = (err as { quota?: RateLimitQuota }).quota;
    if (safeStatus === 429 && quota?.retryAfterSeconds !== undefined && reply.getHeader("retry-after") === undefined) {
      reply.header("retry-after", String(Math.max(1, Math.ceil(quota.retryAfterSeconds))));
    }
    reply.code(safeStatus).send(buildErrorEnvelope({
      status: safeStatus,
      code: invalidCursor
        ? "INVALID_CURSOR"
        : urlConflict
          ? "SITE_URL_CONFLICT"
          : typeof rawCode === "string" && rawCode
            ? rawCode
            : undefined,
      message,
      details,
      // 与响应头、日志、404 处理器同一口径：对外别名（客户端自带优先），
      // 拿 body 里的 id 必须能查到日志。
      requestId: (req as unknown as { requestId?: string }).requestId ?? req.id,
      retryable: isRetryableStatus(safeStatus),
      quota,
    }));
  });


  // 错误包络归一化安全网（DS1204-B4）：路由层仍有 inline 错误返回
  // （裸 {error:人话}、{success:false,message} 等旧形状），逐个迁移
  // 生产者是长尾工程；这里在发送前给 JSON 错误体补齐统一包络缺失字段
  // （ok/code/message/requestId/retryable），已有字段不改值，保证客户端
  // 契约不依赖每个生产者是否已迁移。守卫见 error-envelope-coverage.test.ts。
  // 豁免：/api/auth/* 由 better-auth 原生 handler 自有形状（且 hijack
  // 原始响应本就不经 onSend）；非 JSON/流式/HEAD 空体自然跳过。
  app.addHook("onSend", async (req, reply, payload) => {
    if (reply.statusCode < 400 || typeof payload !== "string" || payload === "") return payload;
    if (req.url.startsWith("/api/auth/")) return payload;
    const ctype = String(reply.getHeader("content-type") ?? "");
    if (!ctype.includes("json")) return payload;
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      return payload;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return payload;
    const requestId = (req as unknown as { requestId?: string }).requestId ?? req.id;
    return JSON.stringify(normalizeErrorBody(reply.statusCode, parsed as Record<string, unknown>, requestId));
  });

  /* ---------------------------- OpenAPI 路由收集 ---------------------------- */

  /**
   * onRoute 在每条路由注册时触发——文档与真实路由**同源**，不会手写漂移。
   * 必须在任何 app.get/post… 之前注册，否则收不到已有路由。
   */
  const routeEntries: RouteEntry[] = [];
  app.addHook("onRoute", (route) => {
    const method = typeof route.method === "string" ? route.method : String(route.method);
    const declaredScope = (route.config as { scope?: RouteScope } | undefined)?.scope;
    const declared = declaredScope ?? "public";
    // 拼错的 scope 不会报错，只会让这条路由从此「人人 403」，
    // 并且把不存在的权限名印进 /api/openapi.json。启动即抛，别等线上第一次调用。
    if (!KNOWN_ROUTE_SCOPES.has(declared as string)) {
      throw new Error(
        `路由 ${method.toUpperCase()} ${route.url} 声明了未知 scope「${String(declared)}」：` +
          `只认 ${[...KNOWN_ROUTE_SCOPES].join("/")}。`,
      );
    }
    routeEntries.push({
      method: method.toUpperCase(),
      url: route.url,
      scope: declared,
      // 默认 public 是注册机制，不是声明：写路由漏写 scope 时，
      // route-policy 的登记闸门靠这个标记把它指出来。
      scopeExplicit: declaredScope !== undefined,
    });
  });

  // R28：完整路由表与文档页不再匿名公开——至少 read scope（鉴权模式下匿名 401，
  // 持任意有效 token 可读；开放模式不受影响）。侦察面：此前任何人可匿名拿到
  // 全量路由清单（含全部 admin 路由路径与 scope 标注）。
  app.get("/api/openapi.json", { config: { scope: "read", cache: { maxAge: 60 } } }, async () =>
    buildOpenApiDoc(routeEntries.filter((r) => r.url !== "/api/openapi.json" && r.url !== "/api/docs")),
  );
  app.get("/api/docs", { config: { scope: "read", cache: { maxAge: 60 } } }, async (_req, reply) => {
    const doc = buildOpenApiDoc(routeEntries.filter((r) => r.url !== "/api/openapi.json" && r.url !== "/api/docs"));
    reply.header("content-type", "text/html; charset=utf-8");
    return renderDocsHtml(doc);
  });

  /* ---------------------------- 响应缓存 ---------------------------- */

  /**
   * 路由级缓存策略（在 route config 里声明 `cache: { maxAge, etag }`）。
   * 不声明 = `no-store`（见下方 hook）——这是刻意的安全默认：
   * GET 缺缓存头时，浏览器与中间代理会走「启发式缓存」，
   * 可能把管理面/含身份的数据缓存下来，属于静默的正确性风险。
   */
  interface CachePolicy {
    /** 秒；0 = 每次再验证（`private, no-cache`，配合 ETag 用 304 省流量） */
    maxAge: number;
    /** 生成 ETag 并处理 If-None-Match → 304 */
    etag?: boolean;
    /**
     * 参与缓存键的请求头，写进响应的 `Vary`。
     *
     * 为什么必须有：`private, max-age` 只挡住共享代理，**浏览器自己的私有缓存照旧按 URL 复用**。
     * 而中枢的身份可以从 Header 传入（`identityOf`：`x-navhub-user-id` / `x-navhub-anon-id` /
     * `Authorization`），Header 不改变 URL —— 于是同一台机器上的两个人（家庭电脑、网吧、
     * 退出后又登录的同一浏览器）在 maxAge 窗口内会拿到彼此的**个性化响应**，服务端却完全看不见。
     * 声明了 `vary` 之后，缓存必须逐字段相等才允许复用（RFC 9110 §12.5.5）。
     *
     * 累加而非覆盖：CORS 钩子已写 `Vary: Origin`、压缩层已写 `Vary: Accept-Encoding`
     * （见 http-compression.ts:105-109 的同款约束），覆盖掉就等于把别人的隔离声明删了。
     */
    vary?: string[];
    /**
     * 共享缓存 TTL（CDN / 反向代理用的 `s-maxage`）。
     *
     * 只有「匿名请求拿到的就是全体用户同一份数据」的路由才配声明它。
     * 即便如此，onSend 仍会做身份降级：请求带 `x-navhub-user-id` /
     * `x-navhub-anon-id` / `authorization` / `cookie`，或响应自身要 `Set-Cookie`，
     * 一律退回 `private` —— 共享缓存按 URL 存，把个性化响应塞进 CDN
     * 就是「A 看到 B 的收藏」那类事故，而路由声明写错不该是唯一防线。
     */
    sharedMaxAge?: number;
    /** 共享缓存过期后允许 `stale-while-revalidate` 的秒数（背景刷新，用户不等） */
    staleWhileRevalidate?: number;
  }

  /** 与 `/api/search` 的 SEARCH_VARY 同口径：出现这些头就说明响应可能因人而异 */
  const PERSONALIZATION_HEADERS = [
    "x-navhub-user-id",
    "x-user-id",
    "x-navhub-anon-id",
    "x-anon-id",
    "authorization",
    "cookie",
  ];

  /**
   * GET 与 HEAD 走同一套策略：`exposeHeadRoutes` 会按 GET 路由自动生成 HEAD，
   * Fastify 只在写 socket 时去掉 body，onSend 里拿到的 payload 仍是完整表示
   * （实测 HEAD 的 payload 长度与 GET 一致、`content-length` 也保留）。
   * 因此 HEAD 可以照旧算 ETag——这正是 HEAD 该有的语义（探测「变了吗」）。
   * 此前条件只写 `!== "GET"`，HEAD 一律被改成 `no-store` 且不带 ETag：
   * 条件请求恒回 200 全量计算一遍再丢弃 body，缓存也无法用 HEAD 新鲜化已有条目。
   */
  app.addHook("onSend", async (req, reply, payload) => {
    const policy = (req.routeOptions?.config as { cache?: CachePolicy } | undefined)?.cache;
    const isGetLike = req.method === "GET" || req.method === "HEAD";
    if (!isGetLike || !policy || reply.statusCode !== 200) {
      // 安全默认仍是 no-store，但 handler 已显式声明的 Cache-Control 不再
      // 无条件覆盖（2026-12-12 深审）：图标/截图资产按分支写了不同 TTL
      // （真实图 7 天、字母兜底 1 小时），单值 route config 表达不了，
      // 此前全被改写成 no-store，浏览器每次都回源、强缓存形同虚设。
      // 显式声明是代码级决策（全仓手写 public 的只有资产两处，均无身份
      // 数据）；未声明的路由照旧 no-store，防启发式缓存的安全默认不变。
      if (!reply.getHeader("cache-control")) {
        reply.header("cache-control", "no-store");
      }
      return payload;
    }
    // private：避免共享代理（CDN/nginx）把不同用户/不同 token 的响应串在一起。
    // 但「不牺牲隔离性」只对共享缓存成立：浏览器私有缓存按 URL 复用，带身份头的那一路
    // 不改 URL ⇒ 必须靠下面的 vary 把身份字段纳入缓存键，否则同机两个用户互换个性化结果。
    const personalized = PERSONALIZATION_HEADERS.some((h) => {
      const v = req.headers[h];
      return typeof v === "string" && v.trim() !== "";
    });
    const wantsShared = policy.sharedMaxAge !== undefined && policy.sharedMaxAge > 0;
    // Set-Cookie 的响应天然按会话，不能进共享缓存（即便路由没意识到自己设了 cookie）
    const shared = wantsShared && !personalized && !reply.getHeader("set-cookie");
    const cacheParts = [
      shared ? "public" : "private",
      policy.maxAge > 0 ? "max-age=" + policy.maxAge : "no-cache",
    ];
    if (shared) {
      cacheParts.push("s-maxage=" + policy.sharedMaxAge);
      if (policy.staleWhileRevalidate && policy.staleWhileRevalidate > 0) {
        cacheParts.push("stale-while-revalidate=" + policy.staleWhileRevalidate);
      }
    }
    reply.header("cache-control", cacheParts.join(", "));

    if (policy.vary?.length) {
      const existing = String(reply.getHeader("vary") ?? "").trim();
      const parts = existing ? existing.split(",").map((v) => v.trim()) : [];
      const add = policy.vary.filter((h) => !parts.some((p) => p.toLowerCase() === h.toLowerCase()));
      if (add.length) reply.header("vary", [...parts, ...add].join(", "));
    }

    if (!policy.etag || typeof payload !== "string") return payload;
    // 弱校验 W/"…"：哈希按未压缩 payload 算，同一 ETag 要跨 gzip /
    // identity（及下游 br）变体共用——语义等价、字节不同正是弱校验
    // 的定义（RFC 9110 §8.8.1）；强 ETag 跨编码共用是声明与事实不
    // 一致，共享缓存可能据此把一种编码的体当另一种复用。弱比较下
    // 跨编码条件请求仍 304，存量客户端手里的旧强 ETag 也照样命中
    // （比较时两边都剥 W/）。
    const etag = 'W/"' + createHash("sha1").update(payload).digest("base64url") + '"';
    reply.header("etag", etag);
    const inm = String(req.headers["if-none-match"] ?? "");
    const opaque = etag.replace(/^W\//, "");
    const matched = inm
      .split(",")
      .some((v) => v.trim() === "*" || v.trim().replace(/^W\//, "") === opaque);
    if (matched) {
      reply.code(304);
      // 304 不允许带 body；Fastify 不会自动清这两个头，残留会与空 body 冲突
      reply.removeHeader("content-type");
      reply.removeHeader("content-length");
      return "";
    }
    return payload;
  });

  /* ---------------------------- 鉴权 ---------------------------- */

  /**
   * 路由分级：
   *   public  终端用户功能（搜索 / 事件 / 收藏 / 投稿 / 榜单 / 健康），匿名可用
   *   read    管理面只读（列表 / 统计 / 审计查询）
   *   write   管理面写入（站点与类目 CRUD / 任务入队 / 存储写入 / 富化）
   *   admin   高危（token 管理 / 删除站点）
   *
   * 开放模式（默认）下 hook 直接返回，行为与历史版本完全一致；
   * 开启 NAVHUB_AUTH_REQUIRED 后，read/write/admin 路由必须带 Bearer token，
   * 且 token 的 scope 不低于路由要求（admin ⊇ write ⊇ read）。
   */
  app.addHook("onRequest", async (req, reply) => {
    // R31：Fastify 层集中式 Origin 校验（写方法）。
    // 无 Origin 的请求（curl / 服务端直调 / 同源 BFF 代理）放行——它们不在
    // 浏览器跨站语义里；带 Origin 的浏览器请求必须落在 CORS 白名单里，
    // 否则 403（CORS 本身只拦「读响应」，拦不住写操作实际执行）。
    // "*" 只有显式配置时才放行，生产环境已在 buildServer 入口直接拒绝启动。
    // 回环源（localhost / 127.0.0.1 / ::1 任意端口）一并放行：远端站点
    // 无法伪造回环 Origin（浏览器按真实源填写），与 better-auth
    // trustedOrigins 的回环口径一致（auth-better.ts trustedAuthOrigins）；
    // 否则本机开发/E2E 直连 API 的写请求（Origin=http://localhost:3000
    // 等）会被误杀，而生产 Web 源仍须进 CORS 白名单。
    if (
      req.method === "POST" ||
      req.method === "PUT" ||
      req.method === "PATCH" ||
      req.method === "DELETE"
    ) {
      const origin = req.headers.origin;
      if (typeof origin === "string" && origin) {
        let loopback = false;
        try {
          const host = new URL(origin).hostname;
          loopback = host === "localhost" || host === "127.0.0.1" || host === "::1";
        } catch {
          loopback = false;
        }
        // 与 better-auth trustedOrigins 同口径（auth-better.ts trustedAuthOrigins）：
        // publicUrl 自身 origin 一并受信。只认 CORS 白名单时，部署方配了
        // NAVHUB_PUBLIC_URL 却漏配 NAVHUB_CORS_ORIGINS 会把公网浏览器登录
        // 全判 403（2026-12-11 58q8 公网登录事故），而 publicUrl 本就是
        // 「本站 Web 源」的权威声明，不该再要求第二处重复登记。
        const publicOrigin = normalizeOriginEntry(ctx.config.publicUrl);
        const allowed =
          loopback ||
          corsOrigins.includes("*") ||
          corsOrigins.includes(origin) ||
          (publicOrigin !== null && publicOrigin !== "*" && origin === publicOrigin);
        if (!allowed) {
          return reply.code(403).send({ error: "Origin 不在允许列表中" });
        }
      }
    }

    const required = ((req.routeOptions?.config as { scope?: RouteScope } | undefined)?.scope ?? "public") as RouteScope;
    // R04：匿名默认 scopes 已是 []（auth.ts）；鉴权模式与开放模式不再有两套默认值。
    const auth: AuthIdentity = { ...ANONYMOUS_IDENTITY };
    req.auth = auth;

    if (!ctx.config.authRequired) {
      // 开放模式（T20）：路由层不再做 scope 门槛，但处理器内仍会自查
      // （jobs/backup/dashboard/abort 用 scopeSatisfies 判 write/admin）。
      // 这里显式赋予开放模式的有效 scope——ANONYMOUS_IDENTITY 本身保持 []（默认安全）。
      auth.scopes = [...OPEN_MODE_SCOPES];
      // 个人令牌仍要挂 owner——
      // 用户域路由凭 auth.ownerIdentity 定身份。这里只做一次哈希查表，
      // 无 Bearer / 静态凭据行为与从前逐字节一致。
      // 开放模式语义 = 无鉴权门槛（个人/NAS 部署）：路由级 scope 已放行，
      // handler 级二次判权（如 jobs 入队的 jobEnqueueScope）读的也是
      // auth.scopes，须与「匿名等同管理员」一致，否则 R04 把匿名 scopes
      // 改 [] 后开放模式入队恒 403（2026-12-05 gate1 集成实证）。
      // 带个人令牌时下方按令牌 scopes 覆盖并走实例写面守卫，不受影响。
      auth.scopes = ["read", "write", "admin"];
      const openToken = bearerOf(req);
      if (openToken) {
        const openRecord = await ctx.repo.findApiTokenByHash(hashToken(openToken));
        if (openRecord) {
          auth.actor = openRecord.name;
          auth.kind = "token";
          auth.tokenId = openRecord.id;
          auth.scopes = parseScopes(Array.isArray(openRecord.scopes) ? openRecord.scopes.join(",") : String(openRecord.scopes ?? ""));
          auth.ownerIdentity = openRecord.ownerIdentity ?? null;
          // 与鉴权模式同一条边界：个人令牌的 write 不得触达实例写面。
          // 开放模式没有 scope 门槛，如果不在这里拦，个人令牌反而比鉴权模式更宽松。
          const openDecision = evaluateInstanceWrite({
            ownerScoped: Boolean(auth.ownerIdentity),
            required: required as AuthzRequirement,
            path: req.url,
            method: req.method,
          });
          if (!openDecision.allowed) {
            void ctx.repo
              .audit({
                ip: req.ip,
                actor: auth.actor,
                actorKind: "user",
                action: "auth.personal_token_instance_write",
                target: openRecord.id,
                diff: { path: req.url, required },
              })
              .catch(() => {
                // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
              });
            reply.send(sendError(reply, 403, undefined, PERSONAL_WRITE_DENIED_MESSAGE));
            return;
          }
          // 开放模式同等适用实例读面守卫（C2-F2 残余：此前开放模式个人
          // 令牌分支只拦写、不拦读，read 档可读全部运维面）。
          const openReadDecision = evaluateInstanceRead({
            ownerScoped: Boolean(auth.ownerIdentity),
            required: required as AuthzRequirement,
            path: req.url,
            method: req.method,
          });
          if (!openReadDecision.allowed) {
            void ctx.repo
              .audit({
                ip: req.ip,
                actor: auth.actor,
                actorKind: "user",
                action: "auth.personal_token_instance_read",
                target: openRecord.id,
                diff: { path: req.url, required },
              })
              .catch(() => {
                // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
              });
            reply.send(sendError(reply, 403, undefined, "个人令牌只能读取公开目录数据，管理台与运维数据需要管理员凭据"));
            return;
          }
          void ctx.repo.touchApiToken(openRecord.id).catch(() => {
            // 尽力而为的附带操作：失败不影响主流程。
          });
        }
      }
      return;
    }

    /**
     * 鉴权失败落审计。
     *
     * 此前 401/403 只回一个错误体就结束，审计日志里一片空白。后果是：
     * 有人拿泄露的凭据在扫接口、或在枚举 token，运维完全看不见，
     * 事后也无法还原"哪条凭据被滥用过"。
     *
     * 两条硬约束：
     *  1. **绝不记录凭据本身**——明文与哈希都不写进 diff，只写原因与路径。
     *  2. **按 IP+动作节流**：失败路径是未认证的，不节流的话攻击者可以
     *     用一堆失败请求把 audit_logs 撑爆，反而形成新的 DoS 面。
     */
    const auditAuthFailure = (action: string, detail: string, target: string | null = null): void => {
      const now = Date.now();
      const key = action + "|" + (req.ip ?? "-");
      const last = AUTH_FAIL_AUDIT_AT.get(key) ?? 0;
      if (now - last < AUTH_FAIL_AUDIT_THROTTLE_MS) return;

      // 防范大规模 IP 轮换扫描导致的 Map 内存无限膨胀：超限时淘汰过期记录
      if (AUTH_FAIL_AUDIT_AT.size > 5_000) {
        const cutoff = now - AUTH_FAIL_AUDIT_THROTTLE_MS;
        for (const [k, v] of AUTH_FAIL_AUDIT_AT) {
          if (v < cutoff) AUTH_FAIL_AUDIT_AT.delete(k);
        }
      }

      AUTH_FAIL_AUDIT_AT.set(key, now);
      void ctx.repo.audit({
        ip: req.ip,
        actor: "anonymous",
        actorKind: "anonymous",
        action,
        target: target ?? undefined,
        diff: { detail, path: req.url.split("?", 1)[0], required },
      }).catch(() => {
        // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
      });
    };

    /**
     * 静态 token 成功鉴权落审计（SEC-08，节流采样）。
     *
     * 此前只有失败落审计：泄露的 bootstrap/admin token 被成功使用时，运维
     * 完全看不见，事后也无法还原「哪条静态凭据被用过」。成功路径量大（BFF
     * 内调、定时任务都走它），不节流会把 audit_logs 写爆——与失败侧同款
     * IP+动作节流（60s 一条），只留「用过」的轨迹，不记每次请求。
     * 绝不记录凭据本身（明文与哈希都不写），只写种类与路径。
     */
    const auditAuthSuccess = (action: string, detail: string): void => {
      const now = Date.now();
      const key = action + "|" + detail + "|" + (req.ip ?? "-");
      const last = AUTH_SUCCESS_AUDIT_AT.get(key) ?? 0;
      if (now - last < AUTH_SUCCESS_AUDIT_THROTTLE_MS) return;
      if (AUTH_SUCCESS_AUDIT_AT.size > 5_000) {
        // 越界直接清空（丢 throttle 记忆、下次重记）：逐条裁剪的内层 if 在测试里
        // 不可达（需 5001 个不同 action|IP key），会把 server.ts 分支覆盖率
        // 顶出 floor（SEC-08）；清空后仍守住 5000 上界。
        AUTH_SUCCESS_AUDIT_AT.clear();
      }
      AUTH_SUCCESS_AUDIT_AT.set(key, now);
      void ctx.repo.audit({
        ip: req.ip,
        actor: auth.actor,
        actorKind: "static",
        action,
        diff: { detail, path: req.url.split("?", 1)[0], required },
      }).catch(() => {
        // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
      });
    };

    const token = bearerOf(req);
    if (!token) {
      // public 路由匿名放行（开放模式行为不变；鉴权模式下持票挂载见下）
      if (required === "public") return;
      // Web 层服务端取数（fullscan-1211 A-01）：/sites、sitemap、站点详情
      // 相关推荐都由 Web 服务端 hubGet 直连中枢读 scope=read 的 /api/sites，
      // 该路径不带 Bearer、只带内部流量头。此前内部头仅豁免限流，鉴权模式下
      // 这批公开面取数恒 401 → hubGet 返回 null → /sites 整页 0 条。
      // 有效内部 token 的 GET/HEAD 视同 read scope：只读、不放大到 write/admin；
      // 浏览器侧 /api/hub 代理不得带该头（hub-internal-token.test.ts 钉住），
      // 外部匿名请求仍走下面的 401。
      if (
        required === "read" &&
        (req.method === "GET" || req.method === "HEAD") &&
        isInternalTraffic(
          req.headers[INTERNAL_TOKEN_HEADER] as string | string[] | undefined,
          ctx.config.internalToken,
        )
      ) {
        auth.actor = "internal-web";
        auth.kind = "static";
        auth.scopes = ["read"];
        return;
      }
      void auditAuthFailure("auth.missing_token", "缺少 Bearer token，要求 " + required);
      return reply.send(sendError(reply, 401, undefined, "缺少 Bearer token（该路由要求 " + required + " 权限）"));
    }

    // 引导 token / 管理端凭据：内存比对，视同 admin。
    // NAVHUB_SESSION_SECRET **不得**作为管理面 Bearer：它是签发给每个登录用户的
    // 会话签名密钥，泄露面与轮换策略都和运维凭据完全不同（拿它当 admin 等于
    // 把「会话签名」等同于「最高权限」）。管理面只认显式配置的 ADMIN / BOOTSTRAP token。
    if (
      (ctx.config.bootstrapToken && secureEqual(token, ctx.config.bootstrapToken)) ||
      (ctx.config.adminToken && secureEqual(token, ctx.config.adminToken))
    ) {
      auth.actor =
        ctx.config.bootstrapToken && secureEqual(token, ctx.config.bootstrapToken)
          ? "bootstrap"
          : "admin_token";
      auth.kind = "static";
      auth.scopes = ["read", "write", "admin"];
      // SEC-08：静态 token 成功鉴权落审计（节流采样，见上）。
      auditAuthSuccess("auth.static_token", auth.actor);
      return;
    }

    const record = await ctx.repo.findApiTokenByHash(hashToken(token));
    if (!record) {
      // 鉴权模式下 public 路由带了无效 token：视为匿名（与不带 token 一致，
      // 身份路由仍会被 identityAllowed 拦下）；管理面保持 401 + 审计。
      if (required === "public") return;
      void auditAuthFailure("auth.invalid_token", "token 无效 / 已过期 / 已吊销");
      return reply.send(sendError(reply, 401, undefined, "token 无效或已过期"));
    }
    const tokenScopes = parseScopes(Array.isArray(record.scopes) ? record.scopes.join(",") : String(record.scopes ?? ""));
    // public 路由不做 scope 门槛：任意有效 token 挂载身份（供 identityAllowed 区分匿名与持票用户）
    if (required !== "public" && !scopeSatisfies(tokenScopes, required)) {
      void auditAuthFailure("auth.scope_denied", "需要 " + required + "，当前 " + tokenScopes.join(","), record.id);
      return reply.send(sendError(reply, 403, undefined, "token 的 scope 不足以执行该操作（需要 " + required + "，当前 " + tokenScopes.join(",") + "）"));
    }

    // 鉴权通过：写入真实身份，审计从这一刻起记录「谁」而不是笼统的 "api"
    auth.actor = record.name;
    auth.kind = "token";
    auth.tokenId = record.id;
    auth.scopes = tokenScopes;
    // 用户级令牌（T20）：owner 非空 = 个人令牌，用户域路由把它当作该用户的身份
    auth.ownerIdentity = record.ownerIdentity ?? null;

    /**
     * 个人令牌的 write 只覆盖用户域。
     *
     * `scopeSatisfies` 是一维等级：个人令牌拿到 write 后，同样会通过
     * `POST /api/sites`、`PATCH /api/categories/:id`、`POST /api/jobs` 这些
     * **实例级**写面的门槛——这与签发时承诺的「写自己的用户域数据」不符。
     * 用户域路由的 scope 是 public（真正的闸门是 handler 里的
     * `userDomainWriteAllowed`），因此这里只需拦住「声明为 write 的实例路由」。
     */
    const instanceWrite = evaluateInstanceWrite({
      ownerScoped: Boolean(auth.ownerIdentity),
      required: required as AuthzRequirement,
      path: req.url,
      method: req.method,
    });
    if (!instanceWrite.allowed) {
      void auditAuthFailure(
        "auth.personal_token_instance_write",
        "个人令牌不得触达实例级写面：" + req.url,
        record.id,
      );
      return reply.send(sendError(reply, 403, undefined, PERSONAL_WRITE_DENIED_MESSAGE));
    }

    // 个人令牌的 read 同理只覆盖公开目录读面（fullscan-1211 F2）：管理台
    // 仪表盘/审计摘要/任务/指标/待审队列是实例运维数据，scope=read 的
    // 声明不能让任意注册用户自建的只读令牌读走。
    const instanceRead = evaluateInstanceRead({
      ownerScoped: Boolean(auth.ownerIdentity),
      required: required as AuthzRequirement,
      path: req.url,
      method: req.method,
    });
    if (!instanceRead.allowed) {
      void auditAuthFailure(
        "auth.personal_token_instance_read",
        "个人令牌不得触达实例级运维读面：" + req.url,
        record.id,
      );
      return reply.send(sendError(reply, 403, undefined, "个人令牌只能读取公开目录数据，管理台与运维数据需要管理员凭据"));
    }

    void ctx.repo.touchApiToken(record.id).catch(() => {
      // 尽力而为的附带操作：失败不影响主流程。
    });
  });

  /**
   * 用户域写面统一门禁（P0-3）：scope=public 的用户域写路由（crdt/
   * workspaces/ai-config/compare-snapshots/插件 p3·p4）此前只靠
   * handler 里的 identityTrusted 把关，而只读个人令牌同样可信——持
   * read 令牌即可写入。按 shared.ts 的 USER_DOMAIN_WRITE_POLICY 策略表
   * 在 onRequest 统一拦截：个人令牌缺 write/admin（favorites 域另算）
   * 一律 403。会话/BFF/签名身份无 ownerIdentity，恒放行（与 handler
   * 内 userDomainWriteAllowed 同口径）。
   *
   * 放在 onRequest 而非 preHandler：坏 JSON 在 body 解析阶段就会 400，
   * preHandler 来不及拒绝，会把授权失败伪装成参数错误（与 me 插件
   * 级门禁同一理由）。必须 return Reply 停链，裸 send 不停处理器。
   */
  app.addHook("onRequest", async (req, reply) => {
    const domain = userDomainWritePolicyFor(req.method, req.routeOptions?.url);
    if (!domain) return;
    if (userDomainWriteAllowed(req as never, domain)) return;
    const auth = (req as { auth?: { scopes?: string[]; tokenId?: string; actor?: string } }).auth;
    const scopes = auth?.scopes ?? [];
    const favoritesOnly =
      scopes.includes("favorites") && !scopes.includes("write") && !scopes.includes("admin");
    void ctx.repo
      .audit({
        ip: req.ip,
        actor: auth?.actor ?? "anonymous",
        actorKind: "user",
        action: "auth.readonly_token_write_denied",
        target: auth?.tokenId,
        diff: { path: req.url, method: req.method, domain },
      })
      .catch(() => {
        // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
      });
    return reply
      .code(403)
      .send({ error: favoritesOnly ? "当前令牌仅可写收藏，无法执行该操作" : "当前令牌为只读，无法执行写操作" });
  });

  /**
   * 身份签名校验（可选，配置 NAVHUB_IDENTITY_SECRET 后生效）。
   *
   * 为什么挂在 preValidation 而不是 onRequest：身份可以从 **请求体** 传入
   * （见 `identityOf` 的 Query → Body 回退），而 onRequest 阶段 body 尚未解析。
   * 放在 onRequest 时，「只在 body 里带 userId/anonId」的请求取到的 identity
   * 恒为 null → 签名校验被整段跳过 → 路由随后却能从 body 读出任意身份，
   * 正好击穿本机制存在的唯一意义（防冒充）。preValidation 是 body 解析完成、
   * 业务处理开始之前的第一站，两个入口（Header/Query 与 Body）都能覆盖。
   *
   * 与 authRequired 无关：即便处在开放模式，只要配了密钥，带身份的请求就必须
   * 带对签名——否则没有任何凭据的请求可以自称任意身份读写他人数据。
   *
   * 签名本身分两代（见 identity-signature.ts）：v2 把时间戳与 nonce 纳入 MAC，
   * 因此**同一份签名只能成功一次**；v1（恒定签名）仅在兼容窗口内、且请求完全
   * 不带 v2 头时被接受，`NAVHUB_IDENTITY_SIGNATURE_STRICT=1` 后彻底关闭。
   */
  app.addHook("preValidation", async (req, reply) => {
    if (!ctx.config.identitySecret) return;
    // 用户级令牌（T20）：身份来自 token owner（真实凭据），不走自称头签名链路；
    // 路由层的 requestIdentityOf 也只认 owner——自称头在这里没有可被信任的路径
    if ((req as { auth?: { ownerIdentity?: string | null } }).auth?.ownerIdentity) return;
    const identity = identityOf(req as never);
    if (!identity) return;
    const hasUserHeader = Boolean(req.headers["x-navhub-user-id"] ?? req.headers["x-user-id"]);
    const hasAnonV3 = Boolean(req.headers["x-navhub-anon-signature-v3"]);
    const verdict = verifyIdentityHeaders({
      secret: ctx.config.identitySecret,
      identity,
      headers: req.headers as Record<string, unknown>,
      prefix: !hasUserHeader && hasAnonV3 ? "x-navhub-anon" : "x-navhub-identity",
      strict: ctx.config.identitySignatureStrict,
    });
    req.identitySignature = verdict;
    if (!verdict.ok) {
      return reply.send(sendError(reply, 401, undefined, "身份签名缺失或无效"));
    }
  });

  /**
   * R05：无密钥部署里的用户域跨身份 body 检查。
   *
   * 有密钥时上面的签名 hook 已覆盖 header/query/body 同一条身份链路；
   * 无密钥时签名不存在，BFF 按会话/cookie 在头里写真实身份、原样转发 body，
   * 攻击者改 body 里的 userId/anonId 就能把写操作记到他人名下。
   * 只拦「两侧同时出现且不一致」：身份只在 body 里是匿名合法形态；
   * /api/me/merge 按设计就是 body anonId（被合并来源）≠ header 登录身份，
   * 已在 isUserDomainWritePath 里排除。
   */
  app.addHook("preValidation", async (req, reply) => {
    if (ctx.config.identitySecret) return;
    if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return;
    if (!isUserDomainWritePath(req.url ?? "")) return;
    if (hasCrossIdentityBody(req as never)) {
      return reply.code(401).send({ error: "请求体身份与请求头/查询身份不一致" });
    }
  });

  /* ---------------------------- 业务路由（按域 register） ---------------------------- */

  await app.register(healthRoutes, { ctx });
  await app.register(searchRoutes, { ctx });
  await app.register(siteRoutes, { ctx });
  await app.register(trashRoutes, { ctx });
  await app.register(categoryRoutes, { ctx });
  await app.register(tagRoutes, { ctx });
  await app.register(facetRoutes, { ctx });
  await app.register(relationRoutes, { ctx });
  await app.register(taxonomyRoutes, { ctx });
  await app.register(collectionRoutes, { ctx });
  await app.register(recipeRoutes, { ctx });
  await app.register(visualRoutes, { ctx });
  await app.register(aliasRoutes, { ctx });
  await app.register(favoriteRoutes, { ctx });
  await app.register(publicPageRoutes, { ctx });
  await app.register(customSiteRoutes, { ctx });
  await app.register(wantedSearchRoutes, { ctx });
  await app.register(rankRoutes, { ctx });
  await app.register(historyRoutes, { ctx });
  await app.register(profileRoutes, { ctx });
  await app.register(meRoutes, { ctx });
  await app.register(meSceneRoutes, { ctx });
  await app.register(vaultRoutes, { ctx });
  await app.register(crdtRoutes, { ctx });
  await app.register(identityRoutes, { ctx });
  await app.register(auditRoutes, { ctx });
  await app.register(statsRoutes, { ctx });
  await app.register(submissionRoutes, { ctx });
  await app.register(siteReportRoutes, { ctx });
  await app.register(pluginRoutes, { ctx });
  await app.register(pluginAuditRoutes, { ctx });
  await app.register(pluginOverlapRoutes, { ctx });
  await app.register(jobRoutes, { ctx });
  await app.register(enrichRoutes, { ctx });
  await app.register(aiConfigRoutes, { ctx });
  await app.register(telemetryRoutes, { ctx });
  await app.register(clientErrorRoutes, { ctx });
  await app.register(navsphereRoutes, { ctx });
  // 视频库只读查询：关系表优先、KV 回落。写路径仍由 BFF 的 mutateVideoLibrary 收口
  await app.register(videoRoutes, { ctx });
  await app.register(tokenRoutes, { ctx });
  await app.register(workspacesRoutes, { ctx });
  await app.register(healthAuditRoutes, { ctx });
  await app.register(linkHealthRoutes, { ctx });
  await app.register(importHealthRoutes, { ctx });
  await app.register(graphRoutes, { ctx });
  await app.register(archiveRoutes, { ctx });
  await app.register(backupRoutes, { ctx });
  await app.register(copilotRoutes, { ctx });
  await app.register(aiFindRoutes, { ctx });
  await app.register(aiChatRoutes, { ctx });
  await app.register(videoBiliSummaryRoutes, { ctx });
  await app.register(askRoutes, { ctx });
  await app.register(compareRoutes, { ctx });
  await app.register(sitePriceRoutes, { ctx });
  await app.register(verifyRoutes, { ctx });
  await app.register(compareSnapshotsRoutes, { ctx });
  await app.register(compareShareRoutes, { ctx });
  await app.register(scenesRoutes, { ctx });
  await app.register(sceneReviewRoutes, { ctx });
  await app.register(hotlistRoutes, { ctx });
  await app.register(dramaCalendarRoutes, { ctx });
  await app.register(dramaRankingsRoutes, { ctx });
  await app.register(dramaUnifiedRoutes, { ctx });
  await app.register(accountRoutes, { ctx });
  await app.register(assetRoutes, { ctx });
  await app.register(screenshotRoutes, { ctx });
  await app.register(similarRoutes, { ctx });
  await app.register(crawlSourcesRoutes, { ctx });
  await app.register(crawlOperationsRoutes, { ctx });
  // ADR-0012 P2：better-auth 宿主（/api/auth/* 原生 handler + /api/auth-nh/session 会话读取）
  await app.register(authBetterRoutes, { ctx });
  await app.register(newsletterRoutes, { ctx });

  // 统一 JSON 404：默认响应也是 JSON，但这里显式补上 error 码与 requestId，
  // 便于客户端/排障区分「路由不存在」与「业务 404」（例如 site not found）。
  app.setNotFoundHandler((req, reply) => {
    reply.code(404).send(buildErrorEnvelope({
      status: 404,
      message: `路由不存在: ${req.method} ${req.url}`,
      requestId: (req as unknown as { requestId?: string }).requestId ?? req.id,
    }));
  });

  // R25：路由表装配完成后再验显式 scope 闸门（onRoute 阶段只验拼写）。
  // 注意：测试里 buildServer 返回后注册的探针路由不受此闸约束（只覆盖发版路由表）。
  // 双向：未声明且不在白名单拒启动（assertExplicitScopes），白名单条目已
  // 显式/已删的残留同样拒启动（assertAllowlistFresh，仅完整表可判）。
  assertExplicitScopes(routeEntries);
  assertAllowlistFresh(routeEntries);

  // 路由表只读快照：授权测试据此派生「用户域私有读面」清单，
  // 新增私有读路由自动进入 401/200 矩阵，不再依赖人手同步 URL 列表。
  app.decorate("routeInventory", Object.freeze(routeEntries.map((entry) => Object.freeze({ ...entry }))));

  return app;
}
