/**
 * LLM 网关 HTTP 层（自 llm.ts 拆分，行为零变化）：限长读取、端点 SSRF 校验与
 * 连接级钉扎出口、错误归一化、Retry-After 解析、超时信号与端点能力记忆。
 * thinking 超时下限（resolveRequestTimeout）与 timeoutSignal 同属请求时序，
 * 一并放这里，避免 client 反向依赖 stream。
 */
import {
  DEFAULT_GUARD,
  SsrfBlockedError,
  assertUrlShape,
  resolveAndCheck,
  safeFetch,
  safeFetchStream,
} from "../ssrf.ts";
import {
  DEFAULT_TIMEOUT_MS,
  LlmError,
  LlmResponseTooLargeError,
  MAX_DETAIL_CHARS,
  MAX_LLM_ERROR_RESPONSE_BYTES,
  MAX_LLM_JSON_RESPONSE_BYTES,
  type ChatUsage,
  type LlmProvider,
} from "./types.ts";

/** 边读边计数；超限立即 cancel reader，绝不先无界缓冲再截断。 */
export async function readResponseTextLimited(res: Response, maxBytes: number): Promise<string> {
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
export async function readJsonResponseLimited(res: Response): Promise<unknown> {
  return JSON.parse(await readResponseTextLimited(res, MAX_LLM_JSON_RESPONSE_BYTES)) as unknown;
}

// 超限错误转 LlmError（response_too_large），不是超限返回 null。
export function asResponseTooLargeError(err: unknown, status?: number): LlmError | null {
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
 * 能力记忆上界（2026-12-14 安全残留 A2-8）：键是 baseUrl|model，来源含
 * 管理端/个人配置，进程级 Set 无界增长会被大量不同端点配置撑爆内存。
 * 512 条远超真实端点数；超限按插入序淘汰最旧（被淘汰端点下次请求会
 * 重新走一遍 400 去参重试，代价一次往返，不改变正确性）。
 */
export const MAX_CAPABILITY_CACHE_ENTRIES = 512;

export class BoundedCapabilitySet extends Set<string> {
  override add(key: string): this {
    if (!this.has(key)) {
      while (this.size >= MAX_CAPABILITY_CACHE_ENTRIES) {
        const oldest = this.values().next().value;
        if (oldest === undefined) break;
        this.delete(oldest);
      }
    }
    return super.add(key);
  }
}

/** 端点不支持 response_format 的进程级记忆（baseUrl|model -> true） */
export const jsonModeUnsupported = new BoundedCapabilitySet();

/**
 * 端点不支持思维链参数的进程级记忆。
 *
 * `thinking` / `chat_template_kwargs` 是给部分推理模型与 vLLM 系用的，但严格的
 * OpenAI 兼容网关会把未知字段判成 400。而深度思考是**产品默认开**的：没有这层
 * 记忆，接上这类网关就等于全站 AI 一起挂，且报错只写「模型返回 HTTP 400」。
 */
export const thinkingParamUnsupported = new BoundedCapabilitySet();

/**
 * 端点是否拒收了思维链字段：既要点名字段，也要有拒绝措辞（live-sync 原 llm.ts 语义）。
 * 字段判定不能只认带引号的 "thinking"：错误体是 JSON 原文，引号写成 \"，
 * 紧邻 thinking 的是反斜杠，因此按「非字母数字边界」取词。
 * 同一句还要出现拒绝措辞，避免把正文里偶然提到 thinking 的其它 400 误判。
 */
const THINKING_PARAM_FIELD =
  /chat[\s_-]?template[\s_-]?kwargs|enable[\s_-]?thinking|(?:^|[^a-z0-9])thinking(?:[^a-z0-9]|$)/i;
const PARAM_REJECTION_CUE =
  /unsupported|unrecognized|unexpected|unknown|extra|invalid|not\s+(?:allowed|permitted|supported|recognized|expected)|fields?\b|parameters?\b|props?\b|arguments?\b|keys?\b/i;

export function looksLikeThinkingParamRejection(detail: string): boolean {
  return THINKING_PARAM_FIELD.test(detail) && PARAM_REJECTION_CUE.test(detail);
}

/**
 * 端点不支持 `stream_options`（OpenAI 兼容的「流式返回 usage」开关）的进程级记忆。
 *
 * 流式请求开流后无法「先 400 再去参重试」，但**开流之前**的非 2xx 仍然可以：
 * 判定只看 400/422 且错误体点名 stream_options / include_usage，命中后记住该端点，
 * 后续流式请求不再带这个字段——真实用量拿不到就记 0，绝不为了拿 usage 让整条流失败。
 */
export const streamUsageUnsupported = new BoundedCapabilitySet();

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
export function llmTransportError(err: unknown): LlmError {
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

/** safeFetch 守卫参数：LLM 总时限沿用调用方预算，DNS 解析单独限时。 */
export function llmGuardOptions(init: RequestInit, allowPrivateNetwork: boolean, stream: boolean, timeoutMs?: number) {
  return {
    method: init.method,
    headers: Object.fromEntries(new Headers(init.headers).entries()),
    body: typeof init.body === "string" ? init.body : undefined,
    signal: init.signal ?? undefined,
    allowPrivateNetworks: allowPrivateNetwork,
    allowedPorts: null,
    maxBytes: MAX_LLM_JSON_RESPONSE_BYTES,
    maxRedirects: 0,
    dnsTimeoutMs: DEFAULT_GUARD.timeoutMs,
    ...(stream ? {} : { timeoutMs: timeoutMs && timeoutMs > 0 ? timeoutMs : DEFAULT_GUARD.timeoutMs }),
  };
}

/** 所有 LLM 请求共用的连接级钉扎出口；fetchImpl 只用于测试注入。 */
export async function requestLlmEndpoint(
  url: string,
  init: RequestInit,
  allowPrivateNetwork: boolean,
  fetchImpl?: typeof fetch,
  stream = false,
  timeoutMs?: number,
): Promise<Response> {
  if (fetchImpl) {
    // SSRF-28：注入式 fetch 绕过连接钉扎——先 assertLlmEndpoint 做一次性
    // DNS 检查，再走原生 fetch，校验与连接之间存在 TOCTOU 窗口。只允许测试
    // 注入：非测试运行时传入即抛错，不让未钉扎的 fetch 被带进线上调用。
    if (process.env.VITEST !== "true" && process.env.NODE_ENV !== "test") {
      throw new LlmError("network", "fetchImpl 仅测试注入可用");
    }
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
    // 外部 signal 主动取消（含调用方 deadline）必须原样上抛：
    // 归一化成 network 会让上层把它当成可重试的网络抖动（live-sync 语义）。
    if (err instanceof Error && err.name === "AbortError") throw err;
    throw llmTransportError(err);
  }
}

// 端点能力记忆的键：归一化后的 baseUrl + 模型名。
export function capabilityKey(provider: LlmProvider): string {
  return stripTrailingSlashes(provider.baseUrl) + "|" + provider.model;
}

// 归一化模型 content：字符串原样，多段内容拼起来，其他类型返回 null。
export function normalizeContent(content: unknown): string | null {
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
export function normalizeUsage(raw: unknown): ChatUsage {
  const usage = (raw ?? {}) as Record<string, unknown>;
  const pick = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return {
    promptTokens: pick(usage.prompt_tokens ?? usage.promptTokens),
    completionTokens: pick(usage.completion_tokens ?? usage.completionTokens),
    totalTokens: pick(usage.total_tokens ?? usage.totalTokens),
  };
}

// 读错误体诊断片段（限 64KB、截 400 字）；超限时转超限错误，读失败返回空串。
export async function readErrorDetail(res: Response): Promise<string> {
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
export function httpError(res: Response, detail: string, now: number = Date.now()): LlmError {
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

/**
 * 单次模型调用的定时器时长上限（10 分钟）。
 *
 * timeoutMs 的来源是 provider 配置（管理员可填的 timeoutMs），直通
 * setTimeout 时一个天文数字就能把定时器与在途连接钉住数周
 * （CodeQL js/resource-exhaustion，PR #604 注解 http.ts:340）。
 * 10 分钟远在思考态下限 60s 与默认 20s 之上，端到端总预算另有
 * Deadline 钳制；超限按上限执行，不改变任何正常配置的行为。
 */
export const MAX_REQUEST_TIMEOUT_MS = 600_000;

/**
 * 超时钳制唯一口径：非有限/负数按 0（立即超时），超上限钳到上限。
 * 条件表达式而非 Math.min：CodeQL js/resource-exhaustion 只认守卫分支
 * （见 timeoutSignal 注释）。媒体端点（图像/视频/轮询）与 chat 共用，
 * 不许再有裸 setTimeout(timeoutMs) 直通配置值（A2-8）。
 */
export function clampTimeoutMs(timeoutMs: number): number {
  const flooredTimeoutMs = Math.floor(timeoutMs);
  return !Number.isFinite(flooredTimeoutMs) || flooredTimeoutMs < 0
    ? 0
    : flooredTimeoutMs > MAX_REQUEST_TIMEOUT_MS ? MAX_REQUEST_TIMEOUT_MS : flooredTimeoutMs;
}

/** 合并外部 AbortSignal 与内部超时 */
export function timeoutSignal(timeoutMs: number, external?: AbortSignal): { signal: AbortSignal; cleanup: () => void; timedOut: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;
  // 非有限/负数按 0（立即超时）处理，与 setTimeout 的既有语义一致；
  // 超上限钳到上限。钳制在本函数内做，调用方传什么都不直达定时器。
  // 钳制写成条件表达式而非重赋值/Math.min：CodeQL js/resource-exhaustion
  // 2.20.2 起不把 `if (x > MAX) x = MAX` 与 Math.min 认作上限守卫
  // （github/codeql#22848/#23219），上一轮重赋值钳制行为正确却仍被报
  // （PR #604 check-run 149406753153）；条件表达式的守卫分支才被认账。
  // 内联钳制不走 clampTimeoutMs：CodeQL 只认本函数内的守卫分支（见上）；
  // 两处口径必须一致，llm-capability-bound.test.ts 钉住 clampTimeoutMs 边界。
  const flooredTimeoutMs = Math.floor(timeoutMs);
  const boundedTimeoutMs =
    !Number.isFinite(flooredTimeoutMs) || flooredTimeoutMs < 0
      ? 0
      : flooredTimeoutMs > MAX_REQUEST_TIMEOUT_MS ? MAX_REQUEST_TIMEOUT_MS : flooredTimeoutMs;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, boundedTimeoutMs);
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
