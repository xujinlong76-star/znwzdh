'use client'

/**
 * SearchPalette —— 接入中枢混合检索引擎的命令面板。
 *
 * 与上游 search-bar 的区别：上游只在客户端对 navigation.json 做 includes() 过滤，
 * 拼音 / 语义 / BM25 / 个性化全部闲置。本组件把同一个 ⌘K 面板接到
 * /api/search 上，四路召回 + RRF 融合的结果直接可用。
 *
 * 工程要点：
 *  - 防抖 200ms + AbortController 取消在途请求（快打字不抖动、不竞态）
 *  - 结果带通道徽标（exact/fts/pinyin/semantic/personal）与语义可用性提示
 *  - 中枢不可用时明示降级，而不是假装"没有结果"
 *  - 空查询展示最近搜索（服务端历史，匿名 anonId 也可用）
 */

import { useState, useRef, useEffect, useCallback, useMemo, Fragment } from 'react'
import Link from 'next/link'
import dynamic from 'next/dynamic'
import { Input } from '@/registry/new-york/ui/input'
import { Command, CommandList } from '@/registry/new-york/ui/command'
import { Search, X, Star, Clock, Loader2, Sparkles, Layers, GitCompare, Zap, ArrowRight, GitFork, Store, Download, ExternalLink, PencilLine, Share2, Upload, RotateCcw, LayoutTemplate, Sun, Moon, Wrench, Hash, Radar, Maximize2 } from 'lucide-react'
import { Button } from '@/registry/new-york/ui/button'
import {
  reportClick,
  type HubSearchHit,
} from '@/lib/navhub-api'
import type { RecentSearchItem } from '@/lib/recent-search'
import { pluginKindLabel } from '@/lib/plugins/plugin-manifest'
import { recordOfflineVisit, type RecentVisit } from '@/lib/offline-recent'
import { planSearchPanel } from '@/lib/search-panel'
import { openCopilot } from '@/lib/ai-entry'
import {
  SEARCH_AI_PLACEHOLDER,
  readSearchAiMode,
  resolveAiModeInput,
  writeSearchAiMode,
} from '@/lib/search-ai-mode'
import {
  detectDiscoveryIntent,
  resolveSimilarModeInput,
  type SearchDiscoveryTab,
} from '@/lib/search-discovery-intent'
import { SearchPaletteAiTab, AI_FALLBACK_SCENES } from '@/components/search/search-palette-ai-tab'
import { SearchPaletteSimilarTab, SIMILAR_QUICK_SEEDS } from '@/components/search/search-palette-similar-tab'
import { getIdentity } from '@/lib/identity'
import { relaxedPricingNotice, searchHref } from '@/lib/search-page'
import { useFavorites } from '@/hooks/useFavorites'
import { useToast } from '@/components/ui/use-toast'
import type { SiteConfig } from '@/types/site'
import { spotlightHotkeyHint, useUserPreferences } from '@/lib/user-preferences'
import { SiteFavicon } from '@/components/site-favicon'
import { isSafeHttpUrl, safeHref } from '@/lib/safe-url'
import { getModifierKey } from '@/lib/platform'
import {
  useFeatureMask,
  stripFeaturePrefix,
} from '@/lib/modular/feature-mask-store'
import { useHomeDIY } from '@/lib/modular/use-home-diy'
import { useDensity } from '@/components/density-provider'
import { BUILTIN_DIY_PRESETS } from '@/lib/modular/diy-presets'
import type { DiyPaletteActionItem } from '@/lib/modular/diy-palette-actions'
import {
  matchQuicklinkCommand,
  type QuicklinkEntry,
} from '@/lib/quicklinks'
import { useTheme } from 'next-themes'



// 三张「命中才出现」的富卡片：只有查询触发对应意图时才需要它们的代码。
// 静态导入会把投机解析、对比矩阵、架构配方三条知识库一起打进首屏。
import { AlgorithmHudBadge } from './algorithm-hud-badge'
/** 添加自定义站点弹窗（P1 #8）：与 navigation-content 同款懒加载，Radix Dialog 不进首屏 */
const AddSiteDialog = dynamic(
  () => import('@/components/add-site-dialog').then((m) => m.AddSiteDialog),
  { ssr: false }
)
import {
  CHANNEL_LABELS,
  DIY_ACTION_ICONS,
  Highlighted,
  NavDigitBadge,
  PALETTE_ACTION_ICONS,
  PALETTE_TOOL_ICONS,
  PaletteFooterHint,
  PaletteSyntaxHint,
  parseOmniCommand,
} from './search-palette/palette-primitives'
export { NavDigitBadge, PaletteFooterHint, PaletteSyntaxHint, parseOmniCommand } from './search-palette/palette-primitives'
import { useDiscoveryModes } from './search-palette/use-discovery-modes'
import { useSearchFetch } from './search-palette/use-search-fetch'
import { useRecentSearches } from './search-palette/use-recent-searches'
import { usePaletteActions } from './search-palette/use-palette-actions'
import { usePaletteIntents } from './search-palette/use-palette-intents'
import { usePaletteKeyboard } from './search-palette/use-palette-keyboard'
import { PaletteEmptyPanel } from './search-palette/palette-empty-panel'
import { PaletteResultsPanel } from './search-palette/palette-results-panel'


interface SearchPaletteProps {
  siteConfig?: SiteConfig
  /** 类目筛选（侧栏点击类目时带入） */
  categoryId?: string
  placeholder?: string
  /** 按需挂载后自动聚焦，承接轻量搜索入口的点击与 / 快捷键。 */
  autoFocus?: boolean
  /** 快捷键在 chunk 到达前发出的 AI / 相似模式意图。 */
  initialDiscoveryMode?: 'ai' | 'similar'
  /** 三合一搜索窗「大窗工作台 / VS 深度横评」回调，由首页顶栏透传打开 AiFinderDialog */
  onOpenDiscoveryDialog?: (mode?: 'ai' | 'similar', initialQuery?: string) => void
}


export function SearchPalette({ siteConfig, categoryId, placeholder = '搜索导航…（中文 / 拼音 / 语义）（按 / 快速搜索）', autoFocus = false, initialDiscoveryMode, onOpenDiscoveryDialog }: SearchPaletteProps) {
  const [query, setQuery] = useState('')
  const [isFocused, setIsFocused] = useState(false)
  /** 知识图谱对标与实体关联方案命中 */
  const [modKey, setModKey] = useState<string>('⌘')
  useEffect(() => {
    setModKey(getModifierKey())
  }, [])
  const searchRef = useRef<HTMLDivElement>(null)
  const resultsPanelRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const {
    aiMode,
    similarMode,
    aiAutoRun,
    similarSubmitReq,
    setSimilarSubmitReq,
    similarKeyNavRef,
    activeDiscoveryTab,
    effectivePlaceholder,
    selectDiscoveryTab,
    toggleAiMode,
    toggleSimilarMode,
    switchToSimilarWithQuery,
    switchToAiWithQuery,
    applyModeFromInput,
  } = useDiscoveryModes({ initialDiscoveryMode, placeholder, setQuery, setIsFocused, inputRef })
  useEffect(() => {
    if (!autoFocus) return
    setIsFocused(true)
    const frame = requestAnimationFrame(() => inputRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [autoFocus])
  const identity = useMemo(() => getIdentity(), [])
  const favorites = useFavorites()
  const { toast } = useToast()
  const preferences = useUserPreferences()
  const featureMask = useFeatureMask()
  const {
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
  } = useSearchFetch({ query, categoryId, identity, isFocused, favoritesItemsLength: favorites.items.length })
  const {
    recent,
    recentVisits,
    recentDegraded,
    confirmClearRecent,
    handleDeleteRecent,
    handleClearRecent,
    mruNormBySiteId,
    orderedRecentVisits,
  } = useRecentSearches({ identity, isFocused, query, toast })
  const {
    unhideCategory,
    isEditingLayout,
    toggleEditingLayout,
    applyDIYPreset,
    exportPresetToUrlHash,
    stageImportForConfirm,
    resetDIYConfig,
    customCategories,
    addSiteToCustomCategory,
  } = useHomeDIY()
  /** 卡片密度住在用户偏好里（不在 DIY 配置里）：预设应用时当回调传给 applyDIYPreset */
  const { setDensity, cycleDensity, densityLabel } = useDensity()
  /** 主题切换（P1 #8）：与 ModeToggle 同一个 next-themes，不另起状态 */
  const { theme, resolvedTheme, setTheme } = useTheme()
  const {
    elderOn,
    addSiteOpen,
    setAddSiteOpen,
    addSiteTitle,
    setAddSiteTitle,
    addSiteHref,
    setAddSiteHref,
    addSiteDesc,
    setAddSiteDesc,
    addSiteTargetCatId,
    setAddSiteTargetCatId,
    addSiteSuggestion,
    diyImportInputRef,
    handleDiyAction,
    handleDiyImportFile,
    handlePaletteAction,
    handlePaletteTool,
    openFavorite,
    openQuicklink,
    handleAddCustomSiteSubmit,
    matchedDiyActions,
    matchedSceneActions,
    handleSceneAction,
    matchedPaletteActions,
    matchedPaletteTools,
    quicklinkBySiteId,
    quicklinkMatch,
    matchedPaletteQuicklinks,
    matchedPaletteFavorites,
    emptyPanelActions,
    emptyPanelFavorites,
  } = usePaletteActions({
    query,
    identity,
    favorites,
    toast,
    setQuery,
    setIsFocused,
    inputRef,
    hits,
    mruNormBySiteId,
    pinyinReady,
    diy: {
      isEditingLayout,
      toggleEditingLayout,
      applyDIYPreset,
      exportPresetToUrlHash,
      stageImportForConfirm,
      resetDIYConfig,
      customCategories,
      addSiteToCustomCategory,
    },
    density: { setDensity, cycleDensity, densityLabel },
    themeState: { theme, resolvedTheme, setTheme },
  })
  const {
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
  } = usePaletteIntents({
    query,
    identity,
    favorites,
    toast,
    featureMask,
    hits,
    speculativeZeroRttEnabled: preferences.speculativeZeroRttEnabled,
    correction,
    recent,
    allCollections,
    suggestions,
    siteLinkTarget: siteConfig?.navigation?.linkTarget,
    setQuery,
    setIsFocused,
    setRetryToken,
    inputRef,
  })
  const {
    activeIndex,
    showResults,
    pluginItems,
    rankedHits,
    displayHits,
    relatedStartIndex,
    exactSiteFirst,
    navItems,
    navIndexById,
    onSearchKeyDown,
  } = usePaletteKeyboard({
    query,
    isFocused,
    hits,
    pluginHits,
    suggestionGroups,
    matchedPaletteQuicklinks,
    matchedDiyActions,
    matchedSceneActions,
    matchedPaletteFavorites,
    matchedPaletteActions,
    matchedPaletteTools,
    aiMode,
    similarMode,
    similarKeyNavRef,
    setSimilarSubmitReq,
    quicklinkMatch,
    openQuicklink,
    toast,
    setIsFocused,
    inputRef,
    resultsPanelRef,
  })






  /* 点击外部关闭 */
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (searchRef.current && !searchRef.current.contains(e.target as Node)) setIsFocused(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [])

  /* 呼出键归 SpotlightModal 一处处理（它是超级控制台唯一的入口，没有别的按钮能开它）。
     原来这里也挂一个 keydown 抢焦点：同一次 ⌘K 既开弹窗又聚焦内联框，
     第二个按键还会把刚开的弹窗 toggle 掉 —— 用户看到的是快捷键失灵。
     内联面板只保留「在自己有焦点时 Esc 收起」。 */
  useEffect(() => {
    if (!isFocused) return
    const onKey = (e: KeyboardEvent) => {
      const isEsc = e.key === 'Escape' || e.key === 'Esc' || e.code === 'Escape' || e.keyCode === 27
      if (!isEsc) return
      const activeEl = document.activeElement
      const inSearch = Boolean(activeEl && searchRef.current?.contains(activeEl))
      const hasOpenModal = Boolean(document.querySelector('[role="dialog"][data-state="open"]'))
      // 只有「焦点在搜索容器内」或「没有其它模态弹窗且未落入其它表单控件」时响应 Esc，
      // 既解决点击面板 Tab/按钮后 Esc 失效，又不劫持其它模态框的 Esc。
      if (hasOpenModal) return
      if (!inSearch && activeEl && activeEl !== document.body && activeEl !== document.documentElement) return
      e.preventDefault()
      e.stopPropagation()
      setIsFocused(false)
      inputRef.current?.blur()
    }
    window.addEventListener('keydown', onKey, { capture: true })
    return () => window.removeEventListener('keydown', onKey, { capture: true })
  }, [isFocused])























  const panel = planSearchPanel({
    loading: loading || pluginLoading,
    degraded,
    // 展示口径：只计站点（displayHits）。插件是独立通道——插件命中不能掩盖"没有找到相关站点"，
    // 否则无意义词因插件按单字弱匹配（如"站"）命中而永远看不到站点空态。
    // 插件结果仍在独立区块展示；站点空态只回答"有没有找到站点"。
    hitCount: displayHits.length,
    query,
    hasWidgetResult: Boolean(
      speculativeResult ||
      comparisonMatrix ||
      architectureRecipe ||
      relationHits.length > 0 ||
      didYouMean ||
      inferredTag ||
      inferredCategory ||
      excludedTerms.length > 0 ||
      Object.keys(inferredFacets).length > 0
    ),
    searchEngine: preferences.defaultSearchEngine,
  })

  const omniCommand = useMemo(() => parseOmniCommand(query), [query])
  const searchIntentHint = useMemo(
    () => (activeDiscoveryTab === 'search' ? detectDiscoveryIntent(query) : null),
    [activeDiscoveryTab, query],
  )

  /**
   * 零结果引导里三个语法芯片的统一行为：把算子骨架追加到现有查询词末尾并聚焦输入框，
   * 用户接着打标签/类目/排除词即可。不直接替换查询词——那不是用户想要的，
   * 无提示地清掉他已经打过的词更糟。
   */
  const appendSyntaxOperator = (op: '#' | '@' | '-') => {
    setQuery((prev) => {
      const base = prev.trimEnd()
      return base ? `${base} ${op}` : op
    })
    inputRef.current?.focus()
  }

  const unifiedModeHeader = (
    <div className="sticky top-0 z-20 flex items-center justify-between gap-1.5 border-b border-border/70 bg-popover px-2.5 py-2">
      <div
        role="tablist"
        aria-label="三合一融合搜索模式"
        className="inline-flex min-w-0 items-center rounded-lg border border-border/70 bg-muted/50 p-0.5"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeDiscoveryTab === 'search'}
          onClick={() => selectDiscoveryTab('search')}
          className={`inline-flex h-7 items-center gap-1 rounded-md px-2 sm:px-2.5 text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
            activeDiscoveryTab === 'search'
              ? 'bg-primary text-primary-foreground shadow-2xs'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>全站检索</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeDiscoveryTab === 'ai'}
          onClick={() => selectDiscoveryTab('ai')}
          className={`inline-flex h-7 items-center gap-1 rounded-md px-2 sm:px-2.5 text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
            activeDiscoveryTab === 'ai'
              ? 'bg-primary text-primary-foreground shadow-2xs'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>AI 找站</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeDiscoveryTab === 'similar'}
          onClick={() => selectDiscoveryTab('similar')}
          className={`inline-flex h-7 items-center gap-1 rounded-md px-2 sm:px-2.5 text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
            activeDiscoveryTab === 'similar'
              ? 'bg-primary text-primary-foreground shadow-2xs'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          <Radar className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>找相似</span>
        </button>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {onOpenDiscoveryDialog ? (
          <button
            type="button"
            onClick={() => {
              const targetMode: 'ai' | 'similar' = activeDiscoveryTab === 'similar' ? 'similar' : 'ai'
              setIsFocused(false)
              onOpenDiscoveryDialog(targetMode, query.trim() || undefined)
            }}
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-border/70 bg-card px-2 text-[11px] font-medium text-muted-foreground hover:border-primary/40 hover:text-primary transition-colors cursor-pointer whitespace-nowrap"
            title="在宽屏独立工作台弹窗中深度探索与 VS 横评"
            aria-label="打开宽屏独立工作台弹窗"
          >
            <Maximize2 className="h-3 w-3 shrink-0" />
            <span className="hidden sm:inline">大窗工作台</span>
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => {
            setIsFocused(false)
            inputRef.current?.blur()
          }}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
          title="收起搜索面板 (Esc)"
          aria-label="收起搜索面板"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  )

  const pluginSectionNode = (
    <>
      {pluginItems.length > 0 && (
        <div className="border-b border-border/60">
          <div className="px-3.5 py-2 flex items-center justify-between gap-2 bg-primary/5">
            <span className="text-xs font-semibold text-primary flex items-center gap-1.5">
              <Store className="h-3.5 w-3.5" />
              插件市场
              {pluginLoading && <Loader2 className="h-3 w-3 animate-spin opacity-60" />}
              {pluginSemanticFallback && (
                <span className="text-[10px] font-normal text-muted-foreground">语义未就绪 · 关键词匹配</span>
              )}
            </span>
            <Link
              href={`/marketplace?q=${encodeURIComponent(query.trim())}`}
              onClick={() => setIsFocused(false)}
              className="text-[11px] text-primary/80 hover:text-primary hover:underline"
            >
              查看全部插件结果
            </Link>
          </div>
          <div className="p-1.5 space-y-1">
            {pluginItems.map((p) => (
              <Link
                key={p.id}
                id={`navhub-search-opt-${navIndexById.get('plugin-' + p.id) ?? -1}`}
                data-nav-index={navIndexById.get('plugin-' + p.id) ?? -1}
                data-nav-item="plugin"
                aria-current={navIndexById.get('plugin-' + p.id) === activeIndex ? 'true' : undefined}
                href={`/marketplace/${encodeURIComponent(p.slug)}`}
                onClick={() => setIsFocused(false)}
                className={`flex items-center gap-2.5 rounded-lg px-2.5 py-2 transition-colors ${
                  navIndexById.get('plugin-' + p.id) === activeIndex ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50'
                }`}
              >
                <NavDigitBadge index={navIndexById.get('plugin-' + p.id) ?? -1} />
                <span className="w-8 h-8 rounded-lg bg-primary/10 border border-primary/15 flex items-center justify-center shrink-0">
                  <Store className="h-4 w-4 text-primary" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="text-sm font-medium truncate">
                      <Highlighted text={p.name} query={query} />
                    </span>
                    <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-muted text-muted-foreground shrink-0">
                      {pluginKindLabel(p.kind)}
                    </span>
                  </span>
                  {p.description && (
                    <span className="block text-xs text-muted-foreground truncate mt-0.5">
                      <Highlighted text={p.description} query={query} />
                    </span>
                  )}
                </span>
                <span className="flex items-center gap-2 text-[10px] text-muted-foreground shrink-0 font-mono">
                  {(p.installCount ?? 0) > 0 && (
                    <span className="inline-flex items-center gap-0.5">
                      <Download className="h-3 w-3" />
                      {p.installCount}
                    </span>
                  )}
                  {(p.reviewCount ?? 0) > 0 && (
                    <span className="inline-flex items-center gap-0.5 text-amber-500">
                      <Star className="h-3 w-3 fill-amber-400" />
                      {(p.ratingAvg ?? 0).toFixed(1)}
                    </span>
                  )}
                  <ArrowRight className="h-3 w-3 opacity-40" />
                </span>
              </Link>
            ))}
          </div>
        </div>
      )}
      {pluginFailed && pluginItems.length === 0 && (
        <div className="px-3.5 py-2 text-[11px] text-amber-700 dark:text-amber-400 border-b flex items-center gap-1.5">
          <Store className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span>插件结果本次没有取回（不是插件市场没有匹配），站点结果不受影响。</span>
          <button
            className="underline underline-offset-2 hover:no-underline shrink-0"
            onClick={() => setRetryToken((n) => n + 1)}
          >
            重试
          </button>
        </div>
      )}
    </>
  )

  return (
    <div
      ref={searchRef}
      className="relative w-full max-w-2xl min-w-0 mx-auto"
      onKeyDown={(e) => {
        if (!isFocused) return
        if (e.key !== 'Escape' && e.key !== 'Esc' && e.code !== 'Escape' && e.keyCode !== 27) return
        if (document.querySelector('[role="dialog"][data-state="open"]')) return
        e.preventDefault()
        e.stopPropagation()
        setIsFocused(false)
        inputRef.current?.blur()
      }}
    >
      {/* DIY「导入」的文件选择框 */}
      <input
        ref={diyImportInputRef}
        type="file"
        accept=".json,application/json"
        aria-label="选择排版配置 JSON 文件"
        onChange={handleDiyImportFile}
        className="hidden"
      />
      {/* 添加自定义站点弹窗（P1 #8）：只在打开时挂载，Radix Dialog 不进首屏 */}
      {addSiteOpen && (
        <AddSiteDialog
          open={addSiteOpen}
          onOpenChange={(open) => { if (!open) setAddSiteOpen(false) }}
          title={addSiteTitle}
          href={addSiteHref}
          desc={addSiteDesc}
          onTitleChange={setAddSiteTitle}
          onHrefChange={setAddSiteHref}
          onDescChange={setAddSiteDesc}
          suggestion={addSiteSuggestion}
          onPickSuggestion={(categoryId) => setAddSiteTargetCatId(categoryId)}
          onSubmit={handleAddCustomSiteSubmit}
        />
      )}
      {/* 新建收藏预填弹窗（容错纠错出口二）：与 DIY 的 addSiteOpen 是两套状态，
          提交走 /api/me/custom-sites + 收藏联动，不是本地 DIY 板 */}
      {createOpen && (
        <AddSiteDialog
          open={createOpen}
          onOpenChange={(open) => { if (!open) setCreateOpen(false) }}
          title={createForm.title}
          href={createForm.href}
          desc={createForm.note}
          onTitleChange={(v) => setCreateForm((f) => ({ ...f, title: v }))}
          onHrefChange={(v) => setCreateForm((f) => ({ ...f, href: v }))}
          onDescChange={(v) => setCreateForm((f) => ({ ...f, note: v }))}
          suggestion={null}
          onPickSuggestion={() => {}}
          onSubmit={handleCreateFavoriteSubmit}
          dialogTitle="新建收藏"
          dialogDescription="保存到「我的站点」（登录后跨设备同步）。网址必填：请粘贴真实网址，不会按关键词猜一个地址。"
        />
      )}
      {/* 搜索框 Flex 内布局：外层做输入框边框样式，左侧图标 + 中间 input（flex-1 min-w-0）
          + 右侧 shrink-0 操作区（AI 切换 / 清空 / ⌘K 徽章）。右侧操作区不用裸 absolute
          定位——旧实现里 absolute 簇 + 固定右 padding 在 1024px 档会被
          根节点的 lg 档 420px 最小宽度顶出父容器，与「AI 找站」「今日」按钮叠在一起。 */}
      <div
        className={`flex items-center gap-2 rounded-xl border bg-background/90 pl-3 pr-2 shadow-xs transition-all focus-within:ring-2 hover:border-border-strong dark:bg-muted/20 ${
          aiMode
            ? 'border-violet-400/70 focus-within:border-violet-400/80 focus-within:ring-violet-400/30'
            : similarMode
              ? 'border-sky-500/70 focus-within:border-sky-500/80 focus-within:ring-sky-500/30'
              : 'border-border-strong focus-within:border-primary/50 focus-within:ring-primary/20'
        }`}
      >
        {aiMode ? (
          <Sparkles className="h-4 w-4 shrink-0 text-violet-700 dark:text-violet-300" aria-hidden="true" />
        ) : similarMode ? (
          <Radar className="h-4 w-4 shrink-0 text-sky-700 dark:text-sky-300" aria-hidden="true" />
        ) : (
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        )}
        <Input aria-label={effectivePlaceholder}
          data-search-input
          ref={inputRef}
          /* 2026-11-21 移动端输入人因（与 ui/search-input 同口径）：
             关闭 autoCapitalize/autoCorrect 防「react」被改写；
             enterKeyHint 让 iOS/Android 回车键显示「搜索」。 */
          type="search"
          inputMode="search"
          enterKeyHint="search"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          role="combobox"
          aria-expanded={isFocused}
          aria-autocomplete="list"
          aria-controls={
            isFocused && aiMode
              ? 'navhub-search-ai-panel'
              : isFocused && similarMode
                ? 'navhub-search-similar-panel'
                : showResults
                  ? 'navhub-search-results-panel'
                  : isFocused
                    ? 'navhub-search-suggest-panel'
                    : undefined
          }
          aria-activedescendant={
            activeIndex >= 0 && navItems.length > 0 ? `navhub-search-opt-${activeIndex}` : undefined
          }
          onKeyDown={onSearchKeyDown}
          placeholder={effectivePlaceholder}
          value={query}
          onChange={(e) => {
            // 与 Spotlight 同一约定：行首 `?` / `ai ` 自动进 AI 模式；`sim ` / `相似 ` 自动进找相似模式。
            const resolvedSimilar = resolveSimilarModeInput(e.target.value)
            if (resolvedSimilar.similarMode) {
              applyModeFromInput('similar')
              setQuery(resolvedSimilar.query)
              setIsFocused(true)
              return
            }
            const resolved = resolveAiModeInput(e.target.value)
            if (resolved.aiMode && !aiMode) {
              applyModeFromInput('ai')
            }
            setQuery(resolved.query)
            setIsFocused(true)
          }}
          // IME 组词期暂停防抖检索（04 §5.2-2，三件套之二）：
          // 开始组词时取消在途检索（复用 AbortController 取消逻辑），防止
          // 半截查询回包覆盖组词完成后的结果；组词完成后立即用完整 query
          // 触发一次检索（不等待 200ms 防抖，见 skipDebounceRef）。
          onCompositionStart={() => {
            isComposingRef.current = true
            if (debounceRef.current) clearTimeout(debounceRef.current)
            if (abortRef.current) abortRef.current.abort()
            if (moreAbortRef.current) moreAbortRef.current.abort()
          }}
          onCompositionEnd={() => {
            isComposingRef.current = false
            skipDebounceRef.current = true
          }}
          onFocus={() => setIsFocused(true)}
          className="h-9.5 min-w-0 flex-1 border-0 bg-transparent px-0 py-1 shadow-none focus-visible:ring-0 text-base sm:text-sm placeholder:text-[13px] sm:placeholder:text-sm [&::-webkit-search-cancel-button]:hidden"
        />
        <div className="flex shrink-0 items-center gap-1.5">
          {loading && !aiMode && !similarMode && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
          {!query && !aiMode && !similarMode && (
            <kbd
              aria-hidden="true"
              title="按 / 快速搜索"
              className="hidden h-5 min-w-5 select-none items-center justify-center rounded border border-border/60 bg-muted/60 px-1.5 font-mono text-[11px] font-medium text-muted-foreground shadow-2xs xl:inline-flex pointer-coarse:hidden"
            >
              /
            </kbd>
          )}
          <Button
            variant="ghost"
            size="sm"
            onClick={toggleAiMode}
            aria-pressed={aiMode}
            aria-label={aiMode ? '退出 AI 模式' : '切换到 AI 模式'}
            title={aiMode ? 'AI 模式开：场景找站或回车问 AI' : 'AI 找站：场景推荐或回车直接问 AI'}
            className={`h-6 px-1.5 rounded-full text-[11px] font-semibold gap-0.5 ${aiMode ? 'bg-violet-500/15 text-violet-600 dark:text-violet-300 ring-1 ring-violet-400/60' : 'text-muted-foreground hover:bg-muted'}`}
          >
            <Sparkles className="h-3 w-3 shrink-0" />
            <span className="md:hidden xl:inline">AI</span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={toggleSimilarMode}
            aria-pressed={similarMode}
            aria-label={similarMode ? '退出找相似模式' : '切换到找相似模式'}
            title={similarMode ? '找相似模式开：输入网址或站名查平替' : '找相似网站：输入网址或站名查 5 维相似平替（也可输入 sim 域名）'}
            className={`h-6 px-1.5 rounded-full text-[11px] font-semibold gap-0.5 ${similarMode ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300 ring-1 ring-sky-400/60' : 'text-muted-foreground hover:bg-muted'}`}
          >
            <Radar className="h-3 w-3 shrink-0" />
            <span className="md:hidden xl:inline">相似</span>
          </Button>
          {query && (
            <Button variant="ghost" size="sm" onClick={() => { setQuery(''); inputRef.current?.focus() }} className="h-6 w-6 p-0 rounded-full hover:bg-muted" aria-label="清空搜索词" title="清空搜索词">
              <X className="h-3 w-3" />
            </Button>
          )}
          {/* <1536px 隐藏：1280px 档徽章 91px 会把输入框压到只剩 18px（复核
              2026-11-20 实测），占位符全截断、核心搜索近乎不可用；改到 min-[1536px]
              才显示。隐藏后呼出键仍可按 ⌘K / / 使用，title 保留提示。
              2026-11-20：徽标改为可点击按钮——超级搜索改由 Ctrl/⌘+Shift+K 或
              此按钮触发（派发 open-spotlight，网守与弹窗都会接），Ctrl/⌘+K
              改为聚焦顶栏搜索框。 */}
          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent('open-spotlight'))}
            className="hidden h-5 select-none items-center gap-0.5 rounded-md border border-border/50 bg-muted/60 px-1.5 font-mono text-xs font-semibold text-muted-foreground opacity-100 min-[1536px]:flex min-[1536px]:pointer-coarse:hidden shadow-2xs hover:bg-muted cursor-pointer"
            title={spotlightHotkeyHint(preferences.spotlightShortcut, modKey) + ' 呼出超级搜索（点击打开）'}
            aria-label="打开超级搜索"
          >
            {/* 徽标必须与真正生效的呼出键一致：选了「仅 /」还显示 ⌘K 就是在骗用户 */}
            <kbd>
              <span>{spotlightHotkeyHint(preferences.spotlightShortcut, modKey)}</span>
            </kbd>
          </button>
        </div>
      </div>

      {/* 读屏播报：输入是防抖的，结果更新没有视觉焦点变化，
          没有 live region 时读屏用户完全不知道「搜到了几条 / 搜完了」。
          role=status 隐含 aria-live=polite，只播报增量，不打断当前朗读。 */}
      <p className="sr-only" role="status" aria-live="polite">
        {loading
          ? '正在检索'
          : query.trim()
            ? degraded && displayHits.length === 0
              ? // 读屏同样不能把「没问成功」说成「没有找到」
                '检索服务暂时不可用，本次没有取回站点结果'
              : displayHits.length > 0 || pluginItems.length > 0 || matchedPaletteFavorites.length > 0 || matchedPaletteActions.length > 0 || matchedPaletteTools.length > 0
                ? `找到 ${displayHits.length + pluginItems.length + matchedPaletteFavorites.length + matchedPaletteActions.length + matchedPaletteTools.length} 条结果`
                : '没有找到匹配结果'
            : ''}
      </p>

      {isFocused && (aiMode || similarMode) && (
        <div
          id={aiMode ? 'navhub-search-ai-panel' : 'navhub-search-similar-panel'}
          className="fixed inset-x-3 top-[calc(3.75rem+max(env(safe-area-inset-top,0px),0px))] sm:absolute sm:inset-x-auto sm:top-full sm:left-0 sm:w-[min(660px,calc(100vw-2rem))] md:w-[min(700px,calc(100vw-19rem))] mt-0 sm:mt-2.5 bg-popover text-popover-foreground border border-border rounded-xl shadow-2xl ring-1 ring-black/5 dark:ring-white/10 z-50 max-h-[min(78vh,calc(100dvh-110px))] flex flex-col overflow-hidden animate-in fade-in-50 zoom-in-95 duration-150"
        >
          {unifiedModeHeader}
          <div className="min-h-0 flex-1 overflow-y-auto">
            {aiMode ? (
              <SearchPaletteAiTab
                query={query}
                onQueryChange={setQuery}
                autoRun={aiAutoRun}
                onSwitchToSimilar={switchToSimilarWithQuery}
                onAskCopilot={(q) => {
                  setIsFocused(false)
                  openCopilot({ query: q, source: 'programmatic' })
                }}
                onOpenExpandedDialog={
                  onOpenDiscoveryDialog
                    ? (q) => {
                        setIsFocused(false)
                        onOpenDiscoveryDialog('ai', q)
                      }
                    : undefined
                }
                onClosePanel={() => setIsFocused(false)}
              />
            ) : (
              <SearchPaletteSimilarTab
                query={query}
                onQueryChange={setQuery}
                submitRequest={similarSubmitReq}
                keyNavRef={similarKeyNavRef}
                onSwitchToAi={(q) => switchToAiWithQuery(q)}
                onOpenExpandedDialog={
                  onOpenDiscoveryDialog
                    ? (q) => {
                        setIsFocused(false)
                        onOpenDiscoveryDialog('similar', q)
                      }
                    : undefined
                }
                onClosePanel={() => setIsFocused(false)}
              />
            )}
          </div>
        </div>
      )}

      {isFocused && !aiMode && !similarMode && !query.trim() && (
        <PaletteEmptyPanel
          unifiedModeHeader={unifiedModeHeader}
          recent={recent}
          handleDeleteRecent={handleDeleteRecent}
          handleClearRecent={handleClearRecent}
          emptyPanelFavorites={emptyPanelFavorites}
          openFavorite={openFavorite}
          quicklinkBySiteId={quicklinkBySiteId}
          query={query}
          setQuery={setQuery}
          setIsFocused={setIsFocused}
          switchToAiWithQuery={switchToAiWithQuery}
          switchToSimilarWithQuery={switchToSimilarWithQuery}
          identity={identity}
          emptyPanelActions={emptyPanelActions}
          handlePaletteAction={handlePaletteAction}
          resolvedTheme={resolvedTheme}
          handleDiyAction={handleDiyAction}
          selectDiscoveryTab={selectDiscoveryTab}
          isEditingLayout={isEditingLayout}
          orderedRecentVisits={orderedRecentVisits}
          recentDegraded={recentDegraded}
          confirmClearRecent={confirmClearRecent}
        />
      )}

      {showResults && !aiMode && !similarMode && (
        <PaletteResultsPanel
          prunedRecall={prunedRecall}
          speculativeResult={speculativeResult}
          comparisonMatrix={comparisonMatrix}
          architectureRecipe={architectureRecipe}
          aiComparisonMatrix={aiComparisonMatrix}
          aiComparisonLoading={aiComparisonLoading}
          aiRecipe={aiRecipe}
          aiRecipeLoading={aiRecipeLoading}
          actionIntentData={actionIntentData}
          actionIntentLoading={actionIntentLoading}
          triggerAiRecipe={triggerAiRecipe}
          wantedNote={wantedNote}
          runPanelAction={runPanelAction}
          suggestionGroups={suggestionGroups}
          applySuggestion={applySuggestion}
          openSite={openSite}
          linkTarget={linkTarget}
          matchedDiyActions={matchedDiyActions}
          handleDiyAction={handleDiyAction}
          matchedSceneActions={matchedSceneActions}
          handleSceneAction={handleSceneAction}
          matchedPaletteFavorites={matchedPaletteFavorites}
          openFavorite={openFavorite}
          matchedPaletteActions={matchedPaletteActions}
          handlePaletteAction={handlePaletteAction}
          matchedPaletteTools={matchedPaletteTools}
          handlePaletteTool={handlePaletteTool}
          matchedPaletteQuicklinks={matchedPaletteQuicklinks}
          openQuicklink={openQuicklink}
          quicklinkMatch={quicklinkMatch}
          activeIndex={activeIndex}
          showResults={showResults}
          pluginItems={pluginItems}
          rankedHits={rankedHits}
          displayHits={displayHits}
          relatedStartIndex={relatedStartIndex}
          exactSiteFirst={exactSiteFirst}
          navItems={navItems}
          navIndexById={navIndexById}
          correction={correction}
          degraded={degraded}
          didYouMean={didYouMean}
          excludedTerms={excludedTerms}
          fallbackHint={fallbackHint}
          hasMore={hasMore}
          inferredCategory={inferredCategory}
          inferredFacets={inferredFacets}
          inferredTag={inferredTag}
          loadMore={loadMore}
          loadingMore={loadingMore}
          matchedCollections={matchedCollections}
          moreFailed={moreFailed}
          popular={popular}
          queryExpansion={queryExpansion}
          relationHits={relationHits}
          relaxedFacets={relaxedFacets}
          semanticAvailable={semanticAvailable}
          suggestions={suggestions}
          setNocorrectQuery={setNocorrectQuery}
          setRetryToken={setRetryToken}
          unifiedModeHeader={unifiedModeHeader}
          pluginSectionNode={pluginSectionNode}
          resultsPanelRef={resultsPanelRef}
          query={query}
          panel={panel}
          omniCommand={omniCommand}
          searchIntentHint={searchIntentHint}
          appendSyntaxOperator={appendSyntaxOperator}
          favorites={favorites}
          featureMask={featureMask}
          toast={toast}
          theme={theme}
          resolvedTheme={resolvedTheme}
          unhideCategory={unhideCategory}
          switchToAiWithQuery={switchToAiWithQuery}
          switchToSimilarWithQuery={switchToSimilarWithQuery}
          setQuery={setQuery}
          setIsFocused={setIsFocused}
        />
      )}
    </div>
  )
}
