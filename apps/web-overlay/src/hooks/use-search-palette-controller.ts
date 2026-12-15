'use client'

/**
 * SearchPalette 控制器：内联搜索面板的全部状态、副作用与派生值。
 *
 * 2026-12-07 双面板合体收尾时从 search-palette.tsx 壳中抽出：壳只负责
 * 组合呈现子组件（search/search-palette-presentation.tsx），行为与抽出前
 * 逐行一致；检索状态机本身仍走共享无头引擎 useUnifiedOmnibar。
 */

import { useState, useRef, useEffect, useCallback, useMemo } from 'react'
import { useRouter } from 'next/navigation'
import { getBrowserStorage } from '@/lib/browser-storage'
import { recordLocalSearchHistory } from '@/lib/search-history-record'
import { reportClick, reportImpressions } from '@/lib/navhub-api/search'
import { fetchCollections, type HubCollection } from '@/lib/navhub-api/collections'
import { fetchCategories, fetchTags, type HubCategoryLite } from '@/lib/navhub-api/catalog'
import { createCustomSite } from '@/lib/navhub-api/favorites'
import type { HubSearchHit, HubTag } from '@/lib/navhub-api/types'
import { queryToTitleAndUrl } from '@/lib/submit-prefill'
import { saveWantedSearch } from '@/lib/wanted-searches'
import { buildSearchSuggestions, matchSuggestionText } from '@/lib/search-suggestions'
import type { RecentSearchItem } from '@/lib/recent-search'
import { recordOfflineVisit, splitRecentVisitsForBoost, type RecentVisit } from '@/lib/offline-recent'
import { planSearchPanel, type SearchPanelAction } from '@/lib/search-panel'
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
import { AI_FALLBACK_SCENES } from '@/components/search/search-palette-ai-tab'
import { SIMILAR_QUICK_SEEDS } from '@/components/search/search-palette-similar-tab'
import { getIdentity } from '@/lib/identity'
import { relaxedPricingNotice, searchHref } from '@/lib/search-page'
import { useFavorites } from '@/hooks/useFavorites'
import { useToast } from '@/components/ui/use-toast'
import type { SiteConfig } from '@/types/site'
import { useExternalLinkTarget, useUserPreferences } from '@/lib/user-preferences'
import { isProxyRequiredSite, useNetworkMode } from '@/lib/network-mode'
import {
  compactDecisionBadge,
  DECISION_FILTER_OPTIONS,
  EMPTY_DECISION_FILTERS,
  hasActiveDecisionFilter,
  matchesDecisionFilters,
  type DecisionFilterKey,
  type DecisionFilterState,
} from '@/lib/site-decision-badges'
import { parseTechComparisonQuery } from '@/lib/comparison'
import { findMatchingArchitectureRecipe } from '@/lib/architecture-recipe'
import { isSafeHttpUrl, safeHref, safeWindowOpen } from '@/lib/safe-url'
import { getModifierKey } from '@/lib/platform'
import {
  useFeatureMask,
  computePrunedSearchRecall,
  stripFeaturePrefix,
} from '@/lib/modular/feature-mask-store'
import { useHomeDIY } from '@/lib/modular/use-home-diy'
import { useDensity, type ContentDensity } from '@/components/density-provider'
import { BUILTIN_DIY_PRESETS } from '@/lib/modular/diy-presets'
import { copyFailureToast, copyText } from '@/lib/clipboard'
import {
  DIY_PALETTE_ACTION_DEFS,
  matchDiyPaletteActions,
  type DiyPaletteActionId,
  type DiyPaletteActionItem,
} from '@/lib/modular/diy-palette-actions'
import { matchScenePaletteActions } from '@/lib/modular/scene-palette-actions'
import { performSceneSwitch, useUserScenes } from '@/components/scene-switcher'
import {
  altDigitFromKeyOrCode,
  altDigitTargetIndex,
  buildPaletteActions,
  buildPaletteNavItems,
  matchPaletteActions,
  matchPaletteFavorites,
  matchPaletteQuicklinks,
  matchPaletteTools,
  resolvePaletteEnterTarget,
  ZERO_RTT_TOOLS,
  type PaletteActionEntry,
  type PaletteActionId,
  type PaletteFavoriteLike,
  type PaletteQuicklinkItem,
  type PaletteToolEntry,
} from '@/lib/palette-actions'
import { useOmnibarIntentExtensions } from '@/components/search/omnibar-extensions'
import {
  buildAllDiyCommandItems,
  filterCommandItems,
  mapCommandItems,
} from '@/components/search/SearchCommandPanel'
import type { CommandPaletteItem, SearchCommandMode } from '@/components/search/searchPanel.types'
import { ensurePinyinLoaded, isLatinQuery } from '@/lib/palette-pinyin'
import { matchQuicklinkCommand, type QuicklinkEntry } from '@/lib/quicklinks'
import { useUnifiedOmnibar } from '@/hooks/use-unified-omnibar'
import { moveOmniSelection, parseOmniCommand } from '@/lib/search/omni-command-router'
import { useTheme } from '@/components/theme-provider'
import {
  ELDER_MODE_CHANGED_EVENT,
  loadElderMode,
  setElderMode,
} from '@/lib/elder-mode'
import { createCustomSiteId, normalizeCustomSiteHref } from '@/lib/modular/custom-site-input'
import { suggestCategoryForSite } from '@/lib/modular/diy-presets'
import type { CategorySuggestion } from '@/components/add-site-dialog'

/**
 * 搜索面板站点条目的站内详情路径（2026-12-12 手机端复测）：
 * 点站点行先进 /site/<id> 详情看介绍/标签/相关推荐，直达外站改走
 * 行内显式「直达」按钮（openSite）。此前整行直跳外站，用户想先看
 * 详情只能去分类列表点标题，两个入口口径不一致。
 */
export function siteDetailPath(siteId: string): string {
  return `/site/${encodeURIComponent(siteId)}`
}

export interface SearchPaletteProps {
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

export function useSearchPaletteController({ siteConfig, categoryId, placeholder = '搜索导航…（中文 / 拼音 / 语义）（按 / 快速搜索）', autoFocus = false, initialDiscoveryMode, onOpenDiscoveryDialog }: SearchPaletteProps) {
  const router = useRouter()
  const [isFocused, setIsFocused] = useState(false)
  const identity = useMemo(() => getIdentity(), [])
  const favorites = useFavorites()
  const { toast } = useToast()
  const preferences = useUserPreferences()
  const omni = useUnifiedOmnibar({
    identity,
    categoryId,
    siteLimit: 12,
    pluginLimit: 5,
    debounceMs: 200,
    enablePagination: true,
    active: isFocused,
    recentVisitsLimit: 8,
    initialSelection: -1,
    favoriteItems: favorites.items,
    onToast: (t) => toast(t),
  })
  const {
    query,
    setQuery,
    loading,
    hits,
    pluginHits,
    pluginLoading,
    pluginFailed,
    pluginSemanticFallback,
    degraded,
    semanticAvailable,
    hasMore,
    loadingMore,
    moreFailed,
    suggestions,
    popular,
    fallbackHint,
    relaxedFacets,
    recent,
    recentVisits,
    mruVisits,
    recentDegraded,
    confirmClearRecent,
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
    selectedIndex: activeIndex,
    setSelectedIndex: setActiveIndex,
    rankedHits,
    mruNormBySiteId,
    loadMore,
  } = omni
  const omniMode = omni.mode
  /**
   * 三合一融合搜索模式（站内检索 / AI 找站 / 找相似）：
   *   - `aiMode`：问 AI 找站（保留原 localStorage 记忆、? / ai 前缀与回车直达 AI）；
   *   - `similarMode`：SimilarSites 级 5 维找相似平替（支持 sim / 相似 前缀与回车直查）；
   *   - 两者均关时为默认「全站检索」。
   */
  const [aiMode, setAiMode] = useState<boolean>(() =>
    initialDiscoveryMode ? initialDiscoveryMode === 'ai' : readSearchAiMode(),
  )
  const [similarMode, setSimilarMode] = useState<boolean>(() => initialDiscoveryMode === 'similar')
  const [aiAutoRun, setAiAutoRun] = useState<{ query: string; sceneId?: string; seq: number } | null>(null)
  const [similarSubmitReq, setSimilarSubmitReq] = useState<{ query: string; resetTrail?: boolean; seq: number } | null>(null)
  const similarKeyNavRef = useRef<((key: 'ArrowDown' | 'ArrowUp' | 'Enter') => boolean) | null>(null)

  const activeDiscoveryTab: SearchDiscoveryTab = aiMode ? 'ai' : similarMode ? 'similar' : 'search'
  const basePlaceholder = aiMode ? SEARCH_AI_PLACEHOLDER : placeholder
  const effectivePlaceholder = similarMode ? '输入网址、域名或站名找相似平替…' : basePlaceholder

  const selectDiscoveryTab = useCallback((tab: SearchDiscoveryTab) => {
    if (tab === 'ai') {
      setSimilarMode(false)
      setAiMode(true)
      writeSearchAiMode(true)
    } else if (tab === 'similar') {
      setAiMode(false)
      writeSearchAiMode(false)
      setSimilarMode(true)
    } else {
      setAiMode(false)
      writeSearchAiMode(false)
      setSimilarMode(false)
    }
    setIsFocused(true)
    inputRef.current?.focus()
  }, [])

  /**
   * `>` 命令模式（search-command-panel-1130，全仓唯一新增的前缀路由）：
   * 行首 `>` 即进命令态；`>` 后打字过滤命令；退格删空 `>` 回到此前模式
   *（ai/similar 状态不动）；`?` / `ai ` / `sim ` / `相似 ` / `!` / `/`
   * 前缀原样保留（onChange 里 `>` 开头直接短路，不进前缀解析）。
   */
  const isCommandMode = omniMode.isCommandMode
  const commandFilter = isCommandMode ? query.slice(1) : ''
  const panelMode: SearchCommandMode = isCommandMode
    ? 'command'
    : activeDiscoveryTab === 'search'
      ? 'search'
      : activeDiscoveryTab
  const [commandActiveIndex, setCommandActiveIndex] = useState(-1)
  /** Space 速览：高亮行上按 Space 打开的轻量浮层是否打开（内容跟随 activeIndex）。 */
  const [previewOpen, setPreviewOpen] = useState(false)
  /** 语法胶囊下拉：当前打开的是热门标签还是热门分类（null = 关闭）。 */
  const [syntaxMenu, setSyntaxMenu] = useState<'tag' | 'category' | null>(null)
  const [hotTags, setHotTags] = useState<HubTag[]>([])
  const [hotCategories, setHotCategories] = useState<HubCategoryLite[]>([])
  const [syntaxMenuLoaded, setSyntaxMenuLoaded] = useState(false)
  /** 语法下拉数据只拉一次（热门标签按 count 取前 12，分类取顶级前 12）。 */
  const ensureSyntaxMenuData = useCallback(() => {
    if (syntaxMenuLoaded) return
    setSyntaxMenuLoaded(true)
    void fetchTags().then((tags) => setHotTags([...tags].sort((a, b) => b.count - a.count).slice(0, 12)))
    void fetchCategories().then((cats) =>
      setHotCategories((cats ?? []).filter((c) => !c.parentId).slice(0, 12)),
    )
  }, [syntaxMenuLoaded])
  /** 语法下拉过滤词：光标后未完成的 #/@ token（小写），空串 = 不过滤。 */
  const syntaxToken = useMemo(() => {
    const m = query.match(/[#@]([^\s]*)$/)
    return m?.[1]?.toLowerCase() ?? ''
  }, [query])

  const switchToSimilarWithQuery = useCallback((targetQuery: string) => {
    const q = targetQuery.trim()
    setAiMode(false)
    writeSearchAiMode(false)
    setSimilarMode(true)
    setQuery(q)
    setIsFocused(true)
    if (q) {
      setSimilarSubmitReq((prev) => ({ query: q, resetTrail: true, seq: (prev?.seq ?? 0) + 1 }))
    }
    inputRef.current?.focus()
  }, [])

  const switchToAiWithQuery = useCallback((nextQuery: string, sceneId?: string) => {
    const q = nextQuery.trim()
    setSimilarMode(false)
    setAiMode(true)
    writeSearchAiMode(true)
    setQuery(q)
    setIsFocused(true)
    if (q) {
      setAiAutoRun((prev) => ({ query: q, sceneId, seq: (prev?.seq ?? 0) + 1 }))
    }
    inputRef.current?.focus()
  }, [])
  /**
   * 键盘高亮项索引。
   *
   * 输入框在 <Command> 之外（搜索框在顶部，结果面板在其下方），cmdk 的
   * keydown 监听挂在 Command 根节点上，键盘事件从输入框冒泡不到那里——
   * 结果就是「能打字、不能选」：↑↓/Enter 完全无反应，Tab 只会跳到每行的
   * 收藏星标。这里自己维护一条扁平列表（插件在前、站点在后，与 DOM 顺序一致），
   * 并用 aria-activedescendant 把高亮项告知读屏。
   */
  /* 检索状态机走共享无头引擎（useUnifiedOmnibar）：防抖/取消/召回/
     降级/分页/历史/MRU/quicklink/键盘选择与 ⌘K 面板同一份实现。
     本壳只留呈现与专属扩展（DIY/场景指令、AI/相似 Tab、投机微部件、
     语法菜单、添加站点）。引擎实例在 identity/favorites/toast 就绪后
     声明（见下方），此处先占位别名在引擎声明后统一绑定。 */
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
  const [modKey, setModKey] = useState<string>('⌘')
  useEffect(() => {
    setModKey(getModifierKey())
  }, [])
  /** 存为待找 / 新建收藏的操作回执（渲染在面板动作区下方） */
  const [wantedNote, setWantedNote] = useState<string | null>(null)
  /** 新建收藏预填弹窗（复用 AddSiteDialog，提交走 /api/me/custom-sites） */
  const [createOpen, setCreateOpen] = useState(false)
  const [createForm, setCreateForm] = useState({ title: '', href: '', note: '' })
  const searchRef = useRef<HTMLDivElement>(null)
  const resultsPanelRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!autoFocus) return
    setIsFocused(true)
    const frame = requestAnimationFrame(() => inputRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [autoFocus])
  /**
   * 外部请求聚焦（2026-11-21）：裸 / 快捷键与 ?scene= 深链都走这个事件，
   * 而不是各自去摸 DOM 找 input——本组件是 dynamic({ ssr:false }) 挂载的，
   * 外部调用的那一帧 ref 还不存在。detail.ai 时顺带切到 AI 模式。
   *
   * 必须放在 inputRef 声明之后：effect 里引用的 ref 若声明在下方，
   * 闭包捕获时是 TDZ 未初始化，按键即抛 ReferenceError。
   */
  useEffect(() => {
    // 收到聚焦搜索事件：按 detail 切 AI / 相似模式
    const onFocusSearch = (e: Event) => {
      const detail = (e as CustomEvent<{ ai?: boolean; similar?: boolean }>).detail
      if (detail?.similar) {
        setAiMode(false)
        writeSearchAiMode(false)
        setSimilarMode(true)
      } else if (detail?.ai) {
        setSimilarMode(false)
        setAiMode(true)
        writeSearchAiMode(true)
      }
      setIsFocused(true)
      inputRef.current?.focus()
    }
    window.addEventListener('navhub:focus-search', onFocusSearch as EventListener)
    return () => window.removeEventListener('navhub:focus-search', onFocusSearch as EventListener)
  }, [])

  const featureMask = useFeatureMask()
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
  /**
   * 长辈模式当前态（P1 #8）：读法与 ElderModeToggle 完全一致——首帧默认关，
   * effect 里读 localStorage 并订阅 `navhub:elder-mode-changed`，工具栏上
   * 的开关改了，这里的行标题立刻跟着变，不会出现两处说法打架。
   */
  const [elderOn, setElderOnState] = useState(false)
  useEffect(() => {
    setElderOnState(loadElderMode(getBrowserStorage()))
    // 同步长辈模式开关态
    const sync = () => setElderOnState(loadElderMode(getBrowserStorage()))
    window.addEventListener(ELDER_MODE_CHANGED_EVENT, sync)
    return () => window.removeEventListener(ELDER_MODE_CHANGED_EVENT, sync)
  }, [])
  /**
   * 添加自定义站点（P1 #8）：弹窗本体就是 AddSiteDialog，提交走
   * useHomeDIY 的 addSiteToCustomCategory，与分类上「+ 添加网址」同一条路。
   * 目标分类没有预设：建议只从专属分类里算（见 addSiteSuggestion），
   * 建议一出现就自动作为目标——弹窗里推荐卡片本身就是可见的凭据，
   * 不会悄悄写进用户没看见的分类；没有专属分类时提交会明说。
   */
  const [addSiteOpen, setAddSiteOpen] = useState(false)
  const [addSiteTitle, setAddSiteTitle] = useState('')
  const [addSiteHref, setAddSiteHref] = useState('')
  const [addSiteDesc, setAddSiteDesc] = useState('')
  const [addSiteTargetCatId, setAddSiteTargetCatId] = useState<string | null>(null)
  const addSiteSuggestion: CategorySuggestion | null = useMemo(() => {
    if (!addSiteOpen) return null
    if (!addSiteTitle.trim() && !addSiteHref.trim()) return null
    // 只从专属分类里推荐：内置分类没有 addSiteToCustomCategory 的写入口，
    // 推荐过去提交会静默落空、toast 还谎称「已添加」。
    return suggestCategoryForSite(
      { title: addSiteTitle, href: addSiteHref, description: addSiteDesc },
      customCategories,
    )
  }, [addSiteOpen, addSiteTitle, addSiteHref, addSiteDesc, customCategories])
  useEffect(() => {
    setAddSiteTargetCatId(addSiteSuggestion?.categoryId ?? null)
  }, [addSiteSuggestion])
  /** DIY「导入」的文件选择框（与备份对话框同一条 stageImportForConfirm 路，不复制导入逻辑） */
  const diyImportInputRef = useRef<HTMLInputElement | null>(null)

  const prunedRecall = useMemo(
    () => computePrunedSearchRecall(query, featureMask, hits),
    [query, featureMask, hits]
  )
  /**
   * 「0-RTT 推测意图即时计算」开关决定要不要原地算：关掉后不再产出算式 / CIDR /
   * UUIDv7 / 时间戳 / 色值 / cron / base64 这类即时结果卡。
   * 此前这条设置在全仓无人读取 —— 用户关掉它，卡片照出，界面在说假话。
   */
  /* 意图扩展（投机/对比/架构/实操/AI 配方）走共享注册表，与 ⌘K 面板同源 */
  const intentExt = useOmnibarIntentExtensions(query, preferences.speculativeZeroRttEnabled)
  const speculativeResult = intentExt.speculativeResult
  const comparisonMatrix = intentExt.comparisonMatrix
  const architectureRecipe = intentExt.architectureRecipe




  /* 最近搜索删除/清空与历史加载走引擎（P3-13 口径与 ⌘K 面板同源）。 */
  const handleDeleteRecent = omni.deleteRecent
  const handleClearRecent = omni.clearRecent

  /* 点击外部关闭 */
  useEffect(() => {
    // 点搜索面板外收起结果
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
    // 搜索面板 Esc：只在焦点在搜索内或无其他弹窗时收起
    const onKey = (e: KeyboardEvent) => {
      const isEsc = e.key === 'Escape' || e.key === 'Esc' || e.code === 'Escape' || e.keyCode === 27
      if (!isEsc) return
      const activeEl = document.activeElement
      const inSearch = Boolean(activeEl && searchRef.current?.contains(activeEl))
      const hasOpenModal = Boolean(document.querySelector('[role="dialog"][data-state="open"]'))
      // 只有「焦点在搜索容器内」或「没有其它模态弹窗且未落入其它表单控件」时响应 Esc，
      // 既解决点击面板 Tab/按钮后 Esc 失效，又不劫持其它模态框的 Esc。
      if (hasOpenModal) return
      // 输入框内的 Esc 走 onSearchKeyDown 分级处理（命令态回退 / 速览关闭 /
      // 语法下拉关闭 / 清空 / 关闭），窗口级处理器不抢占；焦点落在面板内
      // 其它控件（Tab、按钮）时才由这里收起面板。
      if (activeEl === inputRef.current) return
      if (!inSearch && activeEl && activeEl !== document.body && activeEl !== document.documentElement) return
      e.preventDefault()
      e.stopPropagation()
      setIsFocused(false)
      inputRef.current?.blur()
    }
    window.addEventListener('keydown', onKey, { capture: true })
    return () => window.removeEventListener('keydown', onKey, { capture: true })
  }, [isFocused])

  /** 拼音库是否已加载（04 §1.3）：加载成功后本地行 matcher 才走拼音通道 */
  const [pinyinReady, setPinyinReady] = useState(false)

  /**
   * 拼音库触发加载（04 §1.3，写死）：面板打开后，第一次出现拉丁字母查询
   * 且本地行目录非空时执行 `import('pinyin-pro')`（Promise 缓存复用，
   * 加载失败时静默回落旧匹配、面板不报错；pre-fetch 先不开，等 P-d 实测）。
   * 中文查询、空查询、纯数字查询均不触发；面板未打开时不加载。
   */
  useEffect(() => {
    if (pinyinReady || !isFocused) return
    if (!isLatinQuery(query)) return
    if (ZERO_RTT_TOOLS.length === 0 && favorites.items.length === 0) return
    let cancelled = false
    void ensurePinyinLoaded().then((ok) => {
      if (!cancelled && ok) setPinyinReady(true)
    })
    return () => {
      cancelled = true
    }
  }, [query, isFocused, pinyinReady, favorites.items.length])

  /** 提示块里的出口动作 */
  const runPanelAction = useCallback((action: SearchPanelAction) => {
    if (action.kind === 'retry') {
      omni.retry()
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
  const linkTarget = useExternalLinkTarget(siteConfig?.navigation?.linkTarget)

  /**
   * DIY 快捷操作（8c）：执行全部复用 useHomeDIY / 备份对话框已有的函数，
   * 这里只做分发与提示。分享的复制流程与备份对话框的 handleShareUrlHash
   * 同口径（copyText + copyFailureToast），失败不谎称成功。
   */
  const handleDiyAction = useCallback(async (actionId: DiyPaletteActionId, presetId?: string) => {
    setIsFocused(false)
    if (actionId === 'edit') {
      toggleEditingLayout()
      toast({
        title: isEditingLayout ? '已退出排版编辑模式' : '已进入排版编辑模式',
        description: isEditingLayout ? '配置已自动持久化至本地' : '拖拽分类即可调整首页排版，按 Esc 退出。',
      })
      return
    }
    if (actionId === 'preset' && presetId) {
      // 密度不在 DIY 配置里，住在用户偏好（useDensity）：工具栏是把 setDensity
      // 当回调传给 applyDIYPreset 才让密度真正落地；这里以前没传，密度被丢掉，
      // toast 还照样宣称「卡片密度已完成智能匹配」。回调是同步调的，跑没跑
      // 用 densityApplied 当场验，toast 只在密度真的应用后才敢这么说。
      let densityApplied = false
      const ok = applyDIYPreset(presetId, (d) => {
        densityApplied = true
        setDensity(d as ContentDensity)
      })
      toast(
        !ok
          ? { title: '预设应用失败', description: '找不到这个预设。', variant: 'destructive' }
          : densityApplied
            ? { title: '✨ 预设情境已应用', description: '视窗形态、卡片密度与画布背景已完成智能匹配。' }
            : { title: '✨ 预设情境已应用', description: '视窗形态与画布背景已应用，卡片密度未改变。' },
      )
      return
    }
    if (actionId === 'share') {
      const out = await exportPresetToUrlHash()
      if (!out.ok) {
        toast({ title: '❌ 分享链接生成失败', description: out.reason, variant: 'destructive' })
        return
      }
      const result = await copyText(out.url)
      if (!result.ok) {
        toast({ ...copyFailureToast(result), variant: 'destructive' })
        return
      }
      toast({
        title: '🔗 已复制免登专属分享链接！',
        description: '好友直接在浏览器打开该链接，即可预览，确认后应用您的专属排版与壁纸。',
      })
      return
    }
    if (actionId === 'import') {
      diyImportInputRef.current?.click()
      return
    }
    if (actionId === 'reset') {
      if (!window.confirm('确定要把首页排版恢复为系统默认吗？当前排版会先压入撤销历史，恢复后按 Ctrl/Cmd+Z 可撤销。')) {
        return
      }
      resetDIYConfig()
      toast({ title: '已重置为默认排版', description: '按 Ctrl/Cmd+Z 可撤销这次重置。' })
    }
  }, [isEditingLayout, toggleEditingLayout, applyDIYPreset, exportPresetToUrlHash, resetDIYConfig, setDensity, toast])

  /** DIY「导入」：读文件 → 先挂起待确认（确认对话框核对 diff 后才应用，应用前自动备份），与备份对话框同一条路；不再直接 importDIYConfig 一把应用。 */
  const handleDiyImportFile = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      const staged = await stageImportForConfirm((await file.text()).trim())
      if (!staged.ok) {
        toast({ title: '导入失败', description: staged.message, variant: 'destructive' })
        return
      }
      toast({
        title: '请核对导入内容',
        description: '已按字段列出这次导入会改动的地方，确认后才会应用；应用前会自动备份当前排版。',
      })
    } catch (err) {
      toast({
        title: '导入失败',
        description: err instanceof Error ? err.message : '读取备份文件时遇到异常',
        variant: 'destructive',
      })
    } finally {
      if (diyImportInputRef.current) diyImportInputRef.current.value = ''
    }
  }, [stageImportForConfirm, toast])

  /**
   * 万能栏快捷操作（P1 #8）：四个操作全部复用已有 handler，只做分发与提示，
   * 不复制执行逻辑。主题 / 长辈 / 密度点完即生效（面板收起 + toast 说清
   * 结果）；添加站点打开录入弹窗（面板收起，弹窗接管焦点）。
   */
  const handlePaletteAction = useCallback((action: PaletteActionEntry) => {
    setIsFocused(false)
    if (action.id === 'theme') {
      const nextDark = resolvedTheme !== 'dark'
      setTheme(nextDark ? 'dark' : 'light')
      toast({ title: nextDark ? '已切换到深色模式' : '已切换到浅色模式' })
      return
    }
    if (action.id === 'elder') {
      const next = setElderMode(!elderOn, getBrowserStorage())
      setElderOnState(next)
      toast({
        title: next ? '长辈模式已开启' : '长辈模式已关闭',
        description: next ? '已切换为特大字与宽松间距。' : '已恢复开启前的字号。',
      })
      return
    }
    if (action.id === 'density') {
      cycleDensity()
      toast({ title: '卡片密度已切换', description: '紧凑 / 舒适 / 宽松三档循环切换，立即生效。' })
      return
    }
    setAddSiteTitle('')
    setAddSiteHref('')
    setAddSiteDesc('')
    setAddSiteTargetCatId(null)
    setAddSiteOpen(true)
  }, [resolvedTheme, setTheme, elderOn, cycleDensity, toast])

  /**
   * 极速工具（P1 #8）：回车即把示例填回输入框，面板不关闭——已有的
   * 0-RTT 卡片当场算出结果，用户直接改示例继续算。不打开抽屉：
   * 抽屉的开关状态住在 navigation-content，面板够不着，硬派事件过去
   * 没人接听就是假入口；填示例是同一引擎的真执行。
   */
  const handlePaletteTool = useCallback((tool: PaletteToolEntry) => {
    setQuery(tool.sampleQuery)
    inputRef.current?.focus()
  }, [])

  /** 收藏夹打开（P1 #8）：与「常用与最近常去」同款——安全闸 + 离线记录 + 上报 + 重温计时 */
  const openFavorite = useCallback((fav: PaletteFavoriteLike) => {
    // 回落 '' 而不是默认 '#'：'#' 恒真，`if (!href)` 守卫永远不触发，
    // 不安全收藏点一下会往离线记录写一条 '#' 假访问、面板还照常关掉。
    const href = safeHref(fav.href, '')
    if (!href) return
    recordOfflineVisit({ id: fav.siteId, title: fav.title, href, icon: fav.icon ?? null })
    reportClick(fav.siteId, identity)
    favorites.recordOpened(fav.siteId)
    setIsFocused(false)
  }, [favorites, identity])

  /**
   * 快捷链接打开：与收藏打开同口径（离线记录 + 点击上报 + 重温计时），
   * 上报带上搜索参数 `{query: arg}`。url 为 null（参数超 500 字符 /
   * 模板已不安全）时 toast、不开页，不静默走正常搜索。
   */
  const openQuicklink = useCallback((item: PaletteQuicklinkItem) => {
    if (!item.url) {
      toast({
        title: '快捷链接打不开',
        description: '参数超过 500 字符或模板不安全，已拦截。',
        variant: 'destructive',
      })
      return
    }
    recordOfflineVisit({
      id: item.entry.siteId,
      title: item.entry.title,
      href: item.entry.href,
      icon: item.entry.icon ?? null,
    })
    reportClick(item.entry.siteId, identity, { query: item.arg })
    favorites.recordOpened(item.entry.siteId)
    safeWindowOpen(item.url)
    setIsFocused(false)
  }, [favorites, identity, toast])

  /**
   * 添加自定义站点提交（P1 #8）：与 navigation-content 的
   * handleAddCustomSiteSubmit 同口径——伪协议拦截 + 协议补全在
   * normalizeCustomSiteHref 里，写盘结果只有 added / duplicate / failed
   * 三种说法，失败不关弹窗、不清输入。
   */
  const handleAddCustomSiteSubmit = useCallback(() => {
    if (!addSiteTargetCatId) {
      toast({
        title: '请先选择一个专属分类',
        description: '在下方推荐里点「选入该类」；还没有专属分类时，请先在首页新建一个分类。',
      })
      return
    }
    if (!addSiteTitle.trim() || !addSiteHref.trim()) return
    const normalized = normalizeCustomSiteHref(addSiteHref)
    if (!normalized.ok) {
      toast({
        title: normalized.reason === 'unsafe-protocol' ? '⚠️ 网址不安全' : '⚠️ 网址不合法',
        description:
          normalized.reason === 'unsafe-protocol'
            ? '仅允许 http/https 或站内相对路径。'
            : '请输入合法的 http(s) 网址。',
      })
      return
    }
    const outcome = addSiteToCustomCategory(addSiteTargetCatId, {
      id: createCustomSiteId(),
      title: addSiteTitle.trim(),
      href: normalized.href,
      description: addSiteDesc.trim() || undefined,
    })
    if (outcome === 'failed') {
      toast({
        title: '这一下没能保存',
        description: '浏览器拒绝写入本地存储（可能是隐私模式或空间已满）。站点只在当前页面生效，刷新后会消失。',
        variant: 'destructive',
      })
      return
    }
    if (outcome === 'duplicate') {
      toast({ title: '站点已在分类里', description: `「${addSiteTitle.trim()}」没有重复添加。` })
      setAddSiteOpen(false)
      return
    }
    toast({
      title: '✨ 自定义站点已添加',
      description: `站点「${addSiteTitle.trim()}」已成功收录至该分类。`,
    })
    setAddSiteOpen(false)
    setAddSiteTitle('')
    setAddSiteHref('')
    setAddSiteDesc('')
  }, [addSiteTargetCatId, addSiteTitle, addSiteHref, addSiteDesc, addSiteToCustomCategory, toast])

  /** 有查询词时命中的 DIY 操作行（空查询面板直接展示全部操作，不走匹配） */
  const matchedDiyActions = useMemo(
    () => matchDiyPaletteActions(query, BUILTIN_DIY_PRESETS, { isEditingLayout }),
    [query, isEditingLayout],
  )

  /** 我的场景：搜「场景/工作/学习」列出场景，回车切换（与工具栏下拉同一条执行） */
  const { doc: sceneDoc, save: saveSceneDoc } = useUserScenes()
  const matchedSceneActions = useMemo(
    () => matchScenePaletteActions(query, sceneDoc.scenes, sceneDoc.activeSceneId),
    [query, sceneDoc],
  )
  const handleSceneAction = useCallback(
    async (sceneId: string) => {
      const scene = sceneDoc.scenes.find((s) => s.id === sceneId)
      if (!scene) return
      setIsFocused(false)
      await performSceneSwitch(scene, sceneDoc, {
        theme: theme ?? undefined,
        setTheme,
        save: saveSceneDoc,
        toast,
      })
    },
    [sceneDoc, saveSceneDoc, theme, setTheme, toast],
  )

  /** 万能栏三组（P1 #8）：操作 / 工具 / 收藏夹，与建议层同一套容错匹配 */
  const paletteActionOpts = useMemo(
    () => ({ isDark: resolvedTheme === 'dark', elderOn, densityLabel }),
    [resolvedTheme, elderOn, densityLabel],
  )
  const matchedPaletteActions = useMemo(
    () => matchPaletteActions(query, paletteActionOpts),
    [query, paletteActionOpts, pinyinReady],
  )
  const matchedPaletteTools = useMemo(
    () => matchPaletteTools(query),
    [query, pinyinReady],
  )
  /** `>` 命令模式的 DIY 全量（匹配层空查询返回 []，全量须从定义表展开）。 */
  const allDiyCommandItems = useMemo(
    () => buildAllDiyCommandItems(BUILTIN_DIY_PRESETS, { isEditingLayout }),
    [isEditingLayout],
  )
  /** `>` 命令模式的匹配结果（按 `>` 后的过滤词算，不含 `>` 本身）。 */
  const commandMatchedDiy = useMemo(
    () =>
      commandFilter.length >= 2
        ? matchDiyPaletteActions(commandFilter, BUILTIN_DIY_PRESETS, { isEditingLayout })
        : [],
    [commandFilter, isEditingLayout],
  )
  const commandMatchedActions = useMemo(
    () => (commandFilter.length >= 2 ? matchPaletteActions(commandFilter, paletteActionOpts) : []),
    [commandFilter, paletteActionOpts],
  )
  const commandMatchedTools = useMemo(
    () => (commandFilter.length >= 2 ? matchPaletteTools(commandFilter) : []),
    [commandFilter],
  )
  /** `>` 命令模式全量（空过滤词与单字回退过滤共用同一份全量）。 */
  const fullCommandItems: CommandPaletteItem[] = useMemo(
    () => [
      ...allDiyCommandItems,
      ...mapCommandItems({
        actions: buildPaletteActions(paletteActionOpts),
        diyItems: [],
        tools: ZERO_RTT_TOOLS,
      }),
    ],
    [allDiyCommandItems, paletteActionOpts],
  )
  /**
   * `>` 命令模式的命令列表：空过滤词列全量（31 条：DIY 4 操作 + 4 预设 +
   * 快捷操作 4 项 + 极速工具 19 个）；≥2 字走匹配层；1 字走回退过滤
   *（匹配层不接单字查询）。非命令态返回 []，不参与渲染与键盘导航。
   */
  const commandItems: CommandPaletteItem[] = useMemo(() => {
    if (!isCommandMode) return []
    if (!commandFilter) return fullCommandItems
    if (commandFilter.length === 1) return filterCommandItems(fullCommandItems, commandFilter)
    return mapCommandItems({
      actions: commandMatchedActions,
      diyItems: commandMatchedDiy,
      tools: commandMatchedTools,
    })
  }, [isCommandMode, commandFilter, fullCommandItems, commandMatchedActions, commandMatchedDiy, commandMatchedTools])
  /** 执行一条 `>` 命令：分发给已有 handler，不复制执行逻辑。 */
  const runCommandItem = useCallback(
    (item: CommandPaletteItem) => {
      const source = item.source
      if (source.kind === 'diy') {
        void handleDiyAction(source.actionId, source.presetId)
        return
      }
      if (source.kind === 'action') {
        const entry = buildPaletteActions(paletteActionOpts).find((a) => a.id === source.actionId)
        if (entry) handlePaletteAction(entry)
        return
      }
      const tool = ZERO_RTT_TOOLS.find((t) => t.id === source.toolId)
      if (tool) handlePaletteTool(tool)
    },
    [handleDiyAction, handlePaletteAction, handlePaletteTool, paletteActionOpts],
  )
  /** 语法胶囊：向输入框插入前缀（`#` / `@` / `-`），# / @ 再弹出热门下拉。 */
  const insertSyntaxPrefix = useCallback(
    (prefix: string, menuKind: 'tag' | 'category' | null) => {
      if (menuKind && syntaxMenu === menuKind) {
        setSyntaxMenu(null)
        inputRef.current?.focus()
        return
      }
      setQuery((prev) => {
        const trimmed = prev.trimEnd()
        // 光标后已有未完成的 #/@ token 时不再追加前缀（避免 `##`）
        if (menuKind && /[#@][^\s]*$/.test(trimmed)) return trimmed
        return trimmed ? `${trimmed} ${prefix}` : prefix
      })
      if (menuKind) {
        setSyntaxMenu(menuKind)
        ensureSyntaxMenuData()
      } else {
        setSyntaxMenu(null)
      }
      inputRef.current?.focus()
    },
    [syntaxMenu, ensureSyntaxMenuData],
  )
  /** 语法下拉点选：把光标后的 #/@ 未完成 token 换成完整标签 / 分类。 */
  const applySyntaxSelection = useCallback((token: string) => {
    setQuery((prev) => prev.replace(/[#@][^\s]*$/, `${token} `))
    setSyntaxMenu(null)
    inputRef.current?.focus()
  }, [])
  /** 底栏 `> 命令` 入口：输入 `>` 进入命令模式（不碰 ai/similar 状态）。 */
  const enterCommandMode = useCallback(() => {
    setQuery('>')
    inputRef.current?.focus()
  }, [])
  /**
   * 参数化快捷链接：收藏上挂了模板的条目即 quicklink（模板非法的不进）。
   * 命令命中时同一 siteId 不再出现在收藏分组里（去重走 excludeSiteIds）。
   */
  const quicklinkEntries = omni.quicklink.entries
  const quicklinkBySiteId = useMemo(
    () => new Map(quicklinkEntries.map((e) => [e.siteId, e])),
    [quicklinkEntries],
  )
  const quicklinkMatch = omni.quicklink.match
  const matchedPaletteQuicklinks = useMemo(
    () => matchPaletteQuicklinks(query, quicklinkEntries),
    [query, quicklinkEntries],
  )
  /* 收藏行 MRU 归一分（04 §3.3/§6）由引擎按全量 50 条快照计算
     （mruNormBySiteId 已从引擎解构），随 matchPaletteFavorites 传给
     §6 总分的 0.15 权重项。 */
  const matchedPaletteFavorites = useMemo(
    () =>
      matchPaletteFavorites(query, favorites.items, {
        excludeSiteIds: new Set([
          ...hits.map((h) => h.siteId),
          ...(quicklinkMatch.kind === 'hit' ? [quicklinkMatch.entry.siteId] : []),
        ]),
        mruNormBySiteId,
      }),
    [query, favorites.items, hits, quicklinkMatch, mruNormBySiteId, pinyinReady],
  )
  /**
   * 空查询「最近访问」分区顺序（04 §3.3，C2 前半）：count≥3 的 boosted
   * 段按 mruScore 置顶在前，count<3 的 rest 段按时间倒序排在后段；两段
   * 并起来就是原快照，不删除、不隐藏任何记录。
   */
  const orderedRecentVisits = useMemo(() => {
    const { boosted, rest } = splitRecentVisitsForBoost(recentVisits)
    return [...boosted, ...rest]
  }, [recentVisits])
  /** 空查询面板直接展示的四操作（matchPaletteActions('') 即全部）与收藏 */
  const emptyPanelFavorites = useMemo(() => favorites.items.slice(0, 8), [favorites.items])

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

  /**
   * 过期导航守卫（B2 搜索框失焦复现的根因）：
   * 建议行里的专题是 <Link>，点它即发起客户端导航；慢网 / 开发栈下 RSC
   * 载荷要 2–3s 才落地，落地时整棵首页（含顶栏搜索框）卸载，目标页挂
   * 一个全新空查询的输入框。用户若在这 2–3s 里点回输入框、清空、重打，
   * 新输入会在打字中途被落地导航抹掉（值停在 ''、焦点丢到 body）。
   * 解法：点专题行时记下这笔待定导航；用户重新聚焦输入框或继续打字
   * 即视为改主意，用一次同址 replace 把路由器的最新导航指回当前页，
   * 顶掉那笔过期导航，输入框（同一 DOM 节点、同一 query state）全程
   * 保留。用户不回头则不触发取消，导航照常落地。
   */
  const pendingSuggestionNavRef = useRef<string | null>(null)
  const cancelPendingSuggestionNav = useCallback(() => {
    if (!pendingSuggestionNavRef.current) return
    pendingSuggestionNavRef.current = null
    router.replace(window.location.pathname + window.location.search, { scroll: false })
  }, [router])
  const handleSuggestionLinkClick = useCallback((href: string) => {
    pendingSuggestionNavRef.current = href
    setIsFocused(false)
  }, [])
  const handleInputFocus = useCallback(() => {
    setIsFocused(true)
    cancelPendingSuggestionNav()
  }, [cancelPendingSuggestionNav])

  const openSite = useCallback((hit: HubSearchHit, position?: number) => {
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
    // position（展示名次）与曝光同口径：CTR 先验的位置偏差校正靠它区分
    // 「第一命中」与「翻到第五个才点」；键盘 Enter 点的是真实行元素，
    // 与鼠标点击走同一 onClick，名次天然一致。
    reportClick(site.id, identity, { query, channel, position })
    // DS1204-A6：面板选站也是一次真实搜索，查询须落历史（此前只有页内
    // 筛选记录，首页搜词进 /me/history 查无此词）。服务端 5 分钟去重，
    // 与 /search 页的记录岛重复提交会折成一行。失败静默不打断打开。
    void recordLocalSearchHistory(identity, query, hits.length)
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
  }, [identity, linkTarget, query, hits.length])

  /**
   * 点站点行进站内详情（与分类列表标题内链同口径）；直达外站保留为
   * 行内显式按钮走 openSite。点击信号/搜索历史与 openSite 同口径记录，
   * 只是目的地不同；离线最近访问只记真正打开外站的 openSite，不记详情。
   */
  const openSiteDetail = useCallback((hit: HubSearchHit, position?: number) => {
    const site = hit.site
    if (!site?.id) return
    const channel = Object.entries(hit.contributions ?? {})
      .sort((a, b) => b[1].value - a[1].value)[0]?.[0]
    reportClick(site.id, identity, { query, channel, position })
    void recordLocalSearchHistory(identity, query, hits.length)
    setIsFocused(false)
    router.push(siteDetailPath(site.id))
  }, [identity, query, hits.length, router])

  const showResults = isFocused && query.trim().length > 0
  /**
   * 「什么都没有」时到底说什么：单一判定点。
   * 避免「检索服务暂时不可用」和「未找到…」同时出现（自相矛盾），
   * 也保证零结果一定给出出口，并且不因命中微组件就隐瞒「导航检索为空」。
   */
  const pluginItems = pluginHits?.items ?? []

  /**
   * 键盘可导航项：与渲染顺序严格一致（建议在前、DIY 操作次之、收藏 /
   * 操作 / 工具随后、插件在中、站点在后）。顺序的唯一来源是
   * lib/palette-actions 的 buildPaletteNavItems，渲染与导航共用它，
   * 改一边不改另一边索引就会错位。
   * 站点命中里 site 为空的脏数据不渲染，也不进导航列表——否则索引会错位。
   * 建议行也在列表里：↑↓ 能走到建议上，回车采纳；但「没有高亮时回车」的
   * 默认目标仍是第一条结果（见 onSearchKeyDown），不能被建议抢走。
   */
  /**
   * 客户端重排（2026-11-20 搜索假空态与相关性修复）：后端 RRF 会把弱语义命中
   * 也当结果返回（无意义词 12 条全是 semantic 尾巴），失效站点（status=broken）
   * 也会混进来。这里把 displayHits 当作唯一展示列表：
   *  - 失效站点剔除（status=broken；health.ok=false 不剔除，Google Gemini 本体就是
   *    healthOk=false 的活站）；
   *  - 精确名称匹配置顶（"Gemini" → Google Gemini），语义联想降权进 related 组；
   *  - 没有强匹配时 ordered 为空 → 面板走真空态（"没有找到相关站点"），不拿弱相关填充。
   * 原始 hits 只留给分页（offset / loadMore）与 pruned 回忆，不参与渲染与键盘导航。
   */
  // 1214 live delta：国内直连模式 + 下拉内决策快筛（与呈现层共享）。
  const { isCnDirectOnly, userBlockedIds, setMode: setNetworkMode } = useNetworkMode()
  const [paletteDecisionFilters, setPaletteDecisionFilters] = useState<DecisionFilterState>(EMPTY_DECISION_FILTERS)
  const [paletteFilterExpanded, setPaletteFilterExpanded] = useState(false)
  const togglePaletteDecisionFilter = useCallback((key: DecisionFilterKey) => {
    setPaletteDecisionFilters((prev) => ({ ...prev, [key]: !prev[key] }))
  }, [])

  // 1214 live delta：直连模式下先把需海外网络的站点拆成 hiddenProxyHits（呈现层给自救横幅），
  // 余下再按决策快筛过滤；exactSiteFirst 必须随最终展示列表收敛，避免横幅/筛选后仍抢焦点。
  const { displayHits, hiddenProxyHits } = useMemo(() => {
    const afterNetwork: HubSearchHit[] = []
    const hiddenProxy: HubSearchHit[] = []
    for (const h of rankedHits.ordered) {
      if (
        isCnDirectOnly &&
        h.site &&
        isProxyRequiredSite(
          {
            id: h.site.id,
            title: h.site.title,
            href: h.site.url,
            description: h.site.description ?? undefined,
            tags: h.site.tags,
          },
          userBlockedIds,
        )
      ) {
        hiddenProxy.push(h)
      } else {
        afterNetwork.push(h)
      }
    }
    if (!hasActiveDecisionFilter(paletteDecisionFilters)) {
      return { displayHits: afterNetwork, hiddenProxyHits: hiddenProxy }
    }
    const filtered = afterNetwork.filter((h) => {
      if (!h.site) return false
      return matchesDecisionFilters(
        {
          title: h.site.title,
          href: h.site.url,
          description: h.site.description ?? undefined,
          tags: h.site.tags,
          health: h.site.health,
        },
        paletteDecisionFilters,
      )
    })
    return { displayHits: filtered, hiddenProxyHits: hiddenProxy }
  }, [rankedHits.ordered, isCnDirectOnly, userBlockedIds, paletteDecisionFilters])
  const relatedStartIndex = rankedHits.exact.length + rankedHits.keyword.length
  const exactSiteFirst = rankedHits.exact.length > 0 && displayHits.length > 0

  // 搜索曝光补数（P1-1 1e）：展示列表落定后报前 10 条曝光（带名次与通道），
  // 给 query→site CTR 提供真实分母。去重与限量在 reportImpressions 内，
  // 重渲染/重开面板不会把分母灌大；只报数、不改排序。
  useEffect(() => {
    if (!showResults || !query.trim() || displayHits.length === 0) return
    reportImpressions(
      displayHits.slice(0, 10).map((hit, i) => ({
        siteId: hit.siteId,
        position: i + 1,
        channel: Object.entries(hit.contributions ?? {}).sort((a, b) => b[1].value - a[1].value)[0]?.[0],
      })),
      identity,
      query,
    )
  }, [showResults, displayHits, query, identity])

  const navItems = useMemo(() => {
    if (!showResults) return [] as Array<{ id: string; kind: 'plugin' | 'site' | 'diy' | 'suggestion' | 'favorite' | 'action' | 'tool' | 'quicklink' }>
    return buildPaletteNavItems({
      suggestionIds: suggestionGroups.flatMap((g) => g.items.map((s) => `suggestion-${s.key}`)),
      quicklinkIds: matchedPaletteQuicklinks.map((q) => q.key),
      diyIds: matchedDiyActions.map((d) => `diy-${d.key}`),
      sceneIds: matchedSceneActions.map((s) => `scene-${s.key}`),
      favoriteIds: matchedPaletteFavorites.map((f) => `favorite-${f.siteId}`),
      actionIds: matchedPaletteActions.map((a) => `action-${a.id}`),
      toolIds: matchedPaletteTools.map((t) => `tool-${t.id}`),
      pluginIds: pluginItems.map((p) => `plugin-${p.id}`),
      siteIds: displayHits.map((h) => `site-${h.siteId}`),
      sitesFirst: exactSiteFirst,
    })
  }, [showResults, suggestionGroups, matchedPaletteQuicklinks, matchedDiyActions, matchedSceneActions, matchedPaletteFavorites, matchedPaletteActions, matchedPaletteTools, pluginItems, displayHits, exactSiteFirst])

  const navIndexById = useMemo(() => {
    const map = new Map<string, number>()
    navItems.forEach((item, index) => map.set(item.id, index))
    return map
  }, [navItems])

  /**
   * Space 速览内容：按扁平导航 id 取行标题 / 描述 / 链接。
   * 只读已加载的数据（站点 / 插件 / 收藏 / 工具行都是当次结果），
   * 不新发请求；spotlight-modal 的“功能速览”是超级搜索弹窗里的
   * 功能入口宫格，不是逐行速览，这里新建轻量浮层（见结果面板底部）。
   */
  const previewInfoByNavId = useMemo(() => {
    const map = new Map<string, { title: string; description?: string; url?: string }>()
    for (const group of suggestionGroups) {
      for (const item of group.items) {
        map.set(`suggestion-${item.key}`, { title: item.label, description: item.description })
      }
    }
    for (const q of matchedPaletteQuicklinks) {
      map.set(q.key, {
        title: `在 ${q.entry.title} 搜索：${q.arg ? `“${q.arg}”` : '(全部)'}`,
        description: q.entry.href,
        url: q.url,
      })
    }
    for (const d of matchedDiyActions) {
      map.set(`diy-${d.key}`, { title: d.title, description: d.description })
    }
    for (const s of matchedSceneActions) {
      map.set(`scene-${s.key}`, { title: s.title, description: s.description })
    }
    for (const f of matchedPaletteFavorites) {
      map.set(`favorite-${f.siteId}`, { title: f.title, description: f.description ?? f.href, url: f.href })
    }
    for (const a of matchedPaletteActions) {
      map.set(`action-${a.id}`, { title: a.label, description: a.description })
    }
    for (const t of matchedPaletteTools) {
      map.set(`tool-${t.id}`, { title: t.label, description: t.description, url: t.sampleQuery })
    }
    for (const p of pluginItems) {
      map.set(`plugin-${p.id}`, {
        title: p.name,
        description: p.description ?? undefined,
        url: `/marketplace/${p.slug}`,
      })
    }
    for (const h of displayHits) {
      if (h.site) {
        map.set(`site-${h.siteId}`, {
          title: h.site.title,
          description: h.site.description ?? undefined,
          url: h.site.url,
        })
      }
    }
    return map
  }, [suggestionGroups, matchedPaletteQuicklinks, matchedDiyActions, matchedSceneActions, matchedPaletteFavorites, matchedPaletteActions, matchedPaletteTools, pluginItems, displayHits])
  /** 当前速览内容：浮层打开且有高亮行时取高亮行，否则不渲染。 */
  const activePreview =
    previewOpen && activeIndex >= 0 && activeIndex < navItems.length
      ? previewInfoByNavId.get(navItems[activeIndex]!.id)
      : undefined

  // 查询词或结果集变化后，旧高亮可能指向另一条站点：归零比「跳到第 5 条」更可预期；
  // 命令高亮与 Space 速览同样归零（新查询的命令列表与速览内容都已不同）。
  useEffect(() => {
    setActiveIndex(-1)
    setCommandActiveIndex(-1)
    setPreviewOpen(false)
  }, [query])

  useEffect(() => {
    if (activeIndex >= navItems.length) setActiveIndex(-1)
  }, [activeIndex, navItems.length])

  /** 按扁平索引找真实行（插件是 Link、站点是 cmdk Item，二者 id 生成方式不同） */
  const findOptionElement = useCallback((index: number) => {
    return resultsPanelRef.current?.querySelector<HTMLElement>(`[data-nav-index="${index}"]`) ?? null
  }, [])

  /** 把高亮项滚进可视区（结果面板自身可滚动，浏览器默认只滚外层） */
  useEffect(() => {
    if (activeIndex < 0) return
    findOptionElement(activeIndex)?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, navItems.length, findOptionElement])

  const onSearchKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      // IME 组词守卫（04 §5.2-1，裁决 D3：一票否决）：组词中任何键都不触发
      // 面板行为——Enter 不打开结果、↑↓ 不移动高亮、Alt+数字不直达；
      // 组词键（选词用的数字键、空格、Enter 选词）全部放行给输入法，
      // 不 preventDefault。写法照抄 batch-keyboard.ts 与 cmdk 源码守卫
      // 的同一条件（isComposing || keyCode === 229）。
      if (e.nativeEvent.isComposing || e.keyCode === 229) return
      // Tab 切模式（search-command-panel-1130）：输入框聚焦且面板打开时，
      // search → ai → similar 循环；Shift+Tab 反向；`>` 命令态下 Tab 是
      // 补全首条命令（不切模式），Shift+Tab 清空补全回 `>`。
      // 组词中不触发（顶部守卫已放行给输入法）；面板没打开时不拦截，
      // Tab 正常移动焦点。
      if (e.key === 'Tab') {
        if (!isFocused) return
        e.preventDefault()
        if (isCommandMode) {
          if (e.shiftKey) {
            setQuery('>')
          } else {
            const first = commandItems[commandActiveIndex >= 0 ? commandActiveIndex : 0]
            if (first) {
              setQuery(`>${first.completion}`)
              setCommandActiveIndex(0)
            }
          }
          return
        }
        setPreviewOpen(false)
        const order: SearchDiscoveryTab[] = ['search', 'ai', 'similar']
        const idx = order.indexOf(activeDiscoveryTab)
        const next = order[(idx + (e.shiftKey ? order.length - 1 : 1)) % order.length]!
        selectDiscoveryTab(next)
        return
      }
      // `>` 命令模式：↑↓/Enter 只走命令列表，Esc 分级退回；其余键直接放行
      // 给输入（过滤词打字），不落到结果导航 / quicklink / omni。
      if (isCommandMode) {
        if (e.key === 'Escape' || e.key === 'Esc' || e.code === 'Escape' || e.keyCode === 27) {
          e.preventDefault()
          e.stopPropagation()
          // 一次 Esc 直关（与普通模式同口径）：分级退回让用户感知「关不掉」
          setIsFocused(false)
          inputRef.current?.blur()
          return
        }
        if (e.key === 'Enter') {
          const item = commandItems[commandActiveIndex >= 0 ? commandActiveIndex : 0]
          if (item) {
            e.preventDefault()
            runCommandItem(item)
          }
          return
        }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          if (commandItems.length === 0) return
          e.preventDefault()
          setCommandActiveIndex((prev) =>
            moveOmniSelection(prev, e.key === 'ArrowDown' ? 1 : -1, commandItems.length),
          )
          return
        }
        return
      }
      // Esc：速览/语法下拉是面板内子层，先关子层；其余一次直关面板
      //（旧版有词先清空、需按两次，用户感知「关不掉」，2026-12-12 实测；
      // 清空保留给 × 按钮）。
      // 早按回车取词：回车用的查询词以输入框的实时 DOM 值为准
      //（inputRef.current?.value），只在 input 未挂载时回落到 React state
      // 的 query。state 是异步刷新的，只依赖它，回车就可能拿着上一拍的词走、
      // 甚至在 query 仍为空时把回车当空查询吞掉。
      const liveQ = (inputRef.current?.value ?? query).trim()
      if (e.key === 'Escape' || e.key === 'Esc' || e.code === 'Escape' || e.keyCode === 27) {
        e.preventDefault()
        e.stopPropagation()
        if (previewOpen) {
          setPreviewOpen(false)
          return
        }
        if (syntaxMenu) {
          setSyntaxMenu(null)
          return
        }
        setIsFocused(false)
        inputRef.current?.blur()
        return
      }
      if (e.key === 'Enter' && aiMode) {
        // AI 模式：回车不打开站内结果，直接把整句查询发给 AI 找站。
        // 空查询不发（抽屉打开却没问题，等于白点一下）。
        const q = liveQ
        if (!q) return
        e.preventDefault()
        setIsFocused(false)
        openCopilot({ query: q, source: 'programmatic' })
        return
      }
      if (similarMode && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        if (similarKeyNavRef.current?.(e.key)) {
          e.preventDefault()
        }
        return
      }
      if (e.key === 'Enter' && similarMode) {
        if (similarKeyNavRef.current?.('Enter')) {
          e.preventDefault()
          return
        }
        const q = liveQ
        if (!q) return
        e.preventDefault()
        setIsFocused(true)
        setSimilarSubmitReq((prev) => ({ query: q, resetTrail: true, seq: (prev?.seq ?? 0) + 1 }))
        return
      }
      // Space 速览（search-command-panel-1130）：高亮行上按 Space 打开速览
      // 浮层（内容跟随高亮行），再按 Space 关闭；无高亮时 Space 正常打字；
      // 组词中已在顶部守卫放行给输入法。
      if (e.key === ' ' && showResults && !aiMode && !similarMode && activeIndex >= 0 && navItems.length > 0) {
        e.preventDefault()
        setPreviewOpen((prev) => !prev)
      }
      // 早按回车兜底（搜索 Enter 早按复现，2026-12-01）：默认模式的 Enter
      // 在 `if (!showResults) return` 门之前处理，且只在「结果未就绪」时接管。
      // 根因有二：①每次键入后查询 effect 立即清空 hits、再等 200ms 防抖才发
      // 请求，防抖 + 请求窗口内 navItems 为空，门后的 Enter 走到
      // `if (navItems.length === 0) return` 被静默吞掉（bilibili 实测：
      // 末次键入后 0–100ms 内回车 12/12 无反应，250ms 后 0/12）；
      // ②showResults / navItems 是上一次提交的渲染快照，末次键入后立刻回车
      // 时 keydown 可能先于新渲染提交到达，门把整段回车吞掉（考研实测：
      // DOM 已有 1 条专题建议、焦点也在输入框，28 次里仍有 1 次无反应）。
      // 本分支用 liveQ（实时 DOM 值）且不依赖 isFocused / 结果是否就绪：
      // 结果已就绪时落到门后的既有分支（打开高亮 / 首条结果，footer
      // 「Enter 打开」不变）；加载中、零结果或状态滞后时，快捷链接 / omni
      // 仍优先（从 liveQ 重算），否则进 /search?q= 结果页——与面板底部
      // 「查看全部结果」同一目的地。空查询仍 no-op。
      if (e.key === 'Enter' && !(showResults && navItems.length > 0)) {
        const q = liveQ
        if (!q) return
        // 优先级：quicklink 精确匹配 > 内置引擎 > 搜索结果页（与门后分支同序）。
        // 前缀命中但代入失败（参数超 500 字符 / 模板已不安全）时 toast、
        // 不开页，也不落到内置引擎或搜索结果页——否则超长参数会悄悄走另一条路。
        const liveQuicklink = matchQuicklinkCommand(q, quicklinkEntries)
        if (liveQuicklink.kind === 'hit') {
          e.preventDefault()
          if (liveQuicklink.url) {
            openQuicklink({
              key: `quicklink-${liveQuicklink.entry.siteId}`,
              entry: liveQuicklink.entry,
              arg: liveQuicklink.arg,
              url: liveQuicklink.url,
            })
          } else {
            toast({
              title: '快捷链接打不开',
              description: '参数超过 500 字符或模板不安全，已拦截。',
              variant: 'destructive',
            })
          }
          return
        }
        const liveOmni = parseOmniCommand(q)
        if (liveOmni) {
          e.preventDefault()
          safeWindowOpen(liveOmni.url)
          setIsFocused(false)
          return
        }
        e.preventDefault()
        setIsFocused(false)
        router.push(searchHref({ q }))
        return
      }
      if (!showResults) return
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (navItems.length === 0) return
        e.preventDefault()
        omni.moveSelection(e.key === 'ArrowDown' ? 1 : -1, navItems.length)
        return
      }
      // Alt+数字直达前 10 条（04 §4.1，裁决 D1）：Alt+1..9 → navItems[0..8]，
      // Alt+0 → navItems[9]。裸数字不劫持打字（输 123 正常进文本）；
      // meta/ctrl 同时按下时不触发（浏览器/系统组合键优先）。
      // macOS 回退（W6b 补丁 3，协调员已批）：macOS 上 Option+数字的
      // e.key 是 ¡/™ 等特殊字符，用 e.code（Digit*/Numpad*）取 OR 兜底。
      // IME 守卫在函数顶部（§5.2-1），组词中本分支不会执行到。
      if (e.altKey && !e.metaKey && !e.ctrlKey) {
        const digit = altDigitFromKeyOrCode(e.key, e.code)
        const target = digit !== null ? altDigitTargetIndex(digit, navItems.length) : null
        if (target !== null) {
          // 与 Enter 打开同一行完全相同的打开逻辑：点真实元素（站点行 onClick
          // 打开、插件行 Link 跳转、建议行采纳），打开后按各行既有行为关闭面板
          // 并 recordOfflineVisit；先滚进可视区再打开（§7.4）。
          const el = findOptionElement(target)
          if (el) {
            e.preventDefault()
            el.scrollIntoView({ block: 'nearest' })
            el.click()
          }
          return
        }
        // Alt+数字但超出结果数（如只有 3 条时 Alt+5）：静默无操作，不落到其他分支。
        if (digit !== null) return
      }
      if (e.key === 'Enter') {
        // 速览开着时回车先关速览，再按正常优先级打开高亮行。
        setPreviewOpen(false)
        // 优先级：quicklink 精确匹配 > 内置引擎 > 导航第一条结果。
        // 前缀命中但代入失败（参数超 500 字符 / 模板已不安全）时 toast、
        // 不开页，也不落到内置引擎或导航首条——否则超长参数会悄悄走另一条路。
        // 未知前缀 / 模板无占位符时不拦截：落到后面的普通搜索（Enter 打开
        // 首条结果，与明示行文案「按 Enter 按普通搜索」一致）。
        if (quicklinkMatch.kind === 'hit') {
          e.preventDefault()
          if (quicklinkMatch.url) {
            openQuicklink({
              key: `quicklink-${quicklinkMatch.entry.siteId}`,
              entry: quicklinkMatch.entry,
              arg: quicklinkMatch.arg,
              url: quicklinkMatch.url,
            })
          } else {
            toast({
              title: '快捷链接打不开',
              description: '参数超过 500 字符或模板不安全，已拦截。',
              variant: 'destructive',
            })
          }
          return
        }
        const omniCmd = parseOmniCommand(query)
        if (omniCmd) {
          e.preventDefault()
          safeWindowOpen(omniCmd.url)
          setIsFocused(false)
          return
        }
        if (navItems.length === 0) return
        // 没有高亮项时回车 = 打开第一条结果。原实现在 activeIndex === -1（默认态）
        // 直接忽略，「输完词直接回车」这个最常见的动作等于完全没反应。
        // 默认目标必须是第一条「结果」（DIY/收藏/工具/插件/站点），而不是第一条建议：
        // 建议是用来采纳改词的，直接回车的用户要的是打开，不是换词。
        // 操作行（长辈模式/主题/密度/添加站点）同样不能当默认目标：它们是改状态
        // 的动作，必须用户显式高亮或点击才执行。2026-12-12 手机端实测：搜「AI」
        // 时操作行排在站点结果之前，无高亮回车直接误开长辈模式。
        const target = resolvePaletteEnterTarget(navItems, activeIndex)
        if (target < 0) {
          // 面板里只有建议/操作行：回车进搜索结果页（与早按回车兜底同一目的地），
          // 不执行任何操作。
          const q = liveQ
          if (!q) return
          e.preventDefault()
          setIsFocused(false)
          router.push(searchHref({ q }))
          return
        }
        // 交给真实元素处理：站点行是 role=option 的 div（onClick 打开），插件行是 Link（路由跳转）
        const el = findOptionElement(target)
        if (el) {
          e.preventDefault()
          el.click()
        }
        return
      }
    },
    [showResults, navItems.length, activeIndex, findOptionElement, aiMode, similarMode, query, quicklinkMatch, quicklinkEntries, openQuicklink, toast, router, isFocused, isCommandMode, commandItems, commandActiveIndex, runCommandItem, activeDiscoveryTab, selectDiscoveryTab, previewOpen, syntaxMenu],
  )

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


  return {
    router,
    isFocused,
    setIsFocused,
    identity,
    favorites,
    toast,
    preferences,
    omni,
    query,
    setQuery,
    loading,
    slowLoading: omni.slowLoading,
    hits,
    pluginHits,
    pluginLoading,
    pluginFailed,
    pluginSemanticFallback,
    degraded,
    semanticAvailable,
    hasMore,
    loadingMore,
    moreFailed,
    suggestions,
    popular,
    fallbackHint,
    relaxedFacets,
    recent,
    recentVisits,
    mruVisits,
    recentDegraded,
    confirmClearRecent,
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
    activeIndex,
    setActiveIndex,
    rankedHits,
    mruNormBySiteId,
    loadMore,
    omniMode,
    aiMode,
    setAiMode,
    similarMode,
    setSimilarMode,
    aiAutoRun,
    setAiAutoRun,
    similarSubmitReq,
    setSimilarSubmitReq,
    similarKeyNavRef,
    activeDiscoveryTab,
    basePlaceholder,
    effectivePlaceholder,
    selectDiscoveryTab,
    isCommandMode,
    commandFilter,
    panelMode,
    commandActiveIndex,
    setCommandActiveIndex,
    previewOpen,
    setPreviewOpen,
    syntaxMenu,
    setSyntaxMenu,
    hotTags,
    setHotTags,
    hotCategories,
    setHotCategories,
    syntaxMenuLoaded,
    setSyntaxMenuLoaded,
    ensureSyntaxMenuData,
    syntaxToken,
    switchToSimilarWithQuery,
    switchToAiWithQuery,
    allCollections,
    setAllCollections,
    matchedCollections,
    modKey,
    setModKey,
    wantedNote,
    setWantedNote,
    createOpen,
    setCreateOpen,
    createForm,
    setCreateForm,
    searchRef,
    resultsPanelRef,
    inputRef,
    featureMask,
    unhideCategory,
    isEditingLayout,
    toggleEditingLayout,
    applyDIYPreset,
    exportPresetToUrlHash,
    stageImportForConfirm,
    resetDIYConfig,
    customCategories,
    addSiteToCustomCategory,
    setDensity,
    cycleDensity,
    densityLabel,
    theme,
    resolvedTheme,
    setTheme,
    elderOn,
    setElderOnState,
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
    prunedRecall,
    intentExt,
    speculativeResult,
    comparisonMatrix,
    architectureRecipe,
    handleDeleteRecent,
    handleClearRecent,
    pinyinReady,
    setPinyinReady,
    runPanelAction,
    handleCreateFavoriteSubmit,
    linkTarget,
    handleDiyAction,
    handleDiyImportFile,
    handlePaletteAction,
    handlePaletteTool,
    openFavorite,
    openQuicklink,
    handleAddCustomSiteSubmit,
    matchedDiyActions,
    sceneDoc,
    saveSceneDoc,
    matchedSceneActions,
    handleSceneAction,
    paletteActionOpts,
    matchedPaletteActions,
    matchedPaletteTools,
    allDiyCommandItems,
    commandMatchedDiy,
    commandMatchedActions,
    commandMatchedTools,
    fullCommandItems,
    commandItems,
    runCommandItem,
    insertSyntaxPrefix,
    applySyntaxSelection,
    enterCommandMode,
    quicklinkEntries,
    quicklinkBySiteId,
    quicklinkMatch,
    matchedPaletteQuicklinks,
    matchedPaletteFavorites,
    orderedRecentVisits,
    emptyPanelFavorites,
    suggestionGroups,
    applySuggestion,
    pendingSuggestionNavRef,
    cancelPendingSuggestionNav,
    handleSuggestionLinkClick,
    handleInputFocus,
    openSite,
    openSiteDetail,
    showResults,
    pluginItems,
    displayHits,
    hiddenProxyHits,
    paletteDecisionFilters,
    setPaletteDecisionFilters,
    paletteFilterExpanded,
    setPaletteFilterExpanded,
    togglePaletteDecisionFilter,
    isCnDirectOnly,
    setNetworkMode,
    relatedStartIndex,
    exactSiteFirst,
    navItems,
    navIndexById,
    previewInfoByNavId,
    activePreview,
    findOptionElement,
    onSearchKeyDown,
    panel,
    omniCommand,
    searchIntentHint,
    appendSyntaxOperator,
    onOpenDiscoveryDialog,
  }
}

export type SearchPaletteController = ReturnType<typeof useSearchPaletteController>
