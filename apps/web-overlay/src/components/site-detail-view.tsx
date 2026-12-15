'use client'

/**
 * 站点详情客户端岛（SiteDetailView）：完整信息 + 正交分面属性 + 强类型实体平替生态图谱 + 向量相似推荐。
 *
 * 由 `app/site/[id]/page.tsx` 服务端壳下发 id 与首屏 `initialSite` 后挂载。
 * 壳负责软 404 判定（hubGetProbe 确认不存在 → notFound()）与元信息；本岛
 * 只管渲染与交互——2026-10-21 从 page.tsx 整体抽出，交互代码原样保留。
 * 有 initialSite 时首屏不再重复请求（SSR 直出 `<h1>` 与正文），重试仍走客户端。
 *
 * 核心能力：
 * 1. 核心站点展板：Favicon、巡检状态、点击频次、外链与一键复制
 * 2. 正交分面属性胶囊：价格模型（免费/开源/商业）、支持平台、架构形态与语言
 * 3. 强类型实体知识图谱：对标平替 (Alternative)、生态搭配 (Complementary) 与上下游依赖 (Upstream)
 * 4. 向量相似推荐：基于嵌入向量 KNN 的相关站点发现
 */

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Container } from '@/components/ui/container'
import { FavoriteButton } from '@/components/favorite-button'
import { Footer } from '@/components/footer'
import { Button } from '@/components/ui/button'
import { tagSlug } from '@/lib/seo/tag-slug'
import {
  ExternalLink,
  Copy,
  Check,
  CheckSquare,
  Square,
  Sparkles,
  Activity,
  AlertTriangle,
  ArrowRight,
  GitFork,
  Boxes,
  LayoutGrid,
  ShieldCheck,
  Tag,
  DollarSign,
  Laptop,
  Box,
  Globe,
  Layers,
  X,
  MonitorPlay,
  FileText,
  Flag,
  Loader2,
  RefreshCw,
  type LucideIcon,
} from 'lucide-react'
import { probeSiteLatency, type PingResult } from '@/lib/site-ping'
import { fetchSite, fetchSimilar, fetchSimilarByTags } from '@/lib/navhub-api/catalog'
import { buildFacetChips, siteSourceLabel } from '@/lib/site-facets'
import { fetchSiteRelations, fetchSiteCollections, fetchSiteHealthHistory, fetchSiteAlternatives, type HubCollection, type HealthCheckPoint } from '@/lib/navhub-api/collections'
import type { HubSite, HubSiteRelation } from '@/lib/navhub-api/types'
import { useFavorites } from '@/hooks/useFavorites'
import {
  buildCompareHref,
  mergeCompareCandidates,
  MAX_COMPARE_SITES,
  type CompareSelectionEntry,
} from '@/lib/compare'
import { CompareTray, useCompareSelection } from '@/components/compare-tray'
import { EmptyState } from '@/components/ui/empty-state'
import { describeDegrade, type DegradeNotice } from '@/lib/degrade'
import { copyText } from '@/lib/clipboard'
import { useCopyFeedback } from '@/hooks/use-copy-feedback'
import { HubDegradedNotice } from '@/components/hub-degraded-notice'
import { SiteFavicon } from '@/components/site-favicon'
import { SiteOutboundLink } from '@/components/site-outbound-link'
import { getIdentity } from '@/lib/identity'
import { reportClick } from '@/lib/navhub-api/search'
import { recordOfflineVisit } from '@/lib/offline-recent'
import { SiteScreenshot } from '@/components/site-screenshot'
import { SiteDecisionKit } from '@/components/site-decision-kit'
import { SitePromptTemplates } from '@/components/site-prompt-templates'
// 深引用而不是包根：@navhub/core 的 index 桶会导出 password.ts（import node:crypto），
// 客户端组件从包根取任何一个函数，都会把整桶连同 crypto-browserify 垫片（约 403KB）打进首屏 chunk。
// 这里只需要 facets 里的 getFacetOptionLabel，走 ./facets 子路径导出（packages/core 已声明）。
import { getFacetOptionLabel } from '@navhub/core/facets'
import type { SiteDecision } from '@/lib/site-decision'
import { healthDotClass, healthPillClass, isBotBlockStatus, siteHealthState, siteHealthTitle } from '@/lib/site-health'
import { buildDeadLinkWaybackUrl } from '@/lib/dead-link'
import { safeHref } from '@/lib/safe-url'
import { cn } from '@/lib/utils'
import { useSiteViewModel } from '@/components/site-view-context'
import { SaveAnnotationPanel } from '@/components/save-annotation-panel'
import { SimilarSitesExplorer } from '@/components/similar-sites-explorer'
import { externalLinkRelAttr } from '@/lib/site-settings'
import { useToast } from '@/components/ui/use-toast'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  reportSiteIssue,
  SITE_REPORT_KINDS,
  SITE_REPORT_KIND_LABELS,
  type SiteReportKind,
} from '@/lib/site-report'

const RELATION_TYPE_LABEL: Record<string, { label: string; color: string; bg: string }> = {
  alternative: {
    label: '对标平替',
    color: 'text-amber-700 dark:text-amber-300',
    bg: 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800',
  },
  complementary: {
    label: '生态搭配',
    color: 'text-indigo-700 dark:text-indigo-300',
    bg: 'bg-indigo-50 dark:bg-indigo-950/40 border-indigo-200 dark:border-indigo-800',
  },
  ecosystem: {
    label: '同技术生态',
    color: 'text-blue-700 dark:text-blue-300',
    bg: 'bg-blue-50 dark:bg-blue-950/40 border-blue-200 dark:border-blue-800',
  },
  part_of: {
    label: '套件组件',
    color: 'text-purple-700 dark:text-purple-300',
    bg: 'bg-purple-50 dark:bg-purple-950/40 border-purple-200 dark:border-purple-800',
  },
  upstream: {
    label: '核心依赖',
    color: 'text-rose-700 dark:text-rose-300',
    bg: 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800',
  },
  mirror: {
    label: '镜像分流',
    color: 'text-cyan-700 dark:text-cyan-300',
    bg: 'bg-cyan-50 dark:bg-cyan-950/40 border-cyan-200 dark:border-cyan-800',
  },
  related: {
    label: '关联项目',
    color: 'text-gray-700 dark:text-gray-300',
    bg: 'bg-gray-50 dark:bg-gray-950/40 border-gray-200 dark:border-gray-800',
  },
}

const FACET_LABELS: Record<string, { label: string; icon: LucideIcon }> = {
  access: { label: '访问', icon: Globe },
  pricing: { label: '收费', icon: DollarSign },
  platform: { label: '平台', icon: Laptop },
  form: { label: '形态', icon: Box },
  lang: { label: '语言', icon: Globe },
  language: { label: '语言', icon: Globe },
  scene: { label: '场景', icon: Tag },
}

const HUMAN_FACET_FALLBACK: Record<string, Record<string, string>> = {
  access: {
    cn_direct: '国内直连',
    overseas: '需海外网络',
    proxy_needed: '需海外网络',
  },
  lang: {
    zh: '中文友好',
    en: '英文界面',
    multilingual: '多语言',
  },
  pricing: {
    free: '基础免费',
    freemium: '免费增值',
    open_source: '开源免费',
    paid: '商业付费',
  },
  scene: {
    efficiency: '办公效率',
    office: '办公效率',
    dev: '开发编程',
    ai: 'AI 智能',
    design: '设计创意',
    content: '内容创作',
    writing: '写作创作',
    research: '学术调研',
    study: '学习科研',
    media: '影音娱乐',
    life: '生活实用',
  },
}

/** 将数据库原始分面枚举译为人话标签，过滤未知项与非开发类目里误标的 scene:dev */
function formatHumanFacets(
  facets: Record<string, string[]> | undefined,
  categorySlug?: string | null,
): Array<{ key: string; icon: LucideIcon; text: string }> {
  if (!facets) return []
  const isDevCategory = /(dev|code|backend|frontend|cloud|infra|ops|algo|security|ai-coding|github)/i.test(
    categorySlug ?? '',
  )
  const out: Array<{ key: string; icon: LucideIcon; text: string }> = []
  const seenText = new Set<string>()

  const priorityOrder = ['access', 'pricing', 'lang', 'language', 'platform', 'form', 'scene']
  const keys = [
    ...priorityOrder.filter((k) => k in facets),
    ...Object.keys(facets).filter((k) => !priorityOrder.includes(k)),
  ]

  for (const fKey of keys) {
    const vals = facets[fKey]
    if (!Array.isArray(vals)) continue
    const fMeta = FACET_LABELS[fKey] || { label: fKey, icon: Tag }
    for (const raw of vals) {
      const v = String(raw).trim()
      if (!v || v === 'unknown') continue
      if (fKey === 'scene' && v === 'dev' && !isDevCategory) continue
      const normalizedKey = fKey === 'lang' ? 'language' : fKey
      const human =
        HUMAN_FACET_FALLBACK[fKey]?.[v] ??
        getFacetOptionLabel(normalizedKey, v) ??
        v
      // 避免把未翻译的原始英文枚举（如 cn_direct）裸露给用户
      if (/^[a-z]+_[a-z_]+$/.test(human)) continue
      if (seenText.has(human)) continue
      seenText.add(human)
      out.push({ key: `${fKey}_${v}`, icon: fMeta.icon, text: human })
    }
  }
  return out.slice(0, 6)
}

/** 域名：解析失败就原样返回，绝不因为脏 URL 把整页打挂 */
function safeHostname(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

/** 档案里的日期：缺失/非法时间戳返回 null，由调用方决定整行不渲染 */
function formatArchiveDay(ts: number | null | undefined): string | null {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return null
  try {
    return new Date(ts).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' })
  } catch {
    return null
  }
}

/**
 * 收录时长（天）。未来时间戳与非法值一律返回 null：
 * 种子数据里出现过「更新时间在未来」的脏行，直接减会得到负数，写进正文就是错的。
 */
/**
 * 健康历史 sparkline：把最近 N 次巡检画成一条折线。
 * ok=true 的点画在顶部（绿），false 画在底部（琥珀）。
 * 少于 2 个点不渲染（单点画不出趋势，反而会让人误以为有数据）。
 */
function HealthSparkline({ checks }: { checks: HealthCheckPoint[] }) {
  if (checks.length < 2) return null
  const width = 120
  const height = 32
  const stepX = width / (checks.length - 1)
  const okY = 5
  const badY = height - 5
  const linePath =
    'M' + checks.map((c, i) => `${(i * stepX).toFixed(1)},${c.ok ? okY : badY}`).join(' L')
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="inline-block align-middle"
      role="img"
      aria-label={`最近 ${checks.length} 次巡检，${checks.filter((c) => c.ok).length} 次正常`}
    >
      <path d={linePath} fill="none" stroke="currentColor" strokeWidth={1.5} className="text-muted-foreground" />
      {checks.map((c, i) => (
        <circle key={i} cx={i * stepX} cy={c.ok ? okY : badY} r={2} fill={c.ok ? '#10b981' : '#f59e0b'} />
      ))}
    </svg>
  )
}

/**
 * 站点详情页：站点信息、相关站点、对比挑选与举报。
 * @param id 站点 id
 * @param initialSite 服务端直出的站点
 * @param initialRelated 初始相关站点
 * @param category 所属分类
 * @param canLinkCategory 是否可链到分类
 * @param categoryCount 分类下站点数
 * @param relatedScope 相关范围
 * @param relatedLabel 相关区标签
 * @returns 站点详情页
 */
export function SiteDetailView({
  id,
  initialSite = null,
  initialDecision = null,
  initialRelated = [],
  initialHealthHistory = [],
  category = null,
  canLinkCategory = false,
  categoryCount = 0,
  relatedScope = 'category',
  relatedLabel = null,
  relatedCategory = null,
  breadcrumb = null,
  archivedForDays: serverArchivedForDays = null,
}: {
  id: string
  initialSite?: HubSite | null
  /** 决策五件套数据（服务端下发，首屏直出；null=取数失败，格子明说取不到） */
  initialDecision?: SiteDecision | null
  /** 同分类站点（服务端下发，SSR 输出 /site 内链） */
  initialRelated?: HubSite[]
  category?: { id: string; slug: string; title: string } | null
  /** 分类站点数达标才链分类页——薄分类路由是 404 */
  canLinkCategory?: boolean
  categoryCount?: number
  /** 相关站点的取数范围：相似标签 / 本分类 / 父分类子树 / 全站兜底 */
  relatedScope?: 'similar' | 'category' | 'parent' | 'more'
  /** 相关范围对应的分类名（全站兜底时为 null） */
  relatedLabel?: string | null
  /** 「浏览全部」入口：只有站点数达标的相关分类才有公开页 */
  relatedCategory?: { slug: string; title: string; count: number } | null
  /** 服务端渲染的可见面包屑 + BreadcrumbList JSON-LD */
  breadcrumb?: ReactNode
  /** 收录天数：服务端 'use cache'（1 小时一档）算好下发，客户端渲染期不读时钟 */
  archivedForDays?: number | null
  /**
   * 健康历史（sparkline）：服务端直出。
   * 此前由客户端异步拉取，在移动端 390px 下这条 120×32 的火花线插入时会把
   * 徽标行挤成两行，把截图区与按钮栏整体顶下去 40px（实测 CLS 0.098，
   * 来源就是这个插入动作）。改由服务端随首屏下发后，首帧布局即终态。
   */
  initialHealthHistory?: HealthCheckPoint[]
}) {
  const externalRel = externalLinkRelAttr(useSiteViewModel()?.externalLinkRel)
  // A8 访问历史：详情页出站点击上报（Button asChild 的锚点走内联 handler，
  // 普通锚点走 SiteOutboundLink；两者同口径写本机最近访问 + 服务端点击事件）。
  const reportVisit = (id: string, title: string, href: string, icon?: string | null) => {
    recordOfflineVisit({ id, title, href, icon: icon ?? undefined })
    reportClick(id, getIdentity())
  }
  const router = useRouter()
  const favorites = useFavorites()
  const [site, setSite] = useState<HubSite | null>(initialSite)
  const [similar, setSimilar] = useState<HubSite[]>([])
  /** 共享标签相似（对照候选；与服务端相关区同源，不用 KNN 版 fetchSimilar） */
  const [similarByTags, setSimilarByTags] = useState<HubSite[]>([])
  /**
   * U-7 对照勾选：选择态存本机（跨页保留，匿名可用）。comparePicked 是
   * 选择态里除本站外的已选候选；本站在首次勾选候选时一并加入选择态。
   */
  const { selection: compareSelection, toggle: toggleCompareSelectionEntry } = useCompareSelection()
  const comparePicked = compareSelection.filter((e) => e.id !== id).map((e) => e.id)
  const [comparePickNote, setComparePickNote] = useState<string | null>(null)
  const [relations, setRelations] = useState<HubSiteRelation[]>([])
  const [collections, setCollections] = useState<Array<HubCollection & { collectionNote: string | null }>>([])
  /** 关系网络降级：中枢不可用时 relations 静默为空，需与「确实没有关系」区分 */
  const [relationsDegraded, setRelationsDegraded] = useState(false)
  /** 健康历史（详情页健康趋势 sparkline 用）：服务端直出，首帧即终态 */
  const [healthHistory, setHealthHistory] = useState<HealthCheckPoint[]>(initialHealthHistory)
  /** 死链时的替代推荐回退（relations 无 alternative 时启用） */
  const [alternativesFallback, setAlternativesFallback] = useState<HubSite[]>([])
  const [loading, setLoading] = useState(!initialSite)
  const [notFound, setNotFound] = useState(false)
  const { copyFeedback, reportCopy } = useCopyFeedback()
  const { copyFeedback: mdCopyFeedback, reportCopy: reportMdCopy } = useCopyFeedback()
  /** 纠错上报（升级第 10 条）：弹窗状态放顶层，三个 early return 之前声明 */
  const { toast } = useToast()
  const [reportOpen, setReportOpen] = useState(false)
  const [reportKinds, setReportKinds] = useState<SiteReportKind[]>([])
  const [reportDetail, setReportDetail] = useState('')
  const [reportContact, setReportContact] = useState('')
  const [reportSubmitting, setReportSubmitting] = useState(false)
  const [reportError, setReportError] = useState<string | null>(null)

  // 复制站点引用 Markdown：标题链接 + 简介
  const handleCopyMarkdown = async () => {
    if (!site?.url || !site?.title) return
    const desc = site.description ? ` - ${site.description.trim()}` : ''
    const citation = `[${site.title.trim()}](${site.url.trim()})${desc}`
    const result = await copyText(citation)
    reportMdCopy(result)
  }
  const [notice, setNotice] = useState<DegradeNotice | null>(null)
  const [reloadToken, setReloadToken] = useState(0)

  // 触发站点数据重载：reloadToken +1
  const reload = () => setReloadToken((n) => n + 1)

  const [relatedVideos, setRelatedVideos] = useState<any[]>([])
  const [, setLoadingVideos] = useState(true)

  useEffect(() => {
    if (!site?.title) return
    const ctrl = new AbortController()
    const q = site.title.trim()
    fetch(`/api/videos?q=${encodeURIComponent(q)}&limit=3&compact=1`, { signal: ctrl.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (ctrl.signal.aborted) return
        if (data && Array.isArray(data.videos)) {
          setRelatedVideos(data.videos)
        }
        setLoadingVideos(false)
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setLoadingVideos(false)
      })
    return () => ctrl.abort()
  }, [site?.title])

  const [livePing, setLivePing] = useState<PingResult | null>(null)
  const [pinging, setPinging] = useState(false)
  const pingCtrlRef = useRef<AbortController | null>(null)

  // 切站/卸载时取消在途测速，避免旧站延迟结果写进新站页面
  useEffect(() => () => pingCtrlRef.current?.abort(), [id])

  // 测站点实时延迟：进行中重复点击忽略
  const handleLivePing = async () => {
    if (!site?.url || pinging) return
    const ctrl = (pingCtrlRef.current = new AbortController())
    setPinging(true)
    try {
      const res = await probeSiteLatency(site.url, 4500, ctrl.signal)
      if (!ctrl.signal.aborted) setLivePing(res)
    } finally {
      if (!ctrl.signal.aborted) setPinging(false)
    }
  }

  // 复制站点地址：只有真的写入成功才显示「已复制」
  const handleCopyUrl = async () => {
    if (!site?.url) return
    // 只有真的写入成功才显示「已复制」；失败要看得见（见 lib/clipboard.ts）
    const result = await copyText(site.url)
    reportCopy(result)
  }

  // 加载站点主数据（服务端已下发且未点重试时跳过，避免首屏重复请求）
  useEffect(() => {
    if (!id) return
    if (initialSite && reloadToken === 0) return
    const ctrl = new AbortController()
    let failed = false
    setLoading(true)
    setNotFound(false)
    setNotice(null)
    void fetchSite(id, (error) => {
      failed = true
      if (!ctrl.signal.aborted) setNotice(describeDegrade(error, '站点数据'))
    }, ctrl.signal).then((s) => {
      if (ctrl.signal.aborted) return
      setSite(s)
      if (!s && !failed) setNotFound(true)
      setLoading(false)
    })
    return () => ctrl.abort()
  }, [id, reloadToken, initialSite])

  // 加载 KNN 相似站点
  useEffect(() => {
    if (!id || !site) return
    const ctrl = new AbortController()
    void fetchSimilar(id, 6, (error) => {
      if (!ctrl.signal.aborted) setNotice(describeDegrade(error, '相似推荐'))
    }, ctrl.signal).then((s) => {
      if (!ctrl.signal.aborted) setSimilar(s)
    })
    return () => ctrl.abort()
  }, [id, site, reloadToken])

  // 加载共享标签相似站点（对照候选；服务端 /similar，与服务端相关区同源，不用 KNN 版）
  useEffect(() => {
    if (!id || !site) return
    const ctrl = new AbortController()
    void fetchSimilarByTags(id, 6, (error) => {
      if (!ctrl.signal.aborted) setNotice(describeDegrade(error, '相似推荐'))
    }, ctrl.signal).then((s) => {
      if (!ctrl.signal.aborted) setSimilarByTags(s)
    })
    return () => ctrl.abort()
  }, [id, site, reloadToken])

  // 加载强类型实体关系网络 (Alternative / Complementary / Upstream 等)
  useEffect(() => {
    if (!id || !site) return
    const ctrl = new AbortController()
    let failed = false
    void fetchSiteRelations(id, () => {
      failed = true
    }, ctrl.signal).then((res) => {
      if (ctrl.signal.aborted) return
      setRelationsDegraded(failed)
      if (res?.all) setRelations(res.all)
    })
    return () => ctrl.abort()
  }, [id, site, reloadToken])

  // 加载站点健康历史（详情页健康趋势 sparkline）
  // 服务端已下发时不再补拉：这条异步补拉正是移动端 CLS 0.098 的来源
  // （火花线晚到 1.9s 插入，把徽标行挤成两行）。仅在服务端没给数据时兜底。
  useEffect(() => {
    if (!id || !site) return
    if (initialHealthHistory.length > 0) return
    const ctrl = new AbortController()
    void fetchSiteHealthHistory(id, 30, undefined, ctrl.signal).then((checks) => {
      if (!ctrl.signal.aborted) setHealthHistory(checks)
    })
    return () => ctrl.abort()
  }, [id, site, reloadToken, initialHealthHistory.length])

  // 死链时的替代推荐回退：站点非 active 时，用 /api/rank/alternatives 补替代
  // （relations 只覆盖人工/AI 标注过的站点，死链站点常常没有关系，此前是死链孤页）
  useEffect(() => {
    if (!id || !site) return
    if (site.status === 'active') {
      setAlternativesFallback([])
      return
    }
    const ctrl = new AbortController()
    void fetchSiteAlternatives(id, 6, undefined, ctrl.signal).then((alts) => {
      if (!ctrl.signal.aborted) setAlternativesFallback(alts)
    })
    return () => ctrl.abort()
  }, [id, site, reloadToken])

  // 加载收录该站点的精选专题
  useEffect(() => {
    if (!id || !site) return
    const ctrl = new AbortController()
    void fetchSiteCollections(id, undefined, ctrl.signal).then((cols) => {
      if (!ctrl.signal.aborted) setCollections(cols ?? [])
    })
    return () => ctrl.abort()
  }, [id, site, reloadToken])

  if (loading) {
    return (
      <Container as="main" id="main-content">
        <div
          aria-busy="true"
          aria-live="polite"
          aria-label="正在加载站点详情"
          className="py-6 sm:py-10 max-w-4xl mx-auto space-y-6"
        >
          <span className="sr-only">加载站点详情中…</span>
          <div className="h-8 w-40 rounded-lg bg-muted/60 animate-pulse" />
          <div className="rounded-2xl border border-border/70 bg-card/50 p-6 sm:p-8 space-y-6 animate-pulse">
            <div className="flex flex-col sm:flex-row items-start gap-5">
              <div className="h-16 w-16 rounded-2xl bg-muted shrink-0" />
              <div className="flex-1 space-y-3 w-full">
                <div className="h-7 w-1/2 rounded bg-muted" />
                <div className="h-4 w-full rounded bg-muted" />
                <div className="h-4 w-4/5 rounded bg-muted" />
                <div className="flex flex-wrap gap-2 pt-1">
                  <div className="h-6 w-20 rounded-full bg-muted" />
                  <div className="h-6 w-24 rounded-full bg-muted" />
                  <div className="h-6 w-16 rounded-full bg-muted" />
                </div>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <div className="h-9 w-28 rounded-xl bg-muted" />
              <div className="h-9 w-24 rounded-xl bg-muted" />
              <div className="h-9 w-20 rounded-xl bg-muted" />
            </div>
          </div>
          <div className="rounded-2xl border border-border/70 bg-card/50 p-5 space-y-3 animate-pulse">
            <div className="h-5 w-32 rounded bg-muted" />
            <div className="h-4 w-full rounded bg-muted" />
            <div className="h-4 w-5/6 rounded bg-muted" />
          </div>
        </div>
      </Container>
    )
  }

  if (!site && notice) {
    return (
      <Container as="main" id="main-content">
        <div className="py-20 text-center space-y-5 max-w-md mx-auto">
          <p className="text-muted-foreground text-sm">暂时无法加载该站点详情</p>
          <HubDegradedNotice notice={notice} onRetry={reload} incompleteHint={false} />
          <Button asChild variant="outline" size="sm" className="text-xs">
            <Link href="/">返回主站首页</Link>
          </Button>
        </div>
      </Container>
    )
  }

  if (notFound || !site) {
    return (
      <Container as="main" id="main-content">
        <div className="py-20 max-w-md mx-auto">
          <EmptyState
            icon={Globe}
            iconTone="muted"
            title="站点不存在或已被收录源清理"
            description="这条收录可能已从数据源下架；如果链接来自收藏夹，可以回到主页重新搜索同名站点。"
            action={
              <Button asChild variant="outline" size="sm" className="text-xs">
                <Link href="/">返回主站首页</Link>
              </Button>
            }
          />
        </div>
      </Container>
    )
  }

  const alternatives = relations.filter((r) => r.relationType === 'alternative')
  const ecosystemRelations = relations.filter((r) =>
    ['complementary', 'ecosystem', 'part_of'].includes(r.relationType),
  )

  /** 本站是否已在本机对比选择态里（首次勾选候选时一并加入） */
  const selfInCompareSelection = compareSelection.some((e) => e.id === id)
  /** 有效已选数：本站未入选时按「本站待加入」计 1 席（pick 栏文案口径） */
  const compareEffectiveCount = selfInCompareSelection
    ? compareSelection.length
    : compareSelection.length + 1
  /** 相关区候选：服务端相关区 ∪ 共享标签 /similar，按序去重、排除本站 */
  // 客户端标签相似只补位到服务端同口径上限（6），不整表追加：
  // 否则同分类排满后还会跟上一串宽标签命中的异类站（2026-12-12 手机端复测）
  const relatedCandidates = mergeCompareCandidates(id, initialRelated, similarByTags).slice(0, 6)

  // 勾选 / 取消对比候选：超上限时提示原因
  /** 候选 id → 选择态条目（相关区/平替区/死链兜底平替区三路同源） */
  const compareCandidateEntry = (candidateId: string): CompareSelectionEntry | null => {
    const related = relatedCandidates.find((c) => c.id === candidateId)
    if (related) return { id: related.id, title: related.title, url: related.url }
    const alt = alternatives.find((r) => r.targetSiteId === candidateId)
    if (alt?.targetSiteId) return { id: alt.targetSiteId, title: alt.targetTitle, url: alt.targetUrl }
    const fallback = alternativesFallback.find((c) => c.id === candidateId)
    if (fallback) return { id: fallback.id, title: fallback.title, url: fallback.url }
    return null
  }

  const handleToggleComparePick = (candidateId: string) => {
    const entry = compareCandidateEntry(candidateId)
    if (!entry) return
    if (compareSelection.some((e) => e.id === candidateId)) {
      toggleCompareSelectionEntry(entry)
      setComparePickNote(null)
      return
    }
    // 容量预检：本站未入选时本次要占 2 席（本站+候选），超限不加入并明说
    const needed = (selfInCompareSelection ? 0 : 1) + 1
    if (compareSelection.length + needed > MAX_COMPARE_SITES) {
      setComparePickNote(`一次最多对比 ${MAX_COMPARE_SITES} 个站点（含本站），请先取消一个再选。`)
      return
    }
    if (!selfInCompareSelection && site) {
      toggleCompareSelectionEntry({ id, title: site.title, url: site.url })
    }
    toggleCompareSelectionEntry(entry)
    setComparePickNote(null)
  }

  // 去对比页：未选任何候选不跳转
  const handleGoCompare = () => {
    if (compareEffectiveCount < 2) return
    if (!selfInCompareSelection) {
      if (compareSelection.length >= MAX_COMPARE_SITES) {
        setComparePickNote(`一次最多对比 ${MAX_COMPARE_SITES} 个站点（含本站），请先取消一个再选。`)
        return
      }
      if (site) toggleCompareSelectionEntry({ id, title: site.title, url: site.url })
      router.push(buildCompareHref([id, ...compareSelection.map((e) => e.id)]))
      return
    }
    router.push(buildCompareHref(compareSelection.map((e) => e.id)))
  }

  // 平滑滚到相关站点区
  const scrollToRelated = () => {
    document.getElementById('related-sites-heading')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  /**
   * N7：相关区（滚动目标）实际存在的条件，与下方相关区渲染条件同源
   * （relatedCandidates.length > 0 || (category && canLinkCategory)）。
   * 档案里的「可横向对比」按钮只在它为真时出现——目标缺失时不再静默无操作。
   */
  const hasRelatedSection = relatedCandidates.length > 0 || Boolean(category && canLinkCategory)

  /**
   * N5：pick 栏（已选 N/4 / 去对比 / 超限提示）抽成共享渲染函数。
   * 相关区、平替区、死链兜底平替区三处共用同一份，避免平替区选完要穿过
   * 生态、专题、相关区 4 个区块才能找到出口。
   */
  const renderComparePickBar = () => (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-xs">
      <span className="text-muted-foreground">本站已加入对比，再选 1–3 个同类站点（共 2–4 个，不用登录）</span>
      <span className="font-semibold text-primary">已选 {compareEffectiveCount}/4</span>
      <Button
        size="sm"
        variant="outline"
        className="h-7 text-xs"
        disabled={compareEffectiveCount < 2}
        onClick={handleGoCompare}
        title={
          compareEffectiveCount < 2
            ? '先勾选 1–3 个同类站点，再去对比'
            : '并排对照本站与选中的同类站点'
        }
      >
        去对比
      </Button>
      {comparePickNote && (
        <span role="alert" className="text-destructive-text">
          {comparePickNote}
        </span>
      )}
    </div>
  )

  // 分面胶囊：只渲染受控词表内的键与值，未知一律隐藏（原始枚举不直出）
  const facetChips = buildFacetChips(site.facets)
  const healthState = siteHealthState(site.health)
  // 反爬状态（401/403/429）不等于站点下线：详情页只报 HTTP 码会被读成「打不开」，
  // 这一句把「我们被拒绝」和「站点不可用」分开（口径与 /search 的 broken 分区一致）。
  const botBlocked = isBotBlockStatus(site.health?.httpStatus)

  // 收录档案用的事实值：只在有真实时间戳时渲染，缺失就整行不出现，
  // 不用「未知 / --」占位（占位符会把缺失数据伪装成已核实）。
  const createdDay = formatArchiveDay(site.createdAt)
  const checkedDay = formatArchiveDay(site.health?.lastCheckedAt)
  const archivedForDays = serverArchivedForDays
  // 条目来源白名单（未知自由值如 navsphere 整行隐藏，见 lib/site-facets）
  const sourceLabel = siteSourceLabel(site.source)

  const isDeadLink = site.status === 'broken' || (livePing && livePing.quality === 'unreachable')
  // 死链恢复的 Wayback 链接定向到「收录时刻」最近的快照（research #4）：
  // 用户看到的是收录时样子的页面，而不是站下线/改版后的最新快照。
  // 没有收录时间时回落到 `*`（最新快照）。
  const waybackUrl = buildDeadLinkWaybackUrl(site.url, site.createdAt)

  /** 纠错上报：打开弹窗时默认勾选（已确认死链的站默认勾「链接打不开」） */
  const openReportDialog = () => {
    setReportKinds(isDeadLink ? ['dead-link'] : [])
    setReportDetail('')
    setReportContact('')
    setReportError(null)
    setReportOpen(true)
  }

  // 勾选 / 取消举报类型
  const toggleReportKind = (kind: SiteReportKind) => {
    setReportKinds((prev) =>
      prev.includes(kind) ? prev.filter((k) => k !== kind) : [...prev, kind],
    )
  }

  /** 提交失败时弹窗不关、文字保留、原地给诚实报错；成功才 toast 并关闭 */
  const submitReport = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!site || reportSubmitting) return
    setReportSubmitting(true)
    setReportError(null)
    try {
      await reportSiteIssue({
        siteId: site.id,
        kinds: reportKinds,
        detail: reportDetail,
        contact: reportContact || undefined,
        source: 'site-detail',
      })
      setReportOpen(false)
      toast({ title: '已收到，谢谢', description: '我们会人工复核后修正。' })
    } catch (err) {
      setReportError(err instanceof Error ? err.message : '提交失败，请稍后再试')
    } finally {
      setReportSubmitting(false)
    }
  }

  return (
    <Container as="main" id="main-content">
      <div className="py-6 sm:py-10 max-w-4xl mx-auto space-y-8">
        {/* 面包屑：服务端渲染（可见 DOM 与 BreadcrumbList 同源） */}
        {breadcrumb}

        {/* 降级提示 */}
        {notice && <HubDegradedNotice notice={notice} onRetry={reload} />}

        {/* 第 1 屏：15 秒左右双栏决策卡（左 65% 决策+主 CTA 首屏直达，右 35% 紧凑 16:10 预览+点击放大） */}
        <div
          data-testid="site-hero-decision-card"
          className="relative overflow-hidden rounded-2xl border border-border/70 glass-surface market-hero subtle-mesh p-5 sm:p-7 shadow-xs"
        >
          <div aria-hidden className="pointer-events-none absolute -right-12 -top-12 w-64 h-64 bg-primary/10 rounded-full blur-3xl" />
          <div aria-hidden className="mt-0! pointer-events-none absolute -left-20 bottom-0 w-48 h-48 bg-sky-info/10 rounded-full blur-3xl" />

          <div className="relative z-10 grid grid-cols-1 lg:grid-cols-[minmax(0,1.6fr)_minmax(260px,1fr)] gap-6 items-start">
            {/* 左侧决策区：标题、一句话定位、人话 4 维门槛徽章与首屏主 CTA */}
            <div className="min-w-0 space-y-4">
              <div className="flex items-start gap-4">
                <div className="flex-shrink-0 w-14 h-14 sm:w-16 sm:h-16 rounded-2xl bg-muted/60 border border-border/60 p-2 flex items-center justify-center overflow-hidden shadow-2xs">
                  <SiteFavicon
                    title={site.title}
                    url={site.url}
                    icon={site.iconKey ?? undefined}
                    eager
                    className="w-full h-full object-contain rounded-xl"
                  />
                </div>
                <div className="flex-1 min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-foreground">
                      {site.title}
                    </h1>
                    {healthState && (
                      <span
                        className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full font-mono text-xs border ${healthPillClass(healthState)}`}
                        title={siteHealthTitle(site.health) ?? '服务端最新巡检结果'}
                      >
                        <span className={cn('w-2 h-2 rounded-full', healthDotClass(healthState))} />
                        <span>{healthState.label}</span>
                      </span>
                    )}
                    {healthHistory.length >= 2 && (
                      <HealthSparkline checks={healthHistory} />
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <SiteOutboundLink
                      siteId={site.id}
                      href={safeHref(site.url)}
                      title={site.title}
                      icon={site.iconKey ?? undefined}
                      rel={externalRel}
                      className="inline-block min-h-6 py-0.5 text-xs sm:text-sm text-primary hover:underline break-all font-mono"
                    >
                      {site.url}
                    </SiteOutboundLink>
                    <button
                      onClick={handleCopyUrl}
                      aria-label={
                        copyFeedback.state === 'copied'
                          ? '已复制链接'
                          : copyFeedback.state === 'failed'
                            ? '复制失败，请手动选中链接复制'
                            : '复制链接'
                      }
                      title={
                        copyFeedback.state === 'copied'
                          ? '已复制'
                          : copyFeedback.state === 'failed'
                            ? `复制失败：${copyFeedback.reason}`
                            : '复制链接'
                      }
                      className={cn(
                        'text-muted-foreground hover:text-foreground p-1.5 rounded-md hover:bg-muted transition-colors cursor-pointer',
                        copyFeedback.state === 'failed' && 'text-destructive-text hover:text-destructive-text',
                      )}
                    >
                      {copyFeedback.state === 'copied' ? (
                        <Check className="w-3.5 h-3.5 text-success-foreground" />
                      ) : copyFeedback.state === 'failed' ? (
                        <X className="w-3.5 h-3.5 text-destructive-text" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span role="status" className="sr-only">
                        {copyFeedback.reason ?? ''}
                      </span>
                    </button>
                  </div>
                </div>
              </div>

              {site.description && (
                <p className="text-xs sm:text-sm text-muted-foreground leading-relaxed">
                  {site.description}
                </p>
              )}

              {/* 人话化门槛徽章 + 本机测速胶囊（严禁暴露数据库枚举 key 与未翻译英文值） */}
              <div className="flex flex-wrap items-center gap-1.5" data-testid="site-human-facets">
                {humanFacets.map((f) => {
                  const FIcon = f.icon
                  return (
                    <span
                      key={f.key}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium bg-background/85 text-foreground border border-border/70 shadow-2xs"
                    >
                      <FIcon className="w-3 h-3 text-muted-foreground shrink-0" aria-hidden />
                      <span>{f.text}</span>
                    </span>
                  )
                })}
                <button
                  type="button"
                  onClick={handleLivePing}
                  disabled={pinging}
                  className="inline-flex min-h-6 items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-mono border border-border/70 bg-background/80 hover:bg-muted/70 transition-colors text-muted-foreground hover:text-foreground cursor-pointer"
                  title={
                    livePing?.error
                      ? `${livePing.error}（点击重新测速）`
                      : '点击由浏览器向该站点发起实时轻量握手，测试您当前网络直连延迟'
                  }
                >
                  {pinging ? (
                    <>
                      <Loader2 className="w-3 h-3 animate-spin text-primary" />
                      <span>测速中…</span>
                    </>
                  ) : livePing ? (
                    <>
                      <span
                        className={cn(
                          'w-2 h-2 rounded-full',
                          livePing.quality === 'fast' && 'bg-success',
                          livePing.quality === 'normal' && 'bg-info',
                          livePing.quality === 'slow' && 'bg-pinned',
                          livePing.quality === 'restricted' && 'bg-muted-foreground',
                          livePing.quality === 'unreachable' && 'bg-destructive',
                        )}
                      />
                      <span
                        className={
                          livePing.reachable
                            ? 'text-foreground font-medium'
                            : livePing.quality === 'restricted'
                              ? 'text-muted-foreground font-medium'
                              : 'text-destructive-text font-medium'
                        }
                      >
                        本机实测: {livePing.label}
                      </span>
                      <RefreshCw className="w-2.5 h-2.5 ml-0.5 opacity-60 hover:opacity-100" />
                    </>
                  ) : (
                    <>
                      <Activity className="w-3 h-3 text-muted-foreground" />
                      <span>本机测速</span>
                    </>
                  )}
                </button>
              </div>

              {/* 首屏核心动作栏：主 CTA 稳居首屏零滚动直达 */}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Button asChild size="sm" className="h-9 text-xs px-4 gap-1.5 shadow-xs font-semibold rounded-xl">
                  <a
                    href={safeHref(site.url)}
                    target="_blank"
                    rel={externalRel}
                    onClick={() => reportVisit(site.id, site.title, site.url, site.iconKey)}
                  >
                    <span>立即直达官方主站</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </Button>
                <FavoriteButton
                  site={{
                    siteId: site.id,
                    title: site.title,
                    href: site.url,
                    icon: site.iconKey ?? undefined,
                    description: site.description ?? undefined,
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleCopyMarkdown}
                  className="h-9 text-xs px-3 gap-1.5 font-medium shadow-2xs rounded-xl cursor-pointer"
                  title="复制为 Markdown 引用格式：[标题](网址) - 简介"
                  aria-label={mdCopyFeedback.state === 'copied' ? '已复制 Markdown 引用' : '复制 Markdown 引用'}
                >
                  {mdCopyFeedback.state === 'copied' ? (
                    <Check className="w-3.5 h-3.5 text-success-foreground" />
                  ) : (
                    <FileText className="w-3.5 h-3.5 text-muted-foreground" />
                  )}
                  <span>{mdCopyFeedback.state === 'copied' ? '已复制引用' : '复制 Markdown'}</span>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={openReportDialog}
                  className="h-9 text-xs px-2.5 gap-1.5 font-medium rounded-xl cursor-pointer text-muted-foreground hover:text-foreground"
                  aria-label="报告本站信息有误"
                >
                  <Flag className="w-3.5 h-3.5" />
                  <span>信息有误</span>
                </Button>
              </div>

              {/* 话题标签 */}
              {site.tags && site.tags.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  {site.tags.map((t) => {
                    const chipClass =
                      'inline-flex min-h-6 items-center text-[11px] px-2.5 py-0.5 rounded-full bg-muted/75 border border-border/50 text-muted-foreground transition-colors'
                    if (site.status && site.status !== 'active') {
                      return (
                        <span key={t} className={cn(chipClass, 'cursor-default')}>
                          #{t}
                        </span>
                      )
                    }
                    return (
                      <Link
                        key={t}
                        href={'/tags/' + encodeURIComponent(tagSlug(t))}
                        className={cn(chipClass, 'hover:bg-primary/10 hover:text-primary')}
                      >
                        #{t}
                      </Link>
                    )
                  })}
                </div>
              )}
            </div>

            {/* 右侧紧凑预览区：16:10 缩略图 + 悬停放大镜 Lightbox */}
            <div className="w-full space-y-2">
              <SiteScreenshot
                title={site.title}
                url={site.url}
                iconKey={site.iconKey ?? null}
                screenshotKey={site.screenshotKey ?? null}
              />
              <div className="flex items-center justify-between text-[11px] text-muted-foreground font-mono px-0.5">
                <span>{(site.visitCount ?? 0) > 0 ? `${site.visitCount} 次访问` : safeHostname(site.url)}</span>
                {site.health?.lastCheckedAt && (
                  <span>巡检: {new Date(site.health.lastCheckedAt).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' })}</span>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* 首屏决策五件套（U-4/U-8）：价格/健康/名次/收藏/适合谁+截图，
            数据来自服务端下发的 initialDecision；替代来自真实 relations */}
        <SiteDecisionKit
          site={site}
          decision={initialDecision}
          categoryTitle={category?.title ?? null}
          alternatives={relations
            .filter((r) => r.relationType === 'alternative')
            .map((r) => ({
              title: r.targetTitle,
              href: r.targetSiteId ? `/site/${encodeURIComponent(r.targetSiteId)}` : null,
            }))}
        />

        {/* 纠错上报弹窗（升级第 10 条）：种类复选 + 详情 + 联系方式（可选） */}
        <Dialog open={reportOpen} onOpenChange={setReportOpen}>
          <DialogContent aria-label="报告本站问题">
            <DialogHeader>
              <DialogTitle>报告本站问题</DialogTitle>
              <DialogDescription>
                告诉我们哪里不对，我们人工复核后修正。上报只进复核队列，不会立刻改数据。
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={submitReport} className="space-y-4">
              <fieldset>
                <legend className="text-sm font-medium mb-2">问题类型（可多选）</legend>
                <div className="flex flex-wrap gap-2">
                  {SITE_REPORT_KINDS.map((kind) => (
                    <label
                      key={kind}
                      className="inline-flex items-center gap-1.5 rounded-full border border-border/70 px-3 py-1.5 text-xs cursor-pointer hover:bg-accent"
                    >
                      <input
                        type="checkbox"
                        checked={reportKinds.includes(kind)}
                        onChange={() => toggleReportKind(kind)}
                        className="accent-primary"
                      />
                      {(Object.hasOwn(SITE_REPORT_KIND_LABELS, kind) ? SITE_REPORT_KIND_LABELS[kind] : undefined) ?? kind}
                    </label>
                  ))}
                </div>
              </fieldset>
              <div className="space-y-1.5">
                <label htmlFor="site-report-detail" className="text-sm font-medium">
                  具体情况
                </label>
                <textarea
                  id="site-report-detail"
                  value={reportDetail}
                  onChange={(e) => setReportDetail(e.target.value)}
                  rows={4}
                  maxLength={2000}
                  placeholder="请具体说明哪里不对（5–2000 字），比如：链接点开是 404 / 描述里的功能早已下线…"
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring"
                />
                <p className="text-xs text-muted-foreground text-right">
                  {reportDetail.trim().length}/2000 字
                </p>
              </div>
              <div className="space-y-1.5">
                <label htmlFor="site-report-contact" className="text-sm font-medium">
                  联系方式（可选）
                </label>
                <input
                  id="site-report-contact"
                  type="text"
                  value={reportContact}
                  onChange={(e) => setReportContact(e.target.value)}
                  maxLength={200}
                  placeholder="邮箱或其它联系方式，方便我们追问"
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring"
                />
              </div>
              {reportError && (
                <p role="alert" className="text-sm text-destructive-text">
                  {reportError}
                </p>
              )}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setReportOpen(false)}
                  className="cursor-pointer"
                >
                  取消
                </Button>
                <Button type="submit" size="sm" disabled={reportSubmitting} className="cursor-pointer">
                  {reportSubmitting ? '提交中…' : '提交上报'}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>

        {/* 第 3 屏：开箱即用实战 Prompt + 我的个人使用备忘与划线批注 */}
        <SitePromptTemplates
          siteTitle={site.title}
          siteUrl={site.url}
          categoryTitle={category?.title ?? null}
          tags={site.tags}
          description={site.description ?? null}
          externalRel={externalRel}
        />

        <SaveAnnotationPanel
          siteId={site.id}
          siteTitle={site.title}
          siteUrl={site.url}
          description={site.description ?? undefined}
        />

        {/* 死链与失联自愈引导横幅 */}
        {isDeadLink && (
          <div className="p-4 rounded-2xl border border-amber-500/30 bg-amber-500/10 text-amber-900 dark:text-amber-200 text-xs sm:text-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs">
            <div className="flex items-center gap-2.5 min-w-0">
              <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
              <span>当前站点巡检或本机测速不可达，建议调取历史网页快照，或查阅下方的对标平替与生态方案。</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Button
                asChild
                variant="outline"
                size="sm"
                className="h-8 text-xs border-amber-500/30 hover:bg-amber-500/20 font-medium"
              >
                <a href={waybackUrl} target="_blank" rel={externalRel}>
                  <span>查看历史快照</span>
                  <ExternalLink className="w-3 h-3 ml-1" />
                </a>
              </Button>
              {alternatives.length > 0 && (
                <Button
                  variant="secondary"
                  size="sm"
                  type="button"
                  onClick={() => {
                    const el = document.getElementById('alternatives-section')
                    el?.scrollIntoView({ behavior: 'smooth' })
                  }}
                  className="h-8 text-xs font-medium cursor-pointer"
                >
                  <span>查看平替方案 ({alternatives.length})</span>
                </Button>
              )}
            </div>
          </div>
        )}

        {/* 反爬提示（仅在巡检命中 401/403/429 时轻量说明，避免用户误判站点失效） */}
        {botBlocked && healthState ? (
          <div className="rounded-xl border border-pinned/40 bg-pinned/10 px-4 py-2.5 text-xs leading-relaxed text-pinned-foreground">
            最近一次巡检：{healthState.label}——对方站点拦截了自动巡检（反爬或登录墙），不代表站点无法打开，点「立即直达」通常仍可正常访问。
          </div>
        ) : null}

        {/* 关系网络降级提示：此前中枢不可用时 relations 静默为空，
            与「该站点确实没有平替/生态关系」无法区分 */}
        {relationsDegraded && relations.length === 0 && (
          <div className="rounded-lg border border-border/60 bg-muted/30 px-3.5 py-2.5 text-xs text-muted-foreground">
            关系网络暂时不可用（服务未响应），已跳过平替与生态推荐。
          </div>
        )}

        {/* 强类型平替与竞品雷达 (Alternative Relations - Phase 3) */}
        {alternatives.length > 0 && (
          <div id="alternatives-section" className="space-y-3.5 scroll-m-16">
            <div className="flex items-center justify-between">
              <h2 className="text-sm sm:text-base font-bold flex items-center gap-2 text-foreground">
                <GitFork className="w-4 h-4 text-amber-500" />
                <span>开源与对标平替 (Alternatives)</span>
              </h2>
              <span className="text-xs text-muted-foreground font-mono">{alternatives.length} 个平替方案</span>
            </div>

            {/* N5：平替区顶部也挂一份 pick 栏，选完就地可见出口，不必穿过 4 个区块去相关区找 */}
            {renderComparePickBar()}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              {alternatives.map((alt) => (
                <div
                  key={alt.id}
                  className={cn(
                    'rounded-xl border border-border/70 bg-card p-4 hover:border-amber-500/40 transition-all shadow-2xs space-y-2.5',
                    alt.targetSiteId &&
                      comparePicked.includes(alt.targetSiteId) &&
                      'border-primary ring-1 ring-primary/40 bg-primary/5',
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        {alt.targetSiteId ? (
                          <Link
                            href={`/site/${alt.targetSiteId}`}
                            className="font-semibold text-sm hover:text-primary hover:underline truncate"
                          >
                            {alt.targetTitle}
                          </Link>
                        ) : (
                          <span className="font-semibold text-sm text-foreground truncate">
                            {alt.targetTitle}
                          </span>
                        )}
                        {alt.isFreeOrOpenSource && (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20">
                            <ShieldCheck className="w-2.5 h-2.5" />
                            开源/免费
                          </span>
                        )}
                      </div>
                      <SiteOutboundLink
                        siteId={alt.targetSiteId ?? undefined}
                        href={safeHref(alt.targetUrl)}
                        title={alt.targetTitle}
                        rel={externalRel}
                        className="text-xs text-muted-foreground hover:text-primary font-mono truncate block mt-0.5"
                      >
                        {alt.targetUrl}
                      </SiteOutboundLink>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {alt.targetSiteId ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            handleToggleComparePick(alt.targetSiteId as string)
                          }}
                          aria-pressed={comparePicked.includes(alt.targetSiteId)}
                          aria-label={`加入对比：${alt.targetTitle}`}
                          title={
                            comparePicked.includes(alt.targetSiteId)
                              ? '已加入对比，点击取消'
                              : '加入对比（不用登录）'
                          }
                          className="p-1 rounded-md bg-background/90 border border-border/80 shadow-xs hover:border-primary transition-colors cursor-pointer"
                        >
                          {comparePicked.includes(alt.targetSiteId) ? (
                            <CheckSquare className="w-4 h-4 text-primary" />
                          ) : (
                            <Square className="w-4 h-4 text-muted-foreground" />
                          )}
                        </button>
                      ) : null}
                      <Button asChild size="sm" variant="ghost" className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground">
                        <a
                          href={safeHref(alt.targetUrl)}
                          target="_blank"
                          rel={externalRel}
                          onClick={() => {
                            if (alt.targetSiteId) reportVisit(alt.targetSiteId, alt.targetTitle, alt.targetUrl)
                          }}
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      </Button>
                    </div>
                  </div>

                  {alt.note && (
                    <p className="text-xs text-muted-foreground bg-muted/30 p-2 rounded-lg border border-border/40">
                      💡 {alt.note}
                    </p>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 死链替代回退：站点非 active 且 relations 没有平替时，用 /api/rank/alternatives 补替代。
            此前死链站点若没有关系标注，详情页就是一个死链孤页——用户点出去打不开，也没有替代可走。 */}
        {alternatives.length === 0 && alternativesFallback.length > 0 && site.status !== 'active' && (
          <div className="space-y-3.5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm sm:text-base font-bold flex items-center gap-2 text-foreground">
                <GitFork className="w-4 h-4 text-amber-500" />
                <span>可用的替代站点</span>
              </h2>
              <span className="text-xs text-muted-foreground font-mono">{alternativesFallback.length} 个</span>
            </div>
            {/* N5：兜底平替区与主平替区保持一致——顶部挂 pick 栏，卡片也有 pick-state */}
            {renderComparePickBar()}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              {alternativesFallback.map((alt) => (
                <div
                  key={alt.id}
                  className={cn(
                    'rounded-xl border border-border/70 bg-card p-4 hover:border-amber-500/40 transition-all shadow-2xs space-y-2.5',
                    comparePicked.includes(alt.id) && 'border-primary ring-1 ring-primary/40 bg-primary/5',
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <Link
                        href={`/site/${alt.id}`}
                        className="font-semibold text-sm hover:text-primary hover:underline truncate block"
                      >
                        {alt.title}
                      </Link>
                      <SiteOutboundLink
                        siteId={alt.id}
                        href={safeHref(alt.url)}
                        title={alt.title}
                        rel={externalRel}
                        className="text-xs text-muted-foreground hover:text-primary font-mono truncate block mt-0.5"
                      >
                        {alt.url}
                      </SiteOutboundLink>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          handleToggleComparePick(alt.id)
                        }}
                        aria-pressed={comparePicked.includes(alt.id)}
                        aria-label={`加入对比：${alt.title}`}
                        title={
                          comparePicked.includes(alt.id)
                            ? '已加入对比，点击取消'
                            : '加入对比（不用登录）'
                        }
                        className="p-1 rounded-md bg-background/90 border border-border/80 shadow-xs hover:border-primary transition-colors cursor-pointer"
                      >
                        {comparePicked.includes(alt.id) ? (
                          <CheckSquare className="w-4 h-4 text-primary" />
                        ) : (
                          <Square className="w-4 h-4 text-muted-foreground" />
                        )}
                      </button>
                      <Button asChild size="sm" variant="ghost" className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground">
                        <a
                          href={safeHref(alt.url)}
                          target="_blank"
                          rel={externalRel}
                          onClick={() => reportVisit(alt.id, alt.title, alt.url)}
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      </Button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 生态搭配与技术套件 (Ecosystem & Complementary - Phase 3) */}
        {ecosystemRelations.length > 0 && (
          <div className="space-y-3.5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm sm:text-base font-bold flex items-center gap-2 text-foreground">
                <Boxes className="w-4 h-4 text-indigo-500" />
                <span>推荐搭配与技术生态 (Ecosystem & Complementary)</span>
              </h2>
              <span className="text-xs text-muted-foreground font-mono">{ecosystemRelations.length} 个关联组件</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3.5">
              {ecosystemRelations.map((eco) => {
                const badge = (Object.hasOwn(RELATION_TYPE_LABEL, eco.relationType) ? RELATION_TYPE_LABEL[eco.relationType] : undefined) || { label: eco.relationType, color: 'text-muted-foreground', bg: 'bg-muted' }
                return (
                  <div
                    key={eco.id}
                    className="rounded-xl border border-border/70 bg-card p-3.5 hover:border-indigo-500/40 transition-all shadow-2xs space-y-2 flex flex-col justify-between"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-1 mb-1.5">
                        <span className={`px-2 py-0.5 rounded text-[10px] font-semibold border ${badge.bg} ${badge.color}`}>
                          {badge.label}
                        </span>
                        <SiteOutboundLink siteId={eco.targetSiteId} title={eco.targetTitle} href={safeHref(eco.targetUrl)} className="text-muted-foreground hover:text-primary" rel={externalRel}>
                          <ExternalLink className="w-3 h-3" />
                        </SiteOutboundLink>
                      </div>
                      <div className="font-semibold text-xs sm:text-sm truncate">
                        {eco.targetSiteId ? (
                          <Link href={`/site/${eco.targetSiteId}`} className="hover:text-primary hover:underline">
                            {eco.targetTitle}
                          </Link>
                        ) : (
                          eco.targetTitle
                        )}
                      </div>
                      {eco.note && (
                        <p className="text-xs text-muted-foreground line-clamp-2 mt-1">
                          {eco.note}
                        </p>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {/* 精选专题反向链接 (Collections Ingestion) */}
        {collections.length > 0 && (
          <section aria-labelledby="site-collections-heading" className="space-y-3.5">
            <div className="flex items-center justify-between">
              <h2
                id="site-collections-heading"
                className="text-sm sm:text-base font-bold flex items-center gap-2 text-foreground"
              >
                <Layers className="w-4 h-4 text-violet-500" />
                <span>收录于精选专题</span>
              </h2>
              <Link href="/collections" className="text-xs text-muted-foreground hover:text-primary">
                浏览全部专题 →
              </Link>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              {collections.map((col) => (
                <Link
                  key={col.id}
                  href={`/collections/${encodeURIComponent(col.slug)}`}
                  className="rounded-xl border border-border/70 bg-card p-3.5 hover:border-violet-500/40 transition-all shadow-2xs space-y-2 flex flex-col justify-between group"
                >
                  <div>
                    <div className="flex items-center justify-between gap-1 mb-1.5">
                      <span className="text-xs font-semibold text-violet-600 dark:text-violet-400 group-hover:text-primary transition-colors flex items-center gap-1.5 truncate">
                        <Layers className="w-3.5 h-3.5 shrink-0" />
                        {col.title}
                      </span>
                      <span className="px-2 py-0.5 rounded text-[10px] font-semibold border bg-violet-50 dark:bg-violet-950/40 border-violet-200 dark:border-violet-800 text-violet-700 dark:text-violet-300 shrink-0">
                        {col.kind === 'roadmap' ? '路线图' : col.kind === 'geo' ? '地域' : '专题'}
                      </span>
                    </div>
                    {col.collectionNote ? (
                      <p className="text-xs text-amber-800 dark:text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded p-1.5 line-clamp-2 leading-relaxed">
                        💡 策展说明：{col.collectionNote}
                      </p>
                    ) : col.description ? (
                      <p className="text-xs text-muted-foreground line-clamp-2 leading-relaxed">
                        {col.description}
                      </p>
                    ) : null}
                  </div>
                </Link>
              ))}
            </div>
          </section>
        )}

        {/* SimilarSites 级 5 维多信号相似站点发现与竞品雷达 */}
        <SimilarSitesExplorer
          mode="embedded"
          siteId={site.id}
          siteTitle={site.title}
          siteUrl={site.url}
        />

        {/* 次级目录与图谱索引折叠区：保持 SSR /site/ 内链与多选对比能力完好，同时避免与上方权威平替引擎视觉打架 */}
        {(relatedCandidates.length > 0 || (category && canLinkCategory) || similar.length > 0) && (
          <details className="group rounded-2xl border border-border/70 bg-card/60 px-4 py-3.5 space-y-4">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs sm:text-sm font-semibold text-foreground select-none">
              <span className="inline-flex items-center gap-2">
                <LayoutGrid className="w-4 h-4 text-sky-info-foreground" aria-hidden />
                <span>展开更多同分类目录与向量图谱索引（{relatedCandidates.length + similar.length} 项 · 支持跨站勾选对比）</span>
              </span>
              <span className="text-[11px] font-normal text-muted-foreground group-open:hidden">点击展开</span>
              <span className="text-[11px] font-normal text-muted-foreground hidden group-open:inline">点击收起</span>
            </summary>

            <div className="space-y-6 pt-2">
              {(relatedCandidates.length > 0 || (category && canLinkCategory)) && (
                <section aria-labelledby="related-sites-heading" className="space-y-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <h2
                      id="related-sites-heading"
                      className="text-sm font-bold flex items-center gap-2 text-foreground"
                    >
                      <LayoutGrid className="w-4 h-4 text-sky-info-foreground" />
                      <span>{relatedScope === 'similar' ? '同主题索引站点' : relatedScope === 'parent' ? '同类目站点' : relatedScope === 'more' ? '更多站点' : '同分类站点'}</span>
                    </h2>
                    {relatedLabel && (
                      <span className="text-xs text-muted-foreground font-mono truncate">{relatedLabel}</span>
                    )}
                  </div>
                  {relatedCandidates.length > 0 && renderComparePickBar()}
                  {relatedCandidates.length > 0 && (
                    <ul className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                      {relatedCandidates.map((s) => (
                        <li
                          key={s.id}
                          className={cn(
                            'rounded-xl border border-border/70 bg-card p-3 hover:border-primary/40 transition-all shadow-2xs',
                            comparePicked.includes(s.id) && 'border-primary ring-1 ring-primary/40 bg-primary/5',
                          )}
                        >
                          <div className="flex items-center gap-2">
                            <Link
                              href={`/site/${encodeURIComponent(s.id)}`}
                              className="flex min-w-0 flex-1 items-center gap-2.5 group"
                            >
                              <div className="flex-shrink-0 w-8 h-8 rounded-lg bg-muted/60 border border-border/50 p-1 flex items-center justify-center overflow-hidden">
                                <SiteFavicon
                                  title={s.title}
                                  url={s.url}
                                  icon={s.iconKey ?? undefined}
                                  className="w-full h-full object-contain rounded"
                                />
                              </div>
                              <div className="min-w-0 flex-1">
                                <div className="text-xs font-semibold truncate group-hover:text-primary transition-colors">
                                  {s.title}
                                </div>
                                {s.description && (
                                  <div className="text-[11px] text-muted-foreground line-clamp-1 mt-0.5">
                                    {s.description}
                                  </div>
                                )}
                              </div>
                            </Link>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                handleToggleComparePick(s.id)
                              }}
                              aria-pressed={comparePicked.includes(s.id)}
                              aria-label={`加入对比：${s.title}`}
                              title={
                                comparePicked.includes(s.id) ? '已加入对比，点击取消' : '加入对比（不用登录）'
                              }
                              className="p-1 rounded-md bg-background/90 border border-border/80 shadow-xs hover:border-primary transition-colors cursor-pointer shrink-0"
                            >
                              {comparePicked.includes(s.id) ? (
                                <CheckSquare className="w-4 h-4 text-primary" />
                              ) : (
                                <Square className="w-4 h-4 text-muted-foreground" />
                              )}
                            </button>
                            <SiteOutboundLink siteId={s.id} title={s.title} href={safeHref(s.url)} className="text-muted-foreground hover:text-primary p-1" rel={externalRel} ariaLabel={`访问 ${s.title} 官网`}>
                              <ExternalLink className="w-3.5 h-3.5" />
                            </SiteOutboundLink>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                  {relatedCategory && (
                    <Link
                      href={`/category/${encodeURIComponent(relatedCategory.slug)}`}
                      className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                    >
                      浏览全部 {relatedCategory.count} 个「{relatedCategory.title}」站点
                      <ArrowRight className="w-3.5 h-3.5" />
                    </Link>
                  )}
                </section>
              )}

              {similar.length > 0 && (
                <div className="space-y-3 pt-3 border-t border-border/50">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-bold flex items-center gap-2 text-foreground">
                      <Sparkles className="w-4 h-4 text-primary" />
                      <span>向量图谱延伸发现 (KNN)</span>
                    </h2>
                    <span className="text-xs text-muted-foreground font-mono">{similar.length} 项</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                    {similar.map((s) => (
                      <div
                        key={s.id}
                        className="group relative rounded-xl border border-border/70 bg-card p-3 transition-all hover:border-primary/40 flex flex-col justify-between"
                      >
                        <div className="flex items-center gap-2">
                          <Link
                            href={`/site/${encodeURIComponent(s.id)}`}
                            className="flex min-w-0 flex-1 items-center gap-2.5 group"
                          >
                            <div className="flex-shrink-0 w-8 h-8 rounded-lg bg-muted/60 border border-border/50 p-1 flex items-center justify-center overflow-hidden">
                              <SiteFavicon
                                title={s.title}
                                url={s.url}
                                icon={s.iconKey ?? undefined}
                                className="w-full h-full object-contain rounded"
                              />
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-semibold truncate group-hover:text-primary transition-colors">
                                {s.title}
                              </div>
                              {s.description && (
                                <div className="text-[11px] text-muted-foreground line-clamp-1 mt-0.5">
                                  {s.description}
                                </div>
                              )}
                            </div>
                          </Link>
                          <SiteOutboundLink siteId={s.id} title={s.title} href={safeHref(s.url)} className="text-muted-foreground hover:text-primary p-1 shrink-0" rel={externalRel} ariaLabel={`访问 ${s.title} 官网`}>
                            <ExternalLink className="w-3.5 h-3.5" />
                          </SiteOutboundLink>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </details>
        )}

        {/* 第 5 屏：按需渲染的实战教程（仅 1 条，消除此前两条重复的视频推广横幅） */}
        {relatedVideos.length > 0 ? (
          <section aria-labelledby="site-videos-heading" className="space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <h2
                id="site-videos-heading"
                className="text-sm sm:text-base font-bold flex items-center gap-2 text-foreground"
              >
                <MonitorPlay className="w-4 h-4 text-scene-ai-foreground" />
                <span>站内已收录 {relatedVideos.length} 个「{site.title}」实战教程</span>
              </h2>
              <Link
                href={`/videos?q=${encodeURIComponent(site.title)}`}
                className="text-xs text-primary hover:underline flex items-center gap-1 font-medium"
              >
                <span>查看更多教程</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3.5">
              {relatedVideos.map((video) => (
                <a
                  key={video.id}
                  href={safeHref(video.href) || `/videos?q=${encodeURIComponent(site.title)}`}
                  target="_blank"
                  rel={externalRel}
                  className="group rounded-xl border border-border/70 bg-card overflow-hidden hover:border-primary/40 hover:shadow-md transition-all flex flex-col justify-between"
                >
                  <div className="relative aspect-video w-full bg-muted overflow-hidden">
                    {video.icon || video.mediaProxyIconUrl ? (
                      <img
                        src={video.mediaProxyIconUrl || (video.icon?.startsWith('//') ? `https:${video.icon}` : video.icon)}
                        alt={video.title}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                        loading="lazy"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center bg-muted/60 text-muted-foreground">
                        <MonitorPlay className="w-10 h-10" />
                      </div>
                    )}
                    {video.videoConfig?.durationSec && (
                      <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold bg-black/75 text-white backdrop-blur-xs">
                        {Math.floor(video.videoConfig.durationSec / 60)}:{String(video.videoConfig.durationSec % 60).padStart(2, '0')}
                      </span>
                    )}
                  </div>
                  <div className="p-3 space-y-1.5 flex-1 flex flex-col justify-between">
                    <h3 className="text-xs font-semibold text-foreground line-clamp-2 group-hover:text-primary transition-colors leading-snug">
                      {video.title}
                    </h3>
                    <div className="flex items-center justify-between text-[11px] text-muted-foreground pt-1 border-t border-border/40 mt-1">
                      <span className="truncate max-w-[120px]">
                        {video.videoConfig?.author || '未知作者'}
                      </span>
                      <span className="inline-flex items-center gap-1 text-primary font-medium group-hover:underline">
                        <span>观看教程</span>
                        <ExternalLink className="w-3 h-3" />
                      </span>
                    </div>
                  </div>
                </a>
              ))}
            </div>
          </section>
        ) : null}

        {/* 底部极简单行档案元数据条（替代此前复读两遍的收录档案，隐藏 navsphere 内部来源） */}
        <footer
          aria-labelledby="site-archive-heading"
          data-testid="site-minimal-archive-bar"
          className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl border border-border/60 bg-muted/25 px-4 py-2.5 text-[11px] text-muted-foreground"
        >
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0">
            <span id="site-archive-heading" className="font-semibold text-foreground">
              收录档案
            </span>
            <span className="font-mono">{safeHostname(site.url)}</span>
            {category && (
              <>
                <span className="text-border">·</span>
                {canLinkCategory ? (
                  <Link href={`/category/${encodeURIComponent(category.slug)}`} className="hover:text-primary hover:underline">
                    {category.title}
                  </Link>
                ) : (
                  <span>{category.title}</span>
                )}
              </>
            )}
            {createdDay && (
              <>
                <span className="text-border">·</span>
                <span>
                  收录于 {createdDay}
                  {archivedForDays !== null ? `（已维护 ${archivedForDays} 天）` : ''}
                </span>
              </>
            )}
            {checkedDay && (
              <>
                <span className="text-border">·</span>
                <span>
                  最近巡检 {checkedDay}
                  {site.health?.httpStatus ? ` · HTTP ${site.health.httpStatus}` : ''}
                </span>
              </>
            )}
            {sourceLabel && (
              <>
                <span className="text-border">·</span>
                <span>{sourceLabel}</span>
              </>
            )}
            {categoryCount > 1 && (
              <>
                <span className="text-border">·</span>
                <span>该分类下另有 {categoryCount - 1} 个同类条目</span>
              </>
            )}
          </div>
          <div className="flex items-center gap-3 shrink-0">
            {hasRelatedSection && (
              <button
                type="button"
                onClick={scrollToRelated}
                className="text-primary hover:underline cursor-pointer"
                title="去相关站点区勾选同类站点，横向对比（不用登录）"
              >
                可横向对比
              </button>
            )}
            <Link
              href={`/videos?q=${encodeURIComponent(site.title)}`}
              className="hover:text-foreground hover:underline"
            >
              视频教程
            </Link>
            <button
              type="button"
              onClick={openReportDialog}
              className="hover:text-foreground hover:underline cursor-pointer"
            >
              反馈信息有误
            </button>
          </div>
        </footer>
      </div>
      {/* U-7 对比托盘：跨页选择态在详情页也可见可达 */}
      <CompareTray />
      <Footer />
    </Container>
  )
}
