/**
 * LLM 网关协议拼装与主入口（自 llm.ts 拆分，行为零变化）：请求体拼装、
 * 非流式 chat completions（含去参技术性重试与多 Key 故障转移）、
 * 图像/视频生成入口。媒体端点同样走 http.ts 的钉扎出口与 SSRF 校验。
 */
import { clampToDeadline } from "../deadline.ts";
import {
  DEFAULT_TIMEOUT_MS,
  LlmError,
  MAX_LLM_ERROR_RESPONSE_BYTES,
  type ChatOptions,
  type ChatResult,
  type ImageGenerationOptions,
  type ImageGenerationResult,
  type JsonMode,
  type LlmErrorCode,
  type LlmProvider,
  type VideoGenerationOptions,
  type VideoTaskResult,
} from "./types.ts";
import {
  asResponseTooLargeError,
  capabilityKey,
  chatCompletionsUrl,
  httpError,
  jsonModeUnsupported,
  normalizeBaseUrl,
  normalizeContent,
  normalizeUsage,
  readErrorDetail,
  readJsonResponseLimited,
  readResponseTextLimited,
  requestLlmEndpoint,
  resolveRequestTimeout,
  thinkingParamUnsupported,
  timeoutSignal,
} from "./http.ts";
import { extractApiKeys, isRecoverableKeyError, pickKeyPoolStartIndex } from "./keypool.ts";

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

/**
 * 判断一段模型输出是否只是上游的「取消」提示（整段相等才算）。
 *
 * 尾部标点/空白剥离不用带 `+$` 的正则：`[。.!！?？\s]+$` 对「长串 \t 后接
 * 非空白字符」的模型输出要在每个起始位置回溯量词长度，总步数 O(N²)
 *（CodeQL js/polynomial-redos，PR #604 注解 client.ts:68；与 llm-redos
 * 既有处置同型）。改为倒序单遍扫描：从末尾逐字剥掉标点与空白、遇第一个
 * 非剥离字符即停，O(n) 无回溯，与旧正则逐字符等价（等价用例见
 * llm-redos.test.ts）。
 */
export function isUpstreamCancelNotice(content: string): boolean {
  const trimmed = content.trim();
  let end = trimmed.length;
  while (end > 0) {
    const ch = trimmed[end - 1]!;
    if (!"。.!！?？".includes(ch) && !/\s/.test(ch)) break;
    end -= 1;
  }
  const normalized = trimmed.slice(0, end).toLowerCase();
  if (!normalized || normalized.length > 32) return false;
  return UPSTREAM_CANCEL_NOTICES.has(normalized);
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

// 拼 chat completions 请求体：模型、消息、温度、token 上限、JSON 约束与思维链参数。
export function buildBody(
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
export function assertProvider(provider: LlmProvider): void {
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
  const startIndex = pickKeyPoolStartIndex(keys.length);
  let lastError: unknown;

  for (let i = 0; i < keys.length; i++) {
    const currentKey = keys[(startIndex + i) % keys.length]!;
    const providerWithKey: LlmProvider = { ...provider, apiKey: currentKey };
    try {
      return await chatCompletionSingle(providerWithKey, opts);
    } catch (err) {
      lastError = err;
      const isRecoverable = isRecoverableKeyError(err);
      if (!isRecoverable || i === keys.length - 1) {
        throw err;
      }
    }
  }

  throw lastError;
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

  const startIndex = pickKeyPoolStartIndex(keys.length);
  let lastError: unknown;

  for (let i = 0; i < keys.length; i++) {
    const currentKey = keys[(startIndex + i) % keys.length]!;
    try {
      return await generateImageSingle(opts, currentKey);
    } catch (err) {
      lastError = err;
      const isRecoverable = isRecoverableKeyError(err);
      if (!isRecoverable || i === keys.length - 1) {
        throw err;
      }
    }
  }

  throw lastError;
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

  const startIndex = pickKeyPoolStartIndex(keys.length);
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
      const isRecoverable = isRecoverableKeyError(err);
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
