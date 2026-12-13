'use client'

/**
 * 站点平替（同类替代）异步拉取 Hook。
 *
 * 数据源是中枢的洛伦兹双曲流形推荐 `GET /api/hub/rank/alternatives/{id}?limit=N`：
 * 返回 `hits[]`（site + geodesicDistance + alternativeScore + sameCategory）与
 * `semanticAvailable`。语义向量不可用时中枢会退化成同分类热门，这里把两种情况
 * 收敛成 strategy 一并交给 UI——**不能把兜底结果伪装成语义相似度**。
 *
 * 设计要点：
 * - 内存缓存（5 分钟 TTL，与后端 Cache-Control: max-age=300 对齐；上限 100 条 FIFO）：
 *   连跳平替再「返回上一站」时零请求、零骨架屏。
 * - 同 key 请求合并：预取与弹窗前后脚打同一接口时只发一次。
 * - 首帧同步读缓存：命中预取时首帧就有数据，不会闪一帧骨架屏。
 * - requestKey 判定：切到未缓存的站点时首帧直接进骨架屏，绝不残留上一站的旧列表。
 * - error + retry()：失败不写缓存，点重试清缓存重发。
 * - 省流量模式（saveData）下跳过静默预取。
 */

import { useCallback, useEffect, useRef, useState } from 'react'

/** 平替条目：已把中枢字段裁剪成 UI 需要的形状 */
export interface AlternativeSite {
  id: string
  title: string
  url: string
  description?: string
  icon?: string | null
  tags: string[]
  pricing?: '免费' | '开源免费' | 'Freemium' | '付费'
  /** 0–1 的平替综合分（中枢 alternativeScore），UI 里按百分比展示 */
  score: number
  /** 洛伦兹流形测地线距离，越小越近 */
  distance: number
  /** 中枢判定是否同分类（兜底信号之一） */
  sameCategory: boolean
}

/** semantic_manifold = 语义流形推荐；category_fallback = 语义不可用时的同分类热门兜底 */
export type AlternativesStrategy = 'semantic_manifold' | 'category_fallback'

interface CacheEntry {
  items: AlternativeSite[]
  strategy: AlternativesStrategy
  expiresAt: number
}

const CACHE_TTL = 5 * 60 * 1000
/** 长会话挂着页面时，缓存不能只增不减 */
const MAX_CACHE_ENTRIES = 100

const cache = new Map<string, CacheEntry>()
/**
 * 同一 key 的进行中请求：预取和弹窗 Hook 经常前后脚打同一接口（hover 后立刻点开），
 * 合并成一个 Promise，避免同一次交互发两三个重复请求。
 */
const pending = new Map<string, Promise<CacheEntry>>()

function buildCacheKey(siteId: string, limit: number): string {
  return `${siteId}:${limit}`
}

/** 取未过期缓存；过期项顺手删除，避免 Map 里长期留死条目 */
function getFreshCacheEntry(key: string): CacheEntry | null {
  const entry = cache.get(key)
  if (!entry) return null
  if (Date.now() >= entry.expiresAt) {
    cache.delete(key)
    return null
  }
  return entry
}

/** 写入并做 FIFO 淘汰（Map 迭代顺序即插入顺序） */
function setCacheEntry(key: string, entry: CacheEntry): void {
  if (!cache.has(key) && cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest) cache.delete(oldest)
  }
  cache.set(key, entry)
}

/** 中枢 facets.pricing 数组 → 中文定价标签（取第一个可识别的） */
function toPricing(facets: unknown): AlternativeSite['pricing'] {
  const list = (facets as { pricing?: unknown } | null)?.pricing
  if (!Array.isArray(list)) return undefined
  for (const raw of list) {
    const v = String(raw).toLowerCase()
    if (v === 'open-source') return '开源免费'
    if (v === 'free') return '免费'
    if (v === 'freemium') return 'Freemium'
    if (v === 'paid') return '付费'
  }
  return undefined
}

/** 解析中枢响应；坏条目（缺 id/url）直接丢弃，不让脏数据进 UI */
function parsePayload(payload: unknown): Omit<CacheEntry, 'expiresAt'> {
  const data = payload as {
    hits?: unknown
    semanticAvailable?: unknown
  } | null
  const strategy: AlternativesStrategy =
    data?.semanticAvailable === false ? 'category_fallback' : 'semantic_manifold'
  const hits = Array.isArray(data?.hits) ? data!.hits : []
  const items: AlternativeSite[] = []
  for (const raw of hits) {
    const hit = raw as {
      site?: {
        id?: unknown
        url?: unknown
        title?: unknown
        description?: unknown
        iconKey?: unknown
        tags?: unknown
        facets?: unknown
      }
      alternativeScore?: unknown
      geodesicDistance?: unknown
      sameCategory?: unknown
    } | null
    const site = hit?.site
    if (!site || typeof site.id !== 'string' || typeof site.url !== 'string') continue
    items.push({
      id: site.id,
      title: typeof site.title === 'string' ? site.title : site.url,
      url: site.url,
      description: typeof site.description === 'string' ? site.description : undefined,
      icon: typeof site.iconKey === 'string' ? site.iconKey : null,
      tags: Array.isArray(site.tags) ? site.tags.filter((t): t is string => typeof t === 'string') : [],
      pricing: toPricing(site.facets),
      score: typeof hit?.alternativeScore === 'number' ? hit.alternativeScore : 0,
      distance: typeof hit?.geodesicDistance === 'number' ? hit.geodesicDistance : 0,
      sameCategory: hit?.sameCategory === true,
    })
  }
  return { items, strategy }
}

/** 发起（或复用）一次平替请求；成功后写缓存。失败不写，交由调用方决定是否提示 */
function loadAlternatives(siteId: string, limit: number): Promise<CacheEntry> {
  const key = buildCacheKey(siteId, limit)
  const existing = pending.get(key)
  if (existing) return existing

  const task = fetch(`/api/hub/rank/alternatives/${encodeURIComponent(siteId)}?limit=${limit}`, {
    headers: { Accept: 'application/json' },
  })
    .then(async (res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return (await res.json()) as unknown
    })
    .then((payload) => {
      const entry: CacheEntry = { ...parsePayload(payload), expiresAt: Date.now() + CACHE_TTL }
      setCacheEntry(key, entry)
      return entry
    })
    .finally(() => {
      pending.delete(key)
    })

  pending.set(key, task)
  return task
}

/** 浏览器省流量模式检测（非标准 API，缺失时按未开启处理） */
function isSaveDataEnabled(): boolean {
  if (typeof navigator === 'undefined') return false
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection
  return conn?.saveData === true
}

/**
 * 静默预取：命中缓存或已有在途请求时直接跳过；失败静默丢弃且不污染缓存。
 * 调用方负责防抖（见 useAlternativesPrefetch），避免鼠标快速划过时连发请求。
 */
export function prefetchSiteAlternatives(siteId: string, limit = 4): void {
  const cleanId = siteId.trim()
  if (!cleanId || typeof window === 'undefined') return
  if (isSaveDataEnabled()) return

  const key = buildCacheKey(cleanId, limit)
  if (getFreshCacheEntry(key) || pending.has(key)) return

  void loadAlternatives(cleanId, limit).catch(() => {
    /* 预取失败走正常打开流程，不打扰用户 */
  })
}

/**
 * 通用 150ms 防抖静默预取 Hook（卡片按钮与抽屉平替行共用）。
 * 鼠标移出、失焦、点击或组件卸载都会清掉定时器，所以「快速划过」不会发请求。
 */
export function useAlternativesPrefetch(
  siteId: string,
  options: { delayMs?: number; limit?: number } = {},
) {
  const { delayMs = 150, limit = 4 } = options
  const timerRef = useRef<number | null>(null)

  const cancelPrefetch = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const schedulePrefetch = useCallback(() => {
    cancelPrefetch()
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      prefetchSiteAlternatives(siteId, limit)
    }, delayMs)
  }, [cancelPrefetch, delayMs, limit, siteId])

  // 换站点或卸载（切分类、关弹窗）时不留残定时器
  useEffect(() => {
    return cancelPrefetch
  }, [cancelPrefetch, siteId])

  return {
    prefetchProps: {
      onMouseEnter: schedulePrefetch,
      onMouseLeave: cancelPrefetch,
      onFocus: schedulePrefetch,
      onBlur: cancelPrefetch,
    },
    cancelPrefetch,
  }
}

export interface UseSiteAlternativesOptions {
  limit?: number
  /** 父级已有预取结果：命中时零延迟直出，不发请求 */
  initialData?: AlternativeSite[]
  /** 与 initialData 配套的策略标记，缺省按语义推荐处理 */
  initialStrategy?: AlternativesStrategy
}

export interface UseSiteAlternativesResult {
  alternatives: AlternativeSite[]
  strategy: AlternativesStrategy | null
  loading: boolean
  error: string | null
  retry: () => void
}

interface FetchState {
  key: string | null
  items: AlternativeSite[]
  strategy: AlternativesStrategy | null
  error: string | null
}

const EMPTY_STATE: FetchState = { key: null, items: [], strategy: null, error: null }

/**
 * @param siteId 当前查看的站点 id；弹窗关闭时传 null，不发请求
 */
export function useSiteAlternatives(
  siteId: string | null,
  options: UseSiteAlternativesOptions = {},
): UseSiteAlternativesResult {
  const { limit = 4, initialData, initialStrategy } = options

  const [retryToken, setRetryToken] = useState(0)
  const [fetchState, setFetchState] = useState<FetchState>(EMPTY_STATE)

  const cacheKey = siteId ? buildCacheKey(siteId, limit) : null
  /** 重试要绕过缓存拿到新结果，所以请求键里带上重试次数 */
  const requestKey = cacheKey ? `${cacheKey}#${retryToken}` : null
  /** 渲染期同步读缓存：命中预取时首帧就有数据，不会闪一帧骨架屏 */
  const syncHit = cacheKey ? getFreshCacheEntry(cacheKey) : null
  const hasInitialData = Boolean(initialData && initialData.length > 0 && retryToken === 0)

  const retry = useCallback(() => {
    if (!siteId) return
    cache.delete(buildCacheKey(siteId, limit))
    setRetryToken((prev) => prev + 1)
  }, [siteId, limit])

  useEffect(() => {
    if (!siteId || !requestKey) return
    // 缓存命中 / 外部预置数据：无需发请求
    if (syncHit || hasInitialData) return

    let cancelled = false
    loadAlternatives(siteId, limit)
      .then((entry) => {
        if (cancelled) return
        setFetchState({ key: requestKey, items: entry.items, strategy: entry.strategy, error: null })
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setFetchState({
          key: requestKey,
          items: [],
          strategy: null,
          error: err instanceof Error ? err.message : '网络请求异常',
        })
      })

    // 只丢弃本组件的状态写入，不中断共享请求：另一个消费方可能还在等同一份数据
    return () => {
      cancelled = true
    }
  }, [siteId, limit, requestKey, syncHit, hasInitialData])

  // 1. 未指定站点（弹窗关闭）：空态、不 loading
  if (!siteId || !requestKey) {
    return { alternatives: [], strategy: null, loading: false, error: null, retry }
  }

  // 2. 命中缓存（含预取）：首帧直出
  if (syncHit) {
    return {
      alternatives: syncHit.items,
      strategy: syncHit.strategy,
      loading: false,
      error: null,
      retry,
    }
  }

  // 3. 外部预置数据
  if (hasInitialData && initialData) {
    return {
      alternatives: initialData,
      strategy: initialStrategy ?? 'semantic_manifold',
      loading: false,
      error: null,
      retry,
    }
  }

  // 4. 当前站点还没有结果：立即判定为 loading，列表为空 —— 不把上一站的旧列表带过来
  if (fetchState.key !== requestKey) {
    return { alternatives: [], strategy: null, loading: true, error: null, retry }
  }

  return {
    alternatives: fetchState.items,
    strategy: fetchState.strategy,
    loading: false,
    error: fetchState.error,
    retry,
  }
}