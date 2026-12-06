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
