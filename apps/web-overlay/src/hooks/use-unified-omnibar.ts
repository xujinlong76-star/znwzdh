'use client'

/**
 * 万能栏无头引擎：首页内联面板与全局 ⌘K 面板共享的检索状态机。
 *
 * 收敛两面板此前各写一份的逻辑：防抖检索 + AbortController 取消、
 * 站点/插件(/视频)并行召回与渠道降级判定、历史与离线 MRU 加载、
 * 拼写纠错采纳、分页追加、键盘选择状态。面板只保留各自的呈现与
 * 专属扩展（DIY/场景指令、AI/相似 Tab、Wayback 自愈、极客工具），
 * 专属能力经扩展注册表（components/search/omnibar-extensions.tsx）
 * 声明式挂载，两入口能力对齐。
 *
 * 纯逻辑（模式解析/指令过滤/选择移动/quicklink/意图分类）在
 * lib/search/omni-command-router.ts，本 hook 只管状态与副作用。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { searchSites } from '@/lib/navhub-api/search'
import { SearchClientCache, sharedSearchCache } from '@/lib/search-client-cache'
import { searchPlugins, type HubPluginSearchResponse } from '@/lib/navhub-api/plugins'
import { clearCloudSearchHistory, deleteSearchHistoryItem, fetchSearchHistoryPage } from '@/lib/navhub-api/history'
import type { HubSearchHit, HubSearchResult, HubSiteRelation } from '@/lib/navhub-api/types'
import {
  OFFLINE_RECENT_LIMIT,
  buildMruNormBySiteId,
  readOfflineVisits,
  type RecentVisit,
} from '@/lib/offline-recent'
import {
  clearSearchHistorySnapshot,
  removeRecentSearchItem,
  toRecentSearchItems,
  type RecentSearchItem,
} from '@/lib/recent-search'
import { searchChannelStatus } from '@/lib/search-degrade'
import { rankSearchHits } from '@/lib/search-rerank'
import type { NavigationSubItem } from '@/types/navigation'
import { quicklinkFromFavorite } from '@/lib/quicklinks'
import {
  buildQuicklinkState,
  moveOmniSelection,
  parseOmniMode,
  type OmniModeState,
  type OmniQuicklinkState,
} from '@/lib/search/omni-command-router'

export interface OmnibarToast {
  title: string
  description?: string
  variant?: 'destructive'
}

export interface UseUnifiedOmnibarOptions {
  identity: string | null
  categoryId?: string
  /** 站点召回条数（内联面板 12，⌘K 面板 8） */
  siteLimit?: number
  /** 插件召回条数（内联面板 5，⌘K 面板 3） */
  pluginLimit?: number
  /** 是否并行召回视频（⌘K 面板 true） */
  includeVideos?: boolean
  videoLimit?: number
  debounceMs?: number
  /** 是否支持分页追加（内联面板 true） */
  enablePagination?: boolean
  /** 面板是否处于打开/聚焦态：历史与最近访问只在打开且空查询时加载 */
  active: boolean
  /** 最近访问直达区条数（内联面板 8，⌘K 面板 6） */
  recentVisitsLimit?: number
  /** 指令/AI 模式是否跳过站点检索（⌘K 面板 true；内联面板命令态同样不检索） */
  skipSearchInCommandModes?: boolean
  /** 键盘选择的初始值（内联面板 -1 未选，⌘K 面板 0 首项） */
  initialSelection?: number
  /** 历史删除/清空失败与成功提示（两面板 toast 体系不同，由调用方注入） */
  onToast?: (toast: OmnibarToast) => void
  /** 收藏条目（quicklink 构建输入） */
  favoriteItems?: readonly Parameters<typeof quicklinkFromFavorite>[0][]
}

export interface UnifiedOmnibar {
  query: string
  setQuery: React.Dispatch<React.SetStateAction<string>>
  mode: OmniModeState
  // 检索结果
  hits: HubSearchHit[]
  rankedHits: ReturnType<typeof rankSearchHits>
  sitesResult: HubSearchResult | null
  pluginHits: HubPluginSearchResponse | null
  pluginLoading: boolean
  pluginFailed: boolean
  pluginSemanticFallback: boolean
  videoHits: NavigationSubItem[]
  totalVideoCount: number
  loading: boolean
  /** loading 持续 >3s：面板显示慢提示，避免用户感知卡死（超时仍 30s） */
  slowLoading: boolean
  degraded: boolean
  semanticAvailable: boolean
  sitesUnavailable: boolean
  semanticUnavailable: boolean
  suggestions: string[]
  popular: string[]
  relationHits: HubSiteRelation[]
  inferredFacets: Record<string, string[]>
  inferredTag: string | undefined
  inferredCategory: string | undefined
  excludedTerms: string[]
  didYouMean: string | undefined
  correction: HubSearchResult['correction'] | undefined
  queryExpansion: string[]
  fallbackHint: 'filter' | 'fuzzy' | undefined
  relaxedFacets: Record<string, string[]> | undefined
  // 分页
  hasMore: boolean
  loadingMore: boolean
  moreFailed: boolean
  loadMore: () => void
  // 纠错与重试
  nocorrectQuery: string | null
  /** 用户选择按原词搜索（跳过纠错）时置位 */
  setNocorrectQuery: (q: string | null) => void
  /** 关闭纠正/建议提示（两者一并清） */
  dismissCorrection: () => void
  /** 本地修补一条命中（如 Wayback 自愈后替换 URL 并标 active） */
  patchHit: (siteId: string, patch: { url: string; status?: string }) => void
  applySuggestion: (newQuery: string) => void
  retry: () => void
  // 历史与最近访问
  recent: RecentSearchItem[]
  recentDegraded: boolean
  confirmClearRecent: boolean
  setConfirmClearRecent: (v: boolean) => void
  deleteRecent: (item: RecentSearchItem) => Promise<void>
  clearRecent: () => Promise<void>
  refreshRecent: () => Promise<void>
  recentVisits: RecentVisit[]
  mruVisits: RecentVisit[]
  mruNormBySiteId: Map<string, number>
  // quicklink
  quicklink: OmniQuicklinkState
  // 键盘选择
  selectedIndex: number
  setSelectedIndex: (i: number) => void
  moveSelection: (delta: 1 | -1, count: number) => void
  // IME 组词（组词期不发请求、不闪空旧结果）
  onCompositionStart: () => void
  onCompositionEnd: () => void
  /** 组词完成后的那一次查询跳过防抖（调用方在 compositionend 后置位） */
  skipNextDebounce: () => void
  /** 取消在途检索与追加页（组词开始时调用，防止半截查询回包覆盖） */
  cancelInFlight: () => void
}

export function useUnifiedOmnibar(options: UseUnifiedOmnibarOptions): UnifiedOmnibar {
  const {
    identity,
    categoryId,
    siteLimit = 12,
    pluginLimit = 5,
    includeVideos = false,
    videoLimit = 3,
    debounceMs = 200,
    enablePagination = false,
    active,
    recentVisitsLimit = 8,
    skipSearchInCommandModes = true,
    initialSelection = -1,
    onToast,
    favoriteItems = [],
  } = options

  const [query, setQueryState] = useState('')
  const [hits, setHits] = useState<HubSearchHit[]>([])
  const [sitesResult, setSitesResult] = useState<HubSearchResult | null>(null)
  const [pluginHits, setPluginHits] = useState<HubPluginSearchResponse | null>(null)
  const [pluginLoading, setPluginLoading] = useState(false)
  const [pluginFailed, setPluginFailed] = useState(false)
  const [pluginSemanticFallback, setPluginSemanticFallback] = useState(false)
  const [videoHits, setVideoHits] = useState<NavigationSubItem[]>([])
  const [totalVideoCount, setTotalVideoCount] = useState(0)
  const [loading, setLoading] = useState(false)
  const [slowLoading, setSlowLoading] = useState(false)
  useEffect(() => {
    if (!loading) {
      setSlowLoading(false)
      return
    }
    const timer = window.setTimeout(() => setSlowLoading(true), 3000)
    return () => window.clearTimeout(timer)
  }, [loading])
  const [degraded, setDegraded] = useState(false)
  const [semanticAvailable, setSemanticAvailable] = useState(true)
  const [sitesUnavailable, setSitesUnavailable] = useState(false)
  const [semanticUnavailable, setSemanticUnavailable] = useState(false)
  const [suggestions, setSuggestions] = useState<string[]>([])
  const [popular, setPopular] = useState<string[]>([])
  const [relationHits, setRelationHits] = useState<HubSiteRelation[]>([])
  const [inferredFacets, setInferredFacets] = useState<Record<string, string[]>>({})
  const [inferredTag, setInferredTag] = useState<string | undefined>(undefined)
  const [inferredCategory, setInferredCategory] = useState<string | undefined>(undefined)
  const [excludedTerms, setExcludedTerms] = useState<string[]>([])
  const [didYouMean, setDidYouMean] = useState<string | undefined>(undefined)
  const [correction, setCorrection] = useState<HubSearchResult['correction'] | undefined>(undefined)
  const [queryExpansion, setQueryExpansion] = useState<string[]>([])
  const [fallbackHint, setFallbackHint] = useState<'filter' | 'fuzzy' | undefined>(undefined)
  const [relaxedFacets, setRelaxedFacets] = useState<Record<string, string[]> | undefined>(undefined)
  const [hasMore, setHasMore] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [moreFailed, setMoreFailed] = useState(false)
  const [nocorrectQuery, setNocorrectQuery] = useState<string | null>(null)
  const [retryToken, setRetryToken] = useState(0)
  const [recent, setRecent] = useState<RecentSearchItem[]>([])
  const [recentDegraded, setRecentDegraded] = useState(false)
  const [confirmClearRecent, setConfirmClearRecent] = useState(false)
  const [recentVisits, setRecentVisits] = useState<RecentVisit[]>([])
  const [mruVisits, setMruVisits] = useState<RecentVisit[]>([])
  const [selectedIndex, setSelectedIndex] = useState(initialSelection)

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const moreAbortRef = useRef<AbortController | null>(null)
  const activeQueryRef = useRef('')
  const offsetRef = useRef(0)
  const isComposingRef = useRef(false)
  const skipDebounceRef = useRef(false)
  const toastRef = useRef(onToast)
  toastRef.current = onToast

  const setQuery = setQueryState
  const mode = useMemo(() => parseOmniMode(query), [query])
  const quicklink = useMemo(
    () => buildQuicklinkState(favoriteItems, query, mode.mode),
    [favoriteItems, query, mode.mode],
  )
  const rankedHits = useMemo(() => rankSearchHits(hits, query.trim()), [hits, query])
  const mruNormBySiteId = useMemo(() => buildMruNormBySiteId(mruVisits), [mruVisits])

  const moveSelection = useCallback((delta: 1 | -1, count: number) => {
    setSelectedIndex((prev) => moveOmniSelection(prev, delta, count))
  }, [])

  const onCompositionStart = useCallback(() => {
    isComposingRef.current = true
  }, [])
  const onCompositionEnd = useCallback(() => {
    isComposingRef.current = false
  }, [])
  const skipNextDebounce = useCallback(() => {
    skipDebounceRef.current = true
  }, [])
  const cancelInFlight = useCallback(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current)
    abortRef.current?.abort()
    moreAbortRef.current?.abort()
  }, [])

  const applySuggestion = useCallback((newQuery: string) => {
    setQueryState(newQuery)
    setDidYouMean(undefined)
    setCorrection(undefined)
    setSuggestions([])
  }, [])

  const retry = useCallback(() => setRetryToken((n) => n + 1), [])

  const dismissCorrection = useCallback(() => {
    setCorrection(undefined)
    setDidYouMean(undefined)
  }, [])

  const patchHit = useCallback((siteId: string, patch: { url: string; status?: string }) => {
    setHits((prev) =>
      prev.map((h) =>
        h.siteId === siteId && h.site
          ? {
              ...h,
              site: {
                ...h.site,
                url: patch.url,
                status: (patch.status ?? h.site.status) as typeof h.site.status,
              },
            }
          : h,
      ),
    )
  }, [])

  /* 最近搜索：删除按服务端 id；失败列表不动 + toast（沿用 /me/history 口径）。
     清空是显式两步确认，成功后删本机快照键，否则下次降级加载会把
     已清空的历史「复活」。 */
  const refreshRecent = useCallback(async () => {
    if (!identity) return
    let failed = false
    const page = await fetchSearchHistoryPage(identity, { limit: 8 }, () => {
      failed = true
    })
    setRecentDegraded(failed)
    setRecent(toRecentSearchItems(page.items))
  }, [identity])

  const deleteRecent = useCallback(
    async (item: RecentSearchItem) => {
      if (!identity) return
      const ok = await deleteSearchHistoryItem(identity, item.id)
      if (!ok) {
        toastRef.current?.({ title: '删除失败', description: '云端暂不可用，请稍后重试', variant: 'destructive' })
        return
      }
      setRecent((prev) => removeRecentSearchItem(prev, item.id))
    },
    [identity],
  )

  const clearRecent = useCallback(async () => {
    if (!identity || recent.length === 0) return
    if (!confirmClearRecent) {
      setConfirmClearRecent(true)
      return
    }
    setConfirmClearRecent(false)
    const ok = await clearCloudSearchHistory(identity)
    if (!ok) {
      toastRef.current?.({ title: '清空失败', description: '云端暂不可用，请稍后重试', variant: 'destructive' })
      return
    }
    setRecent([])
    clearSearchHistorySnapshot()
    toastRef.current?.({ title: '搜索历史已清空' })
  }, [identity, recent.length, confirmClearRecent])

  /* 最近搜索与最近访问：面板打开且空查询时加载 */
  useEffect(() => {
    if (active && !query.trim()) {
      readOfflineVisits(recentVisitsLimit)
        .then((visits) => setRecentVisits(visits))
        .catch(() => {
          // 容错降级：本地最近访问读取失败保持空数组
        })
      // MRU 加分读全量：与直达区区分轨，预填查询打开时快照也可能为空
      readOfflineVisits(OFFLINE_RECENT_LIMIT)
        .then((visits) => setMruVisits(visits))
        .catch(() => {
          // 容错降级：MRU 加分读取失败保持空映射
        })
      setConfirmClearRecent(false)
      void refreshRecent()
    }
  }, [active, query, refreshRecent, recentVisitsLimit])

  const resetResults = useCallback(() => {
    setHits([])
    setSitesResult(null)
    setPluginHits(null)
    setPluginLoading(false)
    setPluginFailed(false)
    setPluginSemanticFallback(false)
    setVideoHits([])
    setTotalVideoCount(0)
    setHasMore(false)
    setMoreFailed(false)
    setSuggestions([])
    setPopular([])
    setRelationHits([])
    setInferredFacets({})
    setInferredTag(undefined)
    setInferredCategory(undefined)
    setExcludedTerms([])
    setDidYouMean(undefined)
    setCorrection(undefined)
    setQueryExpansion([])
    setFallbackHint(undefined)
    setRelaxedFacets(undefined)
    setDegraded(false)
    setSitesUnavailable(false)
    setSemanticUnavailable(false)
    setLoadingMore(false)
  }, [])

  /** 把一次站点检索结果恢复到所有派生 state（缓存命中与网络返回共用，避免两套字段清单漂移）。 */
  const applySitesResult = useCallback((res: HubSearchResult, opts?: { cacheable?: boolean; key?: string }) => {
    setSitesResult(res)
    setHits(res.hits)
    setDegraded(Boolean(res.degraded))
    setSemanticAvailable(res.semanticAvailable)
    setHasMore(Boolean(res.hasMore))
    setSuggestions(res.suggestions ?? [])
    setPopular(res.popular ?? [])
    setRelationHits(res.relationHits ?? [])
    setInferredFacets(res.inferredFacets ?? {})
    setInferredTag(res.inferredTag)
    setInferredCategory(res.inferredCategory)
    setExcludedTerms(res.excludedTerms ?? [])
    setDidYouMean(res.didYouMean)
    setCorrection(res.correction)
    setQueryExpansion(res.queryExpansion ?? [])
    setFallbackHint(res.fallback)
    setRelaxedFacets(res.relaxedFacets)
    offsetRef.current = res.hits.length
    setLoading(false)
    if (opts?.cacheable && opts.key && !res.degraded) sharedSearchCache.set(opts.key, res)
  }, [])

  /* 防抖检索 + 取消在途请求 */
  useEffect(() => {
    const q = query.trim()
    activeQueryRef.current = q
    if (debounceRef.current) clearTimeout(debounceRef.current)
    if (abortRef.current) abortRef.current.abort()
    if (moreAbortRef.current) moreAbortRef.current.abort()
    // IME 组词期：不发请求、不清空旧结果——组词中途的半截拼音既不能
    // 发请求、也不能把面板闪空；loading 复位，避免被取消的请求挂住转圈。
    if (isComposingRef.current) {
      setLoading(false)
      setPluginLoading(false)
      return
    }
    if (skipSearchInCommandModes && mode.mode !== 'search') {
      resetResults()
      setLoading(false)
      return
    }
    // 新查询必须清空旧结果与旧提示：否则防抖 + 网络窗口里会拿上一个
    // 查询的结果冒充新查询的答案（还会带着上一个查询的横幅）
    resetResults()
    if (!q) {
      setLoading(false)
      offsetRef.current = 0
      return
    }
    offsetRef.current = 0
    setLoading(true)
    // 组词完成后的那一次查询不等待防抖、立即检索；其余查询走防抖。
    const delay = skipDebounceRef.current ? 0 : debounceMs
    skipDebounceRef.current = false
    debounceRef.current = setTimeout(() => {
      const controller = new AbortController()
      abortRef.current = controller
      // 0ms 命中客户端缓存：退格/重开面板/重复查询不再等防抖 + RTT（live 1214 delta）。
      // nocorrect 那一趟必须绕过缓存，否则「无纠正」结果与带纠正结果串味。
      const cacheKey = SearchClientCache.buildKey(q, categoryId)
      const canUseCache = nocorrectQuery === null || nocorrectQuery !== q
      const cached = canUseCache ? sharedSearchCache.get(cacheKey) : null
      if (cached) {
        applySitesResult(cached)
        setSitesUnavailable(false)
        setSemanticUnavailable(false)
        return
      }
      // 统一搜索：插件召回与站点召回并行，插件失败不影响站点结果。
      // searchPlugins 网络失败时返回 degraded 兜底值而不抛错：只靠
      // catch 判失败会把「请求没到达」显示成「插件市场没有匹配」，
      // onDegraded 才是可靠信号。
      setPluginLoading(true)
      setPluginFailed(false)
      setPluginSemanticFallback(false)
      let pluginRequestFailed = false
      void searchPlugins(
        { q, limit: pluginLimit },
        () => {
          pluginRequestFailed = true
        },
        controller.signal,
      )
        .then((res) => {
          if (controller.signal.aborted || activeQueryRef.current !== q) return
          const status = searchChannelStatus({
            sites: null,
            plugins: res,
            pluginsFailed: pluginRequestFailed,
          })
          setPluginHits(res)
          setPluginLoading(false)
          setPluginFailed(status.pluginUnavailable)
          setPluginSemanticFallback(status.pluginSemanticFallback)
        })
        .catch(() => {
          if (controller.signal.aborted || activeQueryRef.current !== q) return
          setPluginHits(null)
          setPluginLoading(false)
          setPluginFailed(true)
          setPluginSemanticFallback(false)
        })
      if (includeVideos) {
        void fetch(`/api/videos?q=${encodeURIComponent(q)}&limit=${videoLimit}&compact=1`, {
          signal: controller.signal,
        })
          .then((res) => (res.ok ? res.json() : null))
          .then((videosRes) => {
            if (controller.signal.aborted || activeQueryRef.current !== q) return
            const vList = (videosRes?.videos || []) as NavigationSubItem[]
            setVideoHits(vList)
            setTotalVideoCount(typeof videosRes?.total === 'number' ? videosRes.total : vList.length)
          })
          .catch(() => {
            // 视频检索异常降级为空，不阻塞站点与插件主检索流程
          })
      }
      let siteSearchFailed = false
      void searchSites(
        { q, limit: siteLimit, categoryId, identity: identity ?? undefined, nocorrect: nocorrectQuery !== null && nocorrectQuery === q },
        controller.signal,
      )
        .then((res) => {
          if (controller.signal.aborted || activeQueryRef.current !== q) return
          applySitesResult(res, { cacheable: canUseCache, key: cacheKey })
          const status = searchChannelStatus({ sites: res, sitesFailed: siteSearchFailed, plugins: null })
          setSitesUnavailable(status.sitesUnavailable)
          setSemanticUnavailable(status.semanticUnavailable)
        })
        .catch(() => {
          if (controller.signal.aborted || activeQueryRef.current !== q) return
          siteSearchFailed = true
          const status = searchChannelStatus({ sites: null, sitesFailed: true, plugins: null })
          setSitesUnavailable(status.sitesUnavailable)
          setLoading(false)
          setDegraded(true)
        })
    }, delay)
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current)
      abortRef.current?.abort()
      moreAbortRef.current?.abort()
    }
  }, [
    query,
    mode.mode,
    categoryId,
    identity,
    retryToken,
    nocorrectQuery,
    siteLimit,
    pluginLimit,
    includeVideos,
    videoLimit,
    debounceMs,
    skipSearchInCommandModes,
    resetResults,
  ])

  /** 加载下一页并追加（同一查询的延续——服务端因此不重复记事件） */
  const loadMore = useCallback(() => {
    if (!enablePagination) return
    const q = query.trim()
    if (!q || loadingMore) return
    setLoadingMore(true)
    setMoreFailed(false)
    const controller = new AbortController()
    moreAbortRef.current = controller
    void searchSites({ q, limit: siteLimit, offset: offsetRef.current, categoryId, identity: identity ?? undefined }, controller.signal)
      .then((res) => {
        // 查询已经变了：这一页属于上一个查询，放进去会混进新列表、
        // offset 也会被污染，后续分页永远错位。
        if (controller.signal.aborted || activeQueryRef.current !== q) return
        setHits((prev) => [...prev, ...res.hits])
        offsetRef.current += res.hits.length
        setHasMore(Boolean(res.hasMore))
        if (res.hits.length === 0) setHasMore(false)
      })
      .catch(() => {
        if (controller.signal.aborted) return
        // 请求失败 ≠ 召回池到底：把 hasMore 置 false 会让一次瞬间故障
        // 永久封住后面的结果且无任何说明。
        setMoreFailed(true)
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingMore(false)
      })
  }, [enablePagination, query, siteLimit, categoryId, identity, loadingMore])

  return {
    query,
    setQuery,
    mode,
    hits,
    rankedHits,
    sitesResult,
    pluginHits,
    pluginLoading,
    pluginFailed,
    pluginSemanticFallback,
    videoHits,
    totalVideoCount,
    loading,
    slowLoading,
    degraded,
    semanticAvailable,
    sitesUnavailable,
    semanticUnavailable,
    suggestions,
    popular,
    relationHits,
    inferredFacets,
    inferredTag,
    inferredCategory,
    excludedTerms,
    didYouMean,
    correction,
    queryExpansion,
    fallbackHint,
    relaxedFacets,
    hasMore,
    loadingMore,
    moreFailed,
    loadMore,
    nocorrectQuery,
    setNocorrectQuery,
    dismissCorrection,
    patchHit,
    applySuggestion,
    retry,
    recent,
    recentDegraded,
    confirmClearRecent,
    setConfirmClearRecent,
    deleteRecent,
    clearRecent,
    refreshRecent,
    recentVisits,
    mruVisits,
    mruNormBySiteId,
    quicklink,
    selectedIndex,
    setSelectedIndex,
    moveSelection,
    onCompositionStart,
    onCompositionEnd,
    skipNextDebounce,
    cancelInFlight,
  }
}
