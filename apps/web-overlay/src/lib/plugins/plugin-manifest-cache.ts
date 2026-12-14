import { fetchPluginDetail } from '@/lib/navhub-api'
import {
  buildManifestDetailFromHubPlugin,
  type PluginManifestDetail,
} from './plugin-selection-utils'

export const MANIFEST_TTL_MS = 5 * 60 * 1000 // 5 分钟 TTL
const MAX_CACHE_ENTRIES = 50

export type ManifestFetcher = (slug: string) => Promise<PluginManifestDetail>

interface CacheEntry {
  data: PluginManifestDetail
  expiresAt: number
}

const manifestCache = new Map<string, CacheEntry>()
const inFlightRequests = new Map<string, Promise<PluginManifestDetail>>()

/** 默认通过全站 /api/plugins/:slug BFF 拉取插件详情并构建标准化清单树 */
export const defaultManifestFetcher: ManifestFetcher = async (slug) => {
  const res = await fetchPluginDetail(slug)
  if (!res?.plugin) {
    throw new Error('未能加载插件清单，请稍后重试')
  }
  return buildManifestDetailFromHubPlugin(res.plugin)
}

/** 同步读取未过期缓存（供渲染阶段首帧直出，彻底消除骨架屏白闪） */
export function getCachedManifest(
  slug: string,
  now: number = Date.now(),
): PluginManifestDetail | null {
  const entry = manifestCache.get(slug)
  if (!entry) return null

  if (now >= entry.expiresAt) {
    manifestCache.delete(slug)
    return null
  }

  // 刷新 LRU 顺序
  manifestCache.delete(slug)
  manifestCache.set(slug, entry)
  return entry.data
}

/** 写入缓存并维护 LRU 容量上限（50 条） */
export function setCachedManifest(
  slug: string,
  data: PluginManifestDetail,
  ttlMs: number = MANIFEST_TTL_MS,
  now: number = Date.now(),
): void {
  if (manifestCache.has(slug)) {
    manifestCache.delete(slug)
  } else if (manifestCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = manifestCache.keys().next().value
    if (oldestKey !== undefined) {
      manifestCache.delete(oldestKey)
    }
  }

  manifestCache.set(slug, {
    data,
    expiresAt: now + ttlMs,
  })
}

/** 检查某个插件当前是否已有在途请求 */
export function hasInFlightManifest(slug: string): boolean {
  return inFlightRequests.has(slug)
}

/**
 * 拉取插件清单（内置 5 分钟 TTL 缓存 + 并发请求去重）：
 * - 鼠标悬浮预取尚未返回时点击卡片，复用同一个 Promise，绝不发重复 HTTP 请求
 * - 失败结果绝不入缓存，立即释放去重锁以便重试
 */
export function fetchPluginManifest(
  slug: string,
  options?: {
    fetcher?: ManifestFetcher
    ttlMs?: number
    force?: boolean
  },
): Promise<PluginManifestDetail> {
  const {
    fetcher = defaultManifestFetcher,
    ttlMs = MANIFEST_TTL_MS,
    force = false,
  } = options ?? {}

  if (!force) {
    const cached = getCachedManifest(slug)
    if (cached) {
      return Promise.resolve(cached)
    }
  }

  const existingRequest = inFlightRequests.get(slug)
  if (existingRequest) {
    return existingRequest
  }

  const request = fetcher(slug)
    .then((data) => {
      setCachedManifest(slug, data, ttlMs)
      return data
    })
    .finally(() => {
      inFlightRequests.delete(slug)
    })

  inFlightRequests.set(slug, request)
  return request
}

/** 按需失效单个插件缓存 */
export function invalidatePluginManifest(slug: string): void {
  manifestCache.delete(slug)
}

/** 清空全部缓存与在途映射（供测试隔离或状态重置） */
export function clearPluginManifestCache(): void {
  manifestCache.clear()
  inFlightRequests.clear()
}
