/**
 * /api/search 的进程内短时缓存（匿名 GET）。
 *
 * 为什么需要（2026-12-11 线上实测，见 maintenance/site-perf-search-1211.md）：
 * 中枢本身不慢（tookMs 254–1019ms），慢的是每次现查 DNS + 新建 TCP 连接的
 * web→中枢链路，健康查询也要 5–10s，刚好顶着 10s 超时来回横跳 502/504。
 * 重复查询（用户重试、热门词、翻页）占大头，短时缓存直接免掉整条链路。
 *
 * 安全边界：
 * - 键就是完整查询串（含 userId/anonId 等个性化参数，天然分键）；
 * - 只缓存 200 响应，错误与非 200 一律不进缓存；
 * - 降级响应不进缓存：语义超时/熔断时中枢以 200 返回词法结果并带
 *   degradedChannels / channelTimings.semanticDegraded 标记，若缓存
 *   20s，故障恢复后仍回放降级结果（线64 缺口一）；
 * - TTL 20s，与中枢 /api/search 的 max-age=20 对齐，不引入比中枢更旧的数据；
 * - 调用方（app/api/search/route.ts）不向中枢转发 Cookie/身份头，中枢侧看到的
 *   永远是匿名请求，共享缓存不会串个性化结果；
 * - 上限 200 条 FIFO 淘汰，内存有界；进程内缓存，多实例各自独立，无一致性承诺。
 */
export const SEARCH_CACHE_TTL_MS = 20_000
export const SEARCH_CACHE_MAX_ENTRIES = 200

/** 响应体是否带语义降级标记（中枢 degradedChannels / semanticDegraded） */
export function isDegradedSearchBody(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false
  const record = body as Record<string, unknown>
  if (Array.isArray(record.degradedChannels) && record.degradedChannels.length > 0) return true
  const timings = record.channelTimings
  if (timings && typeof timings === 'object') {
    const degraded = (timings as Record<string, unknown>).semanticDegraded
    if (typeof degraded === 'string' && degraded.length > 0) return true
  }
  return false
}

interface SearchCacheEntry {
  at: number
  body: unknown
}

export class SearchResponseCache {
  private readonly map = new Map<string, SearchCacheEntry>()

  constructor(
    private readonly ttlMs: number = SEARCH_CACHE_TTL_MS,
    private readonly maxEntries: number = SEARCH_CACHE_MAX_ENTRIES,
  ) {}

  get(key: string, now: number = Date.now()): unknown | undefined {
    const entry = this.map.get(key)
    if (!entry) return undefined
    if (now - entry.at > this.ttlMs) {
      this.map.delete(key)
      return undefined
    }
    return entry.body
  }

  set(key: string, body: unknown, now: number = Date.now()): void {
    // 降级标记双认（degradedChannels 非空或 semanticDegraded 有值）：
    // 任一命中即不存，且不污染已有正常条目（降级复写直接丢弃）。
    if (isDegradedSearchBody(body)) return
    if (!this.map.has(key) && this.map.size >= this.maxEntries) {
      const oldest = this.map.keys().next()
      if (!oldest.done) this.map.delete(oldest.value)
    }
    this.map.set(key, { at: now, body })
  }

  get size(): number {
    return this.map.size
  }
}

export const searchResponseCache = new SearchResponseCache()
