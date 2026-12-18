'use client'

/**
 * 插件市场首页的客户端岛（策展画廊式 Hero + 两层轻盈导航 + 插件卡片网格 + 速览抽屉与安装弹窗）。
 *
 * 2026-12-14 深度视觉与交互升级：
 *   - 首屏减负：右上角 6 按钮墙收敛为「AI 生成插件」主按钮 +「发布插件」次按钮 +「我的管家 ▾」下拉菜单，
 *     副标题精简并配备绿色盾牌信任条（纯声明式 JSON · 无可执行代码 · 安装前可预览）；
 *   - 五层变两层导航：无边框底线式垂类 Tab + 整合搜索框（点击或按 `/` 弹出热门标签 Popover，
 *     已选标签直接内嵌搜索框内不撑出第 3 行）+ 统一命名为「网址包」的类型下拉与排序；
 *   - URL 双向同步：离散筛选（垂类/类型/标签/排序/星标）走 pushState 保留浏览器后退栈，
 *     搜索输入走 150ms 防抖 replaceState，无损保留 utm_source 等外部参数与 #hash；
 *   - 速览抽屉闭环：150ms 悬浮静默预取 + 5 分钟 TTL 缓存 + 右侧三态级联勾选按需安装。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import dynamic from 'next/dynamic'
import { Button } from '@/components/ui/button'
import { HubDegradedNotice } from '@/components/hub-degraded-notice'
import { describeDegrade, type DegradeNotice } from '@/lib/degrade'
import { fetchPlugins, installPlugin, type HubPluginItem } from '@/lib/navhub-api/plugins'
import { getIdentity } from '@/lib/identity'
import { useLatestAbortController } from '@/lib/use-abort-signal'
import { PluginCard } from '@/components/plugins/plugin-card'
import { MarketplaceLoadError } from '@/components/marketplace-load-error'
import { applyMarketplaceListLoad, mergeSilentSync, shouldSilentSyncFirstLoad, type MarketplaceFilterSet, type MarketplaceListSnapshot } from '@/lib/plugins/marketplace-load-state'
import { stageWorkspacePreset } from '@/lib/plugins/preset-staging'
import { rankingMetric } from '@/lib/plugins/marketplace-rankings'
import {
  COUNT_SORTS,
  DEFAULT_MARKETPLACE_SORT,
  buildMarketplaceQuery,
  countSortDegenerateKind,
  marketplaceKindLabel,
  parseMarketplaceFilters,
  type CountSortDegenerateKind,
  type MarketplaceSort,
} from '@/lib/plugins/marketplace-filters'
import {
  PLUGIN_DOMAIN_LIST,
  PLUGIN_DOMAIN_THEMES,
  inferPluginDomain,
  type PluginDomain,
} from '@/lib/plugins/plugin-domain-theme'
import { usePluginManifest } from '@/lib/plugins/use-plugin-manifest'
import type { PluginInstallSelection } from '@/lib/plugins/plugin-selection-utils'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Crown,
  Flame,
  Hash,
  Loader2,
  PackageCheck,
  Plus,
  Radio,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Star,
  Store,
  TrendingUp,
  Upload,
  UserRound,
  X,
} from 'lucide-react'

const PluginInstallModal = dynamic(
  () => import('@/components/plugins/plugin-install-modal').then((m) => m.PluginInstallModal),
  { ssr: false },
)
const PluginQuickViewDrawer = dynamic(
  () => import('@/components/plugins/plugin-quick-view-drawer').then((m) => m.PluginQuickViewDrawer),
  { ssr: false },
)
const PluginTapsModal = dynamic(
  () => import('@/components/plugins/plugin-taps-modal').then((m) => m.PluginTapsModal),
  { ssr: false },
)
const AiPluginStudioModal = dynamic(
  () => import('@/components/plugins/ai-plugin-studio-modal').then((m) => m.AiPluginStudioModal),
  { ssr: false },
)
const MarketplaceLocalPacksSection = dynamic(
  () => import('@/components/plugins/marketplace-local-packs-section').then((m) => m.MarketplaceLocalPacksSection),
  { ssr: false, loading: () => null },
)

const PAGE_SIZE = 48

// WCAG 2.4.7：所有 Hero 按钮显式补回 solid 2px 焦点框，合并掉 shadcn Button 基底的 focus-visible:outline-none
const HERO_BUTTON_FOCUS_VISIBLE =
  'focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2'

// 排序退化注明文案：按退化键分四档，只说当前列表里该排序自己的键
const SORT_DEGENERATE_NOTE: Record<CountSortDegenerateKind, string> = {
  install: '当前列表中安装量均为 0，安装最多排序结果与最新发布一致',
  star: '当前列表中星标均为 0，星标最多排序结果与最新发布一致',
  review: '当前列表中评价均为 0，评分排序结果与最新发布一致',
  trending: '当前列表中安装量、星标、评价与举报均为 0，飙升排序结果与最新发布一致',
}

// 兼容导出：按当前筛选条件反推专题 id
const TOPIC_COLLECTIONS = [
  { id: 'all', title: '全部精选' },
  { id: 'trending', title: '🔥 飙升榜', sort: 'trending' },
  { id: 'site-pack', title: '网址包', kind: 'site-pack' },
  { id: 'search', title: '快捷直达引擎', kind: 'search-pack' },
  { id: 'devops', title: '生产力工作台', kind: 'workspace-preset' },
  { id: 'theme', title: '赛博与暗黑美学', kind: 'theme' },
  { id: 'bundle', title: '精选组合包', kind: 'bundle' },
] as const

export function resolveActiveTopicId(kind: string, q: string, sort: MarketplaceSort): string {
  if (q) {
    return ''
  }
  if (kind) {
    const kindTopic = TOPIC_COLLECTIONS.find((t) => 'kind' in t && t.kind === kind)
    if (kindTopic) return kindTopic.id
    return ''
  }
  if (sort === 'trending') return 'trending'
  return 'all'
}

/** 全局统一命名：site-pack 一律称作「网址包」（消除网站包/网址包混用） */
const KIND_LABELS: Record<string, string> = {
  'site-pack': '网址包',
  'workspace-preset': '工作台预设',
  theme: '主题',
  'search-pack': '搜索引擎包',
  bundle: '组合包',
}

// 热门标签：与种子目录真实标签对齐，并和动态提取的高频标签融合
const HOT_TAGS = ['AI', '开源', '大模型', '出海', 'HomeLab', '主题', '工作台', '组合包', '深色', '搜索', '生活'] as const

const DOMAIN_TABS: Array<{ id: 'all' | PluginDomain; label: string }> = [
  { id: 'all', label: '全部精选' },
  ...PLUGIN_DOMAIN_LIST.map((id) => ({ id, label: PLUGIN_DOMAIN_THEMES[id].label })),
]

type UrlSyncIntent = 'none' | 'push' | 'replace'

interface PluginMarketBoardProps {
  /** 服务端取的默认视图主列表；null = 服务端没取到，挂载后由既有 effect 客户端取数 */
  initialItems: MarketplaceCard[] | null
  initialTotal: number
  /** 服务端在截断 SSR 48 项前算出的全量垂类计数（避免首屏 Tab 合计 48 与总数 77 打架） */
  initialDomainCounts?: Record<'all' | PluginDomain, number> | null
  /** 服务端从地址栏解析出的初始搜索词：SSR 首帧即写进搜索框 */
  initialQ?: string
  /** 服务端地址栏初始类型/排序/星标，SSR 首帧选中态与 URL 一致（深测 1217） */
  initialKind?: string; initialSort?: MarketplaceSort; initialStarred?: boolean
  /** 无筛选时的精选与三榜（服务端预取；null = 未取） */
  initialFeatured: MarketplaceCard[] | null
  initialRankings: {
    popular: MarketplaceCard[]
    rating: MarketplaceCard[]
    fresh: MarketplaceCard[]
  } | null
}

function areStringArraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

export function PluginMarketBoard({
  initialItems,
  initialTotal,
  initialDomainCounts = null,
  initialFeatured,
  initialRankings,
  initialQ = '',
  initialKind = '',
  initialSort = DEFAULT_MARKETPLACE_SORT,
  initialStarred = false,
}: PluginMarketBoardProps) {
  const identity = useMemo(() => getIdentity(), [])
  const [list, setList] = useState<MarketplaceListSnapshot<HubPluginItem>>({
    items: initialItems ?? [],
    total: initialTotal,
    loadFailed: false,
  })
  const [loading, setLoading] = useState(initialItems === null)
  const [loadingMore, setLoadingMore] = useState(false)
  // 本地可见数：SSR 全量直出保 SEO 内链，手机端先露 24 张、点加载更多再展开
  // （2026-12-12 实测 77 个一页全出无分页）。筛选变化时在 load 入口重置。
  const [visibleCount, setVisibleCount] = useState(24)
  const [notice, setNotice] = useState<DegradeNotice | null>(null)

  const [kind, setKind] = useState('')
  const [domainTab, setDomainTab] = useState<'all' | PluginDomain>('all')
  const [selectedTags, setSelectedTags] = useState<string[]>([])
  const [sort, setSort] = useState<MarketplaceSort>(DEFAULT_MARKETPLACE_SORT)
  // 星标筛选（F-2）：与地址栏 ?starred=1 双向同步
  const [starredOnly, setStarredOnly] = useState(false)
  const [qInput, setQInput] = useState(initialQ)

  // 非受控输入 + ref：水合前用户敲的字不会被清空，同时支持程序化写回
  const searchInputRef = useRef<HTMLInputElement>(null)
  const setSearchInput = useCallback((value: string) => {
    setQInput(value)
    if (searchInputRef.current) searchInputRef.current.value = value
  }, [])

  // q 必须在 resolveActiveTopicId 之前声明（防止 TDZ，见 marketplace-visual.test.ts）
  const [q, setQ] = useState(initialQ)
  const qDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const urlSyncIntentRef = useRef<UrlSyncIntent>('none')

  useEffect(() => {
    if (qDebounceTimerRef.current) clearTimeout(qDebounceTimerRef.current)
    qDebounceTimerRef.current = setTimeout(() => {
      qDebounceTimerRef.current = null
      const trimmed = qInput.trim()
      setQ((prev) => {
        if (prev !== trimmed) {
          urlSyncIntentRef.current = 'replace'
        }
        return trimmed
      })
    }, 150)
    return () => {
      if (qDebounceTimerRef.current) {
        clearTimeout(qDebounceTimerRef.current)
        qDebounceTimerRef.current = null
      }
    }
  }, [qInput])

  const activeTopicId = useMemo(
    () => (starredOnly || domainTab !== 'all' ? '' : resolveActiveTopicId(kind, q, sort)),
    [kind, q, sort, starredOnly, domainTab],
  )

  // 下拉菜单与热门标签浮层状态
  const [managerMenuOpen, setManagerMenuOpen] = useState(false)
  const managerMenuRef = useRef<HTMLDivElement>(null)
  const [tagPopoverOpen, setTagPopoverOpen] = useState(false)
  const searchBoxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (managerMenuRef.current && !managerMenuRef.current.contains(target)) {
        setManagerMenuOpen(false)
      }
      if (searchBoxRef.current && !searchBoxRef.current.contains(target)) {
        setTagPopoverOpen(false)
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [])

  // 全局 "/" 快捷键：聚焦搜索框并呼出热门标签联想浮层；Esc 收起菜单/浮层
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setManagerMenuOpen(false)
        setTagPopoverOpen(false)
        return
      }
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return
      const target = e.target as HTMLElement | null
      const isTypingField =
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      if (!isTypingField) {
        e.preventDefault()
        searchInputRef.current?.focus()
        setTagPopoverOpen(true)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const [filtersReady, setFiltersReady] = useState(false)
  const [reloadToken, setReloadToken] = useState(0)

  // 星标/安装补丁世代守卫
  const patchedItemsRef = useRef(new Map<string, { item: HubPluginItem; seq: number }>())
  const patchSeqRef = useRef(0)
  const overlayPatched = useCallback((items: MarketplaceCard[], patchSeqAtIssue: number): MarketplaceCard[] => {
    if (patchSeqAtIssue === patchSeqRef.current) return items
    const patched = patchedItemsRef.current
    if (patched.size === 0) return items
    let changed = false
    const next = items.map((p) => {
      const entry = patched.get(p.slug)
      if (!entry || entry.seq <= patchSeqAtIssue) return p
      changed = true
      const u = entry.item
      return {
        ...p,
        starred: u.starred,
        starCount: u.starCount,
        installed: u.installed,
        installedVersion: u.installedVersion,
        installCount: u.installCount,
      }
    })
    return changed ? next : items
  }, [])

  const [installTarget, setInstallTarget] = useState<HubPluginItem | null>(null)
  const [installMode, setInstallMode] = useState<'install' | 'uninstall' | 'upgrade'>('install')
  const [previewPluginId, setPreviewPluginId] = useState<string | null>(null)
  const [drawerInstallingId, setDrawerInstallingId] = useState<string | null>(null)

  const handleOpenInstallModal = useCallback(
    (card: MarketplaceCard, mode: 'install' | 'uninstall' | 'upgrade' = 'install') => setInstallSelection({ card, mode }),
    [],
  )

  const handleOpenQuickPreview = useCallback((plugin: HubPluginItem) => {
    setPreviewPluginId(plugin.id)
  }, [])

  const [tapsModalOpen, setTapsModalOpen] = useState(false)
  const [studioOpen, setStudioOpen] = useState(false)
  const [featured, setFeatured] = useState<MarketplaceCard[]>(initialFeatured ?? [])
  const [rankings, setRankings] = useState<{
    popular: MarketplaceCard[]
    rating: MarketplaceCard[]
    fresh: MarketplaceCard[]
  }>(initialRankings ?? { popular: [], rating: [], fresh: [] })
  const [related, setRelated] = useState<HubPluginItem[]>([])

  const initialFiltersRef = useRef<MarketplaceFilterSet | null>(null)
  const latestFiltersRef = useRef<MarketplaceFilterSet>({ kind, q, sort, starred: starredOnly })
  latestFiltersRef.current = { kind, q, sort, starred: starredOnly }

  // 首次进入从地址栏恢复筛选；监听 popstate 双向同步前进/后退
  useEffect(() => {
    const syncFromUrl = (adoptDomValue: boolean) => {
      if (qDebounceTimerRef.current) {
        clearTimeout(qDebounceTimerRef.current)
        qDebounceTimerRef.current = null
      }
      urlSyncIntentRef.current = 'none'
      const parsed = parseMarketplaceFilters(window.location.search)
      if (adoptDomValue && initialFiltersRef.current === null) {
        initialFiltersRef.current = {
          kind: parsed.kind,
          q: parsed.q,
          sort: parsed.sort,
          starred: parsed.starred,
        }
      }
      const domValue = adoptDomValue ? (searchInputRef.current?.value.trim() ?? '') : ''
      setKind(parsed.kind)
      setDomainTab(parsed.domain || 'all')
      setSelectedTags(parsed.tags ?? [])
      setQ(parsed.q)
      setSearchInput(parsed.q)
      setSort(parsed.sort)
      setStarredOnly(parsed.starred)
      if (domValue && domValue !== parsed.q) {
        setSearchInput(domValue)
        setQ(domValue)
      }
    }
    syncFromUrl(true)
    setFiltersReady(true)
    const onPopState = () => syncFromUrl(false)
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [setSearchInput])

  // 将筛选状态写回浏览器地址栏：离散筛选用 pushState，搜索输入用 replaceState，保留 utm_source 与 #hash
  useEffect(() => {
    if (!filtersReady) return
    const intent = urlSyncIntentRef.current
    const nextSearch = buildMarketplaceQuery(
      {
        kind,
        q,
        sort,
        starred: starredOnly,
        domain: domainTab === 'all' ? '' : domainTab,
        tags: selectedTags,
      },
      window.location.search,
    )
    const nextUrl = window.location.pathname + nextSearch + window.location.hash
    const currentUrl = window.location.pathname + window.location.search + window.location.hash
    urlSyncIntentRef.current = 'none'
    if (nextUrl === currentUrl) return
    if (intent === 'push') {
      window.history.pushState(window.history.state, '', nextUrl)
    } else {
      window.history.replaceState(window.history.state, '', nextUrl)
    }
  }, [filtersReady, kind, domainTab, selectedTags, q, sort, starredOnly])

  // 若激活垂类 Tab 或多选标签，客户端拉大页尺寸（100）以确保垂类过滤覆盖完整目录
  const needsClientFacetFilter = domainTab !== 'all' || selectedTags.length > 0

  // 新一轮 load 先掐断上一轮在途请求，旧结果不许覆盖新一轮列表
  const nextLoadController = useLatestAbortController()

  const load = useCallback(
    async (offset: number, append: boolean, silent = false) => {
      const ctrl = nextLoadController()
      // 记下发出时的补丁世代：resolve 时若有卡片补丁晚于此次发出，旧快照不得覆盖已补丁条目（见 overlayPatched）
      const patchSeqAtIssue = patchSeqRef.current
      if (!silent) {
        if (append) setLoadingMore(true)
        else setLoading(true)
        if (!append) { setNotice(null); setVisibleCount(24) }
      }
      let failed = false
      const onDegraded = (error: unknown) => {
        failed = true
        if (!silent) setNotice(describeDegrade(error, '插件市场'))
      }
      const res = await fetchMarketplaceCards(
        {
          kind: kind || undefined,
          q: q || undefined,
          sort,
          starred: starredOnly || undefined,
          limit: silent ? Math.max(PAGE_SIZE, initialItems?.length ?? 0) : PAGE_SIZE,
          offset,
        }, onDegraded, ctrl.signal)
      if (ctrl.signal.aborted) return // 已被新一轮 load 取消：整段丢弃，loading 态归新一轮管
      // 追加页失败时 res 是降级兜底（items 空、total 0），不能拿它覆盖现有状态：
      // 一次瞬间故障会把「共 N 个」改成 0、加载更多按钮随之消失，后面的页再也到不了，
      // 而列表里明明还留着前面那些插件。失败就保持原样，让用户重试。
      // 静默同步失败同理：不能用空兜底把 SSR 首帧抹掉。
      // 首屏失败同理：不写空兜底，改立 loadFailed，由失败态接管列表区（P1-2）。
      // 静默成功走合并（silentMerge）而非替换：SSR 已种全量，替换会把列表
      // 闪成一页（83→30 张卡），且与水合抢跑会抛 React #418。
      setList((prev) => {
        if (
          silent &&
          !shouldSilentSyncFirstLoad(
            { kind, q, sort, starred: starredOnly },
            latestFiltersRef.current,
          )
        ) {
          return prev
        }
        const next = applyMarketplaceListLoad(prev, res, { failed, append, silent, silentMerge: mergeSilentSync })
        const items = overlayPatched(next.items, patchSeqAtIssue)
        return items === next.items ? next : { ...next, items }
      })
      if (!silent) { if (append) setLoadingMore(false); else setLoading(false) }
    },
    [kind, q, sort, starredOnly, overlayPatched, initialItems, nextLoadController],
  )

  const skipFirstLoad = useRef(initialItems !== null)

  useEffect(() => {
    if (!filtersReady) return
    if (skipFirstLoad.current) {
      skipFirstLoad.current = false
      const silent = shouldSilentSyncFirstLoad(initialFiltersRef.current, {
        kind,
        q,
        sort,
        starred: starredOnly,
      })
      void load(0, false, silent)
      return
    }
    void load(0, false)
  }, [load, filtersReady, reloadToken])

  // 当用户切换垂类 Tab 或选择热门标签时，若本地尚未拉满全量目录（例如首屏仅 SSR 了 48/77），
  // 自动在后台补拉剩余页，确保垂类视图与计数 100% 完整无遗漏。
  useEffect(() => {
    if (!filtersReady || !needsClientFacetFilter) return
    if (loading || loadingMore || list.loadFailed) return
    if (list.items.length > 0 && list.items.length < list.total) {
      void load(list.items.length, true)
    }
  }, [filtersReady, needsClientFacetFilter, loading, loadingMore, list.loadFailed, list.items.length, list.total, load])

  const reload = useCallback(() => setReloadToken((n) => n + 1), [])

  const pushKind = useCallback((nextKind: string) => {
    urlSyncIntentRef.current = 'push'
    setKind(nextKind)
  }, [])

  const pushDomainTab = useCallback((nextDomain: 'all' | PluginDomain) => {
    urlSyncIntentRef.current = 'push'
    setDomainTab(nextDomain)
  }, [])

  const pushSort = useCallback((nextSort: MarketplaceSort) => {
    urlSyncIntentRef.current = 'push'
    setSort(nextSort)
  }, [])

  const toggleStarredOnly = useCallback(() => {
    urlSyncIntentRef.current = 'push'
    setStarredOnly((v) => !v)
  }, [])

  const toggleTag = useCallback((tag: string) => {
    urlSyncIntentRef.current = 'push'
    setSelectedTags((prev) => {
      const exists = prev.includes(tag)
      const next = exists ? prev.filter((t) => t !== tag) : [...prev, tag]
      return areStringArraysEqual(prev, next) ? prev : next
    })
  }, [])

  const resetFilters = useCallback(() => {
    urlSyncIntentRef.current = 'push'
    setKind('')
    setDomainTab('all')
    setSelectedTags([])
    setQ('')
    setSearchInput('')
    setSort(DEFAULT_MARKETPLACE_SORT)
    setStarredOnly(false)
  }, [setSearchInput])

  const clearSearch = useCallback(() => {
    urlSyncIntentRef.current = 'replace'
    setQ('')
    setSearchInput('')
  }, [setSearchInput])

  // 保留 handleTopicClick 与 P2-14 契约一致（all 分支回 DEFAULT_MARKETPLACE_SORT）
  const handleTopicClick = (topic: (typeof TOPIC_COLLECTIONS)[number]) => {
    urlSyncIntentRef.current = 'push'
    setStarredOnly(false)
    setDomainTab('all')
    if (topic.id === 'all') {
      setKind('')
      setSelectedTags([])
      setQ('')
      setSearchInput('')
      setSort(DEFAULT_MARKETPLACE_SORT)
    } else if (topic.id === 'trending') {
      setKind('')
      setQ('')
      setSearchInput('')
      setSort('trending')
    } else {
      if ('kind' in topic && topic.kind) setKind(topic.kind)
      else setKind('')
      setQ('')
      setSearchInput('')
      setSort(DEFAULT_MARKETPLACE_SORT)
    }
  }

  const patchItem = useCallback((updated: HubPluginItem) => {
    patchSeqRef.current += 1
    patchedItemsRef.current.set(updated.slug, { item: updated, seq: patchSeqRef.current })
    setList((prev) => ({
      ...prev,
      items: prev.items.map((p) => (p.slug === updated.slug ? { ...p, ...updated } : p)),
    }))
    setFeatured((prev) => prev.map((p) => (p.slug === updated.slug ? { ...p, ...updated } : p)))
    setRelated((prev) => prev.map((p) => (p.slug === updated.slug ? { ...p, ...updated } : p)))
  }, [])

  const hasFilter = Boolean(q || kind || starredOnly || domainTab !== 'all' || selectedTags.length > 0)

  // 计算各垂类 Tab 的数量：无筛选且尚未拉满全量时优先用服务端全量口径（77 项），拉满或筛选后实时计算
  const domainCounts = useMemo(() => {
    const serverFilterActive = Boolean(q || kind || starredOnly)
    if (
      !serverFilterActive &&
      initialDomainCounts &&
      list.items.length < list.total
    ) {
      return initialDomainCounts
    }
    const counts: Record<'all' | PluginDomain, number> = {
      all: list.total > 0 ? list.total : list.items.length,
      ai: 0,
      dev: 0,
      saas: 0,
      lifestyle: 0,
      public: 0,
    }
    for (const item of list.items) {
      counts[inferPluginDomain(item)] += 1
    }
    return counts
  }, [list.items, list.total, q, kind, starredOnly, initialDomainCounts])

  // 聚合真实热门标签（合并种子高频标签与目录真实计数）
  const hotTagEntries = useMemo(() => {
    const counts = new Map<string, number>()
    for (const item of list.items) {
      for (const rawTag of item.tags ?? []) {
        const t = String(rawTag).trim()
        if (!t) continue
        counts.set(t, (counts.get(t) ?? 0) + 1)
      }
    }
    for (const seedTag of HOT_TAGS) {
      if (!counts.has(seedTag)) counts.set(seedTag, 0)
    }
    return Array.from(counts.entries())
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh-CN'))
      .slice(0, 16)
  }, [list.items])

  const suggestedTags = useMemo(() => {
    const needle = qInput.trim().replace(/^#/, '').toLowerCase()
    if (!needle) return hotTagEntries
    return hotTagEntries.filter((entry) => entry.tag.toLowerCase().includes(needle))
  }, [hotTagEntries, qInput])

  // 客户端垂类 + 多选标签交集过滤（服务端已按 kind/q/sort/starred 过滤）
  const visibleItems = useMemo(() => {
    if (domainTab === 'all' && selectedTags.length === 0) return list.items
    return list.items.filter((item) => {
      if (domainTab !== 'all' && inferPluginDomain(item) !== domainTab) {
        return false
      }
      if (selectedTags.length > 0) {
        const tagSet = new Set((item.tags ?? []).map((t) => t.toLowerCase()))
        const textHaystack = `${item.name} ${item.description}`.toLowerCase()
        const allMatched = selectedTags.every((sel) => {
          const low = sel.toLowerCase()
          return tagSet.has(low) || textHaystack.includes(low)
        })
        if (!allMatched) return false
      }
      return true
    })
  }, [list.items, domainTab, selectedTags])

  const sortDegenerateKind = useMemo(() => {
    const degKind = countSortDegenerateKind(sort, visibleItems)
    if (degKind) return degKind
    if (list.items.length === 0 && list.total === 0 && !hasFilter && COUNT_SORTS.includes(sort)) {
      if (sort === 'popular') return 'install'
      if (sort === 'stars') return 'star'
      if (sort === 'rating') return 'review'
      return 'trending'
    }
    return null
  }, [sort, visibleItems, list.items.length, list.total, hasFilter])

  // 精选与三榜只在无筛选时加载（SSR 已下发 initialRankings 时首载不重打三榜接口）
  useEffect(() => {
    if (!filtersReady || hasFilter) return
    const ctrl = new AbortController()
    const patchSeqAtIssue = patchSeqRef.current
    const needRankings = reloadToken > 0 || initialRankings === null
    void Promise.all([
      fetchMarketplaceCards({ featured: true, sort: 'featured', limit: 6 }, undefined, ctrl.signal),
      fetchMarketplaceCards({ sort: 'popular', limit: 5 }, undefined, ctrl.signal),
      fetchMarketplaceCards({ sort: 'rating', limit: 5 }, undefined, ctrl.signal),
      fetchMarketplaceCards({ sort: 'new', limit: 5 }, undefined, ctrl.signal),
    ]).then(([f, popular, rating, fresh]) => {
      if (ctrl.signal.aborted) return
      // 精选卡片同样走 patchItem：切换后落地的旧快照不得覆盖已补丁条目。
      setFeatured(overlayPatched(f.items, patchSeqAtIssue))
      if (popular && rating && fresh) {
        setRankings({ popular: popular.items, rating: rating.items, fresh: fresh.items })
      }
    })
    return () => {
      ctrl.abort()
    }
  }, [filtersReady, hasFilter, reloadToken, overlayPatched, initialRankings])

  // 0 结果空态的相关推荐
  useEffect(() => {
    if (!filtersReady || loading || list.loadFailed || visibleItems.length > 0 || !hasFilter || starredOnly) {
      setRelated([])
      return
    }
    const ctrl = new AbortController()
    const patchSeqAtIssue = patchSeqRef.current
    void fetchMarketplaceCards({ sort: 'popular', limit: 3 }, undefined, ctrl.signal)
      .then((res) => {
        // 相关卡片同样走 patchItem：切换后落地的旧快照不得覆盖已补丁条目。
        if (!ctrl.signal.aborted) setRelated(overlayPatched(res.items.slice(0, 3), patchSeqAtIssue))
      })
      .catch(() => {})
    return () => {
      ctrl.abort()
    }
  }, [filtersReady, loading, visibleItems.length, list.loadFailed, hasFilter, starredOnly, overlayPatched])

  // 单一数据源派生当前抽屉正在预览的插件对象（安装后卡片与抽屉状态瞬时同步）
  const activePreviewPlugin = useMemo(() => {
    if (!previewPluginId) return null
    return (
      list.items.find((p) => p.id === previewPluginId) ??
      featured.find((p) => p.id === previewPluginId) ??
      related.find((p) => p.id === previewPluginId) ??
      null
    )
  }, [previewPluginId, list.items, featured, related])

  const {
    manifest: previewManifest,
    loading: previewLoading,
    error: previewError,
    retry: retryPreviewManifest,
  } = usePluginManifest(activePreviewPlugin?.slug ?? null)

  // 从速览抽屉触发按需安装 / 全量安装
  const handleDrawerInstall = useCallback(
    async (selection: PluginInstallSelection) => {
      const { plugin, isFullInstall, selectedSiteIds } = selection
      // 工作台预设需要用户选择合并/覆盖模式，直接交由完整安装弹窗接力
      if (plugin.kind === 'workspace-preset') {
        setPreviewPluginId(null)
        handleOpenInstallModal(plugin, 'install')
        return
      }

      setDrawerInstallingId(plugin.id)
      try {
        const res = await installPlugin(
          plugin.slug,
          identity,
          !isFullInstall && selectedSiteIds.length > 0
            ? { selectedSites: selectedSiteIds }
            : undefined,
        )
        if (!res.ok) {
          // 若命中跨包冲突（409）等需要确认的场景，无缝切换至安装确认弹窗展示冲突明细
          setPreviewPluginId(null)
          handleOpenInstallModal(plugin, 'install')
          return
        }
        patchItem({
          ...plugin,
          installed: true,
          installedVersion: plugin.version,
          installCount: res.plugin?.installCount ?? (plugin.installCount ?? 0) + (res.alreadyInstalled ? 0 : 1),
        })
        toast.success(
          isFullInstall
            ? `已安装「${plugin.name}」`
            : `已按需导入「${plugin.name}」（${selectedSiteIds.length} 个站点）`,
          {
            description:
              typeof res.sitesAdded === 'number'
                ? `新增 ${res.sitesAdded} 个站点${res.sitesSkipped ? `，自动跳过 ${res.sitesSkipped} 个已存在站点` : ''}`
                : '随时可在「我的管家 → 已安装管家」管理或卸载',
          },
        )
      } catch (err) {
        toast.error('安装失败', {
          description: err instanceof Error ? err.message : String(err),
        })
      } finally {
        setDrawerInstallingId(null)
      }
    },
    [identity, handleOpenInstallModal, patchItem],
  )

  function cleanLeaderboardTitle(name: string): string {
    const match = name.match(/^([^\(（]+)[\(（]/)
    if (match && match[1].trim().length >= 4) return match[1].trim()
    return name
  }

  const rankingGroups = [
    {
      key: 'popular' as const,
      title: '安装榜',
      icon: TrendingUp,
      metric: (p: MarketplaceCard) => rankingMetric('popular', p),
    },
    {
      key: 'rating' as const,
      title: '口碑榜',
      icon: Star,
      metric: (p: MarketplaceCard) => rankingMetric('rating', p),
    },
    {
      key: 'fresh' as const,
      title: '新作榜',
      icon: Sparkles,
      metric: (p: MarketplaceCard) => rankingMetric('fresh', p),
    },
  ]

  const displayedTotal = needsClientFacetFilter ? visibleItems.length : list.total

  return (
    <>
      {/* 一、策展画廊式 Hero（极细点阵 + 弥散极光 + 1 主 1 次 1 管家下拉，首屏大幅减负） */}
      <section className="relative overflow-visible rounded-2xl border border-border/70 bg-card/90 market-hero p-4 sm:px-7 sm:py-6 shadow-xs">
        <div className="relative z-10 flex flex-col gap-4">
          {/* 顶部轻量面包屑 + 规模胶囊 */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Link
                href="/"
                className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors px-2.5 py-1 rounded-md bg-background/70 hover:bg-background border border-border/60"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>返回首页</span>
              </Link>
              <span className="text-border">/</span>
              <span className="text-xs text-primary font-medium inline-flex items-center gap-1">
                <Store className="w-3.5 h-3.5" />
                插件市场
              </span>
            </div>

            {list.total > 0 && (
              <div className="inline-flex items-center gap-1.5 rounded-full border border-scene-ai/20 bg-scene-ai/10 px-2.5 py-0.5 text-[11px] font-medium text-scene-ai-foreground tabular-nums">
                <span className="h-1.5 w-1.5 rounded-full bg-scene-ai" />
                <span>已收录 {list.total} 个精选扩展包</span>
              </div>
            )}
          </div>

          {/* 主体：左文案与绿色信任条 + 右「1 主 + 1 次 + 1 我的管家」 */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="min-w-0 flex-1 max-w-xl space-y-2">
              <h1 className="text-2xl sm:text-[28px] font-extrabold tracking-tight text-foreground leading-tight">
                插件市场
              </h1>
              <p className="text-xs sm:text-sm text-muted-foreground leading-relaxed">
                一键扩展你的工作台与高频网址库，按场景自由组装个人导航系统。
              </p>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 text-[11px] text-muted-foreground">
                <span className="inline-flex items-center gap-1 font-medium text-success-foreground">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  纯声明式 JSON
                </span>
                <span className="text-border">·</span>
                <span>无可执行代码</span>
                <span className="text-border">·</span>
                <span>安装前可预览完整清单</span>
              </div>
            </div>

            {/* 动作区：严格收敛为 1 主 + 1 次 + 1 折叠管家菜单，390px 窄屏单行齐平不孤行 */}
            <div
              role="group"
              aria-label="市场操作"
              className="flex flex-nowrap items-center gap-1.5 sm:gap-2 shrink-0"
            >
              <Button
                size="sm"
                onClick={() => setStudioOpen(true)}
                className={`h-9 gap-1 sm:gap-1.5 px-2.5 sm:px-4 text-xs font-semibold rounded-xl whitespace-nowrap bg-gradient-to-b from-slate-900 to-slate-800 dark:from-primary dark:to-primary/90 text-white dark:text-primary-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_6px_16px_-4px_rgba(15,23,42,0.32)] hover:-translate-y-0.5 transition-all cursor-pointer ${HERO_BUTTON_FOCUS_VISIBLE}`}
              >
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                <span>AI 生成插件</span>
              </Button>

              <Button
                asChild
                size="sm"
                variant="outline"
                className={`h-9 gap-1 sm:gap-1.5 px-2.5 sm:px-3.5 text-xs font-medium rounded-xl whitespace-nowrap border-border-strong bg-background/85 hover:bg-background text-foreground ${HERO_BUTTON_FOCUS_VISIBLE}`}
              >
                <Link href="/marketplace/publish">
                  <Plus className="w-3.5 h-3.5 shrink-0 text-muted-foreground" />
                  <span>发布插件</span>
                </Link>
              </Button>

              {/* 折叠管理入口：我的管家 ▾ */}
              <div className="relative shrink-0" ref={managerMenuRef}>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-expanded={managerMenuOpen}
                  aria-haspopup="menu"
                  data-testid="marketplace-manager-trigger"
                  onClick={() => setManagerMenuOpen((v) => !v)}
                  className={`h-9 gap-1 sm:gap-1.5 px-2.5 sm:px-3.5 text-xs font-medium rounded-xl whitespace-nowrap border-border bg-muted/60 hover:bg-background text-muted-foreground hover:text-foreground cursor-pointer ${HERO_BUTTON_FOCUS_VISIBLE}`}
                >
                  <span>我的管家</span>
                  <ChevronDown
                    className={cn(
                      'w-3.5 h-3.5 shrink-0 transition-transform duration-200',
                      managerMenuOpen && 'rotate-180',
                    )}
                  />
                </Button>

                {managerMenuOpen && (
                  <div
                    role="menu"
                    aria-label="我的插件管家"
                    className="absolute right-0 z-30 mt-2 w-64 origin-top-right rounded-xl border border-border bg-popover p-1.5 shadow-xl"
                  >
                    <Link
                      href="/marketplace/installed"
                      role="menuitem"
                      onClick={() => setManagerMenuOpen(false)}
                      className="flex items-start gap-2.5 rounded-lg px-2.5 py-2 transition-colors hover:bg-muted"
                    >
                      <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                        <PackageCheck className="w-3.5 h-3.5" />
                      </span>
                      <span className="min-w-0">
                        <span className="block text-xs font-semibold text-foreground">已安装管家</span>
                        <span className="block truncate text-[11px] text-muted-foreground">管理启用的网址包与升级卸载</span>
                      </span>
                    </Link>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setManagerMenuOpen(false)
                        setTapsModalOpen(true)
                      }}
                      className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-muted cursor-pointer"
                    >
                      <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-scene-ai/10 text-scene-ai-foreground">
                        <Radio className="w-3.5 h-3.5" />
                      </span>
                      <span className="min-w-0">
                        <span className="block text-xs font-semibold text-foreground">Taps 订阅源</span>
                        <span className="block truncate text-[11px] text-muted-foreground">接入第三方社区插件仓库</span>
                      </span>
                    </button>

                    <Link
                      href="/marketplace/import"
                      role="menuitem"
                      onClick={() => setManagerMenuOpen(false)}
                      className="flex items-start gap-2.5 rounded-lg px-2.5 py-2 transition-colors hover:bg-muted"
                    >
                      <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-muted text-foreground">
                        <Upload className="w-3.5 h-3.5" />
                      </span>
                      <span className="min-w-0">
                        <span className="block text-xs font-semibold text-foreground">导入插件文件</span>
                        <span className="block truncate text-[11px] text-muted-foreground">本地加载声明式 JSON 清单</span>
                      </span>
                    </Link>

                    <Link
                      href="/marketplace/mine"
                      role="menuitem"
                      onClick={() => setManagerMenuOpen(false)}
                      className="flex items-start gap-2.5 rounded-lg px-2.5 py-2 transition-colors hover:bg-muted"
                    >
                      <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-muted text-foreground">
                        <UserRound className="w-3.5 h-3.5" />
                      </span>
                      <span className="min-w-0">
                        <span className="block text-xs font-semibold text-foreground">作者中心</span>
                        <span className="block truncate text-[11px] text-muted-foreground">查看我发布的扩展与数据统计</span>
                      </span>
                    </Link>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 二、两层轻盈导航（第 1 层：无边框底线式垂类 Tab；第 2 层：内置标签搜索框+浮层+类型+排序） */}
      <div className="space-y-3">
        {/* 第 1 层：垂类导航 + 右侧结果统计与一键重置 */}
        <div className="flex items-center justify-between gap-4 border-b border-border/70">
          <div
            role="tablist"
            aria-label="插件垂类导航"
            className="flex items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden max-sm:[mask-image:linear-gradient(to_right,black_88%,transparent_100%)] pr-6 sm:pr-0"
          >
            {DOMAIN_TABS.map((tab) => {
              const isActive = domainTab === tab.id
              const count = domainCounts[tab.id]
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => pushDomainTab(tab.id)}
                  className={cn(
                    'relative inline-flex shrink-0 items-center gap-1.5 px-3 py-2.5 text-[13px] transition-colors cursor-pointer',
                    isActive
                      ? 'font-semibold text-foreground'
                      : 'font-medium text-muted-foreground hover:text-foreground',
                  )}
                >
                  <span>{tab.label}</span>
                  {count > 0 && (
                    <span
                      className={cn(
                        'rounded-full px-1.5 py-0.5 text-[10px] leading-none tabular-nums',
                        isActive
                          ? 'bg-foreground text-background'
                          : 'bg-muted text-muted-foreground',
                      )}
                    >
                      {count}
                    </span>
                  )}
                  {isActive && (
                    <span className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-foreground" />
                  )}
                </button>
              )
            })}
            <button
              type="button"
              onClick={() => handleTopicClick(TOPIC_COLLECTIONS[1])}
              aria-pressed={activeTopicId === 'trending' && !hasFilter}
              className="relative inline-flex shrink-0 items-center gap-1 px-2.5 py-2.5 text-[12px] font-medium text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
            >
              <Flame className="w-3.5 h-3.5 text-pinned" />
              <span>7天飙升</span>
            </button>
          </div>

          <div className="hidden shrink-0 items-center gap-3 pb-1 text-xs text-muted-foreground md:flex">
            {list.total > 0 && !loading && !list.loadFailed && (
              <span className="tabular-nums" role="status" aria-live="polite">
                共 <strong className="font-semibold text-foreground">{displayedTotal}</strong> 个插件
              </span>
            )}
            {hasFilter && (
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-primary hover:bg-primary/10 transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>重置</span>
              </button>
            )}
          </div>
        </div>

        {/* 第 2 层：整合搜索框（内置已选标签胶囊 + 点击弹出热门标签浮层）+ 类型 + 排序 + 已星标 */}
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div ref={searchBoxRef} className="relative flex-1 min-w-[220px]">
            <form
              action="/marketplace"
              method="get"
              className="contents"
              onSubmit={(e) => {
                e.preventDefault()
                urlSyncIntentRef.current = 'replace'
                setQ((searchInputRef.current?.value ?? qInput).trim())
                setTagPopoverOpen(false)
              }}
            >
              <div
                onClick={() => {
                  searchInputRef.current?.focus()
                  setTagPopoverOpen(true)
                }}
                className={cn(
                  'flex min-h-[38px] flex-wrap items-center gap-1.5 rounded-xl border bg-background px-3 py-1 transition-all',
                  tagPopoverOpen
                    ? 'border-primary ring-2 ring-primary/15'
                    : 'border-border-strong hover:border-foreground/40',
                )}
              >
                <Search className="w-3.5 h-3.5 shrink-0 text-muted-foreground" />

                {/* 已选多标签直接内嵌搜索框，避免撑出多余筛选行 */}
                {selectedTags.map((tag) => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1 rounded-md border border-primary/25 bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary"
                  >
                    <span>#{tag}</span>
                    <button
                      type="button"
                      aria-label={`移除标签 ${tag}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        toggleTag(tag)
                      }}
                      className="rounded-sm hover:bg-primary/20"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}

                <input
                  type="text"
                  name="q"
                  aria-label="搜索插件"
                  ref={searchInputRef}
                  defaultValue={initialQ}
                  onFocus={() => setTagPopoverOpen(true)}
                  onChange={(e) => setQInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      urlSyncIntentRef.current = 'replace'
                      setQ((searchInputRef.current?.value ?? qInput).trim())
                      setTagPopoverOpen(false)
                      return
                    }
                    if (e.key === 'Escape') {
                      setTagPopoverOpen(false)
                      searchInputRef.current?.blur()
                      return
                    }
                    if (e.key === 'Backspace' && qInput === '' && selectedTags.length > 0) {
                      toggleTag(selectedTags[selectedTags.length - 1])
                    }
                  }}
                  placeholder={
                    selectedTags.length > 0
                      ? '继续输入关键词或点选下方标签…'
                      : '搜索网址包、代表站点（如 Cursor、Stripe）或热门标签…'
                  }
                  enterKeyHint="search"
                  className="min-w-[140px] flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
                />

                {qInput || selectedTags.length > 0 ? (
                  <button
                    type="button"
                    aria-label="清除输入"
                    onClick={(e) => {
                      e.stopPropagation()
                      clearSearch()
                      if (selectedTags.length > 0) {
                        urlSyncIntentRef.current = 'push'
                        setSelectedTags([])
                      }
                      searchInputRef.current?.focus()
                    }}
                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                ) : (
                  <kbd className="hidden shrink-0 items-center rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground sm:inline-flex">
                    /
                  </kbd>
                )}
              </div>

              {kind ? <input type="hidden" name="kind" value={kind} readOnly aria-hidden="true" /> : null}
              {sort !== DEFAULT_MARKETPLACE_SORT ? (
                <input type="hidden" name="sort" value={sort} readOnly aria-hidden="true" />
              ) : null}
              {starredOnly ? <input type="hidden" name="starred" value="1" readOnly aria-hidden="true" /> : null}
            </form>

            {/* 热门标签联想浮层（点击搜索框或按 "/" 呼出） */}
            {tagPopoverOpen && (
              <div
                role="listbox"
                aria-label="热门标签筛选"
                data-testid="marketplace-hot-tags-popover"
                className="absolute left-0 right-0 z-30 mt-2 rounded-2xl border border-border bg-popover p-4 shadow-xl"
              >
                <div className="mb-2.5 flex items-center justify-between">
                  <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
                    <Flame className="w-3.5 h-3.5 text-pinned" />
                    <span>
                      {qInput.trim() ? `与“${qInput.trim()}”相关的标签` : '热门标签（支持多选组合）'}
                    </span>
                  </div>
                  {selectedTags.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        urlSyncIntentRef.current = 'push'
                        setSelectedTags([])
                      }}
                      className="text-[11px] font-medium text-muted-foreground hover:text-foreground"
                    >
                      清空已选 ({selectedTags.length})
                    </button>
                  )}
                </div>

                {suggestedTags.length === 0 ? (
                  <p className="py-2 text-center text-xs text-muted-foreground">
                    暂无匹配标签，回车即可直接按关键词检索插件名称与站点
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {suggestedTags.map(({ tag, count }) => {
                      const isPicked = selectedTags.includes(tag)
                      return (
                        <button
                          key={tag}
                          type="button"
                          role="option"
                          aria-selected={isPicked}
                          onClick={() => toggleTag(tag)}
                          className={cn(
                            'inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium transition-all cursor-pointer',
                            isPicked
                              ? 'bg-primary text-primary-foreground shadow-2xs'
                              : 'bg-muted/80 text-muted-foreground hover:bg-muted hover:text-foreground',
                          )}
                        >
                          {isPicked ? <Check className="w-3 h-3 stroke-[2.5]" /> : <Hash className="w-3 h-3 opacity-60" />}
                          <span>{tag}</span>
                          {count > 0 && (
                            <span className="ml-0.5 text-[10px] opacity-75 tabular-nums">{count}</span>
                          )}
                        </button>
                      )
                    })}
                  </div>
                )}

                <div className="mt-3 flex items-center justify-between border-t border-border/60 pt-2.5 text-[11px] text-muted-foreground">
                  <span>点击标签即时筛选 · Backspace 删标签</span>
                  <button
                    type="button"
                    onClick={() => setTagPopoverOpen(false)}
                    className="font-medium text-foreground hover:underline"
                  >
                    完成 (Esc)
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* 右侧：类型下拉（全局统一「网址包」+ 选中高亮）+ 排序 + 已星标 */}
          <div className="flex flex-wrap sm:flex-nowrap shrink-0 items-center gap-2">
            <select
              aria-label="按类型筛选"
              className={cn(
                'h-9.5 py-1.5 leading-normal rounded-xl border bg-background px-3 text-xs font-medium transition-colors',
                kind
                  ? 'border-primary bg-primary/5 text-primary'
                  : 'border-border-strong text-foreground hover:border-foreground/40',
              )}
              value={kind}
              onChange={(e) => pushKind(e.target.value)}
            >
              <option value="">全部类型</option>
              {Object.entries(KIND_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>

            <select
              aria-label="排序方式"
              className={cn(
                'h-9.5 py-1.5 leading-normal rounded-xl border bg-background px-3 text-xs font-medium transition-colors',
                sort !== DEFAULT_MARKETPLACE_SORT
                  ? 'border-primary bg-primary/5 text-primary'
                  : 'border-border-strong text-foreground hover:border-foreground/40',
              )}
              value={sort}
              onChange={(e) => pushSort(e.target.value as MarketplaceSort)}
            >
              <option value="trending">🔥 7天飙升榜</option>
              <option value="new">最新发布</option>
              <option value="popular">安装最多</option>
              <option value="stars">星标最多</option>
              <option value="rating">评分最高</option>
              <option value="updated">最近更新</option>
            </select>

            <button
              type="button"
              aria-pressed={starredOnly}
              aria-label="只看已星标插件"
              title="只看已星标插件"
              onClick={toggleStarredOnly}
              className={cn(
                'inline-flex h-9.5 shrink-0 items-center gap-1 rounded-xl border px-3 text-xs font-medium transition-all cursor-pointer',
                starredOnly
                  ? 'border-pinned/50 bg-pinned/15 text-pinned-foreground'
                  : 'border-border-strong bg-background text-muted-foreground hover:text-foreground',
              )}
            >
              <Star className={cn('w-3.5 h-3.5', starredOnly && 'fill-current')} />
              <span>已星标</span>
            </button>

            {hasFilter && (
              <button
                type="button"
                onClick={resetFilters}
                aria-label="重置全部筛选"
                className="inline-flex h-9.5 w-9.5 shrink-0 items-center justify-center rounded-xl border border-primary/30 bg-primary/10 text-primary md:hidden"
              >
                <RotateCcw className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 排序退化注明：只在当前列表计数全 0 时诚实注明 */}
      {!loading && !list.loadFailed && sortDegenerateKind && (
        <p
          className="rounded-xl border border-pinned/40 bg-pinned/10 px-3 py-2 text-xs font-medium text-pinned-foreground"
          data-testid="sort-degenerate-note"
          role="status"
        >
          {SORT_DEGENERATE_NOTE[sortDegenerateKind]}
        </p>
      )}

      {notice && !list.loadFailed && <HubDegradedNotice notice={notice} onRetry={reload} subject="插件市场" />}

      {/* 本地 DIY 布局包 */}
      {!hasFilter && <MarketplaceLocalPacksSection />}

      {/* 精选推荐区（收敛为 1 排 3 张旗舰精选，避免把主网格推离首屏） */}
      {!hasFilter && featured.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold flex items-center gap-1.5 text-foreground">
              <Crown className="w-4 h-4 text-pinned" />
              <span>编辑精选</span>
            </h2>
            <span className="text-[11px] text-muted-foreground">人工挑选的社区代表作</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {featured.slice(0, 3).map((p) => (
              <PluginCard
                key={`featured-${p.id}`}
                plugin={p}
                identity={identity}
                onStatusChange={patchItem}
                onOpenInstallModal={handleOpenInstallModal}
                onQuickPreview={handleOpenQuickPreview}
              />
            ))}
          </div>
        </section>
      )}

      {/* 三榜速览（无筛选时展示） */}
      {!hasFilter && (rankings.popular.length > 0 || rankings.rating.length > 0 || rankings.fresh.length > 0) && (
        <section className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {rankingGroups.map((group) => {
            const rows = rankings[group.key]
            const Icon = group.icon
            return (
              <div
                key={group.key}
                className="min-w-0 rounded-2xl border border-border/70 bg-card/70 p-4 space-y-2.5 transition-colors hover:border-border hover:bg-card"
              >
                <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <Icon className="w-3.5 h-3.5 text-primary" />
                  {group.title}
                </div>
                {rows.length === 0 ? (
                  <p className="text-[11px] text-muted-foreground py-2">暂无数据</p>
                ) : (
                  <ol className="space-y-1.5">
                    {rows.map((p, index) => (
                      <li key={`${group.key}-${p.id}`} className="min-w-0">
                        <Link
                          href={`/marketplace/${encodeURIComponent(p.slug)}`}
                          title={p.name}
                          className="flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 -mx-1.5 hover:bg-muted/60 transition-colors"
                        >
                          <span
                            className={cn(
                              'w-4 shrink-0 text-[11px] tabular-nums font-bold',
                              index === 0
                                ? 'text-pinned'
                                : index === 1
                                  ? 'text-slate-400'
                                  : index === 2
                                    ? 'text-pinned-foreground'
                                    : 'text-muted-foreground',
                            )}
                          >
                            {index + 1}
                          </span>
                          <span className="min-w-0 text-xs font-medium truncate flex-1">{cleanLeaderboardTitle(p.name)}</span>
                          <span className="text-[10px] text-muted-foreground shrink-0 tabular-nums">{group.metric(p)}</span>
                        </Link>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            )
          })}
        </section>
      )}

      {/* 主列表区 */}
      {loading ? (
        <div
          aria-live="polite"
          aria-label="正在加载插件市场"
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 min-[1536px]:grid-cols-4! gap-4"
        >
          {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
            <div key={i} className="rounded-2xl border border-border/70 bg-card/50 p-5 animate-pulse space-y-3">
              <div className="flex items-center gap-2">
                <div className="h-9 w-9 rounded-xl bg-muted" />
                <div className="h-3.5 w-16 rounded bg-muted" />
                <div className="h-3.5 w-10 rounded bg-muted" />
              </div>
              <div className="h-4 w-2/3 rounded bg-muted" />
              <div className="space-y-1.5">
                <div className="h-3 w-full rounded bg-muted" />
                <div className="h-3 w-4/5 rounded bg-muted" />
              </div>
              <div className="h-9 w-full rounded-xl bg-muted/70" />
              <div className="flex items-center justify-between pt-3 border-t border-border/50">
                <div className="h-6 w-14 rounded bg-muted" />
                <div className="h-6 w-20 rounded bg-muted" />
              </div>
            </div>
          ))}
        </div>
      ) : list.loadFailed ? (
        <MarketplaceLoadError title="插件市场加载失败" notice={notice} onRetry={reload} />
      ) : visibleItems.length === 0 || list.items.length === 0 ? (
        <>
          <div className="px-6 py-14 text-center border border-dashed border-border/70 rounded-2xl space-y-3">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl border border-border/60 bg-muted/50 shadow-xs">
              <Store className="w-7 h-7 text-muted-foreground" />
            </div>
            <p className="text-sm text-muted-foreground">
              {starredOnly
                ? '你还没有星标任何插件'
                : hasFilter
                  ? '没有匹配的插件，换个筛选条件试试'
                  : '市场还空着——发布第一个插件，分享你的网址收藏或工作台布局'}
            </p>
            {hasFilter && !starredOnly && (
              <>
                <p className="text-xs text-muted-foreground">
                  搜索范围：插件名称、描述、包内站点与引擎名、标签（#开头）。
                </p>
                <div className="flex flex-wrap items-center justify-center gap-1.5 text-xs">
                  <span className="text-[11px] text-muted-foreground">换个词试试：</span>
                  {HOT_TAGS.slice(0, 7).map((tag) => {
                    const isSelected = selectedTags.includes(tag)
                    return (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => toggleTag(tag)}
                        className={cn(
                          'min-h-6 px-2.5 py-1 rounded-md text-[11px] transition-all cursor-pointer',
                          isSelected
                            ? 'bg-primary/20 text-primary font-semibold border border-primary/40'
                            : 'bg-muted/50 hover:bg-muted text-muted-foreground hover:text-foreground border border-border/40',
                        )}
                      >
                        #{tag}
                      </button>
                    )
                  })}
                </div>
              </>
            )}
            <div className="flex items-center justify-center gap-2">
              {hasFilter && !starredOnly && (
                <Button
                  size="sm"
                  variant="outline"
                  className="gap-1.5"
                  onClick={resetFilters}
                  data-testid="empty-clear-filters"
                >
                  清除搜索与筛选
                </Button>
              )}
              <Button asChild size="sm" variant="outline" className="gap-1.5">
                <Link href="/marketplace/import">
                  <Upload className="w-3.5 h-3.5" />
                  导入文件
                </Link>
              </Button>
              <Button asChild size="sm" className="gap-1.5">
                <Link href="/marketplace/publish">发布插件</Link>
              </Button>
            </div>
          </div>
          {related.length > 0 && (
            <section className="space-y-3" data-testid="empty-related">
              <h2 className="text-sm font-semibold">相关插件</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {related.map((p) => (
                  <PluginCard
                    key={`related-${p.id}`}
                    plugin={p}
                    identity={identity}
                    onStatusChange={patchItem}
                    onOpenInstallModal={handleOpenInstallModal}
                    onQuickPreview={handleOpenQuickPreview}
                  />
                ))}
              </div>
            </section>
          )}
        </>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 min-[1536px]:grid-cols-4! gap-4">
          {(() => {
            const featuredIds =
              !hasFilter && featured.length > 0
                ? new Set(featured.slice(0, 3).map((f) => f.id))
                : null
            const gridItems = featuredIds
              ? visibleItems.filter((p) => !featuredIds.has(p.id))
              : visibleItems
            return (gridItems.length > 0 ? gridItems : visibleItems).map((p) => (
              <PluginCard
                key={p.id}
                plugin={p}
                identity={identity}
                onStatusChange={patchItem}
                onOpenInstallModal={handleOpenInstallModal}
                onQuickPreview={handleOpenQuickPreview}
              />
            ))
          })()}
        </div>
      )}

        {/* 重取中（搜索/排序）隐藏加载更多：旧列表半透明保留时点它会与重取
            竞态，展开被重取重置吞掉；按钮可见即列表已落定。 */}
        {!loading && !list.loadFailed && (visibleCount < list.items.length || list.items.length < list.total) && (
          <div className="text-center">
            <Button
              variant="outline"
              disabled={loadingMore}
              onClick={() => {
                // 先展开本地已加载的，本地耗尽再走服务端追加取数
                if (visibleCount < list.items.length) setVisibleCount((v) => v + 24)
                else { setVisibleCount((v) => v + 24); void load(list.items.length, true) }
              }}
              className="gap-1.5"
            >
              {loadingMore && <Loader2 className="w-4 h-4 animate-spin" />}
              加载更多（{Math.min(visibleCount, list.items.length)}/{list.total}）
            </Button>
          </div>
        )}

      {/* 右侧滑出速览与按需勾选安装抽屉 */}
      {activePreviewPlugin && (
        <PluginQuickViewDrawer
          plugin={activePreviewPlugin}
          manifest={previewManifest}
          loading={previewLoading}
          error={previewError}
          onRetry={retryPreviewManifest}
          installing={drawerInstallingId === activePreviewPlugin.id}
          onClose={() => setPreviewPluginId(null)}
          onInstall={handleDrawerInstall}
        />
      )}

      {/* 安装确认弹窗：完整卸载/升级/冲突处理与工作台预设确认 */}
      <PluginInstallModal
        plugin={installTarget}
        mode={installMode}
        identity={identity}
        open={Boolean(installTarget)}
        onOpenChange={(next) => {
          if (!next) {
            setInstallTarget(null)
            setInstallMode('install')
          }
        }}
        onSuccess={reload}
        onApplyPreset={(preset, mode) => {
          if (installTarget) {
            stageWorkspacePreset(installTarget.slug, installTarget.name, preset, mode)
          }
        }}
      />

      {/* 远程插件市场 Taps 订阅中心 */}
      <PluginTapsModal
        open={tapsModalOpen}
        onOpenChange={setTapsModalOpen}
        onSynced={reload}
      />

      {/* AI 智能插件工坊 */}
      <AiPluginStudioModal
        open={studioOpen}
        onOpenChange={setStudioOpen}
        onPublished={reload}
      />
    </>
  )
}
