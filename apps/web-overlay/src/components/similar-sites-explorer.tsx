'use client'

/**
 * SimilarSites 级多信号相似站点发现与竞品洞察交互组件（旗舰增强版）。
 *
 * 复用场景：
 *   1. `mode="embedded"`：挂载于 `/site/[id]` 站点详情页，自动拉取当前站点的 5 维相似度报告；
 *   2. `mode="hub"`：挂载于 `/similar` 独立发现工作台，展示任意输入网址/域名/关键词的完整洞察结果。
 *
 * 核心能力（对标并超越 SimilarSites.com + AlternativeTo）：
 *   - 环形相似度百分比仪表 + 可展开 5 维信号拆解 + 差异特色标签（uniqueTags）
 *   - 真实站内全库排名 (#Global) + 细分领域排名 (#Category) + 实时健康延迟（零虚构流量）
 *   - 交互式「相似生态领域分布条」（点击任意色段即刻筛选对应分类）
 *   - 多维筛选（同细分领域 / 跨类目 / 排除同品牌子站 / 开源免费 / 健康直连 / 按分类 / 按共同标签 / 结果内关键词秒搜）
 *   - 零门槛「即时横评对比表」（任意 2–4 个站免登录直接并排对比 5 维得分、排名、延迟、共性与差异标签，支持导出 Markdown 对比表）
 *   - 一键复制分析链接 & 导出 Markdown 竞品榜单 + 无限链式探索（找它的相似站）
 */
import { useEffect, useMemo, useState } from 'react'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import {
  Activity,
  ArrowRight,
  Building2,
  Check,
  ChevronDown,
  ChevronUp,
  Compass,
  Download,
  ExternalLink,
  Filter,
  Flame,
  GitFork,
  Globe,
  LayoutGrid,
  List,
  Network,
  Pin,
  PlusCircle,
  Radar,
  RotateCcw,
  Scale,
  Search,
  Share2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Tag,
  ThumbsDown,
  ThumbsUp,
  Trophy,
  X,
  Zap,
} from 'lucide-react'
import { fetchSiteSimilarInsights, type HubSimilarScopeFilter, type HubSimilarSiteMatch, type HubSimilarSitesReport, type HubSimilarSortBy } from '@/lib/navhub-api/similar'
import { computeCategoryDistribution } from '@/lib/similar-distribution'
import { SiteFavicon } from '@/components/site-favicon'
import { FavoriteButton } from '@/components/favorite-button'
import { Button } from '@/components/ui/button'
import { copyText } from '@/lib/clipboard'
import { useToast } from '@/components/ui/use-toast'
import { safeHref } from '@/lib/safe-url'
import { SiteOutboundLink } from '@/components/site-outbound-link'
import { tagSlug } from '@/lib/seo/tag-slug'
import { cn } from '@/lib/utils'
import { useSiteViewModel } from '@/components/site-view-context'
import { externalLinkRelAttr } from '@/lib/site-settings'
import {
  deriveClientDecisionFallback as deriveDecisionAttributes,
  formatDisplayTarget,
  pricingTierLabel,
  recomputeWeightedSimilarity,
  SIMILAR_WEIGHT_PRESETS,
  similarityTierLabel,
  type SimilarWeightVector,
} from '@/lib/similar-helpers'
import { readRaw, writeRaw, writeRawOrThrow } from '@/lib/browser-storage'


const SimilarCompareDialog = dynamic(
  () => import('@/components/similar-compare-dialog').then((m) => m.SimilarCompareDialog),
  { ssr: false },
)

const FEEDBACK_STORAGE_KEY = 'navhub.similar.feedback.v1'
const CUSTOM_QUICKPINS_KEY = 'navhub.custom.quickpins.v1'

// 读相似结果反馈（顶 / 踩）：解析失败或服务端渲染返回空对象

/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

function readFeedbackMap(): Record<string, 'up' | 'down'> {
  if (typeof window === 'undefined') return {}
  try {
    const raw = readRaw(FEEDBACK_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, 'up' | 'down'>) : {}
  } catch {
    return {}
  }
}

// 写相似结果反馈：隐私模式静默忽略
function writeFeedbackMap(map: Record<string, 'up' | 'down'>) {
  if (typeof window === 'undefined') return
  try {
    writeRaw(FEEDBACK_STORAGE_KEY, JSON.stringify(map))
  } catch {
    // 隐私模式静默忽略
  }
}

// 读自定义置顶映射：解析失败或非数组返回空对象
function readPinnedMap(): Record<string, boolean> {
  if (typeof window === 'undefined') return {}
  try {
    const raw = readRaw(CUSTOM_QUICKPINS_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return {}
    const out: Record<string, boolean> = {}
    for (const item of parsed) {
      if (item && typeof item.id === 'string') setOwnRecordValue(out, item.id, true)
    }
    return out
  } catch {
    return {}
  }
}

// 切换自定义置顶：已置顶则移除，未置顶则追加并记置顶时间
function toggleCustomQuickPin(site: { id: string; title: string; url: string; iconKey?: string | null }): boolean {
  if (typeof window === 'undefined') return false
  try {
    const raw = readRaw(CUSTOM_QUICKPINS_KEY)
    const list: Array<{ id: string; title: string; url: string; iconKey?: string | null; pinnedAt: number }> = raw
      ? JSON.parse(raw)
      : []
    const exists = list.some((x) => x.id === site.id)
    const next = exists
      ? list.filter((x) => x.id !== site.id)
      : [{ id: site.id, title: site.title, url: site.url, iconKey: site.iconKey ?? null, pinnedAt: Date.now() }, ...list].slice(0, 30)
    writeRawOrThrow(CUSTOM_QUICKPINS_KEY, JSON.stringify(next))
    return !exists
  } catch {
    return false
  }
}


function similarityTone(percent: number): {
  badge: string
  bar: string
  stroke: string
  label: string
} {
  if (percent >= 80) {
    return {
      badge: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
      bar: 'bg-emerald-500',
      stroke: 'stroke-emerald-500',
      label: '极高相似',
    }
  }
  if (percent >= 60) {
    return {
      badge: 'border-primary/35 bg-primary/10 text-primary',
      bar: 'bg-primary',
      stroke: 'stroke-primary',
      label: '高度相关',
    }
  }
  if (percent >= 40) {
    return {
      badge: 'border-sky-500/35 bg-sky-500/10 text-sky-700 dark:text-sky-300',
      bar: 'bg-sky-500',
      stroke: 'stroke-sky-500',
      label: '相关延伸',
    }
  }
  return {
    badge: 'border-border bg-muted text-muted-foreground',
    bar: 'bg-muted-foreground',
    stroke: 'stroke-muted-foreground',
    label: '参考拓展',
  }
}

const SORT_OPTIONS: Array<{ id: HubSimilarSortBy; label: string }> = [
  { id: 'similarity', label: '综合相似度' },
  { id: 'popularity', label: '站内热度' },
  { id: 'tags', label: '重合标签最多' },
  { id: 'latency', label: '响应最快' },
]

const BREAKDOWN_DIMS: Array<{
  key: keyof HubSimilarSiteMatch['breakdown']
  label: string
  color: string
}> = [
  { key: 'tags', label: '标签重合', color: 'bg-primary' },
  { key: 'semantic', label: '内容语义', color: 'bg-sky-500' },
  { key: 'category', label: '分类亲缘', color: 'bg-violet-500' },
  { key: 'facets', label: '属性定位', color: 'bg-amber-500' },
  { key: 'graph', label: '图谱/受众', color: 'bg-emerald-500' },
]

const DIST_COLORS = [
  'bg-primary',
  'bg-sky-500',
  'bg-emerald-500',
  'bg-violet-500',
  'bg-amber-500',
  'bg-rose-500',
]

export interface SimilarInitialFilters {
  cnDirectOnly?: boolean
  openSourceOnly?: boolean
  freeOnly?: boolean
  noLoginOnly?: boolean
  zhNativeOnly?: boolean
}

interface SimilarSitesExplorerProps {
  mode: 'embedded' | 'hub'
  /** `embedded` 模式下必传，用于自动请求 `/api/similar?mode=insights` */
  siteId?: string
  siteTitle?: string
  siteUrl?: string
  /** `hub` 模式下由父组件传入实时查询报告 */
  report?: HubSimilarSitesReport | null
  loading?: boolean
  /** 从 Hero 搜索栏预勾选的筛选偏好 */
  initialFilters?: SimilarInitialFilters
  /** 从分享链接 `?vs=` 恢复的横评站点 ID 列表 */
  initialVsIds?: string[]
  /** `hub` 模式下点击「找它的相似站」时原地切换目标 */
  onExploreSite?: (query: string) => void
  className?: string
}

/**
 * 相似站点探索器：相似报告展示、筛选、权重调节、反馈、置顶与分享导出。
 * @param mode 展示模式
 * @param siteId 目标站点 id
 * @param siteTitle 目标站点标题
 * @param siteUrl 目标站点地址
 * @param report 外部传入的相似报告
 * @param loading 外部加载态
 * @param initialFilters 初始筛选
 * @param initialVsIds 初始对比 id
 * @returns 相似站点探索器
 */
export function SimilarSitesExplorer({
  mode,
  siteId,
  siteTitle,
  siteUrl,
  report: externalReport,
  loading: externalLoading = false,
  initialFilters,
  initialVsIds,
  onExploreSite,
  className,
}: SimilarSitesExplorerProps) {
  const externalRel = externalLinkRelAttr(useSiteViewModel()?.externalLinkRel)
  const { toast } = useToast()

  const [fetchedReport, setFetchedReport] = useState<HubSimilarSitesReport | null>(null)
  const [internalLoading, setInternalLoading] = useState(mode === 'embedded')

  // 双栏视图：同质平替 vs 上下游生态搭配
  const [resultTab, setResultTab] = useState<'alternatives' | 'ecosystem'>('alternatives')

  const [scope, setScope] = useState<HubSimilarScopeFilter>('all')
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('')
  const [selectedTag, setSelectedTag] = useState<string>('')
  const [openSourceOnly, setOpenSourceOnly] = useState(Boolean(initialFilters?.openSourceOnly))
  const [healthyOnly, setHealthyOnly] = useState(false)
  const [excludeSameBrand, setExcludeSameBrand] = useState(false)
  const [cnDirectOnly, setCnDirectOnly] = useState(Boolean(initialFilters?.cnDirectOnly))
  const [pricingFilter, setPricingFilter] = useState<'all' | 'free' | 'freemium' | 'paid'>(
    initialFilters?.freeOnly ? 'free' : 'all',
  )
  const [noLoginOnly, setNoLoginOnly] = useState(Boolean(initialFilters?.noLoginOnly))
  const [zhNativeOnly, setZhNativeOnly] = useState(Boolean(initialFilters?.zhNativeOnly))
  const [keywordFilter, setKeywordFilter] = useState('')
  const [sortBy, setSortBy] = useState<HubSimilarSortBy>('similarity')
  const [layout, setLayout] = useState<'ranked' | 'grid'>('ranked')
  const [visibleCount, setVisibleCount] = useState(mode === 'embedded' ? 6 : 16)
  const [expandedBreakdownIds, setExpandedBreakdownIds] = useState<Record<string, boolean>>({})
  // 详情页嵌入模式默认收起后台调参面板（生态占比条 / 算法视角 / 5 维权重滑块 / 多排范围与标签筛），
  // 只露出「2 视角 Tab + 3 个决策高频筛 + 算法实验室开关」，避免 35+ 按钮给普通用户带来压迫感。
  const [algoLabOpen, setAlgoLabOpen] = useState(mode !== 'embedded')

  // 5 维算法权重预设与实时微调器（独家白盒差异化）
  const [weightPreset, setWeightPreset] = useState<'balanced' | 'exact-alt' | 'inspire' | 'custom'>('balanced')
  const [weights, setWeights] = useState<SimilarWeightVector>(SIMILAR_WEIGHT_PRESETS[0]!.weights)
  const [tunerOpen, setTunerOpen] = useState(false)

  // 微反馈（👍 很像 / 👎 不相关）+ 固定到工作台本地状态
  const [feedbackMap, setFeedbackMap] = useState<Record<string, 'up' | 'down'>>({})
  const [pinnedMap, setPinnedMap] = useState<Record<string, boolean>>({})

  // 即时横评对比（免登录、免收藏，最多勾选 3 个候选站与目标站组成 4 列对比）
  const [vsIds, setVsIds] = useState<string[]>(initialVsIds ?? [])
  const [vsOpen, setVsOpen] = useState(false)
  const [copiedAction, setCopiedAction] = useState<'link' | 'markdown' | 'vs' | 'vs-link' | null>(null)

  useEffect(() => {
    setFeedbackMap(readFeedbackMap())
    setPinnedMap(readPinnedMap())
  }, [])

  // 同步 Hero 预选过滤胶囊
  useEffect(() => {
    if (!initialFilters) return
    setCnDirectOnly(Boolean(initialFilters.cnDirectOnly))
    setOpenSourceOnly(Boolean(initialFilters.openSourceOnly))
    setPricingFilter(initialFilters.freeOnly ? 'free' : 'all')
    setNoLoginOnly(Boolean(initialFilters.noLoginOnly))
    setZhNativeOnly(Boolean(initialFilters.zhNativeOnly))
  }, [
    initialFilters?.cnDirectOnly,
    initialFilters?.openSourceOnly,
    initialFilters?.freeOnly,
    initialFilters?.noLoginOnly,
    initialFilters?.zhNativeOnly,
  ])

  useEffect(() => {
    if (mode !== 'embedded' || !siteId) return
    const ctrl = new AbortController()
    setInternalLoading(true)
    setResultTab('alternatives')
    setScope('all')
    setSelectedCategoryId('')
    setSelectedTag('')
    setOpenSourceOnly(false)
    setHealthyOnly(false)
    setExcludeSameBrand(false)
    setCnDirectOnly(false)
    setPricingFilter('all')
    setNoLoginOnly(false)
    setZhNativeOnly(false)
    setKeywordFilter('')
    setSortBy('similarity')
    setWeightPreset('balanced')
    setWeights(SIMILAR_WEIGHT_PRESETS[0]!.weights)
    setVisibleCount(6)
    setAlgoLabOpen(false)
    setExpandedBreakdownIds({})
    setVsIds([])
    setVsOpen(false)

    void fetchSiteSimilarInsights(siteId, { limit: 48 }, undefined, ctrl.signal).then((data) => {
      if (ctrl.signal.aborted) return
      setFetchedReport(data)
      setInternalLoading(false)
    })

    return () => {
      ctrl.abort()
    }
  }, [mode, siteId])

  useEffect(() => {
    if (mode !== 'hub') return
    const nl = externalReport?.appliedConstraints
    setResultTab('alternatives')
    setScope('all')
    setSelectedCategoryId('')
    setSelectedTag('')
    setOpenSourceOnly(Boolean(nl?.openSourceOnly || initialFilters?.openSourceOnly))
    setHealthyOnly(false)
    setExcludeSameBrand(false)
    setCnDirectOnly(Boolean(nl?.cnDirectOnly || initialFilters?.cnDirectOnly))
    setPricingFilter(nl?.freeOnly || initialFilters?.freeOnly ? 'free' : 'all')
    setNoLoginOnly(Boolean(nl?.noLoginOnly || initialFilters?.noLoginOnly))
    setZhNativeOnly(Boolean(nl?.zhNativeOnly || initialFilters?.zhNativeOnly))
    setKeywordFilter('')
    setSortBy('similarity')
    setWeightPreset('balanced')
    setWeights(SIMILAR_WEIGHT_PRESETS[0]!.weights)
    setVisibleCount(16)
    setExpandedBreakdownIds({})
    if (initialVsIds && initialVsIds.length > 0 && externalReport) {
      const validIds = initialVsIds.filter((id) => externalReport.items.some((i) => i.site.id === id))
      setVsIds(validIds)
      if (validIds.length > 0) setVsOpen(true)
    } else {
      setVsIds([])
      setVsOpen(false)
    }
  }, [mode, externalReport?.query, externalReport?.target?.site.id])

  const report = mode === 'hub' ? externalReport ?? null : fetchedReport
  const isLoading = mode === 'hub' ? externalLoading : internalLoading

  const ecosystemItems = useMemo(() => {
    if (!report) return []
    return report.ecosystemItems ?? []
  }, [report])

  const filteredItems = useMemo(() => {
    if (!report) return []
    const baseSource = resultTab === 'ecosystem' ? ecosystemItems : report.items
    const tagLower = selectedTag.toLowerCase()
    const kwLower = keywordFilter.trim().toLowerCase()
    const targetKey = report.target?.site.id ?? report.query

    // 实时按用户权重预设/滑块重算相似度 + 微反馈轻度调权
    const rescored = baseSource.map((item) => {
      const decision = item.decision ?? deriveDecisionAttributes(item.site, item.isOpenSource)
      let score =
        weightPreset === 'balanced'
          ? item.similarityPercent
          : recomputeWeightedSimilarity(item.breakdown, weights, item.isSameBrand)
      const fb = feedbackMap[`${targetKey}:${item.site.id}`]
      if (fb === 'up') score = Math.min(99, score + 3)
      else if (fb === 'down') score = Math.max(15, score - 8)
      return {
        ...item,
        decision,
        displayTarget: item.displayTarget || formatDisplayTarget(item.site.url),
        similarityPercent: score,
      }
    })

    const list = rescored.filter((item) => {
      if (resultTab === 'alternatives') {
        if (scope === 'same-category' && !item.sameCategory) return false
        if (scope === 'cross-category' && item.sameCategory) return false
      }
      if (selectedCategoryId && item.site.categoryId !== selectedCategoryId) return false
      if (openSourceOnly && !item.isOpenSource) return false
      if (healthyOnly && !item.isHealthy) return false
      if (excludeSameBrand && item.isSameBrand) return false
      if (cnDirectOnly && !item.decision.cnDirect) return false
      if (pricingFilter === 'free' && item.decision.pricing !== 'free' && item.decision.pricing !== 'open-source') {
        return false
      }
      if (pricingFilter === 'freemium' && item.decision.pricing !== 'freemium') return false
      if (pricingFilter === 'paid' && item.decision.pricing !== 'paid') return false
      if (noLoginOnly && !item.decision.noLogin) return false
      if (zhNativeOnly && !item.decision.zhNative) return false
      if (tagLower && !(item.sharedTags ?? []).some((t) => typeof t === 'string' && t.toLowerCase() === tagLower)) return false
      if (kwLower) {
        const hay = [
          item.site.title,
          item.site.titleEn ?? '',
          item.site.url,
          item.site.description ?? '',
          item.categoryName ?? '',
          ...(item.site.tags ?? []),
        ]
          .join(' ')
          .toLowerCase()
        if (!hay.includes(kwLower)) return false
      }
      return true
    })
    return [...list].sort((a, b) => {
      switch (sortBy) {
        case 'popularity':
          return a.siteRank - b.siteRank || b.similarityPercent - a.similarityPercent
        case 'tags':
          return (b.sharedTags ?? []).length - (a.sharedTags ?? []).length || b.similarityPercent - a.similarityPercent
        case 'latency': {
          const la = a.site.health?.ok && typeof a.site.health.latencyMs === 'number' ? a.site.health.latencyMs : 999_999
          const lb = b.site.health?.ok && typeof b.site.health.latencyMs === 'number' ? b.site.health.latencyMs : 999_999
          return la - lb || b.similarityPercent - a.similarityPercent
        }
        case 'similarity':
        default:
          return b.similarityPercent - a.similarityPercent || a.siteRank - b.siteRank
      }
    })
  }, [
    report,
    resultTab,
    ecosystemItems,
    scope,
    selectedCategoryId,
    selectedTag,
    openSourceOnly,
    healthyOnly,
    excludeSameBrand,
    cnDirectOnly,
    pricingFilter,
    noLoginOnly,
    zhNativeOnly,
    keywordFilter,
    sortBy,
    weightPreset,
    weights,
    feedbackMap,
  ])

  const vsItems = useMemo(() => {
    if (!report || vsIds.length === 0) return []
    const byId = new Map([...report.items, ...ecosystemItems].map((i) => [i.site.id, i]))
    return vsIds.map((id) => byId.get(id)).filter((x): x is HubSimilarSiteMatch => Boolean(x))
  }, [report, ecosystemItems, vsIds])

  // 生态分类分布分段（Top 5 分类 + 其余汇总，占比归一见 lib/similar-distribution）
  const categoryDistribution = useMemo(
    () =>
      report
        ? computeCategoryDistribution(report.summary.categories, report.summary.totalFound, DIST_COLORS)
        : [],
    [report],
  )

  const visibleItems = filteredItems.slice(0, visibleCount)
  const hasActiveFilters =
    scope !== 'all' ||
    Boolean(selectedCategoryId) ||
    Boolean(selectedTag) ||
    openSourceOnly ||
    healthyOnly ||
    excludeSameBrand ||
    cnDirectOnly ||
    pricingFilter !== 'all' ||
    noLoginOnly ||
    zhNativeOnly ||
    Boolean(keywordFilter.trim())

  // 重置全部筛选到默认态
  const resetFilters = () => {
    setScope('all')
    setSelectedCategoryId('')
    setSelectedTag('')
    setOpenSourceOnly(false)
    setHealthyOnly(false)
    setExcludeSameBrand(false)
    setCnDirectOnly(false)
    setPricingFilter('all')
    setNoLoginOnly(false)
    setZhNativeOnly(false)
    setKeywordFilter('')
    setSortBy('similarity')
  }

  // 应用相似度权重预设：找不到预设直接返回
  const applyWeightPreset = (presetId: 'balanced' | 'exact-alt' | 'inspire') => {
    const found = SIMILAR_WEIGHT_PRESETS.find((p) => p.id === presetId)
    if (!found) return
    setWeightPreset(presetId)
    setWeights({ ...found.weights })
  }

  // 改单个相似度权重：改后权重预设变为自定义
  const updateSingleWeight = (key: keyof SimilarWeightVector, val: number) => {
    setWeightPreset('custom')
    setWeights((prev) => ({ ...prev, [key]: val }))
  }

  // 给相似候选投票：同一票再点一次即取消
  const handleFeedback = (candId: string, vote: 'up' | 'down', title: string) => {
    const targetKey = report?.target?.site.id ?? report?.query ?? 'global'
    const fbKey = `${targetKey}:${candId}`
    setFeedbackMap((prev) => {
      const next = { ...prev }
      if (next[fbKey] === vote) {
        delete next[fbKey]
      } else {
        next[fbKey] = vote
      }
      writeFeedbackMap(next)
      return next
    })
    toast({
      title: vote === 'up' ? `已标记「${title}」很像` : `已记录「${title}」相关度偏低`,
      description: '已即时微调本页排序，帮助你的相似发现越用越准。',
    })
  }

  // 置顶 / 取消置顶到工作台收藏池，并提示结果
  const handlePinToCustom = (site: { id: string; title: string; url: string; iconKey?: string | null }) => {
    const pinnedNow = toggleCustomQuickPin(site)
    setPinnedMap((prev) => ({ ...prev, [site.id]: pinnedNow }))
    toast({
      title: pinnedNow ? `已固定「${site.title}」到工作台收藏池` : `已从工作台移除「${site.title}」`,
      description: pinnedNow ? '可前往 /custom 模块化工作台随时调取排布。' : undefined,
    })
  }

  // 展开 / 收起某候选的相似度分解
  const toggleBreakdown = (id: string) => {
    setExpandedBreakdownIds((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  // 勾选 / 取消对比候选：上限 4 个，超了提示先取消一个
  const toggleVsPick = (candId: string) => {
    setVsIds((prev) => {
      if (prev.includes(candId)) return prev.filter((x) => x !== candId)
      const maxPicks = report?.target ? 3 : 4
      if (prev.length >= maxPicks) {
        toast({
          title: '最多同时横评 4 个站点',
          description: '请先取消一个已选站点，再添加新的对比项。',
        })
        return prev
      }
      return [...prev, candId]
    })
  }

  // 闪一下「已复制」态：2 秒后清除
  const flashCopied = (kind: 'link' | 'markdown' | 'vs' | 'vs-link') => {
    setCopiedAction(kind)
    setTimeout(() => setCopiedAction((cur) => (cur === kind ? null : cur)), 2000)
  }

  if (isLoading) {
    return (
      <section
        aria-label="相似站点智能雷达加载中"
        aria-busy="true"
        className={cn('rounded-2xl border border-border/70 bg-card/60 p-4 sm:p-5 space-y-4 animate-pulse', className)}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="h-5 w-48 rounded bg-muted" />
          <div className="h-7 w-32 rounded-lg bg-muted" />
        </div>
        <div className="flex flex-wrap gap-2">
          <div className="h-7 w-24 rounded-full bg-muted" />
          <div className="h-7 w-24 rounded-full bg-muted" />
          <div className="h-7 w-28 rounded-full bg-muted" />
        </div>
        <div className="space-y-3">
          {[1, 2, 3].map((k) => (
            <div key={k} className="h-24 rounded-xl bg-muted/70" />
          ))}
        </div>
      </section>
    )
  }

  if (!report || report.items.length === 0) {
    if (mode === 'embedded') return null
    return (
      <section className={cn('rounded-2xl border border-border/70 bg-card/60 p-8 text-center space-y-3', className)}>
        <Radar className="mx-auto h-9 w-9 text-muted-foreground" aria-hidden />
        <h2 className="text-base font-bold text-foreground">暂未找到高相关度的相似站点</h2>
        <p className="mx-auto max-w-md text-xs sm:text-sm text-muted-foreground">
          试试输入更通用的域名、品牌名（如 douban.com、github.com、figma.com）或中文主题关键词（如「影视评分」「免费图床」「AI 编程」）。
        </p>
      </section>
    )
  }

  const target = report.target
  const displayTargetName = target?.site.title ?? siteTitle ?? report.query
  const displayTargetHost = target
    ? (target.displayTarget || formatDisplayTarget(target.site.url))
    : siteUrl
      ? formatDisplayTarget(siteUrl)
      : report.query
  const sameBrandCount = report.summary.sameBrandCount ?? 0
  const targetFeedbackKey = target?.site.id ?? report.query
  const hasGraphSignal =
    (report.summary.graphCount ?? report.items.filter((i) => i.breakdown.graph > 0).length) > 0
  const activeBreakdownDims = hasGraphSignal
    ? BREAKDOWN_DIMS
    : BREAKDOWN_DIMS.filter((d) => d.key !== 'graph')
  const visibleWeightPresets = hasGraphSignal
    ? SIMILAR_WEIGHT_PRESETS
    : SIMILAR_WEIGHT_PRESETS.filter((p) => p.id !== 'inspire')
  const cnDirectCount = report.summary.cnDirectCount ?? report.items.filter((i) => (i.decision ?? deriveDecisionAttributes(i.site, i.isOpenSource)).cnDirect).length
  const freeCount = report.summary.freeCount ?? report.items.filter((i) => {
    const p = (i.decision ?? deriveDecisionAttributes(i.site, i.isOpenSource)).pricing
    return p === 'free' || p === 'open-source'
  }).length
  const noLoginCount = report.summary.noLoginCount ?? report.items.filter((i) => (i.decision ?? deriveDecisionAttributes(i.site, i.isOpenSource)).noLogin).length
  const zhNativeCount = report.summary.zhNativeCount ?? report.items.filter((i) => (i.decision ?? deriveDecisionAttributes(i.site, i.isOpenSource)).zhNative).length

  // 复制对比分享链接：带目标与已选对比站 id
  const handleCopyVsShareLink = async () => {
    const origin = typeof window !== 'undefined' ? window.location.origin : ''
    const sp = new URLSearchParams()
    sp.set('q', displayTargetHost || report.query)
    if (vsIds.length > 0) sp.set('vs', vsIds.join(','))
    const url = `${origin}/similar?${sp.toString()}`
    const res = await copyText(url)
    if (res.ok) {
      flashCopied('vs-link')
      toast({ title: '已复制横评分享链接', description: '对方打开即可直接查看同一组对比矩阵。' })
    }
  }

  // 复制分析链接：复制失败提示手动复制地址栏链接
  const handleCopyShareLink = async () => {
    const origin = typeof window !== 'undefined' ? window.location.origin : ''
    const url = `${origin}/similar?q=${encodeURIComponent(displayTargetHost || report.query)}`
    const res = await copyText(url)
    if (res.ok) {
      flashCopied('link')
      toast({ title: '已复制分析链接', description: '可直接分享给团队查看这份相似站雷达报告。' })
    } else {
      toast({ title: '复制失败', description: res.reason ?? '请手动复制浏览器地址栏链接。' })
    }
  }

  // 导出相似报告 Markdown：取前 15 条拼表格
  const handleExportMarkdown = async () => {
    const topRows = filteredItems.slice(0, 15)
    const lines = [
      `## 与「${displayTargetName}」最相似的站点与平替（Top ${topRows.length}）`,
      '',
      '| 排名 | 站点 | 相似度 | 分类 | 站内热度 | 匹配依据 |',
      '| :---: | :--- | :---: | :--- | :---: | :--- |',
      ...topRows.map((item, idx) => {
        const reason = (item.reasons ?? [])[0] ?? ((item.sharedTags ?? []).length ? `共享标签 ${(item.sharedTags ?? []).slice(0, 2).join('/')}` : '综合语义相关')
        return `| #${idx + 1} | [${item.site.title.replace(/\|/g, '/')}](${item.site.url}) | **${item.similarityPercent}%** | ${item.categoryName ?? '-'} | #${item.siteRank} | ${reason.replace(/\|/g, '/')} |`
      }),
    ]
    const res = await copyText(lines.join('\n'))
    if (res.ok) {
      flashCopied('markdown')
      toast({
        title: `已复制 Markdown 竞品榜单（${topRows.length} 条）`,
        description: '可直接粘贴至 Notion、飞书文档、Obsidian 或技术评审 PRD。',
      })
    } else {
      toast({ title: '导出失败', description: res.reason ?? '剪贴板不可用。' })
    }
  }

  // 复制对比 Markdown 表格：含基准站与已选对比站
  const handleCopyVsMarkdown = async () => {
    const cols: Array<{ title: string; url: string; sim: string; rank: string; cat: string; os: string; tags: string }> = []
    if (target) {
      cols.push({
        title: `${target.site.title}（基准）`,
        url: target.site.url,
        sim: '基准站',
        rank: `#${target.siteRank}`,
        cat: target.categoryName ?? '-',
        os: target.isOpenSource ? '开源' : '闭源/商业',
        tags: (target.site.tags ?? []).slice(0, 4).join('、') || '-',
      })
    }
    for (const item of vsItems) {
      cols.push({
        title: item.site.title,
        url: item.site.url,
        sim: `${item.similarityPercent}%`,
        rank: `#${item.siteRank}`,
        cat: item.categoryName ?? '-',
        os: item.isOpenSource ? '开源' : '闭源/商业',
        tags: [...(item.sharedTags ?? []).slice(0, 2), ...(item.uniqueTags ?? []).slice(0, 2)].join('、') || '-',
      })
    }
    const md = [
      `### 横评对比：${cols.map((c) => c.title).join(' vs ')}`,
      '',
      `| 维度 | ${cols.map((c) => `[${c.title}](${c.url})`).join(' | ')} |`,
      `| :--- | ${cols.map(() => ':---').join(' | ')} |`,
      `| 综合相似度 | ${cols.map((c) => c.sim).join(' | ')} |`,
      `| 全库热度排名 | ${cols.map((c) => c.rank).join(' | ')} |`,
      `| 所属分类 | ${cols.map((c) => c.cat).join(' | ')} |`,
      `| 开源属性 | ${cols.map((c) => c.os).join(' | ')} |`,
      `| 核心标签 | ${cols.map((c) => c.tags).join(' | ')} |`,
    ].join('\n')
    const res = await copyText(md)
    if (res.ok) {
      flashCopied('vs')
      toast({ title: '已复制横评对比表格（Markdown）' })
    }
  }

  return (
    <section
      aria-labelledby="similar-sites-radar-heading"
      data-testid="similar-sites-explorer"
      className={cn('rounded-2xl border border-border/70 bg-card/75 p-4 sm:p-6 shadow-2xs space-y-5', className)}
    >
      {/* 头部：标题 + 导出/分享/全景入口/视图切换 */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1.5 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-primary/10 text-primary shrink-0">
              <Radar className="h-4 w-4" aria-hidden />
            </span>
            <h2
              id="similar-sites-radar-heading"
              className="text-base sm:text-lg font-extrabold tracking-tight text-foreground"
            >
              {report.matchType === 'topic-discovery'
                ? `与「${report.query}」最相似的推荐站点`
                : `与「${displayTargetName}」最相似的站点与平替`}
            </h2>
            <span className="inline-flex items-center gap-1 rounded-full border border-primary/25 bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary">
              <Sparkles className="h-3 w-3" aria-hidden />
              <span>{report.summary.signalMode === 'hybrid-vector' ? '向量+5维融合' : '5维多信号融合'}</span>
            </span>
          </div>
          <p className="text-xs text-muted-foreground">
            {target ? (
              <>
                基于 <span className="font-mono text-foreground">{displayTargetHost}</span> 的标签特异性、语义内容、分类亲缘、产品定位与图谱受众共现，共挖掘候选池{' '}
                <span className="font-semibold text-foreground">{report.summary.totalFound}</span> 个高相关站点
              </>
            ) : (
              <>
                未在馆藏中直接命中该外站域名，已自动基于域名主题与语义特征从全库匹配候选池{' '}
                <span className="font-semibold text-foreground">{report.summary.totalFound}</span> 个高相似替代站点
              </>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleExportMarkdown}
            className="h-8 px-2.5 text-xs gap-1 cursor-pointer"
            title="将当前筛选结果导出为 Markdown 竞品表格并复制到剪贴板"
          >
            {copiedAction === 'markdown' ? (
              <Check className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
            ) : (
              <Download className="h-3.5 w-3.5 text-muted-foreground" />
            )}
            <span>{copiedAction === 'markdown' ? '已复制 MD' : '导出榜单'}</span>
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleCopyShareLink}
            className="h-8 px-2.5 text-xs gap-1 cursor-pointer"
            title="复制当前相似站点分析页面的直达分享链接"
          >
            {copiedAction === 'link' ? (
              <Check className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
            ) : (
              <Share2 className="h-3.5 w-3.5 text-muted-foreground" />
            )}
            <span className="hidden sm:inline">{copiedAction === 'link' ? '已复制链接' : '分享'}</span>
          </Button>

          {mode === 'embedded' && (
            <Button asChild variant="outline" size="sm" className="h-8 text-xs gap-1">
              <Link href={`/similar?q=${encodeURIComponent(displayTargetHost)}`}>
                <Compass className="h-3.5 w-3.5 text-primary" />
                <span>全景发现</span>
                <ArrowRight className="h-3 w-3" />
              </Link>
            </Button>
          )}

          <div
            role="group"
            aria-label="切换结果展示视图"
            className="inline-flex items-center rounded-lg border border-border-strong bg-muted/40 p-0.5"
          >
            <button
              type="button"
              onClick={() => setLayout('ranked')}
              aria-pressed={layout === 'ranked'}
              title="榜单详情视图（显示环形相似度仪表与 5 维拆解）"
              className={cn(
                'inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium transition-colors cursor-pointer',
                layout === 'ranked'
                  ? 'bg-background text-foreground shadow-2xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <List className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">榜单</span>
            </button>
            <button
              type="button"
              onClick={() => setLayout('grid')}
              aria-pressed={layout === 'grid'}
              title="紧凑双列网格视图"
              className={cn(
                'inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium transition-colors cursor-pointer',
                layout === 'grid'
                  ? 'bg-background text-foreground shadow-2xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">网格</span>
            </button>
          </div>
        </div>
      </div>

      {/* 目标站点站内指标条（仅独立全景页或展开算法实验室时显示，避免详情页与上方决策卡出现重复排名） */}
      {target && (mode !== 'embedded' || algoLabOpen) && (
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <div className="rounded-xl border border-border/70 bg-background/70 px-3 py-2.5">
            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <Trophy className="h-3.5 w-3.5 text-amber-700 dark:text-amber-400 shrink-0" aria-hidden />
              <span>全库热度排名</span>
            </div>
            <div className="mt-1 flex items-baseline gap-1 font-mono">
              <span className="text-base font-extrabold text-foreground">#{target.siteRank}</span>
              <span className="text-[11px] text-muted-foreground">/ 活跃 {target.totalActiveSites}</span>
            </div>
          </div>

          <div className="rounded-xl border border-border/70 bg-background/70 px-3 py-2.5">
            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <LayoutGrid className="h-3.5 w-3.5 text-primary shrink-0" aria-hidden />
              <span className="truncate">{target.categoryName ?? '同分类'}热度排名</span>
            </div>
            <div className="mt-1 flex items-baseline gap-1 font-mono">
              <span className="text-base font-extrabold text-foreground">#{target.categoryRank}</span>
              <span className="text-[11px] text-muted-foreground">/ {target.categoryTotal}</span>
            </div>
          </div>

          <div className="rounded-xl border border-border/70 bg-background/70 px-3 py-2.5">
            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <GitFork className="h-3.5 w-3.5 text-sky-700 dark:text-sky-400 shrink-0" aria-hidden />
              <span>同领域 / 跨类目</span>
            </div>
            <div className="mt-1 flex items-baseline gap-1.5 font-mono">
              <span className="text-base font-extrabold text-foreground">{report.summary.sameCategoryCount}</span>
              <span className="text-[11px] text-muted-foreground">同域 · {report.summary.crossCategoryCount} 跨类</span>
            </div>
          </div>

          <div className="rounded-xl border border-border/70 bg-background/70 px-3 py-2.5">
            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400 shrink-0" aria-hidden />
              <span>开源 / 健康直连</span>
            </div>
            <div className="mt-1 flex items-baseline gap-1.5 font-mono">
              <span className="text-base font-extrabold text-foreground">{report.summary.openSourceCount}</span>
              <span className="text-[11px] text-muted-foreground">开源 · {report.summary.healthyCount} 健康</span>
            </div>
          </div>
        </div>
      )}

      {/* 相似生态领域分布条（详情页默认收进算法实验室，独立页常驻展示） */}
      {categoryDistribution.length > 0 && (mode !== 'embedded' || algoLabOpen) && (
        <div
          data-testid="similar-category-distribution"
          className="rounded-xl border border-border/60 bg-background/60 px-3.5 py-2.5 space-y-2"
        >
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="font-semibold text-foreground">相似生态领域分布</span>
            <span className="text-muted-foreground">点击任意色块快速按领域筛选</span>
          </div>
          <div className="flex h-6 w-full overflow-hidden rounded-full bg-muted gap-0.5">
            {categoryDistribution.map((seg) => {
              const selectable = seg.id !== '__other__'
              const active = selectable && selectedCategoryId === seg.id
              return (
                <button
                  key={seg.id}
                  type="button"
                  disabled={!selectable}
                  onClick={() =>
                    selectable &&
                    setSelectedCategoryId((prev) => (prev === seg.id ? '' : seg.id))
                  }
                  style={{ width: `${seg.pct}%`, minWidth: seg.pct > 0 ? '4%' : undefined }}
                  title={`${seg.name}：${seg.count} 个（约 ${seg.pct}%）`}
                  aria-label={`按「${seg.name}」筛选，共 ${seg.count} 个站点`}
                  className={cn(
                    'h-full transition-opacity',
                    seg.color,
                    selectable ? 'cursor-pointer hover:opacity-85' : 'cursor-default opacity-60',
                    selectedCategoryId && !active && 'opacity-30',
                  )}
                />
              )
            })}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
            {categoryDistribution.map((seg) => {
              const selectable = seg.id !== '__other__'
              const active = selectable && selectedCategoryId === seg.id
              return (
                <button
                  key={seg.id}
                  type="button"
                  disabled={!selectable}
                  onClick={() =>
                    selectable &&
                    setSelectedCategoryId((prev) => (prev === seg.id ? '' : seg.id))
                  }
                  className={cn(
                    'inline-flex min-h-6 items-center gap-1.5 py-1 transition-colors',
                    selectable ? 'cursor-pointer hover:text-foreground' : 'cursor-default',
                    active ? 'font-bold text-primary' : 'text-muted-foreground',
                  )}
                >
                  <span className={cn('h-2 w-2 rounded-full shrink-0', seg.color)} aria-hidden />
                  <span>{seg.name}</span>
                  <span className="font-mono">{seg.pct}%</span>
                </button>
              )
            })}
          </div>
        </div>
      )}

      {/* 同质平替 + 上下游生态搭配 双栏切换 + 5 维算法权重预设与微调器 */}
      <div className="flex flex-col gap-3 rounded-xl border border-border/70 bg-background/75 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* 双栏 Tab：同质平替 vs 上下游生态搭配 */}
          <div role="tablist" aria-label="切换平替或上下游生态工具" className="inline-flex items-center rounded-lg border border-border/80 bg-muted/40 p-0.5">
            <button
              type="button"
              role="tab"
              aria-selected={resultTab === 'alternatives'}
              onClick={() => setResultTab('alternatives')}
              className={cn(
                'inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-xs font-semibold transition-colors cursor-pointer',
                resultTab === 'alternatives'
                  ? 'bg-primary text-primary-foreground shadow-2xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Radar className="h-3.5 w-3.5" aria-hidden />
              <span>同质平替（已加载 {report.items.length}）</span>
            </button>
            {ecosystemItems.length > 0 && (
              <button
                type="button"
                role="tab"
                aria-selected={resultTab === 'ecosystem'}
                onClick={() => setResultTab('ecosystem')}
                className={cn(
                  'inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-xs font-semibold transition-colors cursor-pointer',
                  resultTab === 'ecosystem'
                    ? 'bg-primary text-primary-foreground shadow-2xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <Network className="h-3.5 w-3.5" aria-hidden />
                <span>上下游生态搭配（已加载 {ecosystemItems.length}）</span>
              </button>
            )}
          </div>

          {/* 详情页默认仅外露「算法实验室」极客开关；展开或独立页显示完整视角与权重调参 */}
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {(mode !== 'embedded' || algoLabOpen) && (
              <>
                <span className="text-[11px] font-medium text-muted-foreground">算法视角：</span>
                {visibleWeightPresets.map((preset) => {
                  const active = weightPreset === preset.id
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      title={preset.hint}
                      aria-pressed={active}
                      onClick={() => applyWeightPreset(preset.id)}
                      className={cn(
                        'h-7 rounded-full border px-2.5 text-[11px] font-medium transition-colors cursor-pointer',
                        active
                          ? 'border-primary bg-primary/15 text-primary font-semibold'
                          : 'border-border/70 bg-background text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {preset.label}
                    </button>
                  )
                })}
                <button
                  type="button"
                  onClick={() => setTunerOpen((v) => !v)}
                  aria-expanded={tunerOpen}
                  data-testid="similar-weight-tuner-toggle"
                  className={cn(
                    'inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium transition-colors cursor-pointer',
                    tunerOpen || weightPreset === 'custom'
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border/70 bg-background text-muted-foreground hover:text-foreground',
                  )}
                >
                  <SlidersHorizontal className="h-3 w-3" aria-hidden />
                  <span>{hasGraphSignal ? '5 维调参' : '权重调参'}</span>
                </button>
                <Link
                  href="/graph"
                  className="inline-flex h-7 items-center gap-1 rounded-full border border-border/70 bg-background px-2.5 text-[11px] font-medium text-muted-foreground hover:border-primary/40 hover:text-primary transition-colors"
                >
                  <Network className="h-3 w-3" aria-hidden />
                  <span>生态图谱</span>
                </Link>
              </>
            )}
            {mode === 'embedded' && (
              <button
                type="button"
                onClick={() => setAlgoLabOpen((v) => !v)}
                aria-expanded={algoLabOpen}
                data-testid="similar-algo-lab-toggle"
                className={cn(
                  'inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium transition-colors cursor-pointer',
                  algoLabOpen
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border/70 bg-background text-muted-foreground hover:border-primary/40 hover:text-foreground',
                )}
              >
                <SlidersHorizontal className="h-3 w-3" aria-hidden />
                <span>{algoLabOpen ? '收起算法实验室' : '算法实验室'}</span>
              </button>
            )}
          </div>
        </div>

        {/* 详情页简洁 3 枚决策高频筛（国内直连 / 开源免费 / 排除同品牌）；展开算法实验室时切换为完整多维筛选 */}
        {mode === 'embedded' && !algoLabOpen && (
          <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-border/40 text-xs">
            {(cnDirectCount > 0 || cnDirectOnly) && (
              <button
                type="button"
                aria-pressed={cnDirectOnly}
                onClick={() => setCnDirectOnly((v) => !v)}
                className={cn(
                  'h-7 rounded-full border px-2.5 text-[11px] font-medium transition-colors cursor-pointer',
                  cnDirectOnly
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border/70 bg-background text-muted-foreground hover:text-foreground',
                )}
              >
                国内直连 ({cnDirectCount})
              </button>
            )}
            {(freeCount > 0 || pricingFilter === 'free') && (
              <button
                type="button"
                aria-pressed={pricingFilter === 'free'}
                onClick={() => setPricingFilter((prev) => (prev === 'free' ? 'all' : 'free'))}
                className={cn(
                  'h-7 rounded-full border px-2.5 text-[11px] font-medium transition-colors cursor-pointer',
                  pricingFilter === 'free'
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border/70 bg-background text-muted-foreground hover:text-foreground',
                )}
              >
                开源/免费 ({freeCount})
              </button>
            )}
            {sameBrandCount > 0 && (
              <button
                type="button"
                aria-pressed={excludeSameBrand}
                onClick={() => setExcludeSameBrand((v) => !v)}
                className={cn(
                  'h-7 rounded-full border px-2.5 text-[11px] font-medium transition-colors cursor-pointer',
                  excludeSameBrand
                    ? 'border-pinned/50 bg-pinned/15 text-pinned-foreground'
                    : 'border-border/70 bg-background text-muted-foreground hover:text-foreground',
                )}
              >
                排除同品牌 ({sameBrandCount})
              </button>
            )}
            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="text-[11px] font-medium text-primary hover:underline cursor-pointer ml-1"
              >
                清空筛选
              </button>
            )}
            <Link
              href={`/submit?title=${encodeURIComponent(`推荐「${displayTargetName}」平替`)}`}
              className="ml-auto inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline"
            >
              <PlusCircle className="h-3 w-3" aria-hidden />
              <span>推荐平替</span>
            </Link>
          </div>
        )}

        {/* 可展开：5 维算法权重微调面板（实时重排结果） */}
        {tunerOpen && (
          <div
            data-testid="similar-weight-tuner-panel"
            className="rounded-xl border border-primary/25 bg-muted/30 p-3 space-y-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="font-semibold text-foreground">
                白盒 5 维权重实时微调器（拖动滑块即刻重算相似度并重排榜单）
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => applyWeightPreset('balanced')}
                  className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>恢复默认</span>
                </button>
              </div>
            </div>
            <div className={cn('grid grid-cols-1 gap-2.5', hasGraphSignal ? 'sm:grid-cols-5' : 'sm:grid-cols-4')}>
              {(
                [
                  { key: 'semantic', label: '语义内容' },
                  { key: 'tags', label: '标签特异性' },
                  { key: 'category', label: '分类亲缘' },
                  { key: 'facets', label: '产品定位' },
                  ...(hasGraphSignal ? [{ key: 'graph' as const, label: '图谱/受众' }] : []),
                ] as const
              ).map((dim) => (
                <label key={dim.key} className="space-y-1 text-[11px]">
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">{dim.label}</span>
                    <span className="font-mono font-bold text-primary">{weights[dim.key]}</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={60}
                    step={2}
                    value={weights[dim.key]}
                    onChange={(e) => updateSingleWeight(dim.key, Number(e.target.value))}
                    aria-label={`调整${dim.label}权重`}
                    className="h-1.5 w-full cursor-pointer accent-primary"
                  />
                </label>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* 多维筛选 + 中文硬核平替过滤器 + 结果内二次关键词搜索 + 排序栏（详情页收进算法实验室） */}
      {(mode !== 'embedded' || algoLabOpen) && (
      <div className="space-y-2.5 rounded-xl border border-border/60 bg-muted/25 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {target && (
              <>
                <button
                  type="button"
                  onClick={() => setScope('all')}
                  aria-pressed={scope === 'all'}
                  className={cn(
                    'h-7 rounded-full px-2.5 text-xs font-medium transition-colors cursor-pointer border',
                    scope === 'all'
                      ? 'border-primary bg-primary text-primary-foreground shadow-2xs'
                      : 'border-border/70 bg-background text-muted-foreground hover:text-foreground',
                  )}
                >
                  全部 ({report.summary.totalFound})
                </button>
                <button
                  type="button"
                  onClick={() => setScope('same-category')}
                  aria-pressed={scope === 'same-category'}
                  className={cn(
                    'h-7 rounded-full px-2.5 text-xs font-medium transition-colors cursor-pointer border',
                    scope === 'same-category'
                      ? 'border-primary bg-primary text-primary-foreground shadow-2xs'
                      : 'border-border/70 bg-background text-muted-foreground hover:text-foreground',
                  )}
                >
                  同细分领域 ({report.summary.sameCategoryCount})
                </button>
                <button
                  type="button"
                  onClick={() => setScope('cross-category')}
                  aria-pressed={scope === 'cross-category'}
                  className={cn(
                    'h-7 rounded-full px-2.5 text-xs font-medium transition-colors cursor-pointer border',
                    scope === 'cross-category'
                      ? 'border-primary bg-primary text-primary-foreground shadow-2xs'
                      : 'border-border/70 bg-background text-muted-foreground hover:text-foreground',
                  )}
                >
                  跨类目发现 ({report.summary.crossCategoryCount})
                </button>
              </>
            )}

            {sameBrandCount > 0 && (
              <button
                type="button"
                onClick={() => setExcludeSameBrand((v) => !v)}
                aria-pressed={excludeSameBrand}
                title="隐藏同域名或同品牌的文档/子站，只看外部独立竞品平替"
                className={cn(
                  'inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs font-medium transition-colors cursor-pointer border',
                  excludeSameBrand
                    ? 'border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                    : 'border-border/70 bg-background text-muted-foreground hover:text-foreground',
                )}
              >
                <Building2 className="h-3 w-3" />
                <span>排除同品牌 ({sameBrandCount})</span>
              </button>
            )}

            {report.summary.openSourceCount > 0 && (
              <button
                type="button"
                onClick={() => setOpenSourceOnly((v) => !v)}
                aria-pressed={openSourceOnly}
                className={cn(
                  'inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs font-medium transition-colors cursor-pointer border',
                  openSourceOnly
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    : 'border-border/70 bg-background text-muted-foreground hover:text-foreground',
                )}
              >
                <ShieldCheck className="h-3 w-3" />
                <span>开源（候选池 {report.summary.openSourceCount}）</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setHealthyOnly((v) => !v)}
              aria-pressed={healthyOnly}
              className={cn(
                'inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs font-medium transition-colors cursor-pointer border',
                healthyOnly
                  ? 'border-sky-500/40 bg-sky-500/15 text-sky-700 dark:text-sky-300'
                  : 'border-border/70 bg-background text-muted-foreground hover:text-foreground',
              )}
            >
              <Zap className="h-3 w-3" />
              <span>仅健康直连</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            {/* 结果内关键词二次过滤 */}
            <div className="relative flex items-center">
              <Search className="pointer-events-none absolute left-2 h-3 w-3 text-muted-foreground" aria-hidden />
              <input
                type="text"
                value={keywordFilter}
                onChange={(e) => setKeywordFilter(e.target.value)}
                placeholder="结果内筛词…"
                aria-label="在当前相似站点结果内筛选关键词"
                className="h-11 w-32 sm:w-40 rounded-md border border-border-strong bg-background pl-6 pr-10 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
              {keywordFilter && (
                <button
                  type="button"
                  onClick={() => setKeywordFilter('')}
                  aria-label="清空结果内关键词"
                  className="absolute right-1 top-1/2 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <Filter className="h-3.5 w-3.5 text-muted-foreground shrink-0" aria-hidden />
              <label htmlFor={`similar-sort-${mode}`} className="text-muted-foreground shrink-0">
                排序
              </label>
              <select
                id={`similar-sort-${mode}`}
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as HubSimilarSortBy)}
                className="h-7 rounded-md border border-border-strong bg-background px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {SORT_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {/* 中文语境硬核平替过滤器（按当前结果真实覆盖率自动显隐，计数为 0 不展示） */}
        <div
          data-testid="similar-cn-decision-filters"
          className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-border/40 text-[11px]"
        >
          <span className="font-medium text-muted-foreground mr-0.5">平替决策筛选：</span>
          {(cnDirectCount > 0 || cnDirectOnly) && (
            <button
              type="button"
              aria-pressed={cnDirectOnly}
              onClick={() => setCnDirectOnly((v) => !v)}
              className={cn(
                'rounded-full border px-2.5 py-0.5 font-medium transition-colors cursor-pointer',
                cnDirectOnly
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border/70 bg-background text-muted-foreground hover:text-foreground',
              )}
            >
              国内直连 ({cnDirectCount})
            </button>
          )}
          {(freeCount > 0 || pricingFilter === 'free') && (
            <button
              type="button"
              aria-pressed={pricingFilter === 'free'}
              onClick={() => setPricingFilter((prev) => (prev === 'free' ? 'all' : 'free'))}
              className={cn(
                'rounded-full border px-2.5 py-0.5 font-medium transition-colors cursor-pointer',
                pricingFilter === 'free'
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border/70 bg-background text-muted-foreground hover:text-foreground',
              )}
            >
              免费/开源 ({freeCount})
            </button>
          )}
          {([
            { id: 'freemium', label: '免费增值' },
            { id: 'paid', label: '付费订阅' },
          ] as const).map((p) => {
            const active = pricingFilter === p.id
            return (
              <button
                key={p.id}
                type="button"
                aria-pressed={active}
                onClick={() => setPricingFilter((prev) => (prev === p.id ? 'all' : p.id))}
                className={cn(
                  'rounded-full border px-2.5 py-0.5 font-medium transition-colors cursor-pointer',
                  active
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border/70 bg-background text-muted-foreground hover:text-foreground',
                )}
              >
                {p.label}
              </button>
            )
          })}
          {(noLoginCount > 0 || noLoginOnly) && (
            <button
              type="button"
              aria-pressed={noLoginOnly}
              onClick={() => setNoLoginOnly((v) => !v)}
              className={cn(
                'rounded-full border px-2.5 py-0.5 font-medium transition-colors cursor-pointer',
                noLoginOnly
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border/70 bg-background text-muted-foreground hover:text-foreground',
              )}
            >
              免登录即用 ({noLoginCount})
            </button>
          )}
          {(zhNativeCount > 0 || zhNativeOnly) && (
            <button
              type="button"
              aria-pressed={zhNativeOnly}
              onClick={() => setZhNativeOnly((v) => !v)}
              className={cn(
                'rounded-full border px-2.5 py-0.5 font-medium transition-colors cursor-pointer',
                zhNativeOnly
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border/70 bg-background text-muted-foreground hover:text-foreground',
              )}
            >
              原生中文 ({zhNativeCount})
            </button>
          )}
          <Link
            href={`/submit?title=${encodeURIComponent(`推荐「${displayTargetName}」平替`)}`}
            className="ml-auto inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline"
          >
            <PlusCircle className="h-3 w-3" aria-hidden />
            <span>推荐我心中的平替</span>
          </Link>
        </div>

        {/* 细分分类快捷胶囊 */}
        {report.summary.categories.length > 1 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-border/40">
            <span className="text-[11px] font-medium text-muted-foreground mr-0.5">按分类：</span>
            <button
              type="button"
              onClick={() => setSelectedCategoryId('')}
              className={cn(
                'min-h-6 rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer',
                selectedCategoryId === ''
                  ? 'bg-foreground text-background'
                  : 'bg-background text-muted-foreground border border-border/60 hover:text-foreground',
              )}
            >
              全部分类
            </button>
            {report.summary.categories.slice(0, 8).map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setSelectedCategoryId((prev) => (prev === cat.id ? '' : cat.id))}
                className={cn(
                  'min-h-6 rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer',
                  selectedCategoryId === cat.id
                    ? 'bg-primary text-primary-foreground'
                    : 'bg-background text-muted-foreground border border-border/60 hover:text-foreground',
                )}
              >
                {cat.name} <span className="font-mono">{cat.count}</span>
              </button>
            ))}
          </div>
        )}

        {/* 重合主题标签快捷筛选 */}
        {(report.summary.topSharedTags.length > 0 || hasActiveFilters) && (
          <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-border/40">
            {report.summary.topSharedTags.length > 0 && (
              <>
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground mr-0.5">
                  <Tag className="h-3 w-3" aria-hidden />
                  <span>共同标签：</span>
                </span>
                {report.summary.topSharedTags.slice(0, 8).map(({ tag, count }) => {
                  const active = selectedTag.toLowerCase() === tag.toLowerCase()
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => setSelectedTag((prev) => (prev.toLowerCase() === tag.toLowerCase() ? '' : tag))}
                      className={cn(
                        'min-h-6 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer border',
                        active
                          ? 'border-primary bg-primary/15 text-primary font-semibold'
                          : 'border-border/60 bg-background text-muted-foreground hover:border-primary/40 hover:text-foreground',
                      )}
                    >
                      #{tag} <span className="font-mono">{count}</span>
                    </button>
                  )
                })}
              </>
            )}
            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="ml-auto text-[11px] font-medium text-primary hover:underline cursor-pointer"
              >
                清空筛选（命中 {filteredItems.length} 项）
              </button>
            )}
          </div>
        )}
      </div>
      )}

      {/* 即时横评对比操作条（勾选任意站即可免登录一键开表对照） */}
      {vsItems.length > 0 && (
        <div
          data-testid="similar-vs-bar"
          className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-primary/35 bg-primary/8 px-3.5 py-2.5 text-xs"
        >
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <Scale className="h-4 w-4 text-primary shrink-0" aria-hidden />
            <span className="font-semibold text-foreground">即时横评对比：</span>
            {target && (
              <span className="rounded-full bg-background px-2 py-0.5 font-medium text-foreground border border-primary/30">
                {target.site.title}（基准）
              </span>
            )}
            {vsItems.map((item) => (
              <span
                key={item.site.id}
                className="inline-flex items-center gap-1 rounded-full bg-background px-2 py-0.5 font-medium text-foreground border border-border/70"
              >
                <span>{item.site.title}</span>
                <button
                  type="button"
                  onClick={() => toggleVsPick(item.site.id)}
                  aria-label={`移出对比：${item.site.title}`}
                  className="text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setVsIds([])}
              className="text-xs text-muted-foreground hover:text-foreground cursor-pointer"
            >
              清空
            </button>
            <Button
              type="button"
              size="sm"
              onClick={() => setVsOpen(true)}
              className="h-7 px-3 text-xs font-semibold gap-1 cursor-pointer"
            >
              <Scale className="h-3.5 w-3.5" />
              <span>开始横评 ({vsItems.length + (target ? 1 : 0)} 站)</span>
            </Button>
          </div>
        </div>
      )}

      {/* 结果列表 */}
      {filteredItems.length === 0 ? (
        <div className="rounded-xl border border-border/60 bg-muted/20 p-6 text-center space-y-2">
          <p className="text-sm font-medium text-foreground">当前筛选条件下暂无匹配站点</p>
          <p className="text-xs text-muted-foreground">尝试放宽「开源」「排除同品牌」「关键词」或「分类」过滤条件。</p>
          <Button type="button" variant="outline" size="sm" onClick={resetFilters} className="mt-1 h-8 text-xs cursor-pointer">
            重置全部筛选
          </Button>
        </div>
      ) : (
        <ol
          className={cn(
            layout === 'ranked'
              ? 'space-y-3'
              : 'grid grid-cols-1 gap-3 sm:grid-cols-2',
          )}
        >
          {visibleItems.map((item, idx) => {
            const tone = similarityTone(item.similarityPercent)
            const host = item.displayTarget || formatDisplayTarget(item.site.url)
            const isExpanded = Boolean(expandedBreakdownIds[item.site.id])
            const isVsPicked = vsIds.includes(item.site.id)
            const latencyMs = item.site.health?.ok && typeof item.site.health.latencyMs === 'number'
              ? item.site.health.latencyMs
              : null
            const uniqueTags = item.uniqueTags ?? []
            const decision = item.decision ?? deriveDecisionAttributes(item.site, item.isOpenSource)
            const priceText = pricingTierLabel(decision.pricing)
            const fbVote = feedbackMap[`${targetFeedbackKey}:${item.site.id}`]
            const isPinned = Boolean(Object.hasOwn(pinnedMap, item.site.id) ? pinnedMap[item.site.id] : undefined)

            return (
              <li
                key={item.site.id}
                data-similar-site-card={item.site.id}
                className={cn(
                  'group relative flex flex-col justify-between gap-3 rounded-xl border bg-background/85 p-3.5 sm:p-4 transition-all hover:shadow-sm',
                  isVsPicked
                    ? 'border-primary ring-1 ring-primary/35 bg-primary/[0.03]'
                    : 'border-border/75 hover:border-primary/45',
                  fbVote === 'down' && 'opacity-60',
                )}
              >
                {/* 第 1 层：头部身份（左：排名 + 图标 + 标题 + 域名/名次；右：相关性分档 + Top #N，永不互挤） */}
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 flex-1 items-start gap-2.5 sm:gap-3">
                    <div className="relative shrink-0 pt-0.5">
                      <div className="h-10 w-10 rounded-xl border border-border/60 bg-muted/50 p-1.5 flex items-center justify-center overflow-hidden">
                        <SiteFavicon
                          title={item.site.title}
                          url={item.site.url}
                          icon={item.site.iconKey ?? undefined}
                          className="h-full w-full object-contain rounded"
                        />
                      </div>
                      <span
                        className={cn(
                          'absolute -top-1.5 -left-1.5 inline-flex h-5 min-w-5 items-center justify-center rounded-md px-1 font-mono text-[10px] font-bold shadow-2xs ring-2 ring-background',
                          idx < 3
                            ? 'bg-primary text-primary-foreground'
                            : 'bg-muted text-muted-foreground',
                        )}
                      >
                        {idx + 1}
                      </span>
                    </div>

                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        {/* stretched-link：整卡可点进详情；卡内交互元素 relative z-10 防被拉伸层盖住 */}
                        <Link
                          href={`/site/${encodeURIComponent(item.site.id)}`}
                          className="text-sm sm:text-[15px] font-bold text-foreground hover:text-primary hover:underline truncate max-w-full after:absolute after:inset-0"
                        >
                          {item.site.title}
                        </Link>
                        {item.relationType === 'alternative' && (
                          <span className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full border border-pinned/40 bg-pinned/15 px-2 py-0.5 text-[10px] font-semibold text-pinned-foreground">
                            <GitFork className="h-2.5 w-2.5 shrink-0" />
                            <span>认证平替</span>
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-muted-foreground font-mono">
                        <span className="inline-flex items-center gap-1 min-w-0 max-w-[200px]">
                          <Globe className="h-3 w-3 shrink-0" aria-hidden />
                          <span className="truncate">{host}</span>
                        </span>
                        <span className="whitespace-nowrap">全库 #{item.siteRank}</span>
                        <span className="whitespace-nowrap">类目 #{item.categoryRank}</span>
                        {latencyMs !== null && (
                          <span className="inline-flex whitespace-nowrap items-center gap-0.5 text-success-foreground">
                            <Activity className="h-3 w-3 shrink-0" aria-hidden />
                            <span>{latencyMs}ms</span>
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* 右上角匹配分档与排位（固定右上，不挤压正文） */}
                  <div
                    className="flex shrink-0 items-center gap-1.5"
                    title={`综合匹配指数 ${item.similarityPercent}%（点「拆解」查看各维度明细）`}
                  >
                    <span className={cn('inline-flex whitespace-nowrap items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold', tone.badge)}>
                      {similarityTierLabel(item.similarityPercent)}
                    </span>
                    <span className="hidden sm:inline-flex whitespace-nowrap items-center rounded-md bg-muted px-2 py-0.5 font-mono text-[11px] font-bold text-foreground">
                      Top #{idx + 1}
                    </span>
                  </div>
                </div>

                {/* 第 2 层：全宽内容区（属性徽章强制不拆字 + 简介 + 匹配摘要） */}
                <div className="space-y-2 min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {item.isSameBrand && (
                      <span className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                        <Building2 className="h-2.5 w-2.5 shrink-0" />
                        <span>同品牌矩阵</span>
                      </span>
                    )}
                    {item.isOpenSource && (
                      <span className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full border border-success/35 bg-success/10 px-2 py-0.5 text-[10px] font-semibold text-success-foreground">
                        <ShieldCheck className="h-2.5 w-2.5 shrink-0" />
                        <span>开源</span>
                      </span>
                    )}
                    {decision.isTrending && (
                      <Link
                        href="/hot"
                        title="近期趋势榜单热度飙升"
                        className="inline-flex shrink-0 whitespace-nowrap items-center gap-0.5 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary hover:bg-primary/15"
                      >
                        <Flame className="h-2.5 w-2.5 shrink-0" aria-hidden />
                        <span>近期上升最快</span>
                      </Link>
                    )}
                    {decision.cnDirect && (
                      <span className="inline-flex shrink-0 whitespace-nowrap items-center rounded-full bg-success/15 px-2 py-0.5 text-[10px] font-medium text-success-foreground">
                        国内直连
                      </span>
                    )}
                    {!item.isOpenSource && priceText && (
                      <span className="inline-flex shrink-0 whitespace-nowrap items-center rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-foreground">
                        {priceText}
                      </span>
                    )}
                    {decision.noLogin && (
                      <span className="inline-flex shrink-0 whitespace-nowrap items-center rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                        免登录
                      </span>
                    )}
                    {item.categoryName && (
                      <span className="inline-flex shrink-0 whitespace-nowrap items-center rounded-md bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                        {item.categoryName}
                      </span>
                    )}
                    {item.alternateUrls && item.alternateUrls.length > 0 && (
                      <span className="inline-flex shrink-0 whitespace-nowrap items-center rounded bg-muted/70 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                        另有 {item.alternateUrls[0]}
                      </span>
                    )}
                  </div>

                  {item.site.description && (
                    <p className="text-xs leading-relaxed text-muted-foreground line-clamp-2">
                      {item.site.description}
                    </p>
                  )}

                  {/* 常驻人话匹配摘要 + 有效维度得分微缩条 */}
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg bg-muted/35 px-2.5 py-1.5 text-[11px]">
                    <span className="font-medium text-foreground">
                      {item.matchSummary || (item.reasons ?? [])[0] || '多维综合匹配推荐'}
                    </span>
                    <div className="flex flex-wrap items-center gap-2" title="当前有效维度得分（点下方「拆解」查看完整百分比）">
                      {activeBreakdownDims.map((dim) => (
                        <span key={dim.key} className="inline-flex whitespace-nowrap items-center gap-0.5 text-[10px] text-muted-foreground">
                          <span>{dim.label.slice(0, 2)}</span>
                          <span className="font-mono font-semibold text-foreground tabular-nums">{item.breakdown[dim.key]}</span>
                        </span>
                      ))}
                    </div>
                  </div>
                </div>

                {/* 第 3 层：统一底栏（左：标签与微反馈；右：主动作按钮组，彻底杜绝遮挡与错位） */}
                <div className="relative z-10 flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-2.5">
                  <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                    {(item.sharedTags ?? []).slice(0, 3).map((t) => (
                      <Link
                        key={t}
                        href={`/tags/${encodeURIComponent(tagSlug(t))}`}
                        className="whitespace-nowrap rounded-full border border-primary/25 bg-primary/8 px-2 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/15 transition-colors"
                      >
                        #{t}
                      </Link>
                    ))}
                    {uniqueTags.slice(0, 2).map((t) => (
                      <span
                        key={`u-${t}`}
                        title="该替代站独有的特色标签"
                        className="whitespace-nowrap rounded-full border border-border/70 bg-muted/50 px-2 py-0.5 text-[11px] text-muted-foreground"
                      >
                        +{t}
                      </span>
                    ))}
                    <div className="inline-flex items-center gap-1 text-[10px]">
                      <button
                        type="button"
                        aria-pressed={fbVote === 'up'}
                        onClick={() => handleFeedback(item.site.id, 'up', item.site.title)}
                        className={cn(
                          'inline-flex whitespace-nowrap items-center gap-0.5 rounded-full border px-2 py-0.5 transition-colors cursor-pointer',
                          fbVote === 'up'
                            ? 'border-primary bg-primary/15 text-primary font-semibold'
                            : 'border-border/60 bg-background text-muted-foreground hover:text-foreground',
                        )}
                      >
                        <ThumbsUp className="h-2.5 w-2.5 shrink-0" aria-hidden />
                        <span>很像</span>
                      </button>
                      <button
                        type="button"
                        aria-pressed={fbVote === 'down'}
                        onClick={() => handleFeedback(item.site.id, 'down', item.site.title)}
                        className={cn(
                          'inline-flex whitespace-nowrap items-center gap-0.5 rounded-full border px-2 py-0.5 transition-colors cursor-pointer',
                          fbVote === 'down'
                            ? 'border-destructive/40 bg-destructive/15 text-destructive-text font-semibold'
                            : 'border-border/60 bg-background text-muted-foreground hover:text-foreground',
                        )}
                      >
                        <ThumbsDown className="h-2.5 w-2.5 shrink-0" aria-hidden />
                        <span>不相关</span>
                      </button>
                    </div>
                  </div>

                  <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5 shrink-0">
                    <Button asChild size="sm" variant="default" className="h-7 px-2.5 text-[11px] gap-1 whitespace-nowrap">
                      <SiteOutboundLink siteId={item.site.id} title={item.site.title} href={safeHref(item.site.url)} rel={externalRel} ariaLabel={`访问 ${item.site.title} 官网`}>
                        <span>访问</span>
                        <ExternalLink className="h-3 w-3 shrink-0" />
                      </SiteOutboundLink>
                    </Button>

                    <button
                      type="button"
                      onClick={() => toggleVsPick(item.site.id)}
                      aria-pressed={isVsPicked}
                      title={isVsPicked ? '已加入横评，点击移出' : `将「${item.site.title}」加入即时横评对比`}
                      className={cn(
                        'inline-flex h-7 whitespace-nowrap items-center gap-1 rounded-md border px-2 text-[11px] font-semibold transition-colors cursor-pointer',
                        isVsPicked
                          ? 'border-primary bg-primary/15 text-primary'
                          : 'border-border/70 bg-background text-muted-foreground hover:border-primary/40 hover:text-foreground',
                      )}
                    >
                      <Scale className="h-3 w-3 shrink-0" />
                      <span>{isVsPicked ? '已选' : 'VS'}</span>
                    </button>

                    {onExploreSite ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => onExploreSite(host || item.site.title)}
                        className="h-7 px-2 text-[11px] gap-1 whitespace-nowrap cursor-pointer"
                        title={`以「${item.site.title}」为起点继续查相似站`}
                      >
                        <Radar className="h-3 w-3 text-primary shrink-0" />
                        <span>找相似</span>
                      </Button>
                    ) : (
                      <Button asChild size="sm" variant="outline" className="h-7 px-2 text-[11px] gap-1 whitespace-nowrap">
                        <Link
                          href={`/similar?q=${encodeURIComponent(host || item.site.title)}`}
                          title={`以「${item.site.title}」为起点继续查相似站`}
                        >
                          <Radar className="h-3 w-3 text-primary shrink-0" />
                          <span>找相似</span>
                        </Link>
                      </Button>
                    )}

                    <FavoriteButton
                      site={{
                        siteId: item.site.id,
                        title: item.site.title,
                        href: item.site.url,
                        icon: item.site.iconKey ?? undefined,
                        description: item.site.description ?? undefined,
                      }}
                    />

                    <button
                      type="button"
                      onClick={() =>
                        handlePinToCustom({
                          id: item.site.id,
                          title: item.site.title,
                          url: item.site.url,
                          iconKey: item.site.iconKey,
                        })
                      }
                      aria-pressed={isPinned}
                      title={isPinned ? '已固定到工作台收藏池，点击取消' : '固定到模块化工作台 DIY (/custom)'}
                      className={cn(
                        'inline-flex h-7 whitespace-nowrap items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors cursor-pointer',
                        isPinned
                          ? 'border-primary bg-primary/15 text-primary'
                          : 'border-border/70 bg-background text-muted-foreground hover:text-foreground',
                      )}
                    >
                      <Pin className="h-3 w-3 shrink-0" />
                      <span className="hidden sm:inline">{isPinned ? '已固定' : '工作台'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => toggleBreakdown(item.site.id)}
                      aria-expanded={isExpanded}
                      aria-label={isExpanded ? `收起 ${item.site.title} 相似度拆解` : `查看 ${item.site.title} 相似度拆解`}
                      className="inline-flex h-7 whitespace-nowrap items-center gap-0.5 rounded-md border border-border/70 bg-muted/40 px-2 text-[11px] text-muted-foreground hover:text-foreground cursor-pointer"
                    >
                      <span>拆解</span>
                      {isExpanded ? <ChevronUp className="h-3 w-3 shrink-0" /> : <ChevronDown className="h-3 w-3 shrink-0" />}
                    </button>
                  </div>
                </div>

                {/* 可展开：有效维度信号拆解 + 综合指数 + 差异特色标签 + 完整匹配依据 */}
                {isExpanded && (
                  <div className="mt-3 rounded-lg border border-border/60 bg-muted/30 p-3 space-y-2.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-foreground">综合匹配指数拆解</span>
                      <span className="font-mono font-bold text-primary">
                        {similarityTierLabel(item.similarityPercent)} · {item.similarityPercent}%
                      </span>
                    </div>
                    <div className={cn('grid grid-cols-2 gap-2.5', hasGraphSignal ? 'sm:grid-cols-5' : 'sm:grid-cols-4')}>
                      {activeBreakdownDims.map((dim) => {
                        const val = item.breakdown[dim.key]
                        return (
                          <div key={dim.key} className="space-y-1">
                            <div className="flex items-center justify-between text-[11px]">
                              <span className="text-muted-foreground">{dim.label}</span>
                              <span className="font-mono font-semibold text-foreground">{val}%</span>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-background">
                              <div className={cn('h-full rounded-full', dim.color)} style={{ width: `${val}%` }} />
                            </div>
                          </div>
                        )
                      })}
                    </div>
                    {uniqueTags.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-border/40 text-[11px]">
                        <span className="font-semibold text-foreground">相对特色（该站独有）：</span>
                        {uniqueTags.map((t) => (
                          <span key={t} className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-emerald-700 dark:text-emerald-300">
                            +{t}
                          </span>
                        ))}
                      </div>
                    )}
                    {(item.reasons ?? []).length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-border/40 text-[11px] text-muted-foreground">
                        <span className="font-semibold text-foreground">匹配依据：</span>
                        {(item.reasons ?? []).map((r, i) => (
                          <span key={i} className="rounded bg-background px-2 py-0.5 border border-border/50">
                            {r}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </li>
            )
          })}
        </ol>
      )}

      {/* 展开更多按钮 */}
      {filteredItems.length > visibleCount && (
        <div className="flex justify-center pt-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setVisibleCount((c) => c + 12)}
            className="h-9 px-5 text-xs font-semibold gap-1.5 cursor-pointer"
          >
            <span>展开更多相似站点（剩余 {filteredItems.length - visibleCount} 个）</span>
            <ChevronDown className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}

      {/* 免登录即时横评对比弹窗（按需懒加载，显著减小首屏打包体积） */}
      {vsOpen && (
        <SimilarCompareDialog
          open={vsOpen}
          onOpenChange={setVsOpen}
          target={target}
          vsItems={vsItems}
          externalRel={externalRel}
          copiedAction={copiedAction}
          onCopyVsShareLink={handleCopyVsShareLink}
          onCopyVsMarkdown={handleCopyVsMarkdown}
        />
      )}

      {/* 页面底部悬浮对比篮（滚动浏览多张卡片时随时一键开表横评） */}
      {vsItems.length > 0 && (
        <div
          data-testid="similar-floating-compare-dock"
          className="fixed bottom-20 sm:bottom-4 left-1/2 z-50 flex w-[calc(100vw-1.5rem)] max-w-2xl -translate-x-1/2 flex-wrap items-center justify-between gap-2 rounded-2xl border border-primary/40 bg-card/95 px-4 py-2.5 text-xs shadow-xl backdrop-blur-md"
        >
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <Scale className="h-4 w-4 text-primary shrink-0" aria-hidden />
            <span className="font-bold text-foreground">对比篮 ({vsItems.length + (target ? 1 : 0)})</span>
            {vsItems.map((item) => (
              <span
                key={item.site.id}
                className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2 py-0.5 text-[11px] font-medium text-foreground"
              >
                <span className="max-w-[96px] truncate">{item.site.title}</span>
                <button
                  type="button"
                  onClick={() => toggleVsPick(item.site.id)}
                  aria-label={`从对比篮移出 ${item.site.title}`}
                  className="text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setVsIds([])}
              className="text-[11px] text-muted-foreground hover:text-foreground cursor-pointer"
            >
              清空
            </button>
            <Button
              type="button"
              size="sm"
              onClick={() => setVsOpen(true)}
              className="h-8 rounded-xl bg-primary px-3 text-xs font-semibold text-primary-foreground hover:bg-primary/90 gap-1 cursor-pointer"
            >
              <Scale className="h-3.5 w-3.5" />
              <span>一键横评</span>
            </Button>
          </div>
        </div>
      )}
    </section>
  )
}
