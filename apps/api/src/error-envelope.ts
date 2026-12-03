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
 *   - `retryable` 只在全局兜底里按状态码推导（5xx / 429 为 true）。
 *
 * 迁移状态（2026-12-03 深度研究 P1-1 收敛完成）：
 *   - server.ts 两个全局处理器与 sendError 路由：原生包络（error=CODE）；
 *   - routes/shared.ts 五助手与 server.ts 鉴权 hook：原生兼容体
 *     （buildCompatErrorBody，error=人话保留存量展示契约，补齐
 *     ok/code/message/requestId/retryable）；
 *   - 其余路由 inline 形状（{error} / {ok:false,error} 等存量变体）：
 *     由 server.ts 的 preSerialization 归一化钩子在序列化前统一补齐
 *     （normalizeErrorBody，加法兼容、只补缺失字段），新代码仍应直接用
 *     sendError 或 shared 助手，不要再写 inline 形状；
 *   - /api/auth/* 的 better-auth 原生错误为第三方直写响应（hijack），
 *     不在归一化范围（其客户端按 better-auth 自身形状解析）。
 * 统一契约由 test/error-envelope-guard.test.ts 枚举五家族出口守卫。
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
  return buildErrorEnvelope({ status, code, message, details, requestId: requestIdOf(reply) });
}

/* ------------------------------------------------------------------ *
 * 兼容体与归一化（2026-12-03 P1-1 收敛）
 * ------------------------------------------------------------------ */

/** 状态码 → 默认人话（归一化时 message 缺席且 error 是机器码形态的兜底）。 */
export const DEFAULT_MESSAGE_BY_STATUS: Record<number, string> = {
  400: "参数无效",
  401: "未授权",
  403: "权限不足",
  404: "资源不存在",
  409: "资源冲突",
  413: "请求体过大",
  422: "参数校验失败",
  429: "请求过于频繁",
  499: "请求已取消",
  500: "内部错误",
};

export function defaultMessageForStatus(status: number): string {
  return DEFAULT_MESSAGE_BY_STATUS[status] ?? (status >= 500 ? "内部错误" : "请求失败");
}

/**
 * error 字段是否机器码形态（纯 ASCII 标识符，如 "bad_request" / "INVALID_REQUEST"）。
 * 是则不能当人话展示——归一化补 message 时改用状态码默认人话。
 * 人话（含中文、空格、标点）一律不是机器码形态。
 */
export function isCodeLikeError(value: unknown): boolean {
  return typeof value === "string" && /^[A-Za-z][A-Za-z0-9_-]*$/.test(value);
}

/**
 * 兼容错误体：与标准包络同字段集，但 `error` 保留人话。
 *
 * 为什么不直接全站切 sendError（error=CODE）：前端与存量测试有上百处
 * 直接读 `data.error` 展示（「你没有权限」不能变 "FORBIDDEN"）。
 * 兼容口径（加法兼容、字段不删不改名）：
 *   - `code` / `message` 是新契约的规范字段（分支读 code、展示读 message）；
 *   - `error` 是历史兼容字段，值保持各家族原样（本构造器里 = 人话，
 *     标准包络里 = CODE），存量读点零改动；
 *   - `detail`（旧）与 `details`（包络）双写同一份明细，读者任选其一。
 */
export interface CompatErrorBody {
  ok: false;
  /** 人话（历史兼容字段，存量客户端直接展示） */
  error: string;
  /** 机器码（规范分支字段） */
  code: string;
  /** 人话（规范展示字段，与 error 同值） */
  message: string;
  requestId: string;
  retryable: boolean;
  detail?: unknown;
  details?: unknown;
}

export function buildCompatErrorBody(input: {
  status: number;
  message: string;
  code?: string;
  requestId: string;
  detail?: unknown;
}): CompatErrorBody {
  return {
    ok: false,
    error: input.message,
    code: input.code ?? errorCodeForStatus(input.status),
    message: input.message,
    requestId: input.requestId,
    retryable: isRetryableStatus(input.status),
    ...(input.detail !== undefined ? { detail: input.detail, details: input.detail } : {}),
  };
}

/**
 * 错误体归一化：把任意存量错误形状补齐成统一契约（只补缺失/无效字段，
 * 已有字段的值一律保留——加法兼容，不改变存量读点看到的内容）。
 *
 * 补齐规则（status>=400 的对象型响应体，server.ts preSerialization 钩子调用）：
 *   - ok：强制 false（错误状态下 ok 不可能是 true）；
 *   - code：缺席/非字符串/空 → 按状态码取默认机器码；
 *   - message：缺席/无效 → error 是人话时取 error，否则取状态码默认人话；
 *   - error：缺席/无效 → 取 message（展示兼容）；
 *   - requestId：缺席/无效 → 取对外 requestId（与响应头、日志同源）；
 *   - details：缺席且 detail 存在 → 别名补齐（detail 本身保留）；
 *   - retryable：非布尔 → 按状态码推导（5xx/429 为 true）。
 * 已是标准包络的输入逐字段命中「已有值保留」，归一化幂等。
 */
export function normalizeErrorBody(
  body: Record<string, unknown>,
  status: number,
  requestId: string,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...body };
  out.ok = false;
  if (typeof out.code !== "string" || !out.code) out.code = errorCodeForStatus(status);
  const rawError = out.error;
  if (typeof out.message !== "string" || !out.message) {
    out.message =
      typeof rawError === "string" && rawError && !isCodeLikeError(rawError)
        ? rawError
        : defaultMessageForStatus(status);
  }
  if (typeof rawError !== "string" || !rawError) out.error = out.message;
  if (typeof out.requestId !== "string" || !out.requestId) out.requestId = requestId;
  if (out.details === undefined && out.detail !== undefined) out.details = out.detail;
  if (typeof out.retryable !== "boolean") out.retryable = isRetryableStatus(status);
  return out;
}
