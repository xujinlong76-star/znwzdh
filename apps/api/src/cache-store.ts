/**
 * 统一共享缓存与限流窗口抽象（Wave 3 P2-1）：
 *   - Lite 模式默认 MemoryCacheStore（零外部依赖，有界 LRU）；
 *   - Standard（PG）多副本模式默认 DbKvCacheStore（基于 system_states 表，跨副本共享限流与 24h 负缓存）。
 */
import type { Repository } from "@navhub/store";

export interface CacheStore {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T, ttlMs: number): Promise<void>;
  delete(key: string): Promise<void>;
  /**
   * 原子仅不存在时写入（供防重放 nonce、半开单探针锁与分布式去重使用）：
   * 成功占坑返回 true，已存在且未过期返回 false。
   */
  setIfAbsent(key: string, ttlMs: number): Promise<boolean>;
  /**
   * 固定时间窗口限流计数器：在 windowMs 内最多允许 max 次；
   * 返回 { allowed, count }。
   */
  incrementWindow(key: string, windowMs: number, max: number): Promise<{ allowed: boolean; count: number }>;
}

interface MemEntry {
  value: unknown;
  expiresAt: number;
}

export class MemoryCacheStore implements CacheStore {
  private readonly maxEntries: number;
  private readonly entries = new Map<string, MemEntry>();
  private readonly windows = new Map<string, number[]>();

  constructor(maxEntries = 1000) {
    this.maxEntries = Math.max(1, maxEntries);
  }

  async get<T>(key: string): Promise<T | undefined> {
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    if (hit.expiresAt <= Date.now()) {
      this.entries.delete(key);
      return undefined;
    }
    this.entries.delete(key);
    this.entries.set(key, hit);
    return hit.value as T;
  }

  async set<T>(key: string, value: T, ttlMs: number): Promise<void> {
    if (ttlMs <= 0) {
      this.entries.delete(key);
      return;
    }
    if (this.entries.has(key)) this.entries.delete(key);
    this.entries.set(key, { value, expiresAt: Date.now() + ttlMs });
    if (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
  }

  async delete(key: string): Promise<void> {
    this.entries.delete(key);
  }

  async setIfAbsent(key: string, ttlMs: number): Promise<boolean> {
    if (ttlMs <= 0) return false;
    const hit = this.entries.get(key);
    if (hit && hit.expiresAt > Date.now()) return false;
    await this.set(key, true, ttlMs);
    return true;
  }

  async incrementWindow(key: string, windowMs: number, max: number): Promise<{ allowed: boolean; count: number }> {
    const now = Date.now();
    const cutoff = now - windowMs;
    const prev = (this.windows.get(key) ?? []).filter((ts) => ts > cutoff);
    if (prev.length >= max) {
      this.windows.set(key, prev);
      return { allowed: false, count: prev.length };
    }
    prev.push(now);
    this.windows.set(key, prev);
    if (this.windows.size > this.maxEntries * 2) {
      for (const [k, stamps] of this.windows.entries()) {
        if (stamps.every((ts) => ts <= cutoff)) this.windows.delete(k);
        if (this.windows.size <= this.maxEntries) break;
      }
      if (this.windows.size > this.maxEntries * 2) {
        const oldest = this.windows.keys().next().value;
        if (oldest !== undefined) this.windows.delete(oldest);
      }
    }
    return { allowed: true, count: prev.length };
  }
}

/**
 * 基于 system_states 表的轻量共享缓存（SQLite/PG 双模可用），
 * 无需外部 Redis 即可在 Standard 多副本之间共享负缓存与限流窗口。
 */
export class DbKvCacheStore implements CacheStore {
  private readonly repo: Repository;
  private readonly prefix: string;
  private readonly fallback = new MemoryCacheStore(500);

  constructor(repo: Repository, prefix = "cache:v1:") {
    this.repo = repo;
    this.prefix = prefix;
  }

  private fullKey(key: string): string {
    return `${this.prefix}${key}`.slice(0, 240);
  }

  async get<T>(key: string): Promise<T | undefined> {
    const mem = await this.fallback.get<T>(key);
    if (mem !== undefined) return mem;
    try {
      const parsed = await this.repo.getSystemState<MemEntry>(this.fullKey(key));
      if (!parsed || typeof parsed.expiresAt !== "number" || parsed.expiresAt <= Date.now()) {
        await this.repo.deleteSystemState(this.fullKey(key)).catch(() => {});
        return undefined;
      }
      const remTtl = parsed.expiresAt - Date.now();
      await this.fallback.set(key, parsed.value, Math.min(remTtl, 30_000));
      return parsed.value as T;
    } catch {
      return undefined;
    }
  }

  async set<T>(key: string, value: T, ttlMs: number): Promise<void> {
    await this.fallback.set(key, value, ttlMs);
    if (ttlMs <= 0) return;
    try {
      await this.repo.setSystemState(this.fullKey(key), { value, expiresAt: Date.now() + ttlMs });
    } catch {
      // 共享缓存写入失败静默降级为进程内缓存，不阻断主请求
    }
  }

  async delete(key: string): Promise<void> {
    await this.fallback.delete(key);
    await this.repo.deleteSystemState(this.fullKey(key)).catch(() => {});
  }

  async setIfAbsent(key: string, ttlMs: number): Promise<boolean> {
    if (ttlMs <= 0) return false;
    const full = this.fullKey(key);
    try {
      return await this.repo.withTransaction(async () => {
        await this.repo.acquireAdvisoryXactLock(`cache:nx:${full}`);
        const existing = await this.repo.getSystemState<MemEntry>(full);
        if (existing && typeof existing.expiresAt === "number" && existing.expiresAt > Date.now()) {
          return false;
        }
        await this.repo.setSystemState(full, { value: true, expiresAt: Date.now() + ttlMs });
        return true;
      });
    } catch {
      return this.fallback.setIfAbsent(key, ttlMs);
    }
  }

  async incrementWindow(key: string, windowMs: number, max: number): Promise<{ allowed: boolean; count: number }> {
    const now = Date.now();
    const bucket = Math.floor(now / Math.max(1000, windowMs));
    const dbKey = `rl:${key}:${bucket}`;
    const full = this.fullKey(dbKey);
    try {
      return await this.repo.withTransaction(async () => {
        await this.repo.acquireAdvisoryXactLock(`cache:rl:${full}`);
        const parsed = await this.repo.getSystemState<{ count?: number; expiresAt?: number }>(full);
        const count = parsed && typeof parsed.count === "number" ? parsed.count : 0;
        if (count >= max) return { allowed: false, count };
        await this.repo.setSystemState(full, {
          count: count + 1,
          expiresAt: now + windowMs * 2,
        });
        return { allowed: true, count: count + 1 };
      });
    } catch {
      return this.fallback.incrementWindow(key, windowMs, max);
    }
  }
}

export function createCacheStore(repo: Repository, dialect: string, maxEntries = 1000): CacheStore {
  if (dialect === "pg") return new DbKvCacheStore(repo);
  return new MemoryCacheStore(maxEntries);
}
