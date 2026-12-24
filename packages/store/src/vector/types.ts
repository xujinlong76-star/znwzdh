/**
 * 向量存储适配层。
 *
 * 两种实现必须对外行为一致，因此这里先固定一组**能力契约**与**查询形态约束**。
 *
 * 实测踩到的坑（都在本文件的实现里被规避，单元测试覆盖）：
 *  1. sqlite-vec 的 vec0 虚拟表主键**必须传 BigInt**。传 JS number 会报
 *     "Only integers are allows for primary key values"（原文如此，拼写错误来自上游）。
 *  2. vec0 的 KNN 查询**必须带 LIMIT 或 `k = ?` 约束**，否则 prepare 阶段直接抛错。
 *  3. 因此不能写 "join sites on ... where embedding match ? order by distance limit N" 之外的花样；
 *     CTE + 外层 join 是安全的（已验证），但把 LIMIT 放在外层 join 之后会失败。
 *
 * 这些约束被封装在实现内部，调用方只看到 `search(query, limit)`。
 */

import { sanitizeFinite, toBlobParam } from "./codec.ts";

export interface VectorRecord {
  /** 稳定整数主键（vec0 要求）；由 idToInt 映射得到 */
  key: number;
  siteId: string;
  vector: Float32Array;
}

export interface VectorMatch {
  siteId: string;
  /**
   * 存储层**自身**的度量距离（越小越接近）。
   * sqlite-vec 的 vec0 默认是 L2，其余实现是余弦距离——不要把这里的数值
   * 直接跨实现比较或当阈值用。
   */
  distance: number;
  /**
   * 余弦相似度（-1..1，越大越接近）。
   *
   * 各实现按自己的度量换算到同一把尺子（L2: `1 - d²/2`，余弦距离: `1 - d`，
   * 前提都是向量已归一化——upsert/search 两侧都做了 normalize）。语义通道的
   * 质量闸门只认这个字段：阈值不能建立在「distance 是什么度量」的默认假设上。
   */
  similarity: number;
}

export interface VectorStore {
  readonly kind: "sqlite-vec" | "pgvector" | "memory";
  readonly dim: number;
  /** 幂等 upsert */
  upsert(records: VectorRecord[]): Promise<void>;
  remove(siteIds: string[]): Promise<void>;
  /** KNN 检索；limit 必填（vec0 硬性要求） */
  search(query: Float32Array, limit: number): Promise<VectorMatch[]>;
  /** 已索引数量 */
  count(): Promise<number>;
  clear(): Promise<void>;
  /**
   * 实现是否处于**受限降级**状态（可选）。
   *
   * 目前只有内存兜底实现会置位：它到达容量上限后停止接收新向量（否则每次检索
   * 都是 O(N×dim) 线性扫描），此时检索仍可用但召回不完整。
   * 健康检查据此如实上报——降级不该是静默的。
   */
  readonly degraded?: boolean;
  /**
   * 启动自愈三件套（可选，ADR-0009）：持久层（embeddings 表）是唯一事实源，
   * 向量索引只是它的投影。进程重启 / 换模型 / 跨进程写后，投影可能与事实源
   * 不一致，必须能自愈而不是静默污染 KNN。
   *
   * - `rehydrateIndex(entries)`：只拿轻量索引（key/siteId）与索引内条数比对，
   *   返回「是否需要在之后 rebuildVectors」。计数一致是常态，此时不读向量。
   * - `rebuildVectors(records)`：以持久层为唯一事实源全量重灌（无条件清空，
   *   持久层为 0 条时也必须清掉残留）。
   * - `rehydrate(records)`：一次性组合（计数不一致才重灌），给已有全量向量的
   *   调用方/测试用；服务端启动走两段式省内存路径。
   *
   * 同步实现（sqlite-vec）直接返回 boolean/void，异步实现（pgvector）返回
   * Promise——调用方一律 `await`，两种形态都成立。内存兜底实现不提供
   * （进程内 Map 本就随进程生灭，无跨进程残留问题）。
   */
  rehydrateIndex?(entries: Array<{ key: number; siteId: string }>): Promise<boolean> | boolean;
  rebuildVectors?(records: VectorRecord[]): Promise<void> | void;
  rehydrate?(records: VectorRecord[]): Promise<void> | void;
}

/**
 * siteId -> 稳定正整数。
 * vec0 主键是 INTEGER，而我们的 id 是业务字符串；用 FNV-1a 32 位哈希再消解冲突。
 * 用哈希而非自增，是为了保证「同一 siteId 在任何进程/任何时刻都映射到同一 key」——
 * 否则重建索引后 key 变化会污染 vec0 表。
 */
/** 余弦相似度裁剪到 [-1, 1] 并吞掉非有限值（浮点误差可能越界 1e-7，NaN 视为 0=不相似也不相斥）。 */
export function clampSimilarity(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v > 1 ? 1 : v < -1 ? -1 : v;
}

// FNV-1a 哈希站点 id 得到正整数 key（避开 0，vec0 对 0 有特殊语义）
export function hashSiteId(siteId: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < siteId.length; i++) {
    h ^= siteId.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  // 转成正数并避开 0（vec0 对 0 有特殊语义）
  const v = (h >>> 0) % 2147483646;
  return v + 1;
}

/**
 * Float32Array <-> Buffer（SQLite BLOB 存储用）。
 *
 * 写侧强制过 sanitizeFinite：否则 NaN 会被静默写进 BLOB，
 * 之后 KNN 距离全是 NaN，排序退化成插入序且不报任何错。
 */
export function vectorToBlob(v: Float32Array): Buffer {
  return toBlobParam(v);
}

/* ------------------------------------------------------------------ *
 * 插件向量业务 id（与站点向量同构；冒号前缀让 KNN 结果无歧义映射回插件）
 * ------------------------------------------------------------------ */

/** 插件向量的业务 id 前缀：vec0 / pgvector 的 site_id 列对插件存 "plugin:<slug>" */
export const PLUGIN_VECTOR_PREFIX = "plugin:";

// 插件向量业务 id：plugin:<slug>
export function pluginVectorId(slug: string): string {
  return PLUGIN_VECTOR_PREFIX + slug;
}

/** 反向映射：非插件 id（站点 UUID）返回 null，调用方据此过滤 */
export function pluginSlugFromVectorId(id: string): string | null {
  return id.startsWith(PLUGIN_VECTOR_PREFIX) ? id.slice(PLUGIN_VECTOR_PREFIX.length) : null;
}

// Buffer（SQLite BLOB）转回 Float32Array 视图
export function blobToVector(b: Buffer): Float32Array {
  return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4);
}

/**
 * L2 归一化：语义检索要求向量归一化，使余弦距离等价于点积。
 *
 * 零向量与含非有限值的向量都返回**零向量**：
 * 早期实现里 `n === 0` 时才提前返回，一旦 n 是 NaN（输入含 NaN）就会
 * 走到底把整条向量除成 NaN，污染整个 KNN 索引。
 */
export function normalize(v: Float32Array): Float32Array {
  const safe = sanitizeFinite(v);
  let n = 0;
  for (let i = 0; i < safe.length; i++) n += safe[i]! * safe[i]!;
  n = Math.sqrt(n);
  if (!Number.isFinite(n) || n === 0) return new Float32Array(safe.length);
  const out = new Float32Array(safe.length);
  for (let i = 0; i < safe.length; i++) out[i] = safe[i]! / n;
  return out;
}
