/**
 * LLM 供应商级熔断器（Phase B AI Gateway v2）：
 *  - 键按 `baseUrl::model` 粒度隔离，主模型开路时零延迟跳过直达健康备用池；
 *  - 冷却到期进入半开状态时启用单探针锁（tryAcquireProbe），防止高并发惊群打穿恢复中的上游。
 */

export interface CircuitState {
  failures: number;
  openedUntil: number;
  lastError: string | null;
}

export function providerBreakerKey(provider: { baseUrl?: string | null; model?: string | null }): string {
  const base = (provider.baseUrl ?? "default").trim().replace(/\/+$/, "").toLowerCase();
  const model = (provider.model ?? "unknown").trim().toLowerCase();
  return `${base}::${model}`;
}

export class LlmCircuitBreaker {
  private readonly threshold: number;
  private readonly cooldownMs: number;
  private readonly states = new Map<string, CircuitState>();
  private readonly halfOpenProbing = new Set<string>();

  constructor(options: { threshold?: number; cooldownMs?: number } = {}) {
    this.threshold = Math.max(1, options.threshold ?? 5);
    this.cooldownMs = Math.max(1000, options.cooldownMs ?? 60_000);
  }

  isOpen(providerKey: string, now = Date.now()): boolean {
    const s = this.states.get(providerKey);
    if (!s) return false;
    if (s.openedUntil > now) return true;
    return false;
  }

  /**
   * 检查候选是否可放行：
   *  - 闭合态直接放行；
   *  - 开路冷却期直接拦截；
   *  - 冷却已到期（半开态）：仅允许 1 个并发探针通过，其余请求立即跳过转向备用池，防止惊群。
   */
  tryAcquire(providerKey: string, now = Date.now()): { allowed: boolean; halfOpenProbe: boolean } {
    const s = this.states.get(providerKey);
    if (!s) return { allowed: true, halfOpenProbe: false };
    if (s.openedUntil > now) return { allowed: false, halfOpenProbe: false };
    if (s.openedUntil > 0) {
      if (this.halfOpenProbing.has(providerKey)) {
        return { allowed: false, halfOpenProbe: false };
      }
      this.halfOpenProbing.add(providerKey);
      return { allowed: true, halfOpenProbe: true };
    }
    return { allowed: true, halfOpenProbe: false };
  }

  releaseProbe(providerKey: string): void {
    this.halfOpenProbing.delete(providerKey);
  }

  recordSuccess(providerKey: string): void {
    this.halfOpenProbing.delete(providerKey);
    this.states.delete(providerKey);
  }

  recordFailure(providerKey: string, errorMessage?: string, now = Date.now()): { opened: boolean; failures: number } {
    this.halfOpenProbing.delete(providerKey);
    const prev = this.states.get(providerKey) ?? { failures: 0, openedUntil: 0, lastError: null };
    const failures = prev.failures + 1;
    const opened = failures >= this.threshold;
    this.states.set(providerKey, {
      failures,
      openedUntil: opened ? now + this.cooldownMs : 0,
      lastError: errorMessage ? errorMessage.slice(0, 160) : prev.lastError,
    });
    return { opened, failures };
  }

  snapshot(now = Date.now()): Record<string, { failures: number; open: boolean; retryAfterMs: number; lastError: string | null }> {
    const out: Record<string, { failures: number; open: boolean; retryAfterMs: number; lastError: string | null }> = {};
    for (const [k, s] of this.states.entries()) {
      const rem = Math.max(0, s.openedUntil - now);
      out[k] = { failures: s.failures, open: rem > 0, retryAfterMs: rem, lastError: s.lastError };
    }
    return out;
  }

  reset(): void {
    this.states.clear();
    this.halfOpenProbing.clear();
  }
}

export const defaultLlmBreaker = new LlmCircuitBreaker({
  threshold: Number(process.env.NAVHUB_LLM_BREAKER_THRESHOLD ?? 5) || 5,
  cooldownMs: Number(process.env.NAVHUB_LLM_BREAKER_COOLDOWN_MS ?? 60_000) || 60_000,
});

export function openCircuitCount(now = Date.now()): number {
  let count = 0;
  for (const s of Object.values(defaultLlmBreaker.snapshot(now))) {
    if (s.open) count++;
  }
  return count;
}
