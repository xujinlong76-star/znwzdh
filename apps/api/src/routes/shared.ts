/**
 * 路由共享辅助设施 (Route Shared Toolkit)
 *
 * 聚合跨路由域通用的响应构造、Query 参数归一化、身份提取与流式通信辅助，
 * 消除各路由样板代码，保障全站状态码与响应体格式的高度一致性。
 */
import type { FastifyReply } from "fastify";
import { clampFacetFilter, type FacetFilterResult } from "@navhub/core";
import { requestIdOf } from "../error-envelope.ts";
import type { AppContext } from "../context.ts";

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
 * 错误体契约（2026-11-26 起过渡口径，DS1204-B4 补齐包络字段）：
 * - 这 5 个助手沿用 `error`=人话的历史契约：前端有十几处直接读 `data.error`
 *   展示，改成机器码会让「你没有权限」变成 "FORBIDDEN"；
 * - 包络字段已补齐：`ok:false`、`message`（与 error 同文案）、`code`
 *   （稳定机器码）、`requestId`（与响应头 x-request-id、日志同源）、
 *   `retryable`（按状态码推导），新客户端可统一读 code/message/retryable；
 * - 与标准包络（error-envelope.ts 的 `{ error: <CODE>, message: <人话> }`）
 *   的剩余差异只有 error 取值：两家族彻底收敛要同步改那些 `data.error`
 *   消费点，单独一轮做（DS1204-B5 登记），不混在本次修复里。
 */
export interface RouteErrorBody {
  ok: false;
  /** 人话（历史契约，前端直接展示） */
  error: string;
  /** 机器码：NOT_FOUND / BAD_REQUEST / FORBIDDEN / UNAUTHORIZED / CONFLICT */
  code: string;
  /** 人话，与 error 同文案（统一包络字段，新客户端读它） */
  message: string;
  /** 与响应头 x-request-id 一致（客户端自带优先） */
  requestId: string;
  /** 是否值得重试（5xx/429 为 true，本家族均为 4xx 故恒 false） */
  retryable: boolean;
}

/**
 * 404 资源不存在
 */
export function notFound(reply: FastifyReply, message = "资源不存在"): RouteErrorBody {
  reply.code(404);
  return { ok: false, error: message, code: "NOT_FOUND", message, requestId: requestIdOf(reply), retryable: false };
}

/**
 * 400 参数无效 / 请求错误
 */
export function badRequest(
  reply: FastifyReply,
  message = "参数无效",
  detail?: unknown
): RouteErrorBody & { detail?: unknown; details?: unknown } {
  reply.code(400);
  return {
    ok: false,
    error: message,
    code: "BAD_REQUEST",
    message,
    requestId: requestIdOf(reply),
    retryable: false,
    // detail 是历史字段名（旧客户端在读），details 是统一包络字段名：
    // 双写同一份明细，待旧消费点迁完再删 detail。
    ...(detail !== undefined ? { detail, details: detail } : {}),
  };
}

/**
 * 409 状态冲突（如重复命名或已存在）
 */
export function conflict<T extends Record<string, unknown>>(
  reply: FastifyReply,
  message = "资源冲突",
  extra?: T
): RouteErrorBody & Partial<T> {
  reply.code(409);
  return { ok: false, error: message, code: "CONFLICT", message, requestId: requestIdOf(reply), retryable: false, ...(extra ?? {}) } as RouteErrorBody &
    Partial<T>;
}

/**
 * 403 权限不足
 */
export function forbidden(reply: FastifyReply, message = "权限不足"): RouteErrorBody {
  reply.code(403);
  return { ok: false, error: message, code: "FORBIDDEN", message, requestId: requestIdOf(reply), retryable: false };
}

/**
 * 401 未授权
 */
export function unauthorized(reply: FastifyReply, message = "未授权"): RouteErrorBody {
  reply.code(401);
  return { ok: false, error: message, code: "UNAUTHORIZED", message, requestId: requestIdOf(reply), retryable: false };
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

  const rawOffset = Number(q.offset);
  const offset = Math.max(0, Number.isFinite(rawOffset) ? Math.trunc(rawOffset) : 0);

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
 * @returns `error` 非空时调用方直接回 400；否则 `facets` 已去空、去重、转小写
 */
export function clampFacets(input: unknown): FacetFilterResult {
  return clampFacetFilter(input);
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
 * 第二轴：**配了签名密钥 = 能走到路由的身份都已通过签名校验**（hook 用的是同一个
 * `identityOf`，签名不匹配在 preValidation 就 401 了）。于是本函数为真当且仅当：
 * 开放模式 / 持票 / 身份已被签名绑定。
 *
 * 依赖的硬不变量：调用方**只能**用 `identityOf`（或其委托者 `extractPluginIdentity`）
 * 取身份。若某条路由另开一个入口读 body 里的身份字段，签名覆盖不到它，这里就退化成
 * 无条件放行——插件域曾经正是那种情况（见 `identity-plugin-impersonation.test.ts`）。
 *
 * 反例：不要用它替换「写进程级共享状态」这类路由的闸门（`POST /api/tools/synthesize`、
 * `POST /api/p2p/signal`），那些要求的确实是持票。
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

export function identityTrusted(ctx: AppContext, req: { auth?: { kind?: string } }): boolean {
  if (ctx.config.identitySecret) return true;
  return identityAllowed(ctx, req);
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
 * 坑在挂载方式：`server.ts` 的 onRequest 先无条件把 `req.auth` 复制成
 * `ANONYMOUS_IDENTITY`（scopes 天生是全量的 read,write,admin），随后只在
 * 「带了有效 token」时才覆写 scopes。于是**鉴权开着但没票**的调用方，在
 * `scope:"public"` 路由上提前 return，手里依然攥着 `["read","write","admin"]`，
 * 只有 `kind` 诚实地写着 `"anonymous"`。任何 `scopes.includes("admin")` 的判定
 * 都会被它放行——已上架门禁（未发布插件全文可见）、AI 审核（可替任意插件跳审上架）
 * 都吃过这一口。
 *
 * 口径：开放模式（`authRequired=false`）按设计「操作者即管理员、无凭据」，
 * 保持历史行为不变；开了鉴权就只认非匿名调用方的 scope。
 * 根治应在 hook 里把无票分支的 scopes 清空（`server.ts` 是热区，此处只做本地修复
 * 并把根因写进审计报告）。
 */
export function isAdminScope(ctx: AppContext, req: { auth?: { kind?: string; scopes?: string[] } }): boolean {
  const auth = (req as { auth?: { kind?: string; scopes?: string[] } }).auth;
  if (!auth?.scopes?.includes("admin")) return false;
  if (ctx.config.authRequired && auth.kind === "anonymous") return false;
  return true;
}