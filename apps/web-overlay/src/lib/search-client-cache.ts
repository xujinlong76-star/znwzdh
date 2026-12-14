/**
 * 客户端 0ms 瞬时搜索结果 LRU 缓存（SWR 语义，零外部依赖）。
 *
 * 解决用户在搜索框中反复退格、重开搜索窗或点击最近搜索时重复等待 200ms 防抖 + 网络 RTT 的卡顿感：
 *   - 64 条 LRU 上限，60 秒 TTL；
 *   - 命中缓存立即 0ms 渲染，同时由调用方决定是否静默后台刷新；
 *   - 纯函数可单测，内存占用极小。
 */
import type { HubSearchResult } from '@/lib/navhub-api'

interface CacheEntry {
  result: HubSearchResult
  savedAt: number
}

const DEFAULT_MAX_ENTRIES = 64
const DEFAULT_TTL_MS = 60_000

export class SearchClientCache {
  private map = new Map<string, CacheEntry>()
  private readonly maxEntries: number
  private readonly ttlMs: number

  constructor(opts?: { maxEntries?: number; ttlMs?: number }) {
    this.maxEntries = opts?.maxEntries ?? DEFAULT_MAX_ENTRIES
    this.ttlMs = opts?.ttlMs ?? DEFAULT_TTL_MS
  }

  static buildKey(query: string, scopeCategory?: string | null): string {
    const normQ = query.trim().toLowerCase().replace(/\s+/g, ' ')
    const normCat = (scopeCategory || '').trim().toLowerCase()
    return `${normQ}||${normCat}`
  }

  get(key: string, nowMs = Date.now()): HubSearchResult | null {
    const entry = this.map.get(key)
    if (!entry) return null
    if (nowMs - entry.savedAt > this.ttlMs) {
      this.map.delete(key)
      return null
    }
    // LRU 刷新至尾部
    this.map.delete(key)
    this.map.set(key, entry)
    return entry.result
  }

  set(key: string, result: HubSearchResult, nowMs = Date.now()): void {
    if (!key) return
    if (this.map.has(key)) this.map.delete(key)
    this.map.set(key, { result, savedAt: nowMs })
    if (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value
      if (oldest !== undefined) this.map.delete(oldest)
    }
  }

  clear(): void {
    this.map.clear()
  }

  get size(): number {
    return this.map.size
  }
}

/** 全局搜索面板共用单例缓存 */
export const sharedSearchCache = new SearchClientCache()
