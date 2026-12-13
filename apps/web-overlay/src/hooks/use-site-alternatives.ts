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
 * - 内存缓存（5 分钟 TTL）：速览弹窗里连跳平替再「返回上一站」时零请求、零骨架屏。
 * - AbortController：快速连跳时后发的请求会取消前一个，避免慢请求覆盖新站点。
 * - error + retry()：失败不写缓存，点重试清缓存并重新发请求。
 * - initialData：父级已有预取结果时零延迟直出，不发请求。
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
  at: number
}

const CACHE_TTL = 5 * 60 * 1000
const cache = new Map<string, CacheEntry>()
/**
 * 同一 key 的进行中请求：预取和弹窗 Hook 经常前后脚打同一接口（hover 后立刻点开），
 * 合并成一个 Promise，避免同一次交互发两三个重复请求。
 */
const pending = new Map<string, Promise<CacheEntry>>()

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
function parsePayload(payload: unknown): CacheEntry {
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
  return { items, strategy, at: Date.now() }
}

/** 发起（或复用）一次平替请求；成功后写缓存 */
function loadAlternatives(siteId: string, limit: number): Promise<CacheEntry> {
  const key = `${siteId}:${limit}`
  const existing = pending.get(key)
  if (existing) return existing
  const task = fetch(`/api/hub/rank/alternatives/${encodeURIComponent(siteId)}?limit=${limit}`)
    .then(async (res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return (await res.json()) as unknown
    })
    .then((payload) => {
      const entry = parsePayload(payload)
      cache.set(key, entry)
      return entry
    })
    .finally(() => {
      pending.delete(key)
    })
  pending.set(key, task)
  return task
}

/**
 * 静默预取：卡片/列表行的 hover、focus 时先打一枪，把结果写进同一份内存缓存。
 * 用户真正点开时 Hook 直接命中缓存，连骨架屏都不闪。
 * 失败静默丢弃（预取不该产生任何可见错误），也不清缓存。
 */
export function prefetchSiteAlternatives(siteId: string, limit = 4): void {
  if (!siteId || typeof window === 'undefined') return
  const key = `${siteId}:${limit}`
  const cached = cache.get(key)
  if (cached && Date.now() - cached.at < CACHE_TTL) return
  void loadAlternatives(siteId, limit).catch(() => {
    /* 预取失败走正常打开流程，不打扰用户 */
  })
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

/**
 * @param siteId 当前查看的站点 id；弹窗关闭时传 null，不发请求
 */
export function useSiteAlternatives(
  siteId: string | null,
  options: UseSiteAlternativesOptions = {},
): UseSiteAlternativesResult {
  const { limit = 4, initialData, initialStrategy } = options

  const [alternatives, setAlternatives] = useState<AlternativeSite[]>(initialData ?? [])
  const [strategy, setStrategy] = useState<AlternativesStrategy | null>(initialStrategy ?? null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [retryToken, setRetryToken] = useState(0)
  /** 上一次请求过的站点：切站点时先清空旧列表，避免把上一个站的平替画在新站名下 */
  const lastSiteRef = useRef<string | null>(null)

  const retry = useCallback(() => {
    if (!siteId) return
    cache.delete(`${siteId}:${limit}`)
    setRetryToken((prev) => prev + 1)
  }, [siteId, limit])

  useEffect(() => {
    if (!siteId) {
      setAlternatives([])
      setStrategy(null)
      setLoading(false)
      setError(null)
      lastSiteRef.current = null
      return
    }

    if (lastSiteRef.current !== siteId) {
      lastSiteRef.current = siteId
      setAlternatives([])
      setStrategy(null)
    }

    const cacheKey = `${siteId}:${limit}`

    // 1. 命中缓存（含重试之后的成功结果）：直出，不再发请求
    const cached = cache.get(cacheKey)
    if (cached && Date.now() - cached.at < CACHE_TTL) {
      setAlternatives(cached.items)
      setStrategy(cached.strategy)
      setLoading(false)
      setError(null)
      return
    }

    // 2. 父级预取数据：仅首次使用，重试后必须走网络拿最新结果
    if (retryToken === 0 && initialData && initialData.length > 0) {
      setAlternatives(initialData)
      setStrategy(initialStrategy ?? 'semantic_manifold')
      setLoading(false)
      setError(null)
      return
    }

    setLoading(true)
    setError(null)

    let cancelled = false
    loadAlternatives(siteId, limit)
      .then((entry) => {
        if (cancelled) return
        setAlternatives(entry.items)
        setStrategy(entry.strategy)
        setError(null)
        setLoading(false)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setAlternatives([])
        setStrategy(null)
        setError(err instanceof Error ? err.message : '网络请求异常')
        setLoading(false)
      })

    // 只丢弃本组件的状态写入，不中断共享请求：预取与另一个消费方可能还在等同一份数据
    return () => {
      cancelled = true
    }
  }, [siteId, limit, retryToken, initialData, initialStrategy])

  return { alternatives, strategy, loading, error, retry }
}