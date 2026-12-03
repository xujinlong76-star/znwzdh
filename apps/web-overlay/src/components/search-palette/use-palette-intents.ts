'use client'

/**
 * SearchPalette 意图层（2026-12-03 巨型组件拆分批一抽取）：
 * 0-RTT 推测意图/技术对比/架构配方/行动意图卡的数据派生，
 * 零结果出口动作（重试/换词/AI 找站/存待找/新建收藏），
 * 分组建议与站点打开。行为与原内联实现逐字一致，仅状态归属搬家。
 */
import { useCallback, useEffect, useMemo, useState, type RefObject } from 'react'
import type { ActionIntentCardData } from '@/components/action-intent-card'
import type { useToast } from '@/components/ui/use-toast'
import type { useFavorites } from '@/hooks/useFavorites'
import { openCopilot } from '@/lib/ai-entry'
import { findMatchingArchitectureRecipe } from '@/lib/architecture-recipe'
import { parseTechComparisonQuery } from '@/lib/comparison'
import { computePrunedSearchRecall, type FeatureMaskState } from '@/lib/modular/feature-mask-store'
import { createCustomSite, reportClick, type HubSearchHit, type HubSearchResult } from '@/lib/navhub-api'
import { recordOfflineVisit } from '@/lib/offline-recent'
import type { RecentSearchItem } from '@/lib/recent-search'
import { isSafeHttpUrl, safeHref } from '@/lib/safe-url'
import type { SearchPanelAction } from '@/lib/search-panel'
import { buildSearchSuggestions } from '@/lib/search-suggestions'
import { parseSpeculativeIntent } from '@/lib/speculative'
import { queryToTitleAndUrl } from '@/lib/submit-prefill'
import { useExternalLinkTarget } from '@/lib/user-preferences'
import { saveWantedSearch } from '@/lib/wanted-searches'
import type { HubCollection } from '@/lib/navhub-api'

export interface PaletteIntentsOptions {
  query: string
  identity: string
  favorites: ReturnType<typeof useFavorites>
  toast: ReturnType<typeof useToast>['toast']
  featureMask: FeatureMaskState
  hits: HubSearchHit[]
  speculativeZeroRttEnabled: boolean
  correction: HubSearchResult['correction'] | undefined
  recent: RecentSearchItem[]
  allCollections: HubCollection[]
  suggestions: string[]
  siteLinkTarget: string | undefined
  setQuery: (q: string) => void
  setIsFocused: (v: boolean) => void
  setRetryToken: (updater: (n: number) => number) => void
  inputRef: RefObject<HTMLInputElement | null>
}

export function usePaletteIntents(options: PaletteIntentsOptions) {
  const {
    query,
    identity,
    favorites,
    toast,
    featureMask,
    hits,
    speculativeZeroRttEnabled,
    correction,
    recent,
    allCollections,
    suggestions,
    siteLinkTarget,
    setQuery,
    setIsFocused,
    setRetryToken,
    inputRef,
  } = options
  /** 存为待找 / 新建收藏的操作回执（渲染在面板动作区下方） */
  const [wantedNote, setWantedNote] = useState<string | null>(null)
  /** 新建收藏预填弹窗（复用 AddSiteDialog，提交走 /api/me/custom-sites） */
  const [createOpen, setCreateOpen] = useState(false)
  const [createForm, setCreateForm] = useState({ title: '', href: '', note: '' })

  const prunedRecall = useMemo(
    () => computePrunedSearchRecall(query, featureMask, hits),
    [query, featureMask, hits]
  )
  /**
   * 「0-RTT 推测意图即时计算」开关决定要不要原地算：关掉后不再产出算式 / CIDR /
   * UUIDv7 / 时间戳 / 色值 / cron / base64 这类即时结果卡。
   * 此前这条设置在全仓无人读取 —— 用户关掉它，卡片照出，界面在说假话。
   */
  const speculativeResult = useMemo(
    () => (speculativeZeroRttEnabled ? parseSpeculativeIntent(query) : null),
    [speculativeZeroRttEnabled, query],
  )
  const comparisonMatrix = useMemo(() => parseTechComparisonQuery(query), [query])
  const architectureRecipe = useMemo(() => findMatchingArchitectureRecipe(query), [query])
  const [aiComparisonMatrix, setAiComparisonMatrix] = useState<ReturnType<typeof parseTechComparisonQuery>>(null)
  const [aiComparisonLoading, setAiComparisonLoading] = useState(false)
  const [aiRecipe, setAiRecipe] = useState<ReturnType<typeof findMatchingArchitectureRecipe>>(null)
  const [aiRecipeLoading, setAiRecipeLoading] = useState(false)
  const [actionIntentData, setActionIntentData] = useState<ActionIntentCardData | null>(null)
  const [actionIntentLoading, setActionIntentLoading] = useState(false)

  useEffect(() => {
    setActionIntentData(null)
    const trimmed = query.trim()
    if (!trimmed || trimmed.length < 5) {
      setActionIntentLoading(false)
      return
    }
    const isActionQuery = /(怎么|如何|怎样|有没有|把.+转|去除|提取|在线|免安装|替代|制作|生成|转换|下载|压缩|how to|how do|how can|what is best|convert|extract|transcribe|remove)/i.test(trimmed)
    if (!isActionQuery) {
      setActionIntentLoading(false)
      return
    }
    let cancelled = false
    const controller = new AbortController()
    setActionIntentLoading(true)
    const timer = setTimeout(() => {
      fetch(`/api/hub/intent/action?q=${encodeURIComponent(trimmed)}`, { signal: controller.signal })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (!cancelled && data?.ok && data.isActionable) {
            setActionIntentData(data)
          }
        })
        .catch(() => { /* 降级或已取消 */ })
        .finally(() => {
          if (!cancelled) setActionIntentLoading(false)
        })
    }, 380)
    return () => {
      cancelled = true
      clearTimeout(timer)
      controller.abort()
    }
  }, [query])

  useEffect(() => {
    setAiComparisonMatrix(null)
    setAiRecipe(null)
    setAiRecipeLoading(false)
    const trimmed = query.trim()
    if (!trimmed || comparisonMatrix) {
      setAiComparisonLoading(false)
      return
    }
    const isVsQuery = /^(.+?)\s*(?:\bvs\.?\b|\bVS\.?\b|\bpk\b|\bPK\b|对比|对决)\s*(.+?)$/i.test(trimmed)
    if (!isVsQuery) {
      setAiComparisonLoading(false)
      return
    }
    let cancelled = false
    const controller = new AbortController()
    setAiComparisonLoading(true)
    const timer = setTimeout(() => {
      fetch(`/api/hub/comparisons?q=${encodeURIComponent(trimmed)}`, { signal: controller.signal })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (!cancelled && data?.ok && data.matrix) {
            setAiComparisonMatrix(data.matrix)
          }
        })
        // 配方请求失败不打扰用户：下方 catch 已经负责提示，这里只是避免未处理的 rejection
      .catch(() => { /* 由外层 catch 统一降级或已取消 */ })
        .finally(() => {
          if (!cancelled) setAiComparisonLoading(false)
        })
    }, 350)
    return () => {
      cancelled = true
      clearTimeout(timer)
      controller.abort()
    }
  }, [query, comparisonMatrix])

  const triggerAiRecipe = useCallback(async () => {
    const trimmed = query.trim()
    if (!trimmed || aiRecipeLoading) return
    setAiRecipeLoading(true)
    try {
      const res = await fetch(`/api/hub/recipes?q=${encodeURIComponent(trimmed)}`)
      if (res.ok) {
        const data = await res.json()
        if (data?.item) {
          setAiRecipe(data.item)
        }
      }
    } catch {
      // 容错降级
    } finally {
      setAiRecipeLoading(false)
    }
  }, [query, aiRecipeLoading])

  /** 提示块里的出口动作 */
  const runPanelAction = useCallback((action: SearchPanelAction) => {
    if (action.kind === 'retry') {
      setRetryToken((n) => n + 1)
      return
    }
    if (action.kind === 'clear') {
      // 2026-11-20 搜索假空态修复："换关键词"——清空查询词并聚焦输入框，
      // 面板保持打开（空查询时显示建议面板），用户直接输入新词。
      // 原先是 setIsFocused(false)（关闭面板），换关键词要多点一次输入框。
      setQuery('')
      setIsFocused(true)
      inputRef.current?.focus()
      return
    }
    if (action.kind === 'ai-find') {
      // A11 零结果出口：唤起全局 AI 找站抽屉并把完整查询词自动发过去；
      // 先收起面板，抽屉是全局挂载的（providers → GlobalAiGateway），不依赖面板存活。
      const q = query.trim()
      if (!q) return
      setIsFocused(false)
      openCopilot({ query: q, source: 'programmatic' })
      return
    }
    if (action.kind === 'save-wanted') {
      // 容错纠错出口一：存为待找（登录态调 API，匿名走本地存储）
      const q = query.trim()
      if (!q) return
      void saveWantedSearch(q, correction?.corrected ?? null).then((res) => {
        if (res.duplicate) setWantedNote('已在待找里了')
        else if (res.mode === 'local') setWantedNote('已存在本地待找，登录后才能在收录时通知你')
        else setWantedNote('已存为待找，收录时会在站内通知你')
      }).catch(() => setWantedNote('这次没能存下来，稍后再试'))
      return
    }
    if (action.kind === 'save-favorite') {
      // 容错纠错出口二：新建收藏——打开 AddSiteDialog 预填弹窗
      // （与 DIY 的 addSiteOpen 是两套状态：这里提交走 /api/me/custom-sites，
      //  不是本地 DIY 板，绝不能复用 handleAddCustomSiteSubmit）。
      const q = query.trim()
      if (!q) return
      const prefill = queryToTitleAndUrl(correction?.corrected ?? q)
      setCreateForm({
        title: prefill.title,
        href: prefill.url ?? '',
        note: correction?.corrected && correction.corrected !== q ? `原搜索词：${q}` : '',
      })
      setWantedNote(null)
      setCreateOpen(true)
      return
    }
    // browse-* / submit-site 由 <Link> 渲染，走客户端路由，不发生整页刷新
  }, [query, correction])

  /** 新建收藏弹窗提交：登录态存「我的站点」并联动收藏夹；401 匿名走本地收藏直存 */
  const handleCreateFavoriteSubmit = useCallback(async () => {
    // 存储读不出来时写入会被拒绝（为了不覆盖原数据）：必须先检查并说出来，
    // 与本文件收藏行入口、favorite-button 同款写法。
    if (favorites.storageBlocked) {
      toast({ title: '这一下没能保存', description: favorites.storageBlocked, variant: 'destructive' })
      return
    }
    const title = createForm.title.trim()
    const href = createForm.href.trim()
    if (!title || !href) return
    try {
      const item = await createCustomSite({ title, url: href, note: createForm.note.trim() || null })
      await favorites.toggle({ siteId: item.id, title: item.title, href: item.url })
      setCreateOpen(false)
      setWantedNote('已存入我的站点，并放进收藏夹')
    } catch (err) {
      if ((err as { status?: number })?.status === 401) {
        let hash = 5381
        const seed = `${title}\n${href}`
        for (let i = 0; i < seed.length; i += 1) hash = ((hash << 5) + hash + seed.charCodeAt(i)) >>> 0
        await favorites.toggle({ siteId: `custom:${hash.toString(16)}`, title, href })
        setCreateOpen(false)
        setWantedNote('已存进本地收藏（未登录，仅保存在当前设备）')
      } else {
        setWantedNote(err instanceof Error ? err.message : '保存失败，稍后再试')
      }
    }
  }, [createForm, favorites, toast])

  // 打开方式听用户中心的开关，站点配置只当默认值
  const linkTarget = useExternalLinkTarget(siteLinkTarget)

  /**
   * 分组建议（research #2）：打字时即时给出的快捷入口，排在结果分组之前。
   * 历史 / 专题 / 相关搜索三组（站点 / 插件 / DIY 操作下方已有完整分组，
   * 不复制）；由同一份防抖后的查询派生，不另起计时器、不发新请求——
   * 历史与专题是面板打开时已取到的数据，相关搜索随当次检索响应一起回来。
   * 总上限 8 条、每组至多 2 条，见 lib/search-suggestions。
   */
  const suggestionGroups = useMemo(
    () =>
      buildSearchSuggestions({
        query,
        history: recent.map((item) => item.query),
        collections: allCollections,
        relatedSearches: suggestions,
      }),
    [query, recent, allCollections, suggestions],
  )

  /** 采纳一条建议：历史 / 相关搜索行把词填回输入框（面板不关闭，可继续改）；
      专题行是 Link 直接进专题页，不走这里。 */
  const applySuggestion = useCallback((value: string) => {
    setQuery(value)
    inputRef.current?.focus()
  }, [])

  const openSite = useCallback((hit: HubSearchHit) => {
    const site = hit.site
    if (!site) return
    // 把「这次命中来自哪一路」带回中枢：telemetry.ts 只有在带 query 时才更新
    // LinUCB 通道权重；只发 siteId 会让在线学习永远收不到真实反馈。
    const channel = Object.entries(hit.contributions ?? {})
      .sort((a, b) => b[1].value - a[1].value)[0]?.[0]
    // site.url 来自后端检索结果（源头是站点库），先过安全闸再上报：
    // 非 http(s) 一律不跳也不记点击，避免 javascript: 之类的脏数据污染热度信号或直达执行
    const url = safeHref(site.url, '')
    if (!url || !isSafeHttpUrl(url)) return
    reportClick(site.id, identity, { query, channel })
    // 离线可用性（P2-3）：把这次访问写进本地「最近访问」快照（IndexedDB，
    // 隐私模式降级 localStorage）。断网时用户仍能从本地列表回到常用站点。
    // 放在安全闸之后：只记录真的会打开的站点。
    recordOfflineVisit({
      id: site.id,
      title: site.title ?? site.url,
      href: url,
      icon: site.iconKey ?? null,
    })
    if (linkTarget === '_self') window.location.href = url
    else window.open(url, linkTarget, 'noopener,noreferrer')
    // 查询词要保留：新标签页打开后用户回来还能在原查询上继续挑下一条，
    // 而不是被迫重打一遍（research #2「丢查询就要重打」的痛点）。
    // 面板只收起，查询与结果都留在原地；清空搜索仍由 × 按钮显式做。
    setIsFocused(false)
  }, [identity, linkTarget, query])
  return {
    prunedRecall,
    speculativeResult,
    comparisonMatrix,
    architectureRecipe,
    aiComparisonMatrix,
    aiComparisonLoading,
    aiRecipe,
    aiRecipeLoading,
    actionIntentData,
    actionIntentLoading,
    triggerAiRecipe,
    wantedNote,
    createOpen,
    setCreateOpen,
    createForm,
    setCreateForm,
    runPanelAction,
    handleCreateFavoriteSubmit,
    suggestionGroups,
    applySuggestion,
    openSite,
    linkTarget,
  }
}
