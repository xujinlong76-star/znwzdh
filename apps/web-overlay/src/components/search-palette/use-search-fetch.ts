'use client'

/**
 * SearchPalette 搜索数据层（2026-12-03 巨型组件拆分批一抽取）：
 * 防抖检索 + AbortController 取消、站点/插件双路召回、分页追加、
 * 零结果兜底信号、拼音库触发加载与专题匹配。
 * 行为与原 SearchPalette 内联实现逐字一致，仅状态归属搬家。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  fetchCollections,
  searchPlugins,
  searchSites,
  type HubCollection,
  type HubPluginSearchResponse,
  type HubSearchHit,
  type HubSearchResult,
  type HubSiteRelation,
} from '@/lib/navhub-api'
import { ZERO_RTT_TOOLS } from '@/lib/palette-actions'
import { ensurePinyinLoaded, isLatinQuery } from '@/lib/palette-pinyin'
import { searchChannelStatus } from '@/lib/search-degrade'
import { matchSuggestionText } from '@/lib/search-suggestions'

export interface SearchFetchOptions {
  query: string
  categoryId?: string
  identity: string
  isFocused: boolean
  favoritesItemsLength: number
}

export function useSearchFetch({ query, categoryId, identity, isFocused, favoritesItemsLength }: SearchFetchOptions) {
  const [hits, setHits] = useState<HubSearchHit[]>([])
  /** 统一搜索：同一关键词同时召回插件市场条目 */
  const [pluginHits, setPluginHits] = useState<HubPluginSearchResponse | null>(null)
  const [pluginLoading, setPluginLoading] = useState(false)
  /** 插件子检索请求失败：与「插件市场真的没有匹配」区分，不能让失败静默变成空分区 */
  const [pluginFailed, setPluginFailed] = useState(false)
  /** 插件语义未就绪：服务端已关键词回退，必须如实标注 */
  const [pluginSemanticFallback, setPluginSemanticFallback] = useState(false)
  const [allCollections, setAllCollections] = useState<HubCollection[]>([])

  useEffect(() => {
    if (isFocused && allCollections.length === 0) {
      void fetchCollections().then((cols) => {
        if (cols) setAllCollections(cols)
      })
    }
  }, [isFocused, allCollections.length])

  const matchedCollections = useMemo(() => {
    const q = query.trim()
    if (!q) return []
    // 专题匹配与建议层共用容错匹配：一个字母打错（如 "githb"）不应让
    // 专题分组整个消失——中枢 fuzzy 只兜底站点召回，本地分组要自己容错
    return allCollections
      .filter((c) => matchSuggestionText(q, `${c.title} ${c.description ?? ''} ${c.slug}`))
      .slice(0, 3)
  }, [allCollections, query])

  const [loading, setLoading] = useState(false)
  const [degraded, setDegraded] = useState(false)
  const [semanticAvailable, setSemanticAvailable] = useState(true)
  /** 分页：召回池是否还有余量 / 追加页加载中 / 追加页请求失败（失败≠到底） */
  const [hasMore, setHasMore] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [moreFailed, setMoreFailed] = useState(false)
  /** 零结果兜底：推荐词 / 热门词 / 放宽提示（仅零结果时有值） */
  const [suggestions, setSuggestions] = useState<string[]>([])
  const [popular, setPopular] = useState<string[]>([])
  const [fallbackHint, setFallbackHint] = useState<'filter' | 'fuzzy' | undefined>(undefined)
  /** A3：放宽时被丢弃的分面条件，用于把「已放宽」点名到付费条件上 */
  const [relaxedFacets, setRelaxedFacets] = useState<Record<string, string[]> | undefined>(undefined)

  const [relationHits, setRelationHits] = useState<HubSiteRelation[]>([])
  /** 智能析取到的分面筛选意图 */
  const [inferredFacets, setInferredFacets] = useState<Record<string, string[]>>({})
  /** 识别到的标签算子 (#tag) */
  const [inferredTag, setInferredTag] = useState<string | undefined>(undefined)
  /** 识别到的类目算子 (@category) */
  const [inferredCategory, setInferredCategory] = useState<string | undefined>(undefined)
  /** 识别到的负向排除词 (-keyword) */
  const [excludedTerms, setExcludedTerms] = useState<string[]>([])

  /** 零结果编辑距离拼写建议 */
  const [didYouMean, setDidYouMean] = useState<string | undefined>(undefined)
  /** 自动查询纠正（有值时替掉 didYouMean 块，两者二选一） */
  const [correction, setCorrection] = useState<HubSearchResult['correction'] | undefined>(undefined)
  /**
   * 「不是这个？搜原来的」回退：记下要以 nocorrect 重查的原查询词。
   * 只在等于当前查询时生效——用户改词后自动失效，不会把 nocorrect
   * 误带到新查询上。
   */
  const [nocorrectQuery, setNocorrectQuery] = useState<string | null>(null)

  /** 同义词/标签别名扩展 */
  const [queryExpansion, setQueryExpansion] = useState<string[]>([])
  /** 重试计数：增长即重新发起同一查询（降级时的出口） */
  const [retryToken, setRetryToken] = useState(0)

  const abortRef = useRef<AbortController | null>(null)
  /** 当前查询的权威值：用来丢弃「已经过期的追加页」响应 */
  const activeQueryRef = useRef('')
  /** 「加载更多」在途请求的取消句柄 */
  const moreAbortRef = useRef<AbortController | null>(null)
  /** 已加载到的偏移（不进 React state，避免其变化误触发第一页重查） */
  const offsetRef = useRef(0)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** IME 组词守卫（04 §5.2-2）：组词期间暂停防抖检索（用 ref 不用 state，
      避免每次组词开始/结束都触发重渲染）；与 keydown 的 isComposing 守卫互补 */
  const isComposingRef = useRef(false)
  /** 组词完成后的那一次查询不等待 200ms 防抖、立即检索（§5.2-2） */
  const skipDebounceRef = useRef(false)
  /** 拼音库是否已加载（04 §1.3）：加载成功后本地行 matcher 才走拼音通道 */
  const [pinyinReady, setPinyinReady] = useState(false)

  /* 防抖检索 + 取消在途请求 */
  useEffect(() => {
    const q = query.trim()
    activeQueryRef.current = q
    if (debounceRef.current) clearTimeout(debounceRef.current)
    if (abortRef.current) abortRef.current.abort()
    // 查询变了，在途的「加载更多」也属于上一个查询，必须一起取消
    if (moreAbortRef.current) moreAbortRef.current.abort()
    // IME 组词期（04 §5.2-2）：不发请求、不清空旧结果——组词中途的半截
    // 拼音（如 `da`）既不能发请求、也不能把面板闪空；旧结果保留展示。
    // 在途请求已在上面取消；loading 标志复位，避免被取消的请求把转圈挂住。
    if (isComposingRef.current) {
      setLoading(false)
      setPluginLoading(false)
      return
    }
    // 新查询必须清空旧结果与旧提示：否则防抖 + 网络窗口里会拿上一个查询的结果
    // 冒充新查询的答案（还会带着上一个查询的「已放宽」横幅）
    setHits([])
    setPluginHits(null)
    setPluginLoading(false)
    setPluginFailed(false)
    setPluginSemanticFallback(false)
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
    setLoadingMore(false)
    if (!q) {
      setLoading(false)
      offsetRef.current = 0
      return
    }
    // 新查询 = 回到第一页（offsetRef 不进依赖，否则追加页会触发重查）
    offsetRef.current = 0
    setLoading(true)
    // 组词完成后的那一次查询不等待 200ms 防抖、立即检索（§5.2-2：用户已
    // 明确完成输入，等 200ms 是可感知的卡顿）；其余查询仍走 200ms 防抖。
    const delay = skipDebounceRef.current ? 0 : 200
    skipDebounceRef.current = false
    debounceRef.current = setTimeout(() => {
      const controller = new AbortController()
      abortRef.current = controller
      // 统一搜索：插件召回与站点召回并行，插件失败不影响站点结果
      setPluginLoading(true)
      setPluginFailed(false)
      setPluginSemanticFallback(false)
      // searchPlugins 网络失败时返回 degraded 兜底值而不抛错：只靠 catch 判失败
      // 会把「请求没到达」显示成「插件市场没有匹配」，onDegraded 才是可靠信号
      let pluginRequestFailed = false
      void searchPlugins({ q, limit: 5 }, () => {
        pluginRequestFailed = true
      }, controller.signal)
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
      void searchSites({ q, limit: 12, categoryId, identity, nocorrect: nocorrectQuery !== null && nocorrectQuery === q }, controller.signal)
        .then((res) => {
          if (controller.signal.aborted || activeQueryRef.current !== q) return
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
        })
        .catch(() => {
          if (controller.signal.aborted || activeQueryRef.current !== q) return
          setLoading(false)
          setDegraded(true)
        })
    }, delay)
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current)
      abortRef.current?.abort()
      moreAbortRef.current?.abort()
    }
  }, [query, categoryId, identity, retryToken, nocorrectQuery])

  /**
   * 拼音库触发加载（04 §1.3，写死）：面板打开后，第一次出现拉丁字母查询
   * 且本地行目录非空时执行 `import('pinyin-pro')`（Promise 缓存复用，
   * 加载失败时静默回落旧匹配、面板不报错；pre-fetch 先不开，等 P-d 实测）。
   * 中文查询、空查询、纯数字查询均不触发；面板未打开时不加载。
   */
  useEffect(() => {
    if (pinyinReady || !isFocused) return
    if (!isLatinQuery(query)) return
    if (ZERO_RTT_TOOLS.length === 0 && favoritesItemsLength === 0) return
    let cancelled = false
    void ensurePinyinLoaded().then((ok) => {
      if (!cancelled && ok) setPinyinReady(true)
    })
    return () => {
      cancelled = true
    }
  }, [query, isFocused, pinyinReady, favoritesItemsLength])

  /** 加载下一页并追加（同一查询的延续——服务端因此不重复记事件） */
  const loadMore = useCallback(() => {
    const q = query.trim()
    if (!q || loadingMore) return
    setLoadingMore(true)
    setMoreFailed(false)
    const controller = new AbortController()
    moreAbortRef.current = controller
    void searchSites({ q, limit: 12, offset: offsetRef.current, categoryId, identity }, controller.signal)
      .then((res) => {
        // 查询已经变了：这一页属于上一个查询。放进去会把旧结果混进新列表，
        // offsetRef 也会被污染，后续分页永远错位。
        if (controller.signal.aborted || activeQueryRef.current !== q) return
        setHits((prev) => [...prev, ...res.hits])
        offsetRef.current += res.hits.length
        setHasMore(Boolean(res.hasMore))
        // 追加页为空 = 池子到底（防御：服务端说有但实际没有）
        if (res.hits.length === 0) setHasMore(false)
      })
      .catch(() => {
        if (controller.signal.aborted) return
        // 请求失败 ≠ 召回池到底：以前这里把 hasMore 置 false，按钮从此消失，
        // 一次瞬间故障就把后面的结果永久封住，而且没有任何说明。
        setMoreFailed(true)
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingMore(false)
      })
  }, [query, categoryId, identity, loadingMore])
  return {
    hits,
    pluginHits,
    pluginLoading,
    pluginFailed,
    pluginSemanticFallback,
    allCollections,
    matchedCollections,
    loading,
    degraded,
    semanticAvailable,
    hasMore,
    loadingMore,
    moreFailed,
    suggestions,
    popular,
    fallbackHint,
    relaxedFacets,
    relationHits,
    inferredFacets,
    inferredTag,
    inferredCategory,
    excludedTerms,
    didYouMean,
    correction,
    nocorrectQuery,
    setNocorrectQuery,
    queryExpansion,
    retryToken,
    setRetryToken,
    abortRef,
    moreAbortRef,
    debounceRef,
    isComposingRef,
    skipDebounceRef,
    pinyinReady,
    loadMore,
  }
}
