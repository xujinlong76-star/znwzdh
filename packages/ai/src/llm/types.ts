/**
 * LLM 网关公共类型与错误（自 llm.ts 拆分，行为零变化）。
 * 本文件只放类型、错误类与响应上限常量，不含任何请求逻辑。
 */

/**
 * 内置默认：无。2026-11-18 起不再内置任何厂商的默认端点/模型
 * （此前为 Agnes 3.0 Flash，已按用户决定彻底移除）：
 * 未配置时调用方必须显式传入 baseUrl/model，或按「未配置」降级为本地。
 * 图像/视频函数缺 baseUrl/model 时直接报 config 错误，绝不静默指向某个厂商。
 */

export type JsonMode = "auto" | "response_format" | "prompt";

/** 单次模型调用的连接参数（系统级/用户级配置解析后的最终形态） */
export interface LlmProvider {
  /** 展示名，仅用于 UI，不参与请求 */
  name?: string;
  /** 形如 https://api.deepseek.com/v1；也接受完整的 .../chat/completions */
  baseUrl: string;
  model: string;
  apiKey?: string | null;
  timeoutMs?: number;
  temperature?: number | undefined;
  maxTokens?: number | undefined;
  jsonMode?: JsonMode | undefined;
  /** 允许 baseUrl 指向内网（本地 Ollama 等）；仅系统级配置可开启 */
  allowPrivateNetwork?: boolean | undefined;
  /** 默认是否启用深度思考（调用点未显式指定时以此为准） */
  thinking?: boolean | undefined;
  /**
   * timeoutMs 是不是「有人真填过」：管理端/个人配置显式提交过这个数，或部署时设了
   * NAVHUB_LLM_TIMEOUT_MS。省略/false = 这个数来自内置默认，思考态请求才允许放宽。
   */
  timeoutMsExplicit?: boolean | undefined;
}

export type ChatContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string | ChatContentPart[];
}

export interface ChatOptions {
  messages: ChatMessage[];
  temperature?: number | undefined;
  maxTokens?: number | undefined;
  /** 需要严格 JSON 输出：按 provider.jsonMode 决定是否带 response_format */
  json?: boolean | undefined;
  tools?: unknown[] | undefined;
  toolChoice?: unknown;
  /**
   * 深度思考（下发 `thinking` 与 vLLM 系的 `chat_template_kwargs.enable_thinking`）。
   * 只在 true 时下发该字段：不支持的服务商收到未知字段可能 400，
   * 而 false 与「不带」在语义上等价（默认不思考）。
   * 400 点名这些字段时网关会去参重试一次，并把该端点记成「不支持思维链参数」。
   */
  thinking?: boolean | undefined;
  signal?: AbortSignal | undefined;
  /**
   * 端到端总预算的截止时间点（`Date.now()` 毫秒时间戳）。
   *
   * 单次调用的 provider.timeoutMs 只约束「这一次请求」；一次业务动作可能包含
   * 去参重试与备用池轮换，用户的等待是所有层之和。传了绝对时间点后，
   * 后续每一次请求的超时都被钳进剩余预算，预算耗尽时直接失败、不再发请求。
   * 传时间点而不是剩余时长：跨层传递不重算，不会因为每层各减一次而漂移。
   */
  deadlineAt?: number | undefined;
  /** 测试注入；生产不传 */
  fetchImpl?: typeof fetch | undefined;
}

export interface ChatUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface ChatResult {
  content: string;
  /** 深度思考推导过程（reasoning_content 或 <think>...</think>） */
  reasoningContent?: string | undefined;
  model: string;
  usage: ChatUsage;
  latencyMs: number;
  /** 实际采用的 JSON 约束方式，便于调用方判断输出可信度 */
  jsonModeUsed: "response_format" | "prompt" | "none";
  /**
   * 思维链参数是否真的下发到了端点。
   * false = 端点拒收该字段，本次已去参重试：回答仍然可用，但没有推理过程，
   * 用量记录必须按「未思考」记账，否则大盘的「思考调用数」是虚的。
   */
  thinkingApplied?: boolean;
}

/**
 * 流式增量事件。
 *
 * 只产出「模型真正发来的东西」：
 *  - `delta`    正文增量；
 *  - `reasoning` 思维链增量（reasoning_content，或内联 <think> 段）；
 *  - `end`      流结束时的模型名与真实用量（流式响应常把 usage 放在最后一个空 choices
 *               分块里；没给就是 0，绝不按字数估算冒充真实用量）。
 */
export type LlmStreamEvent =
  | { type: "delta"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "end"; model: string; usage: ChatUsage; thinkingApplied: boolean };

export type LlmErrorCode =
  | "config"
  | "ssrf"
  | "timeout"
  | "auth"
  | "rate_limit"
  | "http"
  | "network"
  | "cancelled"
  | "invalid_response"
  | "response_too_large"
  // 本地额度闸门拒绝（cacheOnly 未命中时由网关抛出，未真正打上游）：
  // 与 rate_limit（上游 429）分开，调用方据此走「额度降级」而不是「模型故障降级」
  | "quota";

export class LlmError extends Error {
  readonly code: LlmErrorCode;
  readonly status?: number | undefined;
  /** 服务端返回的可读片段（截断，不含请求头/密钥） */
  readonly detail?: string | undefined;
  /**
   * 上游等待建议（毫秒），来自 `retry-after` / `retry-after-ms` 响应头。
   *
   * 只有服务端真的下发了可解析的头才有值；没下发时保持 undefined，
   * 由调用方退回本地退避策略——不能用猜出来的数冒充服务端意愿。
   */
  readonly retryAfterMs?: number | undefined;

  constructor(
    code: LlmErrorCode,
    message: string,
    status?: number,
    detail?: string,
    retryAfterMs?: number,
  ) {
    super(message);
    this.name = "LlmError";
    this.code = code;
    this.status = status;
    this.detail = detail;
    this.retryAfterMs = retryAfterMs;
  }
}

export const DEFAULT_TIMEOUT_MS = 20_000;
export const MAX_DETAIL_CHARS = 400;

/** LLM 响应硬上限（字节）。JSON/SSE 允许长回答，错误体只需保留很短的诊断片段。 */
export const MAX_LLM_JSON_RESPONSE_BYTES = 8 * 1024 * 1024;
export const MAX_LLM_ERROR_RESPONSE_BYTES = 64 * 1024;
export const MAX_LLM_STREAM_RESPONSE_BYTES = 8 * 1024 * 1024;

/** 响应超限与网络/JSON 语法错误区分，调用方可稳定识别并停止重试。 */
export class LlmResponseTooLargeError extends Error {
  readonly maxBytes: number;
  readonly receivedBytes: number;

// 构造网关错误：错误码、消息、HTTP 状态、服务端可读片段与等待建议。
  constructor(maxBytes: number, receivedBytes: number) {
    super(`模型响应超过硬上限 ${maxBytes} 字节`);
    this.name = "LlmResponseTooLargeError";
    this.maxBytes = maxBytes;
    this.receivedBytes = receivedBytes;
  }
}

export interface ImageGenerationOptions {
  prompt: string;
  apiKey?: string | null;
  baseUrl?: string;
  model?: string;
  size?: string;
  n?: number;
  timeoutMs?: number;
  /** 仅系统级配置可显式允许本地或内网媒体端点。 */
  allowPrivateNetwork?: boolean | undefined;
  /** 测试注入；生产不传。 */
  fetchImpl?: typeof fetch;
}

export interface ImageGenerationResult {
  url: string;
  revisedPrompt?: string | undefined;
  model: string;
  taskId?: string | undefined;
}

export interface VideoGenerationOptions {
  prompt: string;
  apiKey?: string | null;
  baseUrl?: string;
  model?: string;
  seconds?: "5" | "10";
  mode?: "text" | "keyframe" | "reference";
  size?: "720P";
  aspectRatio?: "16:9" | "9:16";
  timeoutMs?: number;
  /** 仅系统级配置可显式允许本地或内网媒体端点。 */
  allowPrivateNetwork?: boolean | undefined;
  /** 测试注入；生产不传。 */
  fetchImpl?: typeof fetch;
}

export interface VideoTaskResult {
  ok: boolean;
  taskId?: string | undefined;
  status: "processing" | "completed" | "failed" | "queue_full";
  url?: string;
  message?: string;
  model: string;
}
