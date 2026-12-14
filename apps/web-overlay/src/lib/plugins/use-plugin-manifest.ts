'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { PluginManifestDetail } from './plugin-selection-utils'
import {
  MANIFEST_TTL_MS,
  defaultManifestFetcher,
  fetchPluginManifest,
  getCachedManifest,
  hasInFlightManifest,
  type ManifestFetcher,
} from './plugin-manifest-cache'

interface UsePluginManifestOptions {
  fetcher?: ManifestFetcher
  ttlMs?: number
}

interface UsePluginManifestResult {
  manifest: PluginManifestDetail | null
  loading: boolean
  error: Error | null
  retry: () => void
}

interface RequestSnapshot {
  slug: string | null
  data: PluginManifestDetail | null
  error: Error | null
  loading: boolean
}

/**
 * 供速览抽屉消费的主 Hook：
 * - 渲染期同步校验 5 分钟缓存，命中时首帧零延迟直出（不闪骨架屏）
 * - 悬浮预取在途时复用同一 Promise，零重复请求
 * - 快速切换不同插件时通过 cancelled 与 slug 守卫杜绝残影与竞态覆盖
 */
export function usePluginManifest(
  slug: string | null,
  options?: UsePluginManifestOptions,
): UsePluginManifestResult {
  const fetcher = options?.fetcher ?? defaultManifestFetcher
  const ttlMs = options?.ttlMs ?? MANIFEST_TTL_MS

  const [retryCount, setRetryCount] = useState(0)
  const [snapshot, setSnapshot] = useState<RequestSnapshot>(() => {
    if (!slug) {
      return { slug: null, data: null, error: null, loading: false }
    }
    const cached = getCachedManifest(slug)
    return {
      slug,
      data: cached,
      error: null,
      loading: !cached,
    }
  })

  const syncCached = slug && retryCount === 0 ? getCachedManifest(slug) : null

  useEffect(() => {
    if (!slug) {
      setSnapshot({ slug: null, data: null, error: null, loading: false })
      return
    }

    const force = retryCount > 0
    if (!force) {
      const cached = getCachedManifest(slug)
      if (cached) {
        setSnapshot({ slug, data: cached, error: null, loading: false })
        return
      }
    }

    let cancelled = false
    setSnapshot({ slug, data: null, error: null, loading: true })

    fetchPluginManifest(slug, { fetcher, ttlMs, force })
      .then((data) => {
        if (cancelled) return
        setSnapshot({ slug, data, error: null, loading: false })
      })
      .catch((err: unknown) => {
        if (cancelled) return
        const normalized = err instanceof Error ? err : new Error('加载插件清单失败')
        setSnapshot({ slug, data: null, error: normalized, loading: false })
      })

    return () => {
      cancelled = true
    }
  }, [slug, fetcher, ttlMs, retryCount])

  useEffect(() => {
    setRetryCount(0)
  }, [slug])

  const retry = useCallback(() => {
    if (!slug) return
    setRetryCount((c) => c + 1)
  }, [slug])

  if (!slug) {
    return { manifest: null, loading: false, error: null, retry }
  }

  if (syncCached) {
    return { manifest: syncCached, loading: false, error: null, retry }
  }

  if (snapshot.slug !== slug) {
    return { manifest: null, loading: true, error: null, retry }
  }

  return {
    manifest: snapshot.data,
    loading: snapshot.loading,
    error: snapshot.error,
    retry,
  }
}

interface UsePrefetchOptions {
  /** 悬浮防抖时长，默认 150ms */
  delayMs?: number
  fetcher?: ManifestFetcher
  ttlMs?: number
  disabled?: boolean
}

function isSaveDataEnabled(): boolean {
  if (typeof navigator === 'undefined') return false
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection
  return Boolean(conn?.saveData)
}

/**
 * 供 PluginCard 使用的静默悬浮预取 Hook：
 * - 鼠标悬停或键盘聚焦停留满 150ms 后才触发预取，快速扫过不浪费带宽
 * - 命中缓存或在途请求直接跳过；省流量模式下自动跳过
 * - 静默吞咽错误，不污染控制台
 */
export function usePluginManifestPrefetch(
  slug: string,
  options?: UsePrefetchOptions,
) {
  const {
    delayMs = 150,
    fetcher = defaultManifestFetcher,
    ttlMs = MANIFEST_TTL_MS,
    disabled = false,
  } = options ?? {}

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const cancelPrefetch = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const schedulePrefetch = useCallback(() => {
    if (disabled || !slug || isSaveDataEnabled()) return
    if (getCachedManifest(slug) || hasInFlightManifest(slug)) return

    cancelPrefetch()
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      fetchPluginManifest(slug, { fetcher, ttlMs }).catch(() => {
        // 静默预取失败不打扰用户
      })
    }, delayMs)
  }, [disabled, slug, cancelPrefetch, fetcher, ttlMs, delayMs])

  useEffect(() => cancelPrefetch, [cancelPrefetch, slug])

  return {
    prefetchHandlers: {
      onMouseEnter: schedulePrefetch,
      onMouseLeave: cancelPrefetch,
      onFocus: schedulePrefetch,
      onBlur: cancelPrefetch,
    },
    schedulePrefetch,
    cancelPrefetch,
  }
}
