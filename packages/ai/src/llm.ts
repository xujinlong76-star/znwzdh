/**
 * 统一大模型网关（全仓唯一 LLM HTTP 出口）—— barrel 再导出。
 *
 * 设计约束（与拆分前一致）：
 *
 *  1. **唯一出口。** 除本网关模块（本文件与 `llm/` 目录）外，仓库内不得出现
 *     `/chat/completions` 字面量（守卫测试 `apps/api/test/llm-gateway-guard.test.ts`
 *     会扫描源码）。好处：超时、鉴权、JSON 模式兼容、错误归一化只维护一份。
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
 *
 * 拆分结构（2026-12-07，行为零变化）：
 *  - `llm/types.ts`   类型、错误类与响应上限常量；
 *  - `llm/http.ts`    限长读取、SSRF 校验与钉扎出口、错误归一化、能力记忆；
 *  - `llm/keypool.ts` 多 Key 提取/掩码/轮询；
 *  - `llm/client.ts`  协议拼装、非流式主入口、图像/视频生成；
 *  - `llm/stream.ts`  SSE 解析与流式主入口。
 * 本文件只做显式再导出，公共导出面与拆分前逐字一致。
 */
export {
  LlmError,
  LlmResponseTooLargeError,
  MAX_LLM_ERROR_RESPONSE_BYTES,
  MAX_LLM_JSON_RESPONSE_BYTES,
  MAX_LLM_STREAM_RESPONSE_BYTES,
  type ChatContentPart,
  type ChatMessage,
  type ChatOptions,
  type ChatResult,
  type ChatUsage,
  type ImageGenerationOptions,
  type ImageGenerationResult,
  type JsonMode,
  type LlmErrorCode,
  type LlmProvider,
  type LlmStreamEvent,
  type VideoGenerationOptions,
  type VideoTaskResult,
} from "./llm/types.ts";
export {
  MAX_BASE_URL_LENGTH,
  THINKING_TIMEOUT_FLOOR_MS,
  assertLlmEndpoint,
  chatCompletionsUrl,
  normalizeBaseUrl,
  parseRetryAfterMs,
  resetLlmCapabilityCache,
  resolveRequestTimeout,
  stripTrailingSlashes,
} from "./llm/http.ts";
export { extractApiKeys, maskApiKey } from "./llm/keypool.ts";
export {
  chatCompletion,
  createVideoTask,
  generateImage,
  isUpstreamCancelNotice,
  pollVideoTask,
} from "./llm/client.ts";
export { chatStream, createThinkTagFilter, extractSseDelta } from "./llm/stream.ts";
