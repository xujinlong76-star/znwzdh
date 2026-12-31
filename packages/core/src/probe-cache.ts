/**
 * 探活结果缓存 + HTTP 条件请求。
 *
 * 为什么需要：体检与 AI 平替会对同一批 URL 反复发完整 GET——一次自愈最多
 * 4 个候选 × N 个诊断，一轮「全部体检」更是把整包样本重测一遍。绝大多数
 * 站点几小时内不会变，重复请求既慢又给对方添麻烦（也更容易被判成爬虫）。
 *
 * 设计取舍：
 *   - **缓存文件而不是数据库表**。缓存是可再生数据，丢了只会慢一次，
 *     不值得为它引入 DDL 迁移（本仓 SQLite/PG 双方言，加表要维护两套 DDL）。
 *     工业界的链接检查器（lychee 的 `.lycheecache`）同样用文件缓存。
 *   - **条件请求优先**：命中缓存不等于不发请求，而是带 `If-None-Match` /
 *     `If-Modified-Since`；对端回 304 就复用判定并续期。这样既拿到「没变」
 *     的事实，又只花一个头部往返。
 *   - **TTL 按结论分档**：健康站点 7 天，死链 12 小时，未能验证 1 小时——
 *     越是「没测准」的结论越要尽快重测，避免把一次抖动长期当成事实。
 *   - **写入原子**：先写 `.tmp` 再 `rename`，进程被杀也不会留下半个 JSON
 *     （本机曾因磁盘满把源文件写成 0 字节，教训在案）。
 */
import { fileStore } from "./file-store.ts";
import type { ProbeOutcome, ProbeOutcomeKind } from "./probe-policy.ts";

export interface ProbeCacheEntry {
  /** 规范化后的 URL（缓存键） */
  url: string;
  kind: ProbeOutcomeKind;
  status?: number;
  reason: string;
  /** 对端给的校验器，用于下次条件请求 */
  etag?: string;
  lastModified?: string;
  /** 最后一次「确认有效」的时间（304 也会刷新它） */
  checkedAt: number;
}

export interface ProbeCacheOptions {
  /** 最多保留多少条（按 checkedAt LRU 淘汰） */
  maxEntries: number;
  /** 注入时钟，测试用 */
  now: () => number;
}

const DAY = 24 * 60 * 60 * 1000;

/**
 * TTL 分档：越不确定的结论越快过期。
 * `ok` 给 7 天是因为「健康」最不容易变、且重测成本最高；
 * `server-error` / `unverified` 给 1 小时是因为它们只描述「某一刻没测准」。
 */

/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

export const PROBE_CACHE_TTL_MS: Record<ProbeOutcomeKind, number> = {
  ok: 7 * DAY,
  blocked: DAY,
  parked: DAY,
  dead: 12 * 60 * 60 * 1000,
  unverified: 60 * 60 * 1000,
  "server-error": 60 * 60 * 1000,
};

/** 规范化缓存键：协议/主机小写、去 hash、去尾斜杠（保留 query，因为它是资源标识的一部分） */
export function probeCacheKey(rawUrl: string): string {
  const raw = rawUrl.trim();
  try {
    const u = new URL(raw);
    u.hash = "";
    u.protocol = u.protocol.toLowerCase();
    u.hostname = u.hostname.toLowerCase();
    if (u.pathname.length > 1 && u.pathname.endsWith("/")) u.pathname = u.pathname.replace(/\/+$/, "");
    return u.toString();
  } catch {
    return raw.toLowerCase();
  }
}

// 取某类探活结论的缓存 TTL（毫秒）；未知类型按 unverified 的 1 小时算
export function cacheTtlMs(kind: ProbeOutcomeKind): number {
  return PROBE_CACHE_TTL_MS[kind] ?? PROBE_CACHE_TTL_MS.unverified;
}

/** 容忍的时钟偏差：checkedAt 超前超过它视为脏数据（时钟回拨/跨机拷贝/手改） */
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

// 缓存条目是否仍在 TTL 内；过期须带条件头重测。
// checkedAt 非有限或明显在未来时一律不新鲜：负年龄恒 < TTL 会让结论
// （ok 7 天 / dead 12 小时本应过期）被冻结到未来时间 + TTL，永不重测。
export function isFresh(entry: ProbeCacheEntry, now: number): boolean {
  if (!Number.isFinite(entry.checkedAt) || !Number.isFinite(now)) return false;
  const age = now - entry.checkedAt;
  return age >= -MAX_CLOCK_SKEW_MS && age < cacheTtlMs(entry.kind);
}

/** 命中未过期缓存时该带的请求头：没有校验器就返回空对象（只能走完整 GET） */
export function conditionalHeaders(entry: ProbeCacheEntry | null | undefined): Record<string, string> {
  const headers: Record<string, string> = {};
  if (!entry) return headers;
  if (entry.etag) headers["If-None-Match"] = entry.etag;
  if (entry.lastModified) headers["If-Modified-Since"] = entry.lastModified;
  return headers;
}

/** 命中率观测：命中/未命中/304 续期各计一次，供指标端点导出 */
export interface ProbeCacheStats {
  hits: number;
  misses: number;
  revalidations: number;
}

export interface ProbeCacheStore {
  /** 只读计数快照（进程内累计，重启清零） */
  stats(): ProbeCacheStats;
  /** 查缓存。`fresh` 为 false 表示「有记录但已过期」，此时应带条件头重测 */
  lookup(rawUrl: string): { entry: ProbeCacheEntry; fresh: boolean } | null;
  /** 记录一次新结论（写入后由 flush 落盘） */
  record(rawUrl: string, outcome: ProbeOutcome, validators?: { etag?: string | null; lastModified?: string | null }): ProbeCacheEntry;
  /** 对端回 304：沿用旧结论，只把 checkedAt 续期 */
  markRevalidated(rawUrl: string): void;
  /** 落盘（原子替换） */
  flush(): Promise<void>;
  readonly size: number;
  /** 清空（含落盘），测试与运维用 */
  clear(): Promise<void>;
}

interface CacheFile {
  version: 1;
  entries: Record<string, ProbeCacheEntry>;
}

// 校验从磁盘读回的 JSON 是否为合法的缓存文件（version=1 且 entries 为非数组对象）
function isCacheFile(value: unknown): value is CacheFile {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<CacheFile>;
  return v.version === 1 && !!v.entries && typeof v.entries === "object" && !Array.isArray(v.entries);
}

/**
 * 逐条校验落盘条目，丢弃不合规的（不整包采用）。
 * 语义损坏（未知 kind、checkedAt 非有限/在未来、字段类型错、键与 url 不一致）
 * 若整包采用，会经 lookup 跳过真实探活、或经 304 续期把脏结论洗白续期；
 * 缓存可再生，丢弃脏条目只多测一次。重建时用 setOwnRecordValue 防 __proto__ 键丢失。
 */
function sanitizeEntries(raw: Record<string, ProbeCacheEntry>, now: number): Record<string, ProbeCacheEntry> {
  const clean: Record<string, ProbeCacheEntry> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const e = value as Partial<ProbeCacheEntry>;
    if (e.url !== key) continue;
    if (typeof e.kind !== "string" || !(e.kind in PROBE_CACHE_TTL_MS)) continue;
    if (typeof e.reason !== "string") continue;
    if (typeof e.checkedAt !== "number" || !Number.isFinite(e.checkedAt)) continue;
    if (e.checkedAt < 0 || e.checkedAt > now + MAX_CLOCK_SKEW_MS) continue;
    if (e.status !== undefined && (typeof e.status !== "number" || !Number.isFinite(e.status))) continue;
    if (e.etag !== undefined && typeof e.etag !== "string") continue;
    if (e.lastModified !== undefined && typeof e.lastModified !== "string") continue;
    setOwnRecordValue(clean, key, e as ProbeCacheEntry);
  }
  return clean;
}

/**
 * 打开（或创建）文件缓存。
 *
 * 损坏文件不抛错：缓存是可再生的，读坏了就当空缓存重建，
 * 让体检继续跑——比因为一个缓存文件把整个面板打挂强。
 */
export async function openProbeCache(
  file: string,
  options: Partial<ProbeCacheOptions> = {},
): Promise<ProbeCacheStore> {
  const opts: ProbeCacheOptions = { maxEntries: 5000, now: () => Date.now(), ...options };
  let entries: Record<string, ProbeCacheEntry> = {};
  let dirty = false;
  const counters: ProbeCacheStats = { hits: 0, misses: 0, revalidations: 0 };

  try {
    const text = await fileStore().read(file);
    const parsed: unknown = JSON.parse(text);
    if (isCacheFile(parsed)) entries = sanitizeEntries(parsed.entries, opts.now());
  } catch {
    entries = {};
  }

    // 条目超上限时按 checkedAt 淘汰最久没被确认的条目（LRU）
  function evictIfNeeded(): void {
    const keys = Object.keys(entries);
    if (keys.length <= opts.maxEntries) return;
    // LRU：最久没被确认的条目先淘汰
    keys
      .sort((a, b) => (entries[a]?.checkedAt ?? 0) - (entries[b]?.checkedAt ?? 0))
      .slice(0, keys.length - opts.maxEntries)
      .forEach((key) => {
        delete entries[key];
      });
  }

  const store: ProbeCacheStore = {
    // 返回命中/未命中/304 续期计数的快照
    stats() {
      return { ...counters };
    },
    // 查缓存：未命中计 misses 返回 null；命中计 hits，fresh 为 false 表示已过期
    lookup(rawUrl) {
      const key = probeCacheKey(rawUrl);
      const entry = entries[key];
      if (!entry) {
        counters.misses += 1;
        return null;
      }
      counters.hits += 1;
      return { entry, fresh: isFresh(entry, opts.now()) };
    },
    // 记录一次新探活结论（只写内存，须 flush 才落盘）
    record(rawUrl, outcome, validators) {
      const key = probeCacheKey(rawUrl);
      const entry: ProbeCacheEntry = {
        url: key,
        kind: outcome.kind,
        ...(outcome.status !== undefined ? { status: outcome.status } : {}),
        reason: outcome.reason,
        ...(validators?.etag ? { etag: validators.etag } : {}),
        ...(validators?.lastModified ? { lastModified: validators.lastModified } : {}),
        checkedAt: opts.now(),
      };
      setOwnRecordValue(entries, key, entry);
      evictIfNeeded();
      dirty = true;
      return entry;
    },
    // 对端回 304：沿用旧结论，只把 checkedAt 续期
    markRevalidated(rawUrl) {
      const key = probeCacheKey(rawUrl);
      const entry = entries[key];
      if (!entry) return;
      counters.revalidations += 1;
      setOwnRecordValue(entries, key, { ...entry, checkedAt: opts.now() });
      dirty = true;
    },
    // 脏数据落盘（原子替换）；无改动直接返回
    async flush() {
      if (!dirty) return;
      const payload: CacheFile = { version: 1, entries };
      // 目录创建、临时文件 + 改名、失败清理都在注入的实现里（见 file-store.ts）；
      // core 不再直接依赖 node:fs。
      await fileStore().writeAtomic(file, JSON.stringify(payload));
      dirty = false;
    },
    // 当前缓存条目数
    get size() {
      return Object.keys(entries).length;
    },
    // 清空全部缓存条目并落盘
    async clear() {
      entries = {};
      dirty = true;
      await store.flush();
    },
  };

  return store;
}
