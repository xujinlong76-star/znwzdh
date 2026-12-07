/**
 * 统一共享缓存与限流窗口抽象（Wave 1 §1 原子化与过期清扫闭环）：
 *   - Lite（SQLite）模式默认 MemoryCacheStore（零外部依赖，有界 LRU）；
 *   - Standard（PG）多副本模式默认 DbKvCacheStore（基于 system_states 表，
 *     单 SQL 原子窗口计数 + 单 SQL setIfAbsent + updated_at 存 expiresAt，
 *     配合 data-retention.task.ts 定时清扫，彻底消除咨询锁热点与表膨胀）。
 */
import type { Repository } from "@navhub/store";

export const CACHE_STORE_KEY_PREFIX = "cache:v1:";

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
  /** 读取固定窗口当前计数值（不自增，供登录锁前置只读判定用） */
  peekWindowCount?(key: string, windowMs: number): Promise<number>;
  /** 清空固定窗口计数（供登录成功后解封用） */
  resetWindow?(key: string, windowMs: number): Promise<void>;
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

  async peekWindowCount(key: string, windowMs: number): Promise<number> {
    const cutoff = Date.now() - windowMs;
    const prev = (this.windows.get(key) ?? []).filter((ts) => ts > cutoff);
    if (prev.length === 0) this.windows.delete(key);
    else this.windows.set(key, prev);
    return prev.length;
  }

  async resetWindow(key: string): Promise<void> {
    this.windows.delete(key);
  }
}

/**
 * 基于 system_states 表的原子共享缓存（SQLite/PG 双模可用）：
 * - setIfAbsent / incrementWindow 均走单条原子 SQL（零咨询锁、零多往返事务）；
 * - 所有写入把 expiresAt 落在 updated_at 列，data-retention 任务可直接按前缀+过期时间批删。
 */
export class DbKvCacheStore implements CacheStore {
  private readonly repo: Repository;
  private readonly prefix: string;
  private readonly fallback = new MemoryCacheStore(500);

  constructor(repo: Repository, prefix = CACHE_STORE_KEY_PREFIX) {
    this.repo = repo;
    this.prefix = prefix;
  }

  private fullKey(key: string): string {
    return `${this.prefix}${key}`.slice(0, 240);
  }

  private windowDbKey(key: string, windowMs: number, now = Date.now()): string {
    const bucket = Math.floor(now / Math.max(1000, windowMs));
    return this.fullKey(`rl:${key}:${bucket}`);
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
    const expiresAt = Date.now() + ttlMs;
    try {
      await this.repo.setSystemStateWithExpiry(this.fullKey(key), { value, expiresAt }, expiresAt);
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
    const now = Date.now();
    const expiresAt = now + ttlMs;
    const full = this.fullKey(key);
    try {
      return await this.repo.claimSystemStateUntil(full, { value: true, expiresAt }, expiresAt, now);
    } catch {
      return this.fallback.setIfAbsent(key, ttlMs);
    }
  }

  async incrementWindow(key: string, windowMs: number, max: number): Promise<{ allowed: boolean; count: number }> {
    const now = Date.now();
    const full = this.windowDbKey(key, windowMs, now);
    const expiresAt = now + Math.max(1000, windowMs) * 2;
    try {
      return await this.repo.incrementSystemStateWindow(full, max, expiresAt, now);
    } catch {
      return this.fallback.incrementWindow(key, windowMs, max);
    }
  }

  async peekWindowCount(key: string, windowMs: number): Promise<number> {
    const now = Date.now();
    const full = this.windowDbKey(key, windowMs, now);
    try {
      const raw = await this.repo.getSystemState<unknown>(full);
      if (typeof raw === "number" && Number.isFinite(raw)) return raw;
      if (typeof raw === "string" && /^\d+$/.test(raw)) return Number(raw);
      return 0;
    } catch {
      return this.fallback.peekWindowCount(key, windowMs);
    }
  }

  async resetWindow(key: string, windowMs: number): Promise<void> {
    const now = Date.now();
    await this.fallback.resetWindow(key);
    await this.repo.deleteSystemState(this.windowDbKey(key, windowMs, now)).catch(() => {});
  }
}

export function createCacheStore(repo: Repository, dialect: string, maxEntries = 1000): CacheStore {
  if (dialect === "pg") return new DbKvCacheStore(repo);
  return new MemoryCacheStore(maxEntries);
}
