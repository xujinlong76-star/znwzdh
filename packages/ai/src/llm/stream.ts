/**
 * LLM 网关流式层（自 llm.ts 拆分，行为零变化）：SSE 行解析、内联
 * <think> 标签跨分块过滤与 chatStream 主入口。与非流式共享 http.ts 的
 * SSRF 预检、截止预算、错误归一化与端点能力记忆。
 */
import { clampToDeadline } from "../deadline.ts";
import { SsrfBlockedError } from "../ssrf.ts";
import {
  DEFAULT_TIMEOUT_MS,
  LlmError,
  LlmResponseTooLargeError,
  MAX_LLM_STREAM_RESPONSE_BYTES,
  type ChatOptions,
  type ChatUsage,
  type LlmProvider,
  type LlmStreamEvent,
} from "./types.ts";
import {
  asResponseTooLargeError,
  capabilityKey,
  chatCompletionsUrl,
  httpError,
  llmTransportError,
  looksLikeThinkingParamRejection,
  normalizeContent,
  normalizeUsage,
  readErrorDetail,
  requestLlmEndpoint,
  resolveRequestTimeout,
  streamUsageUnsupported,
  thinkingParamUnsupported,
  timeoutSignal,
} from "./http.ts";
import { assertProvider, buildBody } from "./client.ts";
import { extractApiKeys, pickPooledKey } from "./keypool.ts";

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
    const chosenKey = pickPooledKey(keys);
    const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "text/event-stream" };
    if (chosenKey) headers.Authorization = "Bearer " + chosenKey;

// 发一次流式请求：带 stream_options.include_usage 拿真实用量。
    // thinkingOverride=false：端点拒收思维链参数时去参重试一次（与 chatCompletion 同口径）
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
