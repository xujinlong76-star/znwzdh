/**
 * 路由共享辅助设施 (Route Shared Toolkit)
 *
 * 聚合跨路由域通用的响应构造、Query 参数归一化、身份提取与流式通信辅助，
 * 消除各路由样板代码，保障全站状态码与响应体格式的高度一致性。
 */
import type { FastifyReply } from "fastify";
import { clampFacetFilter, type FacetFilterOptions, type FacetFilterResult } from "@navhub/core";
import { sendError, type ErrorEnvelope } from "../error-envelope.ts";
import type { AppContext } from "../context.ts";
import { isPubliclyVisibleSite } from "../storage.ts";

/* ------------------------------------------------------------------ *
 * 宽松 JSON 解析 (Safe JSON Parse)
 * ------------------------------------------------------------------ */

/**
 * 宽松 JSON 解析：解析失败返回 fallback，并按需留痕。
 *
 * 为什么要有它：路由层曾有 8 处形态完全一样的
 * `try { parsed = JSON.parse(m[0]) } catch {}` —— 都是「LLM 输出里抠出 {...} 再试一次
 * 解析」的兜底。这些 `catch {}` 是空的：解析失败既没有结果、也没有一行日志，
 * 事后谁也说不清"当时到底解析成功了没有"（评审 P2「空 catch / 重复 JSON 解析」）。
 * 统一到这里后：失败一律走同一个出口，可按 label 留痕，调用方只处理"有值/没值"。
 *
 * 注意：**不**把异常抛给调用方——这些场景的语义就是"解析不出来就按缺省继续"。
 */
export function safeJsonParse<T>(raw: string | null | undefined, fallback: T, label?: string): T {
  if (raw == null || raw.trim() === "") return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    if (label) console.warn(`[navhub] JSON 解析失败（${label}）：按缺省值处理`);
    return fallback;
  }
}

/* ------------------------------------------------------------------ *
 * HTTP 统一响应助手 (Unified HTTP Responders)
 * ------------------------------------------------------------------ */

/**
 * 错误体契约（批 F B1 起：与 error-envelope.ts 的统一包络同一形状）。
 *
 * 2026-11-26 的过渡口径（`error`=人话 + `code` + `requestId`）已结束：
 * U-474 复扫发现半数 4xx 缺 code、成功体 ok/success 两套口径，根因就是
 * 两家族并存。本轮 5 个助手全部改走 `sendError`，返回体即统一包络
 * `{ ok: false, error: <CODE>, code: <CODE>, message: <人话>, requestId, details? }`。
 *
 * 前端展示口径：`hubServerMessage`（apps/web-overlay/src/lib/navhub-api.ts）
 * 早已优先读 `message` 再回退 `error`，展示不受 `error` 变机器码影响；
 * 校验明细统一放 `details`（原 `detail` 单数字段随之改名，见 badRequest）。
 * 领域附加字段（如安装冲突清单 `conflicts`、工作空间 `limit`）仍按原样摊在
 * 包络顶层（超集），不塞进 details，现有读者不用改。
 */
export function notFound(reply: FastifyReply, message = "资源不存在"): ErrorEnvelope {
  return sendError(reply, 404, "NOT_FOUND", message);
}

/**
 * 400 参数无效 / 请求错误
 */
export function badRequest(
  reply: FastifyReply,
  message = "参数无效",
  detail?: unknown
): ErrorEnvelope {
  return sendError(reply, 400, "BAD_REQUEST", message, detail);
}

/**
 * 409 状态冲突（如重复命名或已存在）
 */
export function conflict<T extends Record<string, unknown>>(
  reply: FastifyReply,
  message = "资源冲突",
  extra?: T
): ErrorEnvelope & Partial<T> {
  return { ...sendError(reply, 409, "CONFLICT", message), ...(extra ?? {}) } as ErrorEnvelope & Partial<T>;
}

/**
 * 403 权限不足
 */
export function forbidden(reply: FastifyReply, message = "权限不足"): ErrorEnvelope {
  return sendError(reply, 403, "FORBIDDEN", message);
}

/**
 * 401 未授权
 */
export function unauthorized(reply: FastifyReply, message = "未授权"): ErrorEnvelope {
  return sendError(reply, 401, "UNAUTHORIZED", message);
}

/**
 * 201 资源创建成功
 */
export function created<T>(reply: FastifyReply, data: T): T {
  reply.code(201);
  return data;
}

/* ------------------------------------------------------------------ *
 * 请求参数归一化提取 (Query Parameter Normalizers)
 * ------------------------------------------------------------------ */

export interface PaginationOptions {
  defaultLimit?: number;
  minLimit?: number;
  maxLimit?: number;
  maxOffset?: number;
}

/**
 * 安全解析分页参数（自动边界防御与范围钳位）
 */
export function parsePagination(
  query: unknown,
  options: PaginationOptions = {}
): { limit: number; offset: number } {
  const q = (query && typeof query === "object" ? query : {}) as Record<string, unknown>;
  const defaultLimit = options.defaultLimit ?? 50;
  const minLimit = options.minLimit ?? 1;
  const maxLimit = options.maxLimit ?? 200;

  const rawLimit = Number(q.limit);
  const limit = Math.min(
    Math.max(Number.isFinite(rawLimit) && rawLimit > 0 ? Math.trunc(rawLimit) : defaultLimit, minLimit),
    maxLimit
  );

  // offset 上界钳制：默认 100_000，与 jobs 通知投递的 zod 上限同口径
  //（日志型列表可深翻排查；公开浏览面 10000 上限不走本 helper）。
  // 无上界时 offset=1e21 会原样进 SQL OFFSET，PG bigint 溢出可致 500，
  // SQLite 侧无界深扫，nextOffset 回显同步被污染。钳制不 400，与 limit
  // 及负 offset 的既有语义一致；回显的是钳后值，诚实自洽。
  const maxOffset = options.maxOffset ?? 100_000;
  const rawOffset = Number(q.offset);
  const offset = Math.min(
    Math.max(0, Number.isFinite(rawOffset) ? Math.trunc(rawOffset) : 0),
    maxOffset
  );

  return { limit, offset };
}

/**
 * 游标分页废弃标注（C 组第 7 簇：只加标注，不删）。
 *
 * `?cursor=` keyset 游标分页已废弃：仍可正常使用、不改变任何行为，
 * 新调用方请用 `limit` / `offset` 翻页。标注分两层——
 *   1. 代码面：各路由 `cursor` 参数上的 `@deprecated` JSDoc；
 *   2. 调用方面：请求实际带了 `?cursor=` 时，响应带 RFC 8594
 *      `Deprecation: true` 头（只在用了游标时发，不用游标的请求
 *      不受影响；`nextCursor` / `X-Next-Cursor` 的发出本身不触发）。
 *
 * @deprecated 游标分页已废弃，仍可用；新调用方请用 limit/offset。
 */
export function markCursorPaginationDeprecated(reply: FastifyReply): void {
  reply.header("Deprecation", "true");
}

/**
 * 安全解析单个整数参数（有限性 + 取整 + 上下限钳位）。
 *
 * 专治 `Math.min(Number(x) || d, max)` 这一族写法的两个漏网之鱼：
 *  - 负数：`Number("-5") || 20 === -5`（真值不触发回退），负数进 SQL 的
 *    `LIMIT ?` 在 SQLite 里表示「不限制」→ 全表扫描；
 *  - NaN：`Math.max(1, NaN)` 仍是 NaN，绑定进 SQL 同样不受限。
 */
export function parseIntParam(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  const base = Number.isFinite(n) ? Math.trunc(n) : fallback;
  return Math.min(Math.max(base, min), max);
}

/**
 * 安全解析时间跨度参数（天数 / 小时数钳位）
 */
export function parseTimeWindow(
  query: unknown,
  key = "days",
  fallback = 30,
  min = 1,
  max = 365
): number {
  const q = (query && typeof query === "object" ? query : {}) as Record<string, unknown>;
  const raw = Number(q[key]);
  return Math.min(Math.max(Number.isFinite(raw) && raw > 0 ? raw : fallback, min), max);
}

/* ------------------------------------------------------------------ *
 * 分面过滤参数预算 (Facet Filter Budget)
 * ------------------------------------------------------------------ */

/** facets 允许的键数上限（一次分面过滤的维度本来就不该有几十个） */
export {
  FACET_MAX_KEYS,
  FACET_MAX_VALUES_PER_KEY,
  FACET_MAX_KEY_LENGTH,
  FACET_MAX_VALUE_LENGTH,
  FACET_MAX_JSON_LENGTH,
  clampFacetFilter,
} from "@navhub/core";

/**
 * 路由层别名。实现只有 `@navhub/core` 的 `clampFacetFilter` 一份：
 * 此前 /api/search 自带一份 16/16/64 的副本，同一条件在 /api/sites 通过、
 * 在 /api/search 却 400；MCP 侧更是完全没过预算。
 *
 * 为什么必须在路由层做，而不是交给存储层：
 *  - `facets` 是**公开读接口**上的自由 JSON。`filterSiteIdsByFacets` 会按「键数」
 *    发查询、按「每键值数」拼 `IN (?,...)`。没有预算时，一条 ~10KB 的查询串就能
 *    放大成上千次绑定参数与整表扫，参数总数还会超 SQLite/PG 的语句级上限 → 500。
 *  - 旧实现把「解析失败」静默当成「没传 filters」：客户端以为自己在按 pricing 筛选，
 *    实际拿到的是**未过滤的全量列表**。错误输入必须回 400，不能回错数据。
 *
 * @returns `error` 非空时调用方直接回 400；否则 `facets` 已去空、去重、转小写，
 *   并已过受控词表白名单（未知轴/值丢弃，见 core clampFacetFilter 小步 5）。
 *   `allowUncontrolled` 只许管理特权入口传（/api/sites 治理取样），
 *   公开检索与只读令牌不得传。
 */
export function clampFacets(input: unknown, options?: FacetFilterOptions): FacetFilterResult {
  return clampFacetFilter(input, options);
}

/* ------------------------------------------------------------------ *
 * 流式通道与日志助手 (Streaming & Audit Utilities)
 * ------------------------------------------------------------------ */

/**
 * 初始化 SSE 长连接推流报头（避免重复编写 5 行底层 header）
 */
export function setupSseStream(reply: FastifyReply): void {
  if (typeof reply.hijack === "function") {
    reply.hijack();
  }
  reply.raw.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  reply.raw.setHeader("Cache-Control", "no-cache, no-transform");
  reply.raw.setHeader("Connection", "keep-alive");
  reply.raw.setHeader("X-Accel-Buffering", "no");
  reply.raw.flushHeaders?.();
}

/**
 * SSE 心跳：首个 token 之前可能有检索/排队，注释帧防止中间层把空闲连接掐掉。
 *
 * 抽成独立函数是为了可测——路由里内联 setInterval 时，只有等满 10 秒才能
 * 观察到它，测试只能靠「睡 10 秒」或源码正则。这里接受任意间隔，单测用
 * 假定时器直接推进；`stop()` 必须幂等（正常结束、取消、异常收尾都会调）。
 */
export interface SseHeartbeat {
  stop(): void;
}

/**
 * 启动 SSE 心跳：定时写注释帧保活，返回带 stop 的控制器。
 * @param writeComment 写注释帧的回调
 * @param intervalMs 心跳间隔毫秒，默认 10000
 * @returns 心跳控制器
 */
export function startSseHeartbeat(
  writeComment: (text: string) => void,
  intervalMs = 10_000,
): SseHeartbeat {
  let stopped = false;
  const timer = setInterval(() => {
    if (stopped) return;
    writeComment("ping");
  }, intervalMs);
  timer.unref?.();
  return {
    // 停心跳：清定时器（幂等）
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
    },
  };
}

/**
 * 安全审计容错写入：审计日志写入异常时不阻断主业务响应
 */
export async function auditSafely(
  repo: { audit: (entry: any) => Promise<void> },
  entry: any
): Promise<void> {
  try {
    await repo.audit(entry);
  } catch (err) {
    console.error("[navhub] 审计写入失败（主操作结果不受影响）:", err);
  }
}

/* ------------------------------------------------------------------ *
 * 领域业务辅助 (Domain Helpers)
 * ------------------------------------------------------------------ */

/**
 * site.id -> 数值投稿编号，与前端（Next 侧）的 hashNumericId 规则必须一致。
 * 算法：djb2 变体（((hash<<5)-hash)+ch），与 apps/web 的 hashNumericId 相同。
 */
export function submissionNumber(id: string): number {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = ((hash << 5) - hash) + id.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash) || 1;
}

/**
 * 从请求提取终端用户身份标示（Header 优先，Query/Body 兼容回退）
 */
/**
 * 安全解码路径参数。
 *
 * Fastify 已对 `:param` 做过一次 URL 解码；路由里再 `decodeURIComponent` 一次
 * 是为了兼容「客户端把 slug 编了两遍」的历史调用。但畸形输入（例如 `%`）会让
 * decodeURIComponent 抛 URIError，冒到框架层变成 500——一个本该是 404 的
 * 非法 slug 被记进错误率指标，还会污染告警。这里失败时回退原文，
 * 让后续查库自然走到 404。
 */
/**
 * 调用方是否可以看见「未发布（pending）」与「已归档（archived）」站点。
 *
 * 背景：`GET /api/sites` 是 `scope:"read"`，鉴权模式下任何 read 令牌都能调。
 * 原实现不做区分，于是只读集成方也能拉到全部待审/已下架站点——那是编辑
 * 工作面的中间态，不属于数据面消费者的可见范围。
 *
 * 口径：
 *  - 开放模式（`authRequired=false`，个人/NAS 默认）保持原样：本机即管理面；
 *  - 路由自身声明 admin → 可见；
 *  - `kind:"static"`（管理令牌 / 会话特权）→ 可见；
 *  - 用户级 `token` → 只有 scope 含 admin 才可见；
 *  - 匿名与会话 → 不可见。
 */
export function canSeeUnpublishedSites(
  ctx: AppContext,
  req: { routeOptions?: { config?: { scope?: string } }; auth?: { kind?: string; scopes?: string[] } },
): boolean {
  if (!ctx.config.authRequired) return true;
  const scope = req.routeOptions?.config?.scope ?? "public";
  if (scope === "admin") return true;
  const auth = req.auth;
  if (!auth) return false;
  if (auth.kind === "static") return true;
  if (auth.kind === "token") return (auth.scopes ?? []).includes("admin");
  return false;
}

/**
 * 按 id/URL 直读站点时的统一可见性闸（fullscan-1211 C2-F4）：详情路由
 * 早已用 findVisibleSite 挡 pending/archived，但 archive/facets/rank/
 * favorites 等旁路用 getSite 直读，匿名按 URL 即可读到未发布站点并
 * 触发抓取。所有按站点取数的公开路由统一走本判定：不可见一律按
 * 不存在处理（404，不泄漏存在性）。
 */
export function siteVisibleToCaller(
  ctx: AppContext,
  req: { routeOptions?: { config?: { scope?: string } }; auth?: { kind?: string; scopes?: string[] } },
  site: { enabled: boolean; status: string } | null | undefined,
): boolean {
  if (!site) return false;
  if (isPubliclyVisibleSite(site)) return true;
  return canSeeUnpublishedSites(ctx, req);
}

/** 取可见站点：未公开站点仅对有权限者可见，否则返回 null（自 routes/sites.ts 抽出，棘轮治理）。 */
export async function findVisibleSite(ctx: AppContext, req: unknown, id: string) {
  const site = await ctx.repo.getSite(id);
  if (!site) return null;
  if (!isPubliclyVisibleSite(site) && !canSeeUnpublishedSites(ctx, req as never)) {
    return null;
  }
  return site;
}

/**
 * status 查询白名单：与 core 的 SiteStatus 取值保持一致（自 routes/sites.ts 抽出，棘轮治理）。
 * 此前 `status: q.status as never` 把任意字符串直接透进仓储过滤条件——既无意义
 * 也绕过了类型约束，这里收敛为「命中白名单才生效，否则视为不过滤」。
 */
const SITE_STATUS_FILTERS = ["active", "pending", "broken", "archived"] as const;
export function parseStatusFilter(
  v: unknown,
): (typeof SITE_STATUS_FILTERS)[number] | undefined {
  return typeof v === "string" && (SITE_STATUS_FILTERS as readonly string[]).includes(v)
    ? (v as (typeof SITE_STATUS_FILTERS)[number])
    : undefined;
}

/**
 * 安全解码 URL 参数：解码失败返回原文。
 * @param raw 原始参数
 * @returns 解码后参数
 */
export function safeDecodeParam(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** 头像地址安全闸：http(s) 绝对地址或站内相对路径（/...，不得是协议相对的 //） */
export function isSafeAvatarUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith("/")) return !trimmed.startsWith("//");
  try {
    const u = new URL(trimmed);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * 取请求身份：从 userId / anonId 头或令牌解析。
 * @param req 请求
 * @returns 身份标识或 null
 */
export function identityOf(req: {
  query: Record<string, unknown>;
  body: unknown;
  headers?: Record<string, string | undefined>;
}): string | null {
  const headers = (req as { headers?: Record<string, unknown> }).headers as
    | Record<string, unknown>
    | undefined;

  const pick = (...names: string[]): string | null => {
    if (!headers) return null;
    for (const n of names) {
      const v = headers[n] ?? headers[n.toLowerCase()] ?? headers[n.toUpperCase()];
      if (typeof v === "string" && v) return v.slice(0, 64);
    }
    return null;
  };

  const hUser = pick("x-navhub-user-id", "x-user-id");
  if (hUser) return hUser;
  const hAnon = pick("x-navhub-anon-id", "x-anon-id");
  if (hAnon) return hAnon;

  const fromQuery = (req.query ?? {}) as Record<string, string>;
  const fromBody = (req.body ?? {}) as Record<string, string>;
  // identity 是插件域对终端用户身份的字段名（安装/评价/上架）。它必须参与这里
  // 的身份解析，否则「只带 identity」的请求对签名 hook 恒为 null → 签名整段跳过，
  // 而插件路由随后仍会把 body.identity 当作真实身份使用（可冒充任意用户）。
  const v =
    fromQuery.userId ?? fromQuery.anonId ?? fromQuery.identity ??
    fromBody.userId ?? fromBody.anonId ?? fromBody.identity ?? null;
  return typeof v === "string" ? v.slice(0, 64) : v;
}

/**
 * identity 路由的最小鉴权收紧（防 IDOR 扩大）
 */
export function identityAllowed(ctx: AppContext, req: { auth?: { kind?: string } }): boolean {
  if (!ctx.config.authRequired) return true;
  return (req as { auth?: { kind?: string } }).auth?.kind !== "anonymous";
}

/**
 * 「调用方自称的终端用户身份」是否可信——两轴鉴权里的第二轴。
 *
 * 第一轴（`identityAllowed` / Bearer token）只回答「调用方是不是持票人」。
 * 但有两类合法调用方天生没有票：
 *   - 开放模式（`authRequired=false`，个人/NAS 默认）；
 *   - 公共站的匿名访客——Web 侧 `/api/hub/*` 代理会给他们的身份打 HMAC 签名
 *     （见 `server.ts` 的 preValidation hook，配了 `NAVHUB_IDENTITY_SECRET` 才生效）。
 * 只按第一轴收紧，会把这两类调用方的终端用户功能整片砍掉。
 *
 * R05（2026-12-05 安全审计）：无密钥时不再回退到「持票即信任」。
 * 持票只证明「持有某张 token」，不证明「就是 body 里自称的那个用户」——
 * 无密钥部署里一张只读 token 也能自称任意 userId 读写他人数据（IDOR）。
 * 因此无密钥 + 鉴权模式下只有凭据本身能派生的身份才可信：
 *   - 配了签名密钥 → 签名在 preValidation 已验过，能走到路由的身份即可信；
 *   - 开放模式 → 本机操作者即唯一用户，自称身份可信（历史行为）；
 *   - 静态凭据（bootstrap/admin token）→ 运维凭据，身份即操作者本人；
 *   - 个人令牌带 owner → 身份来自 token 记录本身，不是自称；
 *   - 其余（匿名、无 owner 的普通 token 自称身份）→ 不可信。
 * 生产环境无密钥本就拒绝启动（`assertIdentitySecurity`），本函数收的是
 * 非生产显式开鉴权却未配密钥的部署形态。
 *
 * 依赖的硬不变量：调用方**只能**用 `identityOf`（或其委托者 `extractPluginIdentity`）
 * 取身份。若某条路由另开一个入口读 body 里的身份字段，签名覆盖不到它，这里就退化成
 * 无条件放行——插件域曾经正是那种情况（见 `identity-plugin-impersonation.test.ts`）。
 *
 * 反例：不要用它替换「写进程级共享状态」这类路由的闸门（`POST /api/mcp`
 * 执行进程级工具表），那些要求的确实是持票。
 */
/**
 * 请求的**有效**身份（T20）：用户级令牌的 owner 优先，其次既有自称链路。
 *
 * 为什么不改 identityOf：签名 hook 在 preValidation 阶段用 identityOf 判定
 * 「要不要验签」——把 owner 混进去会让无签名的令牌请求被误判为需要验签。
 * 这里只在**业务取数**时使用（签名校验之后），时序红线与 resolveCanonicalIdentity 相同。
 */
export function requestIdentityOf(req: { auth?: { ownerIdentity?: string | null } }): string | null {
  const owner = (req as { auth?: { ownerIdentity?: string | null } }).auth?.ownerIdentity;
  if (owner) return owner;
  return identityOf(req as never);
}

/**
 * 是否为个人令牌身份（security-audit-a-1213 P1-1）：`auth.ownerIdentity`
 * 非空只来自用户自建个人令牌的记录（见 identityTrusted 注释）；会话/BFF
 * 签名身份与运维静态凭据都无 owner。账号安全类操作（签发/吊销令牌、
 * 改密、改绑邮箱、注销、踢会话）据此拒绝令牌身份——write 令牌泄露后
 * 不能再签发新令牌续命、改绑邮箱接管账号或直接注销。
 */
export function isPersonalTokenIdentity(
  req: { auth?: { ownerIdentity?: string | null } },
): boolean {
  return Boolean((req as { auth?: { ownerIdentity?: string | null } }).auth?.ownerIdentity);
}

/**
 * 令牌有效期策略（管理员令牌与个人令牌同一口径，security-audit-a-1213
 * P1-2）：此前个人令牌签发不传 expiresAt 落 NULL 永久有效，与管理员
 * 令牌的策略完全脱节。三种输入分开对待：
 *   - undefined（省略）：落策略上限（now + maxLifetimeDays）；仅当上限
 *     =0（显式关闭限制）时才为 null。「永不过期」是显式选择，不是默认结果
 *   - null（显式请求永久）：仅 allowPermanentTokens 放行，否则报错
 *   - number（毫秒时间戳）：必须未来且不超上限（60 秒容差防时钟偏差）
 */
export function resolveTokenExpiry(
  policy: { maxLifetimeDays: number; allowPermanentTokens: boolean },
  v: number | null | undefined,
  // 报错文案里的字段名：管理员口径 expiresAt，个人令牌 expiresInDays
  fieldName: "expiresAt" | "expiresInDays" = "expiresAt",
): { expiresAt: number | null; error: string | null } {
  const maxLifetimeMs = policy.maxLifetimeDays > 0 ? policy.maxLifetimeDays * 86_400_000 : 0;
  if (v === undefined) {
    return { expiresAt: maxLifetimeMs === 0 ? null : Date.now() + maxLifetimeMs, error: null };
  }
  if (v === null) {
    return policy.allowPermanentTokens
      ? { expiresAt: null, error: null }
      : { expiresAt: null, error: "本实例禁止签发长期（永不过期）凭据：请传 " + fieldName + "，或设置 NAVHUB_TOKEN_ALLOW_PERMANENT=true 放行" };
  }
  if (v <= Date.now()) return { expiresAt: null, error: fieldName + " 必须是未来的时间戳" };
  // 增加 60 秒容差缓冲，防止前后端微小网络时延或时钟偏差导致 365 天等边界值被误判超限
  if (maxLifetimeMs > 0 && v - Date.now() > maxLifetimeMs + 60_000) {
    return { expiresAt: null, error: fieldName + " 超出最长有效期（" + policy.maxLifetimeDays + " 天）；确需更长请调 NAVHUB_TOKEN_MAX_LIFETIME_DAYS" };
  }
  return { expiresAt: v, error: null };
}

/** 用户域写权限的域：favorites 只放开收藏/收藏夹，write 覆盖全部用户域写面 */
export type UserDomainWriteScope = "favorites" | "write";

/**
 * 用户域写路径守卫（T20）：会话/BFF 流程不受影响（无 owner 恒放行，闸门仍由
 * identityTrusted + 签名承担）；个人令牌写自己的数据按域判权——
 * write/admin 覆盖全部用户域，favorites 只覆盖收藏域，read 一律只读。
 */
export function userDomainWriteAllowed(
  req: { auth?: { kind?: string; scopes?: string[]; ownerIdentity?: string | null } },
  domain: UserDomainWriteScope = "write",
): boolean {
  const auth = (req as { auth?: { kind?: string; scopes?: string[]; ownerIdentity?: string | null } }).auth;
  if (!auth?.ownerIdentity) return true;
  const scopes = auth.scopes ?? [];
  if (scopes.includes("write") || scopes.includes("admin")) return true;
  return domain === "favorites" && scopes.includes("favorites");
}

/**
 * 用户域写路由策略表（P0-3）：scope=public 的用户域写路由在此登记
 * 「方法 + 路由模式 → 写域」，server.ts 的统一 onRequest 门禁按表拦截
 * 只读个人令牌（403）。此前这些路由只靠 identityTrusted 把关，而只读
 * 个人令牌同样可信，持 read 令牌即可写入（crdt/workspaces/ai-config/
 * news/compare-snapshots/插件 p3·p4）。
 *
 * 新增用户域写路由必须同步登记本表；守卫测试枚举路由表逐条核对
 * （apps/api/test/readonly-token-write-gate.test.ts），漏登记即红。
 * favorites 域路由（/api/favorites 等）由 handler 内同口径守卫覆盖，
 * 不重复登记；/api/me/* 由 me 插件级 onRequest 覆盖。
 */
export const USER_DOMAIN_WRITE_POLICY: ReadonlyMap<string, UserDomainWriteScope> = new Map([
  // CRDT 同步
  ["POST /api/crdt/sync", "write"],
  ["DELETE /api/crdt/sync", "write"],
  // 工作区
  ["POST /api/workspaces", "write"],
  ["PATCH /api/workspaces/:id", "write"],
  ["DELETE /api/workspaces/:id", "write"],
  ["POST /api/workspaces/:id/members", "write"],
  ["DELETE /api/workspaces/:id/members/:userId", "write"],
  // 个人 AI 配置（test/chat/generate 是用量面，由身份+配额治理，不在此表）
  ["PUT /api/user/ai/config", "write"],
  ["DELETE /api/user/ai/config", "write"],
  // 快讯投稿
  // 对照快照与分享（全仓枚举补齐：share 改/删、价格写、本站验证触发）
  ["POST /api/compare/snapshots", "write"],
  ["POST /api/compare/snapshots/:id/publish", "write"],
  ["PATCH /api/compare/shares/:slug", "write"],
  ["DELETE /api/compare/shares/:slug", "write"],
  ["POST /api/sites/:id/price", "write"],
  ["DELETE /api/sites/:id/price", "write"],
  ["POST /api/sites/:id/verify", "write"],
  // 插件 p3：评价与提交/审计
  ["POST /api/plugins/:slug/reviews", "write"],
  ["DELETE /api/plugins/:slug/reviews/:id", "write"],
  ["POST /api/plugins/:slug/reviews/:id/report", "write"],
  ["POST /api/plugins/:slug/reviews/:id/reply", "write"],
  ["POST /api/plugins/:slug/reviews/:id/helpful", "write"],
  ["POST /api/plugins", "write"],
  ["POST /api/plugins/:slug/ai-audit", "write"],
  ["POST /api/plugins/pre-audit", "write"],
  ["POST /api/plugins/auto-fix", "write"],
  // 插件 p4：版本与参与（admin 段由 scope 门禁覆盖，不在此表）
  ["POST /api/plugins/:slug/versions", "write"],
  ["POST /api/plugins/:slug/install", "write"],
  ["POST /api/plugins/:slug/rollback", "write"],
  ["DELETE /api/plugins/:slug/install", "write"],
  ["POST /api/plugins/:slug/uninstall", "write"],
  ["POST /api/plugins/:slug/disable", "write"],
  ["POST /api/plugins/:slug/enable", "write"],
  ["POST /api/plugins/:slug/star", "write"],
  ["DELETE /api/plugins/:slug/star", "write"],
  ["POST /api/plugins/author/profile", "write"],
  // 插件 p5 同类写面（举报落库、短链创建；taps 段为 admin scope 不在此表）
  ["POST /api/plugins/:slug/report", "write"],
  ["POST /api/shortlinks", "write"],
]);

/** 按方法+路由模式查用户域写策略；未登记返回 null（不拦截）。 */
export function userDomainWritePolicyFor(
  method: string,
  routeUrl: string | undefined,
): UserDomainWriteScope | null {
  if (!routeUrl) return null;
  return USER_DOMAIN_WRITE_POLICY.get(method.toUpperCase() + " " + routeUrl) ?? null;
}

/**
 * 判定请求身份是否可信：配了 identitySecret 全信，否则按令牌作用域判定。
 * @param ctx 应用上下文
 * @param req 请求
 * @returns 是否可信
 */
export function identityTrusted(
  ctx: AppContext,
  req: { auth?: { kind?: string; ownerIdentity?: string | null } },
): boolean {
  if (ctx.config.identitySecret) return true;
  if (!ctx.config.authRequired) return true;
  const auth = (req as { auth?: { kind?: string; ownerIdentity?: string | null } }).auth;
  // 运维静态凭据（bootstrap/admin token）：身份即操作者本人，不是自称。
  if (auth?.kind === "static") return true;
  // 个人令牌：身份来自 token 记录的 ownerIdentity，不是自称头。
  if (auth?.ownerIdentity) return true;
  return false;
}

/**
 * 用户域写面：无密钥部署里的跨身份 body 检查（R05）。
 *
 * 攻击形态：Web BFF 代理按会话/anon cookie 在请求头里写真实身份、原样转发
 * body；攻击者改 body 里的 userId/anonId 就能让中枢把写操作记到他人名下。
 * 有密钥时签名 hook 已在 preValidation 拦住（签名覆盖 header/query/body
 * 同一条 identityOf 链路）；无密钥时签名不存在，集中在这里补一道：
 * body 身份与 header/query 身份同时出现且不一致 → 跨身份，拒绝。
 * 只有一侧出现时不拦：匿名写（身份只在 body 里）是合法形态。
 *
 * 适用路径（`isUserDomainWritePath`）：用户域写接口；排除项：
 *   - `/api/me/merge`：body 的 anonId 是「被合并的来源身份」，按设计就与
 *     header 里的登录身份不同；
 *   - `/api/users/sync` 等非用户域写口：OAuth upsert 自有 owner 绑定逻辑。
 * `/api/workspaces` 不在清单里：成员管理 body 里的 userId 是被邀成员，
 * 按设计就与调用方不同。
 */
export const USER_DOMAIN_WRITE_PATHS: readonly string[] = [
  "/api/favorites",
  "/api/search-history",
  "/api/profile",
  "/api/vault/sync",
  "/api/crdt/sync",
  "/api/me",
];

export function isUserDomainWritePath(url: string): boolean {
  const path = (url ?? "").split("?")[0] ?? "";
  if (path === "/api/me/merge") return false;
  return USER_DOMAIN_WRITE_PATHS.some((p) => path === p || path.startsWith(p + "/"));
}

function claimedIdentityFrom(
  source: Record<string, unknown> | null | undefined,
): string | null {
  if (!source) return null;
  const v = source.userId ?? source.anonId ?? source.identity ?? null;
  return typeof v === "string" && v ? v.slice(0, 64) : null;
}

/** body 身份与 header/query 身份同时出现且不一致 → 跨身份写请求。 */
export function hasCrossIdentityBody(req: {
  query?: Record<string, unknown>;
  body?: unknown;
  headers?: Record<string, unknown>;
}): boolean {
  const headers = (req as { headers?: Record<string, unknown> }).headers;
  let transport: string | null = null;
  if (headers) {
    for (const n of ["x-navhub-user-id", "x-user-id", "x-navhub-anon-id", "x-anon-id"]) {
      const v = headers[n];
      if (typeof v === "string" && v) {
        transport = v.slice(0, 64);
        break;
      }
    }
  }
  if (!transport) transport = claimedIdentityFrom((req as { query?: Record<string, unknown> }).query);
  if (!transport) return false;
  const body = (req as { body?: unknown }).body;
  if (!body || typeof body !== "object") return false;
  const bodyIdentity = claimedIdentityFrom(body as Record<string, unknown>);
  if (!bodyIdentity) return false;
  return bodyIdentity !== transport;
}

/**
 * 把「调用方自称的身份」解析成身份合并之后的 canonical 身份。
 *
 * 为什么必须在每个用户域路由里都做：身份合并（`identity_aliases`）之后，旧 id 仍然
 * 是一枚**合法且已签名**的身份——扩展、MCP、没刷新的旧标签页都会继续用它发请求。
 * 如果只有 `/api/me*` 解析别名，这些写入就会落在旧 id 上变成孤儿行：`/me` 概览看不到、
 * 导出与注销也覆盖不到（用户以为数据没了，其实还在库里）。
 *
 * 时序红线：本函数只能在签名校验**之后**调用。签名对象是 `identityOf` 截断 64 字符的
 * **原始**身份，若在 preValidation 之前改写身份，签名校验必然失败（见 `identity-signature.ts`）。
 * 因此这里只影响「用哪个 id 读写仓储」，不参与任何签名计算。
 *
 * 未配置别名表 / 查不到别名时原样返回，语义等同旧行为（无别名即自身）。
 */
export async function resolveCanonicalIdentity(ctx: AppContext, identity: string): Promise<string> {
  if (!identity) return identity;
  try {
    return await ctx.repo.resolveIdentity(identity);
  } catch {
    // 解析失败不阻断请求：退回原始身份，最坏结果与改造前一致（可能产生孤儿行），
    // 但不会因为一次别名表抖动让整个用户域 500。
    return identity;
  }
}

/**
 * 「这个调用方算不算管理员」——比直接读 `req.auth.scopes` 严一档。
 *
 * 历史坑（R04，2026-12-05 已根治）：`server.ts` 的 onRequest 曾无条件把
 * `req.auth` 复制成 `ANONYMOUS_IDENTITY`（scopes 天生是全量的 read,write,admin），
 * 于是**鉴权开着但没票**的调用方手里依然攥着 `["read","write","admin"]`，
 * 只有 `kind` 诚实地写着 `"anonymous"`。任何 `scopes.includes("admin")` 的判定
 * 都会被它放行——已上架门禁（未发布插件全文可见）、AI 审核（可替任意插件跳审上架）
 * 都吃过这一口。根治在 `auth.ts`：匿名默认 scopes 已是 `[]`。
 * 本函数仍按 kind 先判，不再依赖匿名 scopes 的取值：
 *
 * 口径：开放模式（`authRequired=false`）按设计「操作者即管理员、无凭据」，
 * 匿名即管理员，保持历史行为不变（见 plugin-status-gate-open-mode.test.ts）；
 * 开了鉴权就只认非匿名调用方的 admin scope。
 */
export function isAdminScope(ctx: AppContext, req: { auth?: { kind?: string; scopes?: string[] } }): boolean {
  const auth = (req as { auth?: { kind?: string; scopes?: string[] } }).auth;
  if (auth?.kind === "anonymous") return !ctx.config.authRequired;
  if (!auth?.scopes?.includes("admin")) return false;
  return true;
}