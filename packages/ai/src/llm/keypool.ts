/**
 * LLM Key 池（自 llm.ts 拆分，行为零变化）：多 Key 提取、掩码、轮询起点与
 * 可恢复错误判定。轮询计数器为模块级状态，语义与拆分前一致。
 */
import { LlmError } from "./types.ts";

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

let keyPoolCounter = 0;

/** 多 Key 轮询起点：每次调用推进一次计数器（与拆分前 `keyPoolCounter++ % n` 等价）。 */
export function pickKeyPoolStartIndex(count: number): number {
  return Math.abs(keyPoolCounter++) % count;
}

/** 从 Key 池轮询取一个 Key；池为空返回 null（流式路径用）。 */
export function pickPooledKey(keys: string[]): string | null {
  return keys.length > 0 ? keys[pickKeyPoolStartIndex(keys.length)]! : null;
}

/** 该错误是否值得换下一个 Key 重试（限流/鉴权/网络/HTTP 5xx 类）。 */
export function isRecoverableKeyError(err: unknown): boolean {
  return (
    err instanceof LlmError &&
    (err.code === "rate_limit" || err.code === "auth" || err.code === "network" || err.code === "http")
  );
}
