/**
 * 统一错误包络（M13；B9 补 429 配额）。
 *
 * 此前全站错误有三种写法在混用：
 *   - 路由 inline：`{ ok: false, error: "参数无效" }`（error 是人话，无 code）；
 *   - routes/shared.ts 助手：`{ error: "参数无效", detail? }`（无 ok、无 code）；
 *   - server.ts 全局兜底：`{ error: <人话>, code, message, requestId, retryable }`
 *     与 404 处理器 `{ error: "NOT_FOUND", message, requestId }`（error 一处是
 *     人话、一处是 code）。
 * 客户端无法用同一规则分支判断错误，只能按字符串匹配人话——一改文案就全断。
 *
 * 统一后的包络（所有新迁移的路由 + 两个全局处理器都用它）：
 *   `{ ok: false, error: <CODE>, code: <CODE>, message: <人话>, requestId?, details?, retryable?, quota? }`
 *   - `error` 与 `code` 是同一份机器码（双写只为兼容：404 处理器与部分测试
 *     读 `error`，全局兜底读 `code`；两者不再各说各话）；
 *   - `message` 是给人看的文案，不做分支判断；
 *   - `requestId` 与响应头 `x-request-id`、日志子字段同源（2026-11-26 起路由层
 *     包络也带：此前只有全局两处带，路由层报错在日志里对不上号）；
 *   - `retryable` 只在全局兜底里按状态码推导（5xx / 429 为 true）。
 *   - `quota` 只在 429 时出现：限流器当时的真实剩余额度与重置时间（B9），
 *     客户端据此退避，而不是只凭一句「请稍后再试」猜。数字一律取自产出该
 *     429 的限流器/预算实例，不许写死。
 *
 * 迁移范围：M13 落地时 server.ts 两个全局处理器与 keyset 改造涉及的列表路由
 * 先切；批 F B1（U-474）把 routes/shared.ts 的 notFound/badRequest/conflict/
 * forbidden/unauthorized 五个助手与全部其余路由的 inline 旧形状一并切过来，
 * 成功体同步由 success:true 收敛到 ok:true（B2）。仍在包络外的只有两类：
 * 200 业务体里的 ok:false 诊断信号（如 /api/comparisons 的 matrix:null、
 * /api/warmup 的 reason、连通性测试结果）与非 HTTP 的内部 verdict 值
 * （identity-signature、llm-quota 预留结果等），它们不是错误响应，不迁移。
 *
 * 附加字段口径（B1）：领域附加字段（安装冲突清单 conflicts、工作空间 limit、
 * 金库 current/hint、恢复任务 jobId/statusUrl/retryAt、额度 quota、包大小
 * bytes/maxBytes、缩容计数）仍摊在包络顶层（超集），不塞进 details；details
 * 只放校验明细（如 zod issues）。既有机器码值原样保留（含个别历史小写码），
 * 只统一形状，不改码值。
 *
 * B9（2026-11-29）：429 统一走本包络。通用限流（全局/路由级 @fastify/rate-limit）
 * 的 code 是 RATE_LIMITED；已有固定码约定的子种保持原码（LLM 额度 llm_quota、
 * 出站预算 outbound_budget_exhausted——各自由测试钉住，改码会断掉前端区分
 * 「限制」与「故障」的口径），只补包络字段与 quota。
 */
import type { FastifyReply } from "fastify";

export const ERROR_CODE_BY_STATUS: Record<number, string> = {
  400: "BAD_REQUEST",
  401: "UNAUTHORIZED",
  403: "FORBIDDEN",
  404: "NOT_FOUND",
  409: "CONFLICT",
  413: "PAYLOAD_TOO_LARGE",
  422: "UNPROCESSABLE_ENTITY",
  429: "RATE_LIMITED",
  500: "INTERNAL_ERROR",
  502: "BAD_GATEWAY",
  503: "SERVICE_UNAVAILABLE",
};

/** 状态码 → 默认机器码；未知状态一律 INTERNAL_ERROR。 */
export function errorCodeForStatus(status: number): string {
  return ERROR_CODE_BY_STATUS[status] ?? "INTERNAL_ERROR";
}

/** 只有 5xx 与 429 值得客户端重试（与 error-contract.test.ts 的约定一致）。 */
export function isRetryableStatus(status: number): boolean {
  return status >= 500 || status === 429;
}

/**
 * 429 响应里暴露的真实配额信息（B9）。
 *
 * 每个字段都取自产出该 429 的限流器/预算实例的当前状态：
 *   - 通用限流：@fastify/rate-limit 的 errorResponseBuilder 上下文（max/ttl）；
 *   - LLM 额度：reserveLlmQuota 拒绝时的档位用量（limit/used/blockedBy）；
 *   - 出站预算：OutboundBudget 快照（limit/used/remaining/窗口重置）；
 *   - 登录锁定：loginFailures 里的剩余锁定时长。
 * 未知/不适用的字段省略，不写 0 或假数字充数——`remaining: 0` 只在「确实已用尽」时出现。
 */
export interface RateLimitQuota {
  /** 本窗口总额度（次/调用/token 视来源而定）；容量型限制为容量上限 */
  limit?: number;
  /** 已用额度；未知时省略 */
  used?: number;
  /** 窗口内剩余额度；0 表示已用尽 */
  remaining?: number;
  /** 距窗口重置的秒数（与 x-ratelimit-reset 同源） */
  resetAfterSeconds?: number;
  /** 建议等待的秒数（与 Retry-After 头同值） */
  retryAfterSeconds?: number;
  /** 额度档位，如 identity/anonymous/system；仅 LLM 额度用 */
  scope?: string;
  /** 计量口径 calls/tokens；仅 LLM 额度用 */
  metric?: string;
  /** 被哪一侧挡住 usage/reservation/both；仅 LLM 额度用 */
  blockedBy?: string;
}

export interface ErrorEnvelope {
  ok: false;
  /** 机器码，与 code 相同。 */
  error: string;
  /** 机器码，与 error 相同。 */
  code: string;
  /** 给人看的文案，不做分支判断。 */
  message: string;
  requestId?: string;
  /** 框架/校验给出的结构化明细（如 zod issues）；没有时省略。 */
  details?: unknown;
  /** 是否值得重试；路由层不知道时省略。 */
  retryable?: boolean;
  /** 429 时的真实配额信息（B9）；非 429 时省略。 */
  quota?: RateLimitQuota;
  /** 业务附加字段（current/hint/conflicts 等）与通用 Record<string, unknown> 兼容。 */
  [key: string]: unknown;
}

/**
 * 组装统一错误包络：code 缺省时按状态码取默认码，可选字段缺失时省略。
 * @param input 状态码、错误码、消息与可选明细
 * @returns 错误包络
 */
export function buildErrorEnvelope(input: {
  status: number;
  code?: string | undefined;
  message: string;
  details?: unknown;
  requestId?: string;
  retryable?: boolean;
  quota?: RateLimitQuota;
}): ErrorEnvelope {
  const code = input.code ?? errorCodeForStatus(input.status);
  return {
    ok: false,
    error: code,
    code,
    message: input.message,
    ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
    ...(input.details === undefined ? {} : { details: input.details }),
    ...(input.retryable === undefined ? {} : { retryable: input.retryable }),
    ...(input.quota === undefined ? {} : { quota: input.quota }),
  };
}

/**
 * 取对外 requestId：与 server.ts 的 onRequest 别名、响应头 x-request-id 同源。
 * 路由层没有该别名时退回 Fastify 内部 req.id，至少保证日志能对上一条。
 */
export function requestIdOf(reply: FastifyReply): string {
  const req = reply.request as unknown as { requestId?: string; id?: string };
  return req.requestId ?? req.id ?? "";
}

/**
 * 路由层回错误：设状态码并返回包络。
 * `code` 缺省时按状态码取默认码（见 ERROR_CODE_BY_STATUS）。
 */
export function sendError(
  reply: FastifyReply,
  status: number,
  code: string | undefined,
  message: string,
  details?: unknown,
): ErrorEnvelope {
  reply.code(status);
  // requestId 必须带上：此前路由层包络只有 error/code/message，
  // 客户端拿到的 body 与响应头/日志对不上，报障时无法定位。
  return buildErrorEnvelope({ status, code, message, details, requestId: requestIdOf(reply) });
}

/**
 * 路由层回 429（B9）：统一包络 + 真实配额。
 *
 * 与 sendError 的区别：429 必须同时做到三件——
 *   1. `Retry-After` 响应头（有 retryAfterSeconds 时下发，秒为单位）；
 *   2. 包络内 `quota`（数字取自限流器/预算实例的当前状态）；
 *   3. `retryable: true`（客户端据此退避重试，而不是把限流当故障）。
 * `code` 缺省为 RATE_LIMITED；已有固定码约定的子种（llm_quota /
 * outbound_budget_exhausted）显式传入原码，只补包络字段，不改口径。
 */
export function sendRateLimited(
  reply: FastifyReply,
  input: {
    code?: string;
    message: string;
    quota?: RateLimitQuota;
    retryAfterSeconds?: number;
    details?: unknown;
  },
): ErrorEnvelope {
  reply.code(429);
  // 429 不可被共享缓存复用：与 llm-quota.ts 原有的 no-store 口径一致。
  reply.header("cache-control", "no-store");
  const retryAfterSeconds =
    input.retryAfterSeconds ?? input.quota?.retryAfterSeconds;
  if (retryAfterSeconds !== undefined) {
    reply.header("retry-after", String(Math.max(1, Math.ceil(retryAfterSeconds))));
  }
  return buildErrorEnvelope({
    status: 429,
    code: input.code ?? "RATE_LIMITED",
    message: input.message,
    details: input.details,
    requestId: requestIdOf(reply),
    retryable: true,
    quota: input.quota,
  });
}

/**
 * 统一错误包络（M13）。
 *
 * 此前全站错误有三种写法在混用：
 *   - 路由 inline：`{ ok: false, error: "参数无效" }`（error 是人话，无 code）；
 *   - routes/shared.ts 助手：`{ error: "参数无效", detail? }`（无 ok、无 code）；
 *   - server.ts 全局兜底：`{ error: <人话>, code, message, requestId, retryable }`
 *     与 404 处理器 `{ error: "NOT_FOUND", message, requestId }`（error 一处是
 *     人话、一处是 code）。
 * 客户端无法用同一规则分支判断错误，只能按字符串匹配人话——一改文案就全断。
 *
 * 统一后的包络（所有新迁移的路由 + 两个全局处理器都用它）：
 *   `{ ok: false, error: <CODE>, code: <CODE>, message: <人话>, requestId?, details?, retryable? }`
 *   - `error` 与 `code` 是同一份机器码（双写只为兼容：404 处理器与部分测试
 *     读 `error`，全局兜底读 `code`；两者不再各说各话）；
 *   - `message` 是给人看的文案，不做分支判断；
 *   - `requestId` 与响应头 `x-request-id`、日志子字段同源（2026-11-26 起路由层
 *     包络也带：此前只有全局两处带，路由层报错在日志里对不上号）；
 *   - `retryable` 按状态码推导（5xx / 429 为 true）：全局兜底与 sendError
 *     都带；onSend 归一化（DS1204-B4）给其余路由的错误体补齐缺失字段，
 *     已有字段不改值。
 *
 * 迁移范围：本文件落地的同时，server.ts 两个全局处理器与 keyset 改造涉及的
 * 列表路由（sites / favorites / categories / jobs / videos / audit /
 * taxonomy / me 的 visits 与 notifications）改用它；其余路由仍用旧形状，
 * 待 routes/shared.ts 的 notFound/badRequest/conflict/forbidden/
 * unauthorized 助手整体迁移时再一并切过去（那次改动会动全站测试断言，
 * 不宜混在这轮数据层改动里）。
 */
import type { FastifyReply } from "fastify";

export const ERROR_CODE_BY_STATUS: Record<number, string> = {
  400: "BAD_REQUEST",
  401: "UNAUTHORIZED",
  403: "FORBIDDEN",
  404: "NOT_FOUND",
  409: "CONFLICT",
  413: "PAYLOAD_TOO_LARGE",
  422: "UNPROCESSABLE_ENTITY",
  429: "RATE_LIMITED",
  500: "INTERNAL_ERROR",
};

/** 状态码 → 默认机器码；未知状态一律 INTERNAL_ERROR。 */
export function errorCodeForStatus(status: number): string {
  return ERROR_CODE_BY_STATUS[status] ?? "INTERNAL_ERROR";
}

/** 只有 5xx 与 429 值得客户端重试（与 error-contract.test.ts 的约定一致）。 */
export function isRetryableStatus(status: number): boolean {
  return status >= 500 || status === 429;
}

export interface ErrorEnvelope {
  ok: false;
  /** 机器码，与 code 相同。 */
  error: string;
  /** 机器码，与 error 相同。 */
  code: string;
  /** 给人看的文案，不做分支判断。 */
  message: string;
  requestId?: string;
  /** 框架/校验给出的结构化明细（如 zod issues）；没有时省略。 */
  details?: unknown;
  /** 是否值得重试；路由层不知道时省略。 */
  retryable?: boolean;
}

export function buildErrorEnvelope(input: {
  status: number;
  code?: string;
  message: string;
  details?: unknown;
  requestId?: string;
  retryable?: boolean;
}): ErrorEnvelope {
  const code = input.code ?? errorCodeForStatus(input.status);
  return {
    ok: false,
    error: code,
    code,
    message: input.message,
    ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
    ...(input.details === undefined ? {} : { details: input.details }),
    ...(input.retryable === undefined ? {} : { retryable: input.retryable }),
  };
}

/**
 * 取对外 requestId：与 server.ts 的 onRequest 别名、响应头 x-request-id 同源。
 * 路由层没有该别名时退回 Fastify 内部 req.id，至少保证日志能对上一条。
 */
export function requestIdOf(reply: FastifyReply): string {
  const req = reply.request as unknown as { requestId?: string; id?: string };
  return req.requestId ?? req.id ?? "";
}

/**
 * 路由层回错误：设状态码并返回包络。
 * `code` 缺省时按状态码取默认码（见 ERROR_CODE_BY_STATUS）。
 */
export function sendError(
  reply: FastifyReply,
  status: number,
  code: string | undefined,
  message: string,
  details?: unknown,
): ErrorEnvelope {
  reply.code(status);
  // requestId 必须带上：此前路由层包络只有 error/code/message，
  // 客户端拿到的 body 与响应头/日志对不上，报障时无法定位。
  // retryable 按状态码推导（与全局兜底同口径）：路由层已知 status，
  // 不再省略，客户端可对每个错误响应统一读 retryable 决定是否重试。
  return buildErrorEnvelope({
    status,
    code,
    message,
    details,
    requestId: requestIdOf(reply),
    retryable: isRetryableStatus(status),
  });
}

const CODE_LIKE = /^[A-Z][A-Z0-9_]+$/;

/**
 * 错误体归一化（DS1204-B4）：给任意 JSON 错误体补齐统一包络缺失字段，
 * 已有字段一律不改值（历史字段值不改：error 的人话过渡口径保留）。
 * 补齐规则：
 *   - ok：不是 false 就置 false（错误状态下 ok:true 自相矛盾）；
 *   - code：缺失时，error 是机器码形态（全大写蛇形）则取 error，
 *     否则按状态码取默认码；
 *   - error：缺失时取 code（{success:false,message} 一类旧形状补上）；
 *   - message：缺失时，error 是人话则取 error，否则取 code；
 *   - requestId：缺失时补对外 requestId；
 *   - retryable：不是 boolean 时按状态码推导。
 * 非对象/数组体原样返回（调用方负责只对 JSON 对象体调用）。
 */
export function normalizeErrorBody(
  status: number,
  body: Record<string, unknown>,
  requestId: string,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...body };
  const rawError = typeof out.error === "string" && out.error ? out.error : undefined;
  const rawCode = typeof out.code === "string" && out.code ? out.code : undefined;
  const code = rawCode ?? (rawError && CODE_LIKE.test(rawError) ? rawError : errorCodeForStatus(status));
  if (out.ok !== false) out.ok = false;
  if (rawCode === undefined) out.code = code;
  if (rawError === undefined) out.error = code;
  if (typeof out.message !== "string" || !out.message) {
    out.message = rawError && !CODE_LIKE.test(rawError) ? rawError : code;
  }
  if (typeof out.requestId !== "string" || !out.requestId) out.requestId = requestId;
  if (typeof out.retryable !== "boolean") out.retryable = isRetryableStatus(status);
  return out;
}
