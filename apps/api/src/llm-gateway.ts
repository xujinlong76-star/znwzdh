/**
 * 统一 AI Gateway 层（Phase B AI Gateway v2）：
 *   1. 候选级供应商健康熔断器（下沉至 callLlm/callLlmStream 轮换循环，主模型开路自动直达健康备用池 + 半开单探针锁）；
 *   2. 可选短 TTL 响应缓存（复用 CacheStore，避免重复请求打穿配额）；
 *   3. 统一串联同步与流式：缓存命中 -> reserveLlmQuota -> callLlm/callLlmStream -> settleLlmQuota。
 */
import type { ChatMessage, ChatResult, LlmStreamEvent } from "@navhub/ai";
import { LlmError } from "@navhub/ai";
import type { AppContext } from "./context.ts";
import { MemoryCacheStore, type CacheStore } from "./cache-store.ts";
import { llmProviderReadyAny, resolveLlm, type ResolvedLlm } from "./llm-config.ts";
import { reserveLlmQuota, settleLlmQuota } from "./llm-quota.ts";
import { callLlm, callLlmStream } from "./llm-usage.ts";
import {
  LlmCircuitBreaker,
  defaultLlmBreaker,
  openCircuitCount,
  providerBreakerKey,
  type CircuitState,
} from "./llm-breaker.ts";

export { LlmCircuitBreaker, defaultLlmBreaker, openCircuitCount, providerBreakerKey, type CircuitState };

const defaultGatewayCache = new MemoryCacheStore(500);

export interface LlmGatewayCallOptions {
  scenario: string;
  identity: string | null;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  json?: boolean;
  thinking?: boolean;
  signal?: AbortSignal;
  deadlineAt?: number;
  cacheKey?: string;
  cacheTtlMs?: number;
  cache?: CacheStore;
  breaker?: LlmCircuitBreaker | null;
  resolvedLlm?: ResolvedLlm;
}

export type LlmGatewayResult =
  | { ok: true; res: ChatResult; cached: boolean; llm: ResolvedLlm }
  | {
      ok: false;
      degraded: "unconfigured" | "quota" | "circuit_open" | "error";
      llm: ResolvedLlm;
      quotaInfo?: { scope: string; metric: string; limit: number; used: number; retryAfterSeconds: number };
      error?: string;
    };

export async function invokeLlmGateway(ctx: AppContext, opts: LlmGatewayCallOptions): Promise<LlmGatewayResult> {
  const llm = opts.resolvedLlm ?? (await resolveLlm(ctx, opts.identity));
  const cache = opts.cache ?? defaultGatewayCache;
  const breaker = opts.breaker === undefined ? defaultLlmBreaker : opts.breaker;

  if (opts.cacheKey && opts.cacheTtlMs && opts.cacheTtlMs > 0) {
    const cached = await cache.get<ChatResult>(opts.cacheKey);
    if (cached) {
      return { ok: true, res: cached, cached: true, llm };
    }
  }

  if (!llmProviderReadyAny(llm)) {
    return { ok: false, degraded: "unconfigured", llm };
  }

  const quota = await reserveLlmQuota(ctx, opts.identity, { source: llm.source });
  if (!quota.ok) {
    return {
      ok: false,
      degraded: "quota",
      llm,
      quotaInfo: {
        scope: quota.error.scope,
        metric: quota.error.metric,
        limit: quota.error.limit,
        used: quota.error.used,
        retryAfterSeconds: Math.max(1, Math.ceil(quota.error.retryAfterMs / 1000)),
      },
    };
  }

  try {
    const res = await callLlm(ctx, llm, {
      scenario: opts.scenario,
      identity: opts.identity,
      messages: opts.messages,
      temperature: opts.temperature,
      maxTokens: opts.maxTokens,
      ...(opts.json !== undefined ? { json: opts.json } : {}),
      ...(opts.thinking !== undefined ? { thinking: opts.thinking } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
      deadlineAt: opts.deadlineAt,
      breaker,
    });
    if (opts.cacheKey && opts.cacheTtlMs && opts.cacheTtlMs > 0) {
      await cache.set(opts.cacheKey, res, opts.cacheTtlMs);
    }
    return { ok: true, res, cached: false, llm };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isCircuit = err instanceof LlmError && (err.code as string) === "circuit_open";
    return { ok: false, degraded: isCircuit ? "circuit_open" : "error", llm, error: msg };
  } finally {
    await settleLlmQuota(ctx, quota.hold);
  }
}

export type LlmGatewayStreamInit =
  | {
      ok: true;
      llm: ResolvedLlm;
      stream: AsyncGenerator<LlmStreamEvent, void, unknown>;
      settle: () => Promise<void>;
    }
  | {
      ok: false;
      degraded: "unconfigured" | "quota";
      llm: ResolvedLlm;
      quotaInfo?: { scope: string; metric: string; limit: number; used: number; retryAfterSeconds: number };
    };

/**
 * 流式统一网关入口（供 Copilot / Ask 等 SSE 路由使用）：
 * 统一执行解析 -> 配额预留 -> 带候选级熔断与分跳预算的 callLlmStream，调用方在 finally 中调 settle()。
 */
export async function invokeLlmGatewayStream(
  ctx: AppContext,
  opts: Omit<LlmGatewayCallOptions, "json" | "cacheKey" | "cacheTtlMs" | "cache">,
): Promise<LlmGatewayStreamInit> {
  const llm = opts.resolvedLlm ?? (await resolveLlm(ctx, opts.identity));
  if (!llmProviderReadyAny(llm)) {
    return { ok: false, degraded: "unconfigured", llm };
  }
  const quota = await reserveLlmQuota(ctx, opts.identity, { source: llm.source });
  if (!quota.ok) {
    return {
      ok: false,
      degraded: "quota",
      llm,
      quotaInfo: {
        scope: quota.error.scope,
        metric: quota.error.metric,
        limit: quota.error.limit,
        used: quota.error.used,
        retryAfterSeconds: Math.max(1, Math.ceil(quota.error.retryAfterMs / 1000)),
      },
    };
  }
  let settled = false;
  const settle = async () => {
    if (settled) return;
    settled = true;
    await settleLlmQuota(ctx, quota.hold);
  };
  const stream = callLlmStream(ctx, llm, {
    scenario: opts.scenario,
    identity: opts.identity,
    messages: opts.messages,
    temperature: opts.temperature,
    maxTokens: opts.maxTokens,
    ...(opts.thinking !== undefined ? { thinking: opts.thinking } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
    deadlineAt: opts.deadlineAt,
    breaker: opts.breaker,
  });
  return { ok: true, llm, stream, settle };
}

export function llmGatewayStats() {
  return {
    breakers: defaultLlmBreaker.snapshot(),
  };
}
