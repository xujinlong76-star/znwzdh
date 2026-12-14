/**
 * 统一大模型网关（全仓唯一 LLM HTTP 出口）。
 *
 * 设计约束：
 *
 *  1. **唯一出口。** 除本文件外，仓库内不得出现 `/chat/completions` 字面量
 *     （守卫测试 `apps/api/test/llm-gateway-guard.test.ts` 会扫描源码）。
 *     好处：超时、鉴权、JSON 模式兼容、错误归一化只维护一份。
 *
 *  2. **OpenAI 兼容优先。** DeepSeek、OpenAI、Ollama、vLLM 等都提供
 *     `POST {baseUrl}/chat/completions`；`baseUrl` 允许直接写到 `.../v1`。
 *
 *  3. **不认参数就摘掉再试一次。** `jsonMode: "auto"` 时先带 `response_format`，
 *     遇到 400/422 且错误体点名该参数，则记住「该端点不支持」并去参重试；
 *     思维链参数（`thinking` / `chat_template_kwargs`）同理 —— 深度思考是产品
 *     默认开的，严格的兼容网关会把它判成未知字段，不去参就等于全站 AI 一起挂。
 *
 *  4. **SSRF 把关。** baseUrl 由管理员/用户配置，属于「用户可控输入 ->
 *     服务端发起请求」路径：仅允许 http/https，默认拒绝环回/私网/链路本地，
 *     DNS 解析后按真实 IP 判定（防 127.0.0.1.nip.io 这类绕过）。
 *
 *  5. **不重试业务失败。** 网关只做上面两类「去参」技术性重试（每类各一次，
 *     判定只看字段名）；超时/鉴权/限流/坏响应一律原样抛出，
 *     业务层（如富化）自己的两次尝试与启发式降级保持不变。
 */
import {
  DEFAULT_GUARD,
  SsrfBlockedError,
  assertUrlShape,
  resolveAndCheck,
  safeFetch,
  safeFetchStream,
} from "./ssrf.ts";
import { clampToDeadline } from "./deadline.ts";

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

const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_DETAIL_CHARS = 400;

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

/** 边读边计数；超限立即 cancel reader，绝不先无界缓冲再截断。 */
async function readResponseTextLimited(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new LlmResponseTooLargeError(maxBytes, total);
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

// 读 JSON 响应：边读边计数，超 8MB 立即取消并报超限。
async function readJsonResponseLimited(res: Response): Promise<unknown> {
  return JSON.parse(await readResponseTextLimited(res, MAX_LLM_JSON_RESPONSE_BYTES)) as unknown;
}

// 超限错误转 LlmError（response_too_large），不是超限返回 null。
function asResponseTooLargeError(err: unknown, status?: number): LlmError | null {
  if (!(err instanceof LlmResponseTooLargeError)) return null;
  return new LlmError("response_too_large", err.message, status, `received=${err.receivedBytes}`);
}

/** 思考态请求的内置放宽下限（仅在超时值并非显式配置时生效，见 resolveRequestTimeout） */
export const THINKING_TIMEOUT_FLOOR_MS = 60_000;

/**
 * 单次请求的「原生」超时（还没钳进总预算）。
 *
 * 为什么要有 timeoutMsExplicit 这一步：这里曾经无条件执行 `Math.max(baseTimeout, 60_000)`，
 * 于是运营把超时收紧到 25s，思考态请求照样等到 60s 才失败 —— 配置的声明值与执行值不一致，
 * 管理面板那个数字是装饰。但也不能反过来直接删掉下限：本机 llm_usage 实测 33 次思考态成功里
 * 有 23 次耗时超过内置默认的 20s（20–40s 档 13 次、40–60s 档 10 次），照配置生效会让它们
 * 集体变成超时失败。所以只有「这个数是人（或部署的环境变量）填的」时才让路。
 *
 * 抽成纯函数是为了让它能被单独断言，也为了让配置视图能回显同一个数字，而不是两处各写一遍规则。
 */
export function resolveRequestTimeout(
  provider: Pick<LlmProvider, "timeoutMs" | "timeoutMsExplicit">,
  thinkingSent: boolean,
): number {
  const baseTimeout = provider.timeoutMs && provider.timeoutMs > 0 ? provider.timeoutMs : DEFAULT_TIMEOUT_MS;
  if (!thinkingSent) return baseTimeout;
  return provider.timeoutMsExplicit === true ? baseTimeout : Math.max(baseTimeout, THINKING_TIMEOUT_FLOOR_MS);
}

/**
 * 上游网关的「取消」哨兵。
 *
 * 背景：部分 OpenAI 兼容网关在客户端断开 / 上游超时后，不返回错误码，而是回一条
 * 200 + `choices[0].message.content = "用户已取消"`。原样透传会让界面把它当成
 * 模型的正式回答渲染出来（用户看到 AI 说「用户已取消」，既不是他说的，也不是
 * 模型说的），并且会被记成一次成功回答——取消率永远量不出来。
 *
 * 只认**整段相等**（去掉尾部标点与空白后）：模型在长回答里解释「用户已取消」
 * 是正常内容，不能误判。
 */
const UPSTREAM_CANCEL_NOTICES = new Set([
  "用户已取消",
  "用户取消",
  "请求已取消",
  "本次请求已取消",
  "user cancelled",
  "user canceled",
  "cancelled by user",
  "canceled by user",
  "request cancelled",
  "request canceled",
  "operation cancelled",
  "operation canceled",
]);

/** 判断一段模型输出是否只是上游的「取消」提示（整段相等才算） */
export function isUpstreamCancelNotice(content: string): boolean {
  const normalized = content.trim().replace(/[。.!！?？\s]+$/g, "").toLowerCase();
  if (!normalized || normalized.length > 32) return false;
  return UPSTREAM_CANCEL_NOTICES.has(normalized);
}

/** 端点不支持 response_format 的进程级记忆（baseUrl|model -> true） */
const jsonModeUnsupported = new Set<string>();

/**
 * 端点不支持思维链参数的进程级记忆。
 *
 * `thinking` / `chat_template_kwargs` 是给部分推理模型与 vLLM 系用的，但严格的
 * OpenAI 兼容网关会把未知字段判成 400。而深度思考是**产品默认开**的：没有这层
 * 记忆，接上这类网关就等于全站 AI 一起挂，且报错只写「模型返回 HTTP 400」。
 */
const thinkingParamUnsupported = new Set<string>();

/**
 * 端点不支持 `stream_options`（OpenAI 兼容的「流式返回 usage」开关）的进程级记忆。
 *
 * 流式请求开流后无法「先 400 再去参重试」，但**开流之前**的非 2xx 仍然可以：
 * 判定只看 400/422 且错误体点名 stream_options / include_usage，命中后记住该端点，
 * 后续流式请求不再带这个字段——真实用量拿不到就记 0，绝不为了拿 usage 让整条流失败。
 */
const streamUsageUnsupported = new Set<string>();

/** 测试用：清空能力记忆 */
export function resetLlmCapabilityCache(): void {
  jsonModeUnsupported.clear();
  thinkingParamUnsupported.clear();
  streamUsageUnsupported.clear();
}

/** baseUrl 长度上限（字符）：合法端点地址远短于此值；超长输入直接拒掉（ReDoS 纵深防御）。 */
export const MAX_BASE_URL_LENGTH = 2048;

/**
 * 剥离字符串末尾的 `/`（线性时间，无回溯）。
 *
 * 原实现 `value.replace(/\/+$/, "")` 会被 CodeQL 判为多项式回溯
 * （js/polynomial-redos，llm.ts #143/#144/#145）：对「N 个 `/` 后接一个
 * 非 `/` 字符」的输入，正则引擎要在每个起始位置回溯量词长度，总步数 O(N²)
 * ——实测 N=5000 时 65ms、N=40000 时 1815ms（翻倍输入、耗时翻 4 倍）。
 * 这里用倒序单遍扫描替代，时间复杂度 O(n)，行为与原正则逐字符等价。
 */
export function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47 /* "/" */) end--;
  return value.slice(0, end);
}

/**
 * baseUrl 归一化：trim + 长度上限 + 去尾斜杠。
 * 超长抛 config 错（与各调用点「未配置」校验同口径），拒绝恶意超长输入进入后续流程。
 */
export function normalizeBaseUrl(raw: string): string {
  const trimmed = (raw ?? "").trim();
  if (trimmed.length > MAX_BASE_URL_LENGTH) {
    throw new LlmError("config", `接口地址过长（超过 ${MAX_BASE_URL_LENGTH} 字符）`);
  }
  return stripTrailingSlashes(trimmed);
}

/** baseUrl 归一化为 chat/completions 终点 */
export function chatCompletionsUrl(baseUrl: string): string {
  const trimmed = normalizeBaseUrl(baseUrl);
  if (trimmed.endsWith("/chat/completions")) return trimmed;
  return trimmed + "/chat/completions";
}

/**
 * 提取 API Key 列表（支持逗号或换行分隔的多 Key 配置池）。
 */
export function extractApiKeys(rawKey: string | null | undefined): string[] {
  if (!rawKey) return [];
  return rawKey
    .split(/[,\n]/)
    .map((k) => k.trim())
    .filter(Boolean);
}

// 掩码单个密钥：留前 3 后 4（短密钥只留尾部 2 位），空串返回空。
function maskSingleApiKey(value: string): string {
  if (!value) return "";
  if (value.length <= 8) return "****" + value.slice(-2);
  return value.slice(0, 3) + "****" + value.slice(-4);
}

/**
 * 密钥掩码：保留前 3 后 4（短密钥只留尾部 2 位），永不回显明文。
 * 支持多 Key 池：输出首 Key 掩码及备用 Key 计数。
 * 非字符串/空串统一返回空串，避免把 "null" 当成掩码展示。
 */
export function maskApiKey(key: string | null | undefined): string {
  const value = typeof key === "string" ? key.trim() : "";
  if (!value) return "";
  const parts = extractApiKeys(value);
  if (parts.length > 1) {
    const firstMask = maskSingleApiKey(parts[0]!);
    return `${firstMask} (+${parts.length - 1} 备用 Key)`;
  }
  return maskSingleApiKey(value);
}

/**
 * 校验 LLM 端点（协议 + DNS 解析后的真实 IP）。
 * 抛 LlmError(code="ssrf")，调用方无需再处理 SsrfBlockedError。
 */
export async function assertLlmEndpoint(baseUrl: string, allowPrivateNetwork = false): Promise<void> {
  let url: URL;
  try {
    url = assertUrlShape(baseUrl);
  } catch (err) {
    throw new LlmError("config", "接口地址无效：" + (err instanceof Error ? err.message : String(err)));
  }
  try {
    await resolveAndCheck(url, { ...DEFAULT_GUARD, allowPrivateNetworks: allowPrivateNetwork });
  } catch (err) {
    throw new LlmError("ssrf", err instanceof Error ? err.message : String(err));
  }
}

// 把底层错误归一化为 LlmError：SSRF 拦截按原因分流，其余按网络失败。
function llmTransportError(err: unknown): LlmError {
  if (err instanceof LlmError) return err;
  if (err instanceof SsrfBlockedError) {
    if (err.reason === "body_too_large") {
      return new LlmError("response_too_large", err.message);
    }
    if (err.reason === "timeout") return new LlmError("timeout", err.message);
    return new LlmError("ssrf", err.message);
  }
  return new LlmError("network", "模型请求失败：" + (err instanceof Error ? err.message : String(err)));
}

/** 所有 LLM 请求共用的连接级钉扎出口；fetchImpl 只用于测试注入。 */
async function requestLlmEndpoint(
  url: string,
  init: RequestInit,
  allowPrivateNetwork: boolean,
  fetchImpl?: typeof fetch,
  stream = false,
  timeoutMs?: number,
): Promise<Response> {
  if (fetchImpl) {
    await assertLlmEndpoint(url, allowPrivateNetwork);
    return fetchImpl(url, { ...init, redirect: "error" });
  }

  try {
    const headers = Object.fromEntries(
      new Headers(init.headers).entries(),
    );
    const common = {
      method: init.method,
      headers,
      body: typeof init.body === "string" ? init.body : undefined,
      signal: init.signal ?? undefined,
      allowPrivateNetworks: allowPrivateNetwork,
      allowedPorts: null,
      maxBytes: MAX_LLM_JSON_RESPONSE_BYTES,
      maxRedirects: 0,
      ...(typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs >= 0 ? { timeoutMs } : {}),
    };
    if (stream) return await safeFetchStream(url, common);

    const result = await safeFetch(url, common);
    return new Response(Buffer.from(result.body), {
      status: result.status,
      headers: result.headers,
    });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") throw err;
    throw llmTransportError(err);
  }
}

// 端点能力记忆的键：归一化后的 baseUrl + 模型名。
function capabilityKey(provider: LlmProvider): string {
  return stripTrailingSlashes(provider.baseUrl) + "|" + provider.model;
}

// 归一化模型 content：字符串原样，多段内容拼起来，其他类型返回 null。
function normalizeContent(content: unknown): string | null {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      if (typeof part === "string") parts.push(part);
      else if (part && typeof part === "object") {
        const record = part as Record<string, unknown>;
        if (typeof record.text === "string") parts.push(record.text);
      }
    }
    return parts.length > 0 ? parts.join("") : null;
  }
  return null;
}

// 归一化用量：蛇形与驼峰字段都认，非数字按 0 计。
function normalizeUsage(raw: unknown): ChatUsage {
  const usage = (raw ?? {}) as Record<string, unknown>;
  const pick = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return {
    promptTokens: pick(usage.prompt_tokens ?? usage.promptTokens),
    completionTokens: pick(usage.completion_tokens ?? usage.completionTokens),
    totalTokens: pick(usage.total_tokens ?? usage.totalTokens),
  };
}

/**
 * 「这个端点不支持 response_format」的判定词。
 *
 * 只能按**字段名**判定，不能用 `unknown field` / `unrecognized` / `extra parameter`
 * 这类泛化措辞：那条 400 说的可能是请求体里的任何字段（例如刚加上的 `thinking`、
 * `chat_template_kwargs`）。误判的后果是进程级的——`jsonModeUnsupported` 会记住
 * 这个 `baseUrl|model`，之后所有调用都静默丢掉 `response_format`，只能靠测试专用的
 * reset 清掉；表现为 JSON 解析失败率莫名升高、富化悄悄降级成启发式。
 */
const RESPONSE_FORMAT_HINT = /response[\s_-]?format|json_object|json_schema|structured_outputs/i;

/** response_format 相关的错误体判定（只在 auto + 400/422 时使用） */
function looksLikeResponseFormatRejection(detail: string): boolean {
  return RESPONSE_FORMAT_HINT.test(detail);
}

/**
 * 「这个端点拒收了思维链字段」的判定：既要点名字段，也要有拒绝措辞。
 *
 * 字段判定不能只认 `"thinking"` 这种带引号的形式：错误体是 JSON 原文，
 * 引号在文本里是 `\"`，紧邻 thinking 的其实是反斜杠。所以按「非字母数字边界」
 * 取词，并要求同一句话里出现拒绝措辞（unsupported / extra fields / key 等），
 * 避免把正文里偶然提到 thinking 的其它 400 误判成参数不支持。
 * 即使误判，去参重试失败时也不会写脏能力记忆（见 chatCompletion）。
 */
const THINKING_PARAM_FIELD =
  /chat[\s_-]?template[\s_-]?kwargs|enable[\s_-]?thinking|(?:^|[^a-z0-9])thinking(?:[^a-z0-9]|$)/i;
const PARAM_REJECTION_CUE =
  /unsupported|unrecognized|unexpected|unknown|extra|invalid|not\s+(?:allowed|permitted|supported|recognized|expected)|fields?\b|parameters?\b|props?\b|arguments?\b|keys?\b/i;

// 判断错误体是否在拒收思维链字段：既要点名字段，也要有拒绝措辞。
function looksLikeThinkingParamRejection(detail: string): boolean {
  return THINKING_PARAM_FIELD.test(detail) && PARAM_REJECTION_CUE.test(detail);
}

// 读错误体诊断片段（限 64KB、截 400 字）；超限时转超限错误，读失败返回空串。
async function readErrorDetail(res: Response): Promise<string> {
  try {
    const text = await readResponseTextLimited(res, MAX_LLM_ERROR_RESPONSE_BYTES);
    return text.slice(0, MAX_DETAIL_CHARS);
  } catch (err) {
    if (err instanceof LlmResponseTooLargeError) {
      const tooLarge = asResponseTooLargeError(err, res.status);
      if (tooLarge) throw tooLarge;
    }
    return "";
  }
}

/**
 * `Retry-After` 的等待建议上限（秒）。RFC 9110 §10.2.3 禁止发送超过 3 天的
 * HTTP-date，超过这个量级的建议按脏数据处理，不能让一次请求挂起半天。
 */
const RETRY_AFTER_MAX_SECONDS = 259_200;

/** 非负秒数形态（整数或小数，负数与 `1e3` 之类的科学计数法都不认） */
function parseRetryAfterSeconds(value: string | null): number | undefined {
  const raw = value?.trim();
  if (!raw || !/^\d+(?:\.\d+)?$/.test(raw)) return undefined;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds > RETRY_AFTER_MAX_SECONDS) return undefined;
  return Math.round(seconds * 1000);
}

/**
 * IMF-fixdate（RFC 9110 §5.6.7 的首选格式，如 `Wed, 30 Oct 2026 04:00:45 GMT`）。
 * 只认这一种形态：V8 的 `Date.parse` 对 `-5`、`1e9` 这类脏值也会返回一个数，
 * 直接端上去解析会把「读不懂的等待建议」变成一个凭空捏造的时间点。
 */
const IMF_FIXDATE = /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/i;

/**
 * 从响应头取「服务端建议的等待毫秒数」。
 *
 * 形态与优先级按 Azure OpenAI 配额文档的口径：`retry-after-ms`（毫秒）优先，
 * 其次 `retry-after` 的两种标准形态——非负秒数、HTTP 日期（按绝对时间点算）。
 * 全部解析不出来时返回 undefined，调用方退回本地退避；不要用凭空猜的等待
 * 冒充服务端意愿。
 *
 * 超过 3 天的建议按脏数据处理（RFC 9110 本就禁止发送超过 3 天的 HTTP-date），
 * 不能让一次请求因一个失智的头挂起半天。
 *
 * `now` 可注入：HTTP-date 换算的是「距今多久」，测试不能依赖真实时钟。
 */
export function parseRetryAfterMs(headers: Headers, now: number = Date.now()): number | undefined {
  const msRaw = headers.get("retry-after-ms")?.trim();
  if (msRaw && /^\d+(?:\.\d+)?$/.test(msRaw)) {
    const ms = Number(msRaw);
    if (Number.isFinite(ms) && ms <= RETRY_AFTER_MAX_SECONDS * 1000) return Math.round(ms);
  }
  const seconds = parseRetryAfterSeconds(headers.get("retry-after"));
  if (seconds !== undefined) return seconds;
  const raw = headers.get("retry-after")?.trim();
  if (!raw || !IMF_FIXDATE.test(raw)) return undefined;
  const at = Date.parse(raw);
  if (!Number.isFinite(at)) return undefined;
  const delta = Math.round(at - now);
  if (delta > RETRY_AFTER_MAX_SECONDS * 1000) return undefined;
  return Math.max(0, delta);
}

// 按状态码把 HTTP 错误转 LlmError：401/403 鉴权、429 限流（附等待建议）、其余通用。
function httpError(res: Response, detail: string, now: number = Date.now()): LlmError {
  const status = res.status;
  /**
   * 只在「这个状态码本来就值得再试」时才附上等待建议（与 isRetryableLlmCode
   * 的可重试集合对齐）：401 的 Retry-After 传下去只会诱导一次无意义的轮换。
   */
  const retryAfterMs = status === 429 || status >= 500 ? parseRetryAfterMs(res.headers, now) : undefined;
  if (status === 401 || status === 403) return new LlmError("auth", "模型鉴权失败（HTTP " + status + "）", status, detail);
  if (status === 429) return new LlmError("rate_limit", "模型限流（HTTP 429）", status, detail, retryAfterMs);
  return new LlmError("http", "模型返回 HTTP " + status, status, detail, retryAfterMs);
}

/** 合并外部 AbortSignal 与内部超时 */
function timeoutSignal(timeoutMs: number, external?: AbortSignal): { signal: AbortSignal; cleanup: () => void; timedOut: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
// 外部取消时一并取消内部控制器。
  const onAbort = () => controller.abort();
  if (external) {
    if (external.aborted) controller.abort();
    else external.addEventListener("abort", onAbort, { once: true });
  }
  return {
    signal: controller.signal,
// 本次调用是否因内部超时而取消。
    timedOut: () => timedOut,
// 清掉超时定时器并解绑外部取消监听。
    cleanup: () => {
      clearTimeout(timer);
      external?.removeEventListener("abort", onAbort);
    },
  };
}

// 拼 chat completions 请求体：模型、消息、温度、token 上限、JSON 约束与思维链参数。
function buildBody(
  provider: LlmProvider,
  opts: ChatOptions,
  useResponseFormat: boolean,
  stream: boolean,
  includeThinking = true,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: provider.model,
    messages: opts.messages,
    stream,
  };
  const temperature = opts.temperature ?? provider.temperature;
  if (typeof temperature === "number") body.temperature = temperature;
  const maxTokens = opts.maxTokens ?? provider.maxTokens;
  if (typeof maxTokens === "number" && maxTokens > 0) body.max_tokens = Math.min(maxTokens, 65_536);
  if (useResponseFormat) body.response_format = { type: "json_object" };
  if (Array.isArray(opts.tools) && opts.tools.length > 0) {
    body.tools = opts.tools;
    if (opts.toolChoice !== undefined) body.tool_choice = opts.toolChoice;
  }
  // 深度思考：部分推理网关规范使用 thinking: { type: 'enabled', budget_tokens }，
  // 同时兼容 vLLM 系的 chat_template_kwargs: { enable_thinking: true }
  if (opts.thinking === true && includeThinking) {
    const budgetTokens = 128;
    body.thinking = {
      type: "enabled",
      budget_tokens: budgetTokens,
    };
    body.chat_template_kwargs = { enable_thinking: true };
    // 部分推理网关将 reasoning_tokens 计入 max_tokens 总上限；
    // 即使传入较小的 budget_tokens，复杂 JSON 提示词下模型仍可能消耗数百至上千推理 token，
    // 因此总 max_tokens 自动在输出配额之上预留 2048 推理冗余，彻底杜绝 content 截断。
    if (typeof maxTokens === "number" && maxTokens > 0) {
      body.max_tokens = Math.min(maxTokens + Math.max(budgetTokens, 2048), 65_536);
    }
  }
  return body;
}

// 校验调用配置：缺 baseUrl 或 model 直接报 config 错。
function assertProvider(provider: LlmProvider): void {
  if (!provider || typeof provider !== "object") throw new LlmError("config", "缺少模型配置");
  if (!provider.baseUrl || !provider.baseUrl.trim()) throw new LlmError("config", "缺少接口地址（baseUrl）");
  if (!provider.model || !provider.model.trim()) throw new LlmError("config", "缺少模型名称（model）");
}

/** 单次调用（内部） */
async function callOnce(
  provider: LlmProvider,
  opts: ChatOptions,
  useResponseFormat: boolean,
  includeThinking = true,
): Promise<ChatResult> {
  assertProvider(provider);
  // 预算已耗尽：连 SSRF 预检的 DNS 都不必做，直接失败
  if (typeof opts.deadlineAt === "number" && Date.now() >= opts.deadlineAt) {
    throw new LlmError("timeout", "模型调用已超出总预算，未再发起请求");
  }
  const url = chatCompletionsUrl(provider.baseUrl);

  const baseTimeout = provider.timeoutMs && provider.timeoutMs > 0 ? provider.timeoutMs : DEFAULT_TIMEOUT_MS;
  // 思维链确实下发时才放宽超时：去参重试走的是普通请求，没必要多等 40 秒
  const naturalTimeout = resolveRequestTimeout({ timeoutMs: baseTimeout, timeoutMsExplicit: provider.timeoutMsExplicit }, opts.thinking === true && includeThinking);
  // 总预算优先：钳完只剩 0 说明截止时间已到，直接失败（不要用 1ms 超时去撞网络）
  const timeoutMs = clampToDeadline(naturalTimeout, opts.deadlineAt);
  if (timeoutMs <= 0) throw new LlmError("timeout", "模型调用已超出总预算，未再发起请求");
  const gate = timeoutSignal(timeoutMs, opts.signal);
  const fetchImpl = opts.fetchImpl;
  const startedAt = Date.now();

  try {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (provider.apiKey) headers.Authorization = "Bearer " + provider.apiKey;

    const res = await requestLlmEndpoint(url, {
      method: "POST",
      headers,
      body: JSON.stringify(buildBody(provider, opts, useResponseFormat, false, includeThinking)),
      signal: gate.signal,
    }, provider.allowPrivateNetwork === true, fetchImpl, false, timeoutMs);

    if (!res.ok) {
      const detail = await readErrorDetail(res);
      throw httpError(res, detail);
    }

    let payload: unknown;
    try {
      payload = await readJsonResponseLimited(res);
    } catch (err) {
      const tooLarge = asResponseTooLargeError(err, res.status);
      if (tooLarge) throw tooLarge;
      throw new LlmError("invalid_response", "模型响应不是合法 JSON", res.status);
    }

    const record = (payload ?? {}) as Record<string, unknown>;
    const choices = Array.isArray(record.choices) ? record.choices as Array<Record<string, unknown>> : [];
    const message = choices[0]?.message as Record<string, unknown> | undefined;
    const content = normalizeContent(message?.content);
    if (content === null) {
      throw new LlmError("invalid_response", "模型响应缺少 choices[0].message.content", res.status);
    }
    if (isUpstreamCancelNotice(content)) {
      // 网关把「取消」当正常回答返回：这不是模型内容，必须按取消处理，
      // 否则界面会显示「用户已取消」并把取消记成一次成功回答。
      throw new LlmError("cancelled", "模型调用被上游取消（网关返回了取消提示）", res.status);
    }

    let reasoningContent: string | undefined =
      typeof message?.reasoning_content === "string" ? message.reasoning_content : undefined;
    let finalContent = content;
    if (!reasoningContent && typeof finalContent === "string") {
      const thinkMatch = /<think>([\s\S]*?)<\/think>/i.exec(finalContent);
      if (thinkMatch && typeof thinkMatch[1] === "string") {
        reasoningContent = thinkMatch[1].trim();
        finalContent = finalContent.replace(/<think>[\s\S]*?<\/think>/i, "").trim();
      }
    }

    return {
      content: finalContent,
      reasoningContent,
      model: typeof record.model === "string" ? record.model : provider.model,
      usage: normalizeUsage(record.usage),
      latencyMs: Date.now() - startedAt,
      jsonModeUsed: useResponseFormat ? "response_format" : opts.json ? "prompt" : "none",
      thinkingApplied: opts.thinking === true && includeThinking,
    };
  } catch (err) {
    if (err instanceof LlmError) throw err;
    const tooLarge = asResponseTooLargeError(err);
    if (tooLarge) throw tooLarge;
    if (gate.timedOut()) throw new LlmError("timeout", "模型调用超时（" + timeoutMs + "ms）");
    if (err instanceof Error && err.name === "AbortError") throw new LlmError("network", "模型调用被取消");
    throw new LlmError("network", "模型网络请求失败：" + (err instanceof Error ? err.message : String(err)));
  } finally {
    gate.cleanup();
  }
}

let keyPoolCounter = 0;

/**
 * 单次模型执行（技术性去参重试）。
 */
async function chatCompletionSingle(provider: LlmProvider, opts: ChatOptions): Promise<ChatResult> {
  const mode: JsonMode = provider.jsonMode ?? "auto";
  const key = capabilityKey(provider);
  let useResponseFormat = opts.json === true && mode !== "prompt" && !jsonModeUnsupported.has(key);
  let includeThinking = opts.thinking === true && !thinkingParamUnsupported.has(key);

  for (;;) {
    try {
      return await callOnce(provider, opts, useResponseFormat, includeThinking);
    } catch (err) {
      const detail = err instanceof LlmError ? (err.detail ?? "") : "";
      const paramRejected =
        err instanceof LlmError && (err.status === 400 || err.status === 422);
      if (!paramRejected) throw err;

      if (useResponseFormat && mode === "auto" && looksLikeResponseFormatRejection(detail)) {
        // 记住该端点不支持，后续直接走「提示词约束」
        jsonModeUnsupported.add(key);
        useResponseFormat = false;
        continue;
      }
      if (includeThinking && looksLikeThinkingParamRejection(detail)) {
        // 先去参试一次：只有这次真成功了，才有证据说「该端点不支持思维链」。
        // 反过来（例如 400 其实是提示词过长）不把整个进程的记忆写脏，
        // 否则全站再也拿不到推理过程，界面上只表现为「伴侣不给思考」。
        const retried = await callOnce(provider, opts, useResponseFormat, false).catch(() => null);
        if (!retried) throw err;
        thinkingParamUnsupported.add(key);
        return retried;
      }
      throw err;
    }
  }
}

/**
 * 发起一次 chat completions 调用。
 *
 * 网关只做「去参」这一类技术性重试，不重试业务失败（超时/鉴权/限流/坏响应）：
 * - `response_format`：jsonMode=auto 且端点 400/422 点名不支持时，改走提示词约束；
 * - 思维链参数：严格 OpenAI 兼容网关会拒收未知字段，而去参后普通回答照常可用。
 * - 多 Key 轮询与故障转移：当 apiKey 包含多组密钥时，自动轮询；遇到 429 限流或 401 失败时无缝切换至下一可用 Key。
 */
export async function chatCompletion(provider: LlmProvider, opts: ChatOptions): Promise<ChatResult> {
  const keys = extractApiKeys(provider.apiKey);
  if (keys.length <= 1) {
    return chatCompletionSingle(provider, opts);
  }

  // 多 Key 轮询与自动故障转移
  const startIndex = Math.abs(keyPoolCounter++) % keys.length;
  let lastError: unknown;

  for (let i = 0; i < keys.length; i++) {
    const currentKey = keys[(startIndex + i) % keys.length]!;
    const providerWithKey: LlmProvider = { ...provider, apiKey: currentKey };
    try {
      return await chatCompletionSingle(providerWithKey, opts);
    } catch (err) {
      lastError = err;
      const isRecoverable =
        err instanceof LlmError &&
        (err.code === "rate_limit" || err.code === "auth" || err.code === "network" || err.code === "http");
      if (!isRecoverable || i === keys.length - 1) {
        throw err;
      }
    }
  }

  throw lastError;
}

/** SSE 分块里能取出的有用信息（正文/思维链/模型名/用量） */
interface SsePayload {
  content?: string;
  reasoning?: string;
  model?: string;
  usage?: ChatUsage;
}

/**
 * 解析一行 SSE data。
 *
 * 兼容两种思维链形态：`delta.reasoning_content`（部分推理网关）与
 * `delta.reasoning`（部分 vLLM 网关）。返回 null 表示这一行没有可用信息
 * （心跳、[DONE]、坏 JSON、纯 role 分块都在此列）。
 */
function parseSsePayload(line: string): SsePayload | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("data:")) return null;
  const data = trimmed.slice(5).trim();
  if (!data || data === "[DONE]") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  const record = (parsed ?? {}) as Record<string, unknown>;
  const out: SsePayload = {};
  if (typeof record.model === "string" && record.model) out.model = record.model;
  // 流式 usage 通常在最后一个 choices 为空的分块里；拿到之前保持 0，不估算
  if (record.usage && typeof record.usage === "object") out.usage = normalizeUsage(record.usage);
  const choices = Array.isArray(record.choices) ? (record.choices as Array<Record<string, unknown>>) : [];
  const delta = choices[0]?.delta as Record<string, unknown> | undefined;
  const content = normalizeContent(delta?.content);
  if (content) out.content = content;
  const reasoning =
    typeof delta?.reasoning_content === "string"
      ? delta.reasoning_content
      : normalizeContent(delta?.reasoning);
  if (reasoning) out.reasoning = reasoning;
  return Object.keys(out).length > 0 ? out : null;
}

/** SSE 行解析：返回增量文本；非数据行返回 null */
export function extractSseDelta(line: string): string | null {
  return parseSsePayload(line)?.content ?? null;
}

const THINK_OPEN_TAG = "<think>";
const THINK_CLOSE_TAG = "</think>";

/** 文本末尾可能只是「标签的前半截」时，先扣住等下一个分块再判定 */
function possibleTagTail(text: string): number {
  const lower = text.toLowerCase();
  for (let len = Math.min(THINK_CLOSE_TAG.length, lower.length); len > 0; len--) {
    const tail = lower.slice(-len);
    if (THINK_OPEN_TAG.startsWith(tail) || THINK_CLOSE_TAG.startsWith(tail)) return len;
  }
  return 0;
}

/**
 * 把正文里内联的 `<think>…</think>` 拆成思维链与正文。
 *
 * 非流式路径用一个正则就能剥掉；流式必须跨分块判断——标签可能被切在
 * `"<thi"` / `"nk>"` 两个分块里。所以遇到可能是标签前缀的尾巴先扣住，
 * 下一个分块到达后再定夺。结束时仍未闭合的内容按原文字面输出：
 * 宁可露出标签，也绝不吞掉模型真正说过的正文。
 */
export function createThinkTagFilter(): {
// 喂入一段增量文本，返回本次能确定的正文与思维链片段。
  push: (text: string) => { content: string; reasoning: string };
// 结束：把扣住的标签尾巴按当前状态结清后返回。
  flush: () => { content: string; reasoning: string };
} {
  let pending = "";
  let inThink = false;
  const step = (chunk: string, final: boolean): { content: string; reasoning: string } => {
    const text = pending + chunk;
    pending = "";
    let content = "";
    let reasoning = "";
    let i = 0;
    while (i < text.length) {
      if (!inThink) {
        const open = text.toLowerCase().indexOf(THINK_OPEN_TAG, i);
        if (open === -1) {
          const rest = text.slice(i);
          const hold = final ? 0 : possibleTagTail(rest);
          content += rest.slice(0, rest.length - hold);
          if (hold > 0) pending = rest.slice(rest.length - hold);
          break;
        }
        content += text.slice(i, open);
        i = open + THINK_OPEN_TAG.length;
        inThink = true;
      } else {
        const close = text.toLowerCase().indexOf(THINK_CLOSE_TAG, i);
        if (close === -1) {
          const rest = text.slice(i);
          const hold = final ? 0 : possibleTagTail(rest);
          reasoning += rest.slice(0, rest.length - hold);
          if (hold > 0) pending = rest.slice(rest.length - hold);
          break;
        }
        reasoning += text.slice(i, close);
        i = close + THINK_CLOSE_TAG.length;
        inThink = false;
      }
    }
    if (final && pending) {
      if (inThink) reasoning += pending;
      else content += pending;
      pending = "";
    }
    return { content, reasoning };
  };
  return { push: (text: string) => step(text, false), flush: () => step("", true) };
}

const STREAM_USAGE_HINT = /stream[\s_-]?options|include[\s_-]?usage/i;

/**
 * 流式调用。
 *
 * 与非流式网关共享：SSRF 预检、截止预算、鉴权头、错误归一化、思维链能力记忆。
 * 差别只有两点：
 *  - 请求带 `stream: true`，并尝试 `stream_options.include_usage` 拿真实用量；
 *    端点拒收该字段时（开流前 400/422）去参重试一次并记住，之后不再带；
 *  - 不在网关内做「去参重试思维链参数」——流已经开了，只能复用非流式调用学到的
 *    能力记忆，一开始就不带。
 */
export async function* chatStream(provider: LlmProvider, opts: ChatOptions): AsyncGenerator<LlmStreamEvent, void, unknown> {
  assertProvider(provider);
  if (typeof opts.deadlineAt === "number" && Date.now() >= opts.deadlineAt) {
    throw new LlmError("timeout", "模型流式调用已超出总预算，未再发起请求");
  }
  const url = chatCompletionsUrl(provider.baseUrl);

  const key = capabilityKey(provider);
  const thinkingSent = opts.thinking === true && !thinkingParamUnsupported.has(key);
  const baseTimeout = provider.timeoutMs && provider.timeoutMs > 0 ? provider.timeoutMs : DEFAULT_TIMEOUT_MS;
  // 与非流式同口径：思维链确实下发且超时值并非显式配置时才抬到内置下限
  const naturalTimeout = resolveRequestTimeout({ timeoutMs: baseTimeout, timeoutMsExplicit: provider.timeoutMsExplicit }, thinkingSent);
  const timeoutMs = clampToDeadline(naturalTimeout, opts.deadlineAt);
  if (timeoutMs <= 0) throw new LlmError("timeout", "模型流式调用已超出总预算，未再发起请求");
  const gate = timeoutSignal(timeoutMs, opts.signal);
  const fetchImpl = opts.fetchImpl;

  try {
    const keys = extractApiKeys(provider.apiKey);
    const chosenKey = keys.length > 0 ? keys[Math.abs(keyPoolCounter++) % keys.length] : null;
    const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "text/event-stream" };
    if (chosenKey) headers.Authorization = "Bearer " + chosenKey;

// 发一次流式请求：带 stream_options.include_usage 拿真实用量。
    const request = (includeUsage: boolean, thinkingOverride?: boolean) => {
      const body = buildBody(provider, opts, false, true, thinkingOverride !== false ? thinkingSent : false);
      if (includeUsage) body.stream_options = { include_usage: true };
      return requestLlmEndpoint(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: gate.signal,
      }, provider.allowPrivateNetwork === true, fetchImpl, true, timeoutMs);
    };

    let includeUsage = !streamUsageUnsupported.has(key);
    let res = await request(includeUsage);
    if (!res.ok) {
      const detail = await readErrorDetail(res);
      if (includeUsage && (res.status === 400 || res.status === 422) && STREAM_USAGE_HINT.test(detail)) {
        streamUsageUnsupported.add(key);
        includeUsage = false;
        res = await request(false);
      } else if (
        (res.status === 400 || res.status === 422) &&
        thinkingSent &&
        !thinkingParamUnsupported.has(key) &&
        looksLikeThinkingParamRejection(detail)
      ) {
        // P1-6（2026-12-09 全站扫描）：endpoints 拒收 thinking 参数时，流式此前
        // 直接报错（与 chatCompletion 的去参重试不对称）。开流前 400/422 还能救：
        // 去参重试一次并记住，只有真成功才有证据写记忆（与 chatCompletion 同口径）。
        thinkingParamUnsupported.add(key);
        res = await request(includeUsage, false);
      }
      if (!res.ok) throw httpError(res, await readErrorDetail(res));
    }
    if (!res.body) throw new LlmError("invalid_response", "模型未返回流式响应体", res.status);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    const filter = createThinkTagFilter();
    let sawReasoningField = false;
    let buffer = "";
    let model = provider.model;
    let usage: ChatUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
    let receivedBytes = 0;

    const pump = (payload: SsePayload): LlmStreamEvent[] => {
      const events: LlmStreamEvent[] = [];
      if (payload.model) model = payload.model;
      if (payload.usage) usage = payload.usage;
      if (payload.reasoning) {
        if (!sawReasoningField) {
          // 先到内联正文、后到 reasoning 字段（罕见）：把扣住的尾巴先结清
          const rest = filter.flush();
          if (rest.reasoning) events.push({ type: "reasoning", text: rest.reasoning });
          if (rest.content) events.push({ type: "delta", text: rest.content });
          sawReasoningField = true;
        }
        events.push({ type: "reasoning", text: payload.reasoning });
      }
      if (payload.content) {
        if (sawReasoningField) {
          events.push({ type: "delta", text: payload.content });
        } else {
          const split = filter.push(payload.content);
          if (split.reasoning) events.push({ type: "reasoning", text: split.reasoning });
          if (split.content) events.push({ type: "delta", text: split.content });
        }
      }
      return events;
    };

    /** 处理一行；stop=true 表示遇到 [DONE]，应停止读取 */
    const handleLine = (line: string): { stop: boolean; events: LlmStreamEvent[] } => {
      if (line.trim() === "data: [DONE]") return { stop: true, events: [] };
      const payload = parseSsePayload(line);
      return { stop: false, events: payload ? pump(payload) : [] };
    };

    outer: for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      receivedBytes += value.byteLength;
      if (receivedBytes > MAX_LLM_STREAM_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new LlmResponseTooLargeError(MAX_LLM_STREAM_RESPONSE_BYTES, receivedBytes);
      }
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const { stop, events } = handleLine(line);
        for (const event of events) yield event;
        if (stop) break outer;
      }
    }
    buffer += decoder.decode();
    // 最后一截可能没有换行结尾：[DONE] 或最后一个 data 分块都在这儿
    if (buffer.trim()) {
      const { events } = handleLine(buffer);
      for (const event of events) yield event;
    }

    const tail = filter.flush();
    if (tail.reasoning) yield { type: "reasoning", text: tail.reasoning };
    if (tail.content) yield { type: "delta", text: tail.content };
    yield { type: "end", model, usage, thinkingApplied: thinkingSent };
  } catch (err) {
    if (err instanceof LlmError) throw err;
    if (err instanceof SsrfBlockedError) throw llmTransportError(err);
    const tooLarge = asResponseTooLargeError(err);
    if (tooLarge) throw tooLarge;
    if (gate.timedOut()) throw new LlmError("timeout", "模型流式调用超时（" + timeoutMs + "ms）");
    if (err instanceof Error && err.name === "AbortError") throw new LlmError("network", "模型流式调用被取消");
    throw new LlmError("network", "模型流式请求失败：" + (err instanceof Error ? err.message : String(err)));
  } finally {
    gate.cleanup();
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

// 单 Key 调一次图像生成：无内置默认，缺地址或模型直接报 config 错。
async function generateImageSingle(opts: ImageGenerationOptions, key: string): Promise<ImageGenerationResult> {
  // 无内置默认：缺地址或模型必须明说，不许静默指向某个厂商
  if (!opts.baseUrl?.trim() || !opts.model?.trim()) {
    throw new LlmError("config", "未配置 AI 图像模型：请填写图像服务的接口地址与模型");
  }
  const baseUrl = normalizeBaseUrl(opts.baseUrl);
  const endpoint = baseUrl.endsWith("/images/generations") ? baseUrl : `${baseUrl}/images/generations`;
  const fetchImpl = opts.fetchImpl;
  const model = opts.model;
  const timeoutMs = opts.timeoutMs ?? 30_000;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await requestLlmEndpoint(endpoint, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        prompt: opts.prompt,
        size: opts.size || "1024x1024",
        n: opts.n || 1,
      }),
      signal: controller.signal,
    }, opts.allowPrivateNetwork === true, fetchImpl, false, timeoutMs);

    if (!res.ok) {
      const detail = await readErrorDetail(res);
      const code: LlmErrorCode =
        res.status === 401 || res.status === 403
          ? "auth"
          : res.status === 429
            ? "rate_limit"
            : res.status >= 500
              ? "http"
              : "invalid_response";
      throw new LlmError(code, `AI 图像生成失败（HTTP ${res.status}）`, res.status, detail);
    }

    const data = (await readJsonResponseLimited(res)) as Record<string, unknown>;
    const items = Array.isArray(data.data) ? (data.data as Array<Record<string, unknown>>) : [];
    const firstUrl = typeof items[0]?.url === "string" ? items[0].url : "";
    if (!firstUrl) {
      throw new LlmError("invalid_response", "AI 图像生成未返回有效图片地址");
    }

    return {
      url: firstUrl,
      revisedPrompt: typeof items[0]?.revised_prompt === "string" ? items[0].revised_prompt : undefined,
      model,
      taskId: typeof data.task_id === "string" ? data.task_id : undefined,
    };
  } catch (err) {
    if (err instanceof LlmError) throw err;
    const tooLarge = asResponseTooLargeError(err);
    if (tooLarge) throw tooLarge;
    if (err instanceof Error && err.name === "AbortError") throw new LlmError("timeout", `AI 图像生成超时（${timeoutMs}ms）`);
    throw new LlmError("network", "AI 图像生成网络失败：" + (err instanceof Error ? err.message : String(err)));
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 调用 AI 图像生成模型（内置多密钥自动轮询与故障转移）
 */
export async function generateImage(opts: ImageGenerationOptions): Promise<ImageGenerationResult> {
  const keys = extractApiKeys(opts.apiKey);
  if (keys.length === 0) {
    throw new LlmError("config", "未配置可用的 AI 密钥");
  }

  const startIndex = Math.abs(keyPoolCounter++) % keys.length;
  let lastError: unknown;

  for (let i = 0; i < keys.length; i++) {
    const currentKey = keys[(startIndex + i) % keys.length]!;
    try {
      return await generateImageSingle(opts, currentKey);
    } catch (err) {
      lastError = err;
      const isRecoverable =
        err instanceof LlmError &&
        (err.code === "rate_limit" || err.code === "auth" || err.code === "network" || err.code === "http");
      if (!isRecoverable || i === keys.length - 1) {
        throw err;
      }
    }
  }

  throw lastError;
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

// 单 Key 创建一次视频任务：503 返回队列已满，其余失败按状态码归类抛错。
async function createVideoTaskSingle(opts: VideoGenerationOptions, key: string): Promise<VideoTaskResult> {
  // 无内置默认：缺地址或模型必须明说，不许静默指向某个厂商
  if (!opts.baseUrl?.trim() || !opts.model?.trim()) {
    throw new LlmError("config", "未配置 AI 视频模型：请填写视频服务的接口地址与模型");
  }
  const baseUrl = normalizeBaseUrl(opts.baseUrl);
  const endpoint = baseUrl.endsWith("/videos") ? baseUrl : `${baseUrl}/videos`;
  const fetchImpl = opts.fetchImpl;
  const model = opts.model;
  const timeoutMs = opts.timeoutMs ?? 30_000;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await requestLlmEndpoint(endpoint, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        prompt: opts.prompt,
        seconds: opts.seconds || "5",
        mode: opts.mode || "text",
        size: opts.size || "720P",
        aspect_ratio: opts.aspectRatio || "16:9",
      }),
      signal: controller.signal,
    }, opts.allowPrivateNetwork === true, fetchImpl, false, timeoutMs);

    if (res.status === 503) {
      const errText = await readResponseTextLimited(res, MAX_LLM_ERROR_RESPONSE_BYTES);
      let msg = "视频队列已满，请稍后重试";
      try {
        const parsed = JSON.parse(errText);
        if (parsed?.message) msg = parsed.message;
      } catch {
        // 容错降级：非 JSON 错误体采用通用队列满提示
      }
      return {
        ok: false,
        status: "queue_full",
        message: msg,
        model,
      };
    }

    if (!res.ok) {
      const detail = await readErrorDetail(res);
      const code: LlmErrorCode =
        res.status === 401 || res.status === 403
          ? "auth"
          : res.status === 429
            ? "rate_limit"
            : res.status >= 500
              ? "http"
              : "invalid_response";
      throw new LlmError(code, `AI 视频生成任务创建失败（HTTP ${res.status}）`, res.status, detail);
    }

    const data = (await readJsonResponseLimited(res)) as Record<string, unknown>;
    const nestedData = (typeof data.data === "object" && data.data !== null) ? (data.data as Record<string, unknown>) : {};
    const taskId =
      (typeof data.task_id === "string" ? data.task_id : "") ||
      (typeof data.id === "string" ? data.id : "") ||
      (typeof data.taskId === "string" ? data.taskId : "") ||
      (typeof nestedData.task_id === "string" ? nestedData.task_id : "") ||
      (typeof nestedData.id === "string" ? nestedData.id : "");

    const directUrl =
      (typeof data.url === "string" ? data.url : "") ||
      (typeof nestedData.url === "string" ? nestedData.url : "");

    if (directUrl) {
      return {
        ok: true,
        taskId,
        status: "completed",
        url: directUrl,
        model,
      };
    }

    if (!taskId) {
      throw new LlmError("invalid_response", "AI 视频生成未返回有效任务 ID");
    }

    return {
      ok: true,
      taskId,
      status: "processing",
      model,
    };
  } catch (err) {
    if (err instanceof LlmError) throw err;
    const tooLarge = asResponseTooLargeError(err);
    if (tooLarge) throw tooLarge;
    if (err instanceof Error && err.name === "AbortError") throw new LlmError("timeout", `AI 视频任务创建超时（${timeoutMs}ms）`);
    throw new LlmError("network", "AI 视频任务网络失败：" + (err instanceof Error ? err.message : String(err)));
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 创建 AI 视频生成任务（内置多密钥自动轮询与故障转移）
 */
export async function createVideoTask(opts: VideoGenerationOptions): Promise<VideoTaskResult> {
  const keys = extractApiKeys(opts.apiKey);
  if (keys.length === 0) {
    throw new LlmError("config", "未配置可用的 AI 密钥");
  }

  const startIndex = Math.abs(keyPoolCounter++) % keys.length;
  let lastError: unknown;

  for (let i = 0; i < keys.length; i++) {
    const currentKey = keys[(startIndex + i) % keys.length]!;
    try {
      const res = await createVideoTaskSingle(opts, currentKey);
      if (res.status === "queue_full" && i < keys.length - 1) {
        // 当前 Key 遇到队列满，尝试下一个 Key 碰碰运气
        continue;
      }
      return res;
    } catch (err) {
      lastError = err;
      const isRecoverable =
        err instanceof LlmError &&
        (err.code === "rate_limit" || err.code === "auth" || err.code === "network" || err.code === "http");
      if (!isRecoverable || i === keys.length - 1) {
        throw err;
      }
    }
  }

  if (lastError) throw lastError;
  return {
    ok: false,
    status: "queue_full",
    message: "视频队列已满，请稍后重试",
    model: opts.model ?? "",
  };
}

/**
 * 轮询 AI 视频任务生成状态
 */
export async function pollVideoTask(opts: {
  taskId: string;
  apiKey?: string | null;
  /** 轮询端点基址（形如 https://media.example.com/poll）；不填则报 config 错误 */
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
  /** 仅系统级配置可显式允许本地或内网轮询端点。 */
  allowPrivateNetwork?: boolean | undefined;
  /** 测试注入；生产不传。 */
  fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; status: "completed" | "processing" | "failed"; url?: string; message?: string }> {
  // 无内置默认：此前硬编码的厂商轮询端点已随 Agnes 移除；缺地址或模型必须明说
  if (!opts.baseUrl?.trim() || !opts.model?.trim()) {
    throw new LlmError("config", "未配置 AI 视频轮询端点：请填写视频服务的轮询地址与模型");
  }
  const baseUrl = normalizeBaseUrl(opts.baseUrl);
  const keys = extractApiKeys(opts.apiKey);
  const key = keys[0] || "";
  const model = opts.model;
  const fetchImpl = opts.fetchImpl;
  const timeoutMs = opts.timeoutMs ?? 15_000;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const url = `${baseUrl}?video_id=${encodeURIComponent(opts.taskId)}&model_name=${encodeURIComponent(model)}`;
    const res = await requestLlmEndpoint(url, {
      method: "GET",
      headers: {
        "Authorization": `Bearer ${key}`,
      },
      signal: controller.signal,
    }, opts.allowPrivateNetwork === true, fetchImpl, false, timeoutMs);

    if (!res.ok) {
      return { ok: false, status: "failed", message: `HTTP ${res.status}` };
    }

    const data = (await readJsonResponseLimited(res)) as Record<string, unknown>;
    const nestedData = (typeof data.data === "object" && data.data !== null) ? (data.data as Record<string, unknown>) : {};
    const statusRaw = String(data.status || nestedData.status || "").toLowerCase();
    const videoUrl = String(data.url || nestedData.url || "");

    if (statusRaw === "completed" || videoUrl) {
      return { ok: true, status: "completed", url: videoUrl };
    }
    if (statusRaw === "failed" || statusRaw === "error") {
      return { ok: false, status: "failed", message: String(data.message || nestedData.message || "生成失败") };
    }

    return { ok: true, status: "processing" };
  } catch (err) {
    // 配置、SSRF、鉴权与响应契约错误不能被当成可恢复的轮询抖动。
    if (err instanceof LlmError) throw err;
    // 超限是明确的响应契约失败，不能混进“网络抖动”后无限轮询。
    const tooLarge = asResponseTooLargeError(err);
    if (tooLarge) throw tooLarge;
    // 容错降级：轮询网络抖动或超时不判定为彻底失败，仍返回 processing 允许后续重试
    return { ok: true, status: "processing", message: err instanceof Error ? err.message : String(err) };
  } finally {
    clearTimeout(timer);
  }
}

