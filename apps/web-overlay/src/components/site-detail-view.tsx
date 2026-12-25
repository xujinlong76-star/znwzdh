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
import { formatArchiveDay, visibleSiteUpdatedMs } from '@/lib/seo/site-dates'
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
import { SiteSubLinks } from '@/components/site-sub-links'
import { consumeAltAttributionSource, type SiteDecision } from '@/lib/site-decision'
import { healthDotClass, healthPillClass, isBotBlockStatus, siteHealthState, siteHealthTitle } from '@/lib/site-health'
import { brokenSiteNotice, buildDeadLinkWaybackUrl, hasUsableCarryoverTarget, isDetailDeadLink } from '@/lib/dead-link'
import { safeHref } from '@/lib/safe-url'
import { cn } from '@/lib/utils'
import { useSiteViewModel } from '@/components/site-view-context'
import { SaveAnnotationPanel } from '@/components/save-annotation-panel'
import { SimilarSitesExplorer } from '@/components/similar-sites-explorer'
import { RELATION_TYPE_LABEL, safeHostname } from './site-detail-meta'
import { similarTopicHref } from '@/lib/similar-helpers'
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
import { siteDetailPath } from '@/lib/seo/site-url'

// 分面胶囊图标（标签与受控词表在 lib/site-facets，可单测）
const FACET_ICONS: Record<string, LucideIcon> = {
  pricing: DollarSign,
  platform: Laptop,
  form: Box,
  language: Globe,
  scene: Sparkles,
}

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
  initialDecision = null, initialRelations = null, initialRelated = [],
  category = null,
  canLinkCategory = false,
  categoryCount = 0,
  relatedScope = 'category',
  relatedLabel = null,
  relatedCategory = null,
  breadcrumb = null,
  archivedForDays: serverArchivedForDays = null,
  serverNowMs = Number.NaN,
}: {
  id: string
  initialSite?: HubSite | null
  /** 决策五件套数据（服务端下发，首屏直出；null=取数失败，格子明说取不到） */
  initialDecision?: SiteDecision | null
  initialRelations?: HubSiteRelation[] | null // 服务端预载平替区进 SSR；null=失败回退拉取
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
  serverNowMs?: number // 服务端 loadNowMs 时钟：更新时间守卫注入，渲染期不读 Date.now()
}) {
  const externalRel = externalLinkRelAttr(useSiteViewModel()?.externalLinkRel)
  // A8 访问历史：详情页出站点击上报（Button asChild 的锚点走内联 handler，
  // 普通锚点走 SiteOutboundLink；两者同口径写本机最近访问 + 服务端点击事件）。
  const reportVisit = (id: string, title: string, href: string, icon?: string | null) => {
    recordOfflineVisit({ id, title, href, icon: icon ?? undefined })
    reportClick(id, getIdentity(), { source: consumeAltAttributionSource(id) }) // 轮次20来源归因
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
  const [relations, setRelations] = useState<HubSiteRelation[]>(initialRelations ?? [])
  const [collections, setCollections] = useState<Array<HubCollection & { collectionNote: string | null }>>([])
  const [relationsDegraded, setRelationsDegraded] = useState(false) // 关系网络降级标记，与「确实没有关系」区分
  /** 健康历史（详情页健康趋势 sparkline 用） */
  const [healthHistory, setHealthHistory] = useState<HealthCheckPoint[]>([])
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
    if (initialRelations !== null && reloadToken === 0) return // 已预载直出，不重复拉取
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
  }, [id, site, reloadToken, initialRelations])

  // 加载站点健康历史（详情页健康趋势 sparkline）
  useEffect(() => {
    if (!id || !site) return
    const ctrl = new AbortController()
    void fetchSiteHealthHistory(id, 30, undefined, ctrl.signal).then((checks) => {
      if (!ctrl.signal.aborted) setHealthHistory(checks)
    })
    return () => ctrl.abort()
  }, [id, site, reloadToken])

  // 死链时的替代推荐回退：站点非 active 时，用 /api/rank/alternatives 补替代
  // （relations 只覆盖人工/AI 标注过的站点，死链站点常常没有关系，此前是死链孤页）
  useEffect(() => {
    if (!id || !site) return
    if (site.status === 'active' && siteHealthState(site.health)?.state !== 'dead') { // 巡检 dead 档同样拉平替（轮次32）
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
          <h1 className="sr-only">正在加载站点详情</h1>
          <noscript>
            <div className="rounded-xl border border-border/70 bg-card p-4 text-sm text-foreground space-y-2">
              <p>当前站点详情暂未加载，可返回首页或直接搜索站点。</p>
              <div className="flex flex-wrap gap-3">
                <a href="/" className="underline">返回首页</a>
                <a href="/search" className="underline">搜索站点</a>
              </div>
            </div>
          </noscript>
          <div className="h-8 w-40 rounded-lg bg-muted/60 animate-pulse" />
          <div className="rounded-2xl border border-border/70 bg-card/50 p-6 sm:p-8 space-y-6 animate-pulse">
            <div className="flex flex-col sm:flex-row items-start gap-5">
              <div className="h-16 w-16 rounded-none bg-muted shrink-0" />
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
  const similarHref = similarTopicHref(site.url) // 平替专题页 SSR 内链（孤儿页修复，#844）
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
        className="h-11 sm:h-7 text-xs"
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
  const isDecisionHealthStale = initialDecision?.health.freshness === 'stale'
  const effectiveHealth = initialDecision ? { ...site.health, ok: initialDecision.health.ok ?? undefined, httpStatus: initialDecision.health.httpStatus, latencyMs: initialDecision.health.latencyMs, lastCheckedAt: initialDecision.health.lastCheckedAt } : site.health
  const healthState = siteHealthState(effectiveHealth)
  const botBlocked = isBotBlockStatus(effectiveHealth?.httpStatus) // 401/403/429 反爬≠下线

  // 收录档案用的事实值：只在有真实时间戳时渲染，缺失就整行不出现，
  // 不用「未知 / --」占位（占位符会把缺失数据伪装成已核实）。
  const createdDay = formatArchiveDay(site.createdAt)
  // 更新时间可见层：与 JSON-LD dateModified 同源同守卫（site-dates），未来/非法/早于收录整行不渲染
  const updatedDay = formatArchiveDay(visibleSiteUpdatedMs(site.updatedAt, site.createdAt, serverNowMs))
  const checkedDay = formatArchiveDay(site.health?.lastCheckedAt)
  const archivedForDays = serverArchivedForDays
  // 条目来源白名单（未知自由值如 navsphere 整行隐藏，见 lib/site-facets）
  const sourceLabel = siteSourceLabel(site.source)

  const isDeadLink = isDetailDeadLink({ status: site.status, healthState, livePingReachable: livePing ? livePing.reachable : null })
  // broken 明示（2026-12-23 拍板保留收录）：只由服务端下发的 status/health
  // 判定，initialSite 直出进 SSR HTML，不等本机测速/客户端拉取；巡检证据
  // 缺失时 evidence=null，横幅只说已标记失效、不编日期。
  const brokenNotice = brokenSiteNotice({
    status: site.status,
    health: site.health,
    // 承接文案按实际存在性分级：关系平替或兜底平替确有才宣称平替，
    // 同类候选确有才宣称同类承接（分类链接本身不算同类站点存在）
    hasAlternatives: alternatives.length > 0 || alternativesFallback.length > 0,
    hasRelated: relatedCandidates.length > 0,
    // 149 §5：存在性之上再实测目标存活——至少一条 active+accessible+7天
    // 新鲜才许「仍可正常使用」，broken/stale/未巡检目标不冒充可用；
    // 关系平替目标事实取 r.site（缺席按未证实），兜底平替取其自身字段
    alternativesUsable: hasUsableCarryoverTarget(
      [...alternatives.map((r) => r.site ?? {}), ...alternativesFallback],
      Number.isFinite(serverNowMs) ? serverNowMs : undefined,
    ),
    relatedUsable: hasUsableCarryoverTarget(relatedCandidates, Number.isFinite(serverNowMs) ? serverNowMs : undefined),
  })
  // 死链恢复的 Wayback 链接定向到「收录时刻」最近的快照（research #4）：
  // 用户看到的是收录时样子的页面，而不是站下线/改版后的最新快照。
  // 没有收录时间时回落到 `*`（最新快照）。
  const waybackUrl = buildDeadLinkWaybackUrl(site.url, site.createdAt)

  /** 纠错上报：打开弹窗时默认勾选（已确认死链的站默认勾「链接打不开」） */
  const openReportDialog = (preset?: { kinds: SiteReportKind[]; detail: string }) => {
    setReportKinds(preset?.kinds ?? (isDeadLink ? ['dead-link'] : []))
    setReportDetail(preset?.detail ?? '')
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
      <div data-page-scope="site-detail" className="py-6 sm:py-10 max-w-4xl mx-auto space-y-8">
        {/* 面包屑：服务端渲染（可见 DOM 与 BreadcrumbList 同源） */}
        {breadcrumb}

        {/* 降级提示 */}
        {notice && <HubDegradedNotice notice={notice} onRetry={reload} />}

        {/* 核心站点展板（对齐市场轮展板语言：market-hero + 光斑 + 水印图标） */}
        <div className="relative overflow-hidden rounded-2xl border border-border/70 glass-surface market-hero subtle-mesh p-6 sm:p-8 shadow-xs space-y-6">
          <div aria-hidden className="pointer-events-none absolute -right-12 -top-12 w-64 h-64 bg-primary/10 rounded-full blur-3xl" />
          <div aria-hidden className="mt-0! pointer-events-none absolute -left-20 bottom-0 w-48 h-48 bg-sky-400/10 rounded-full blur-3xl" />
          <Globe
            aria-hidden
            strokeWidth={1}
            className="mt-0! pointer-events-none absolute right-6 top-16 hidden sm:block w-14 h-14 text-border/70"
          />
          <div className="flex flex-col sm:flex-row items-start gap-5">
            <div data-site-icon-frame="" className="flex-shrink-0 w-16 h-16 rounded-none bg-muted/60 border border-border/60 p-2 flex items-center justify-center overflow-hidden shadow-2xs">
              <SiteFavicon
                title={site.title}
                url={site.url}
                icon={site.iconKey ?? undefined}
                eager
                className="w-full h-full object-contain rounded-none"
              />
            </div>
            <div className="flex-1 min-w-0 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-foreground">
                  {site.title}
                </h1>
                <div className="flex flex-wrap items-center gap-2">
                  {healthState && !(site.status === 'broken' && healthState.tone === 'ok') && (
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full font-mono text-xs border ${isDecisionHealthStale ? 'border-border bg-muted text-muted-foreground' : healthPillClass(healthState)}`}
                      title={siteHealthTitle(effectiveHealth) ?? '服务端最新巡检结果'}
                    >
                      {!isDecisionHealthStale && <span className={cn('w-2 h-2 rounded-full', healthDotClass(healthState))} />}
                      <span>{isDecisionHealthStale ? `${healthState.label} · 已过期` : healthState.label}</span>
                    </span>
                  )}
                  {healthHistory.length >= 2 && (
                    <HealthSparkline checks={healthHistory} />
                  )}
                  <button
                    type="button"
                    onClick={handleLivePing}
                    disabled={pinging}
                    className="inline-flex min-h-11 sm:min-h-6 items-center gap-1 px-2.5 py-1 rounded-full text-xs font-mono border border-border/70 bg-background/60 hover:bg-muted/60 transition-colors text-muted-foreground hover:text-foreground cursor-pointer"
                    title="点击由浏览器向该站点发起实时轻量握手，测试您当前网络直连延迟"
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
                            // 配色走 Token（同健康徽点一档：success/info/pinned/destructive）
                            livePing.quality === 'fast' && 'bg-success',
                            livePing.quality === 'normal' && 'bg-info',
                            livePing.quality === 'slow' && 'bg-pinned',
                            livePing.quality === 'unreachable' && 'bg-destructive',
                          )}
                        />
                        <span className={livePing.reachable ? 'text-foreground font-medium' : 'text-destructive-text font-medium'}>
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
              </div>

              <div className="flex items-center gap-2">
                <SiteOutboundLink
                  siteId={site.id}
                  href={safeHref(site.url)}
                  title={site.title}
                  icon={site.iconKey ?? undefined}
                  rel={externalRel}
                  className="inline-block min-h-6 py-1 text-xs sm:text-sm text-primary hover:underline break-all font-mono"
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
                    'inline-flex min-h-11 min-w-11 sm:min-h-0 sm:min-w-0 items-center justify-center text-muted-foreground hover:text-foreground p-2.5 rounded-md hover:bg-muted transition-colors',
                    copyFeedback.state === 'failed' && 'text-destructive-text hover:text-destructive-text',
                  )}
                >
                  {copyFeedback.state === 'copied' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-500" />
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

              {site.description && <p className="text-xs sm:text-sm text-muted-foreground leading-relaxed">{site.description}</p>}
              {similarHref && <p className="text-xs"><Link href={similarHref} className="text-primary hover:underline">{site.title} 平替与相似网站</Link></p>}

              {/* 正交分面属性胶囊 (Phase 2) */}
              {facetChips.length > 0 && (
                <div className="pt-2 flex flex-wrap items-center gap-2 border-t border-border/40 mt-3">
                  {facetChips.map((chip) => {
                    const FIcon = FACET_ICONS[chip.facetKey] ?? Sparkles
                    return (
                      <span
                        key={chip.key}
                        className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md text-[11px] font-medium bg-secondary/80 text-secondary-foreground border border-border/60 shadow-2xs"
                      >
                        <FIcon className="w-3 h-3 text-muted-foreground" />
                        <span className="text-muted-foreground">{chip.label}:</span>
                        <span className="font-semibold text-foreground">{chip.valueLabel}</span>
                      </span>
                    )
                  })}
                </div>
              )}

              {/* 话题标签 */}
              {site.tags && site.tags.length > 0 && (
                <div className="pt-1 flex flex-wrap items-center gap-1.5">
                  {site.tags.map((t) => {
                    const chipClass =
                      'inline-flex min-h-6 items-center text-xs px-2.5 py-0.5 rounded-full bg-muted/80 border border-border/50 transition-colors'
                    // 非 active 站点（broken/pending/archived）的标签不会被计入标签页的存活站点数，
                    // 因此 `/tags/<slug>` 会走 notFound() 变成真 404。详情页仍可访问这类站点，
                    // 这里把标签降级为纯文本，避免把用户送进 404（实测 CodePen / Grok 两例）。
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
          </div>

          {/* 站点截图槽（U-5）：有真图渲染真图，无图真实占位（图标+暂无截图） */}
          <SiteScreenshot
            title={site.title}
            url={site.url}
            iconKey={site.iconKey ?? null}
            screenshotKey={site.screenshotKey ?? null}
          />

          {/* 操作按钮栏 */}
          <div className="pt-4 border-t border-border/50 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              {/* 2026-12-01 移动端修复：这一组按钮原本 nowrap，390px 下第 4 个
                  「信息有误」被父级 overflow-hidden 裁到 483px 之外，点都点不到
                  （实测 right=483 > 390，见 ui-simulation-2026-12-01 P2-2）。
                  改成可换行后，四个按钮最坏情况下折成两三行，全部可见可点。 */}
              <Button asChild size="sm" className="h-11 sm:h-9 text-xs px-4 gap-1.5 shadow-xs font-semibold">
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
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleCopyMarkdown}
                className="h-11 sm:h-9 text-xs px-3 gap-1.5 font-medium shadow-2xs cursor-pointer"
                title="复制为 Markdown 引用格式：[标题](网址) - 简介"
                aria-label={mdCopyFeedback.state === 'copied' ? '已复制 Markdown 引用' : '复制 Markdown 引用'}
              >
                {mdCopyFeedback.state === 'copied' ? (
                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                ) : (
                  <FileText className="w-3.5 h-3.5 text-muted-foreground" />
                )}
                <span>{mdCopyFeedback.state === 'copied' ? '已复制引用' : '复制 Markdown'}</span>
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
              {/* 纠错上报（升级第 10 条）：站内按钮，不是外链；零门槛，匿名可报 */}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => openReportDialog()}
                className="h-11 sm:h-9 text-xs px-3 gap-1.5 font-medium cursor-pointer"
                aria-label="报告本站信息有误"
              >
                <Flag className="w-3.5 h-3.5 text-muted-foreground" />
                <span>信息有误</span>
              </Button>
            </div>
            <div className="flex items-center gap-2 text-xs text-muted-foreground font-mono">
              {(site.visitCount ?? 0) > 0 && (
                <>
                  <Activity className="w-3.5 h-3.5 text-muted-foreground" />
                  <span>{site.visitCount} 次点击</span>
                </>
              )}
              {effectiveHealth?.lastCheckedAt && (
                <span>
                  · 巡检时间: {new Date(effectiveHealth.lastCheckedAt).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' })}
                  {site.status === 'broken' ? '（历史记录）' : isDecisionHealthStale ? '（已过期）' : ''}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* 官网子站与快捷入口（2026-12-24 谷歌样板，只增不删）：展板后、决策套前；
            无子站 actions 时组件不渲染，小站零影响 */}
        <SiteSubLinks siteTitle={site.title} siteUrl={site.url} actions={site.actions} externalRel={externalRel} categoryTitle={category?.title ?? null} tags={site.tags} />

        {/* 首屏决策五件套（U-4/U-8）：价格/健康/名次/收藏/适合谁+截图，
            数据来自服务端下发的 initialDecision；替代来自真实 relations */}
        <SiteDecisionKit
          site={site}
          decision={initialDecision}
          categoryTitle={category?.title ?? null}
          categorySlug={category?.slug ?? null}
          alternatives={relations
            .filter((r) => r.relationType === 'alternative')
            .map((r) => ({ title: r.targetTitle, siteId: r.targetSiteId ?? null,
              href: r.targetSiteId ? siteDetailPath({ id: r.targetSiteId, slug: r.targetSlug }) : null,
              note: r.note ?? null, toolFacts: r.targetToolFacts ?? null,
            }))}
          onReportFact={(detail) => openReportDialog({ kinds: ['wrong-fact'], detail })}
          showScreenshot={false}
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

        {/* 划线批注：只对本地已有的标题 / 简介划线，不抓站外正文。 */}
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
              {brokenNotice ? (
                <span>
                  <strong>{brokenNotice.headline}。</strong>
                  本站已将其标记为失效
                  {brokenNotice.evidence ? `（${brokenNotice.evidence}）` : ''}
                  ，原站链接可能无法打开。{brokenNotice.carryover}
                </span>
              ) : (
                <span>当前站点巡检或本机测速不可达，建议调取历史网页快照，或查阅下方平替与同类站点（如有）。</span>
              )}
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
              {alternatives.length > 0 ? (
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
              ) : brokenNotice && alternativesFallback.length > 0 ? (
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
                  <span>查看平替方案 ({alternativesFallback.length})</span>
                </Button>
              ) : brokenNotice && hasRelatedSection ? (
                // 无标注平替时突出 SSR 同类区承接，不让失效页成为孤页
                <Button
                  variant="secondary"
                  size="sm"
                  type="button"
                  onClick={scrollToRelated}
                  className="h-8 text-xs font-medium cursor-pointer"
                >
                  <span>查看同类站点</span>
                </Button>
              ) : null}
            </div>
          </div>
        )}

        {/* 收录档案：详情页此前只有标题 + 一句话简介（生产集中位数 23 字），
            正文几乎全是链接列表。这里用库里**已有的事实字段**补出可读正文
            （域名 / 分类 / 标签 / 收录时间 / 巡检状态），既是用户判断"这站靠不靠谱"
            的依据，也是页面唯一的原创文本来源。
            严禁写「最好 / 必备 / 第一」这类无数据支撑的形容——红线与 V3 同源。 */}
        <section
          aria-labelledby="site-archive-heading"
          className="rounded-xl border border-border/70 bg-card/60 px-3.5 py-3 space-y-2.5"
        >
          <h2 id="site-archive-heading" className="text-sm font-bold text-foreground">
            收录档案
          </h2>
          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
            <div className="flex gap-2 min-w-0">
              <dt className="text-muted-foreground shrink-0">官网</dt>
              <dd className="font-mono truncate" title={site.url}>{safeHostname(site.url)}</dd>
            </div>
            <div className="flex gap-2 min-w-0">
              <dt className="text-muted-foreground shrink-0">所属分类</dt>
              <dd className="truncate">
                {category && canLinkCategory ? (
                  <Link href={`/category/${encodeURIComponent(category.slug)}`} className="hover:text-primary hover:underline">
                    {category.title}
                  </Link>
                ) : (
                  category?.title ?? '未分类'
                )}
              </dd>
            </div>
            {createdDay && (
              <div className="flex gap-2">
                <dt className="text-muted-foreground shrink-0">收录时间</dt>
                <dd>
                  {createdDay}
                  {archivedForDays !== null ? (archivedForDays < 1 ? ' · 收录不足 1 天' : ` · 已收录 ${archivedForDays} 天`) : ''}
                </dd>
              </div>
            )}
            {updatedDay && (
              <div className="flex gap-2">
                <dt className="text-muted-foreground shrink-0">更新时间</dt>
                <dd>{updatedDay}</dd>
              </div>
            )}
            {sourceLabel && (
              <div className="flex gap-2">
                <dt className="text-muted-foreground shrink-0">收录来源</dt>
                <dd>{sourceLabel}</dd>
              </div>
            )}
            {site.titleEn && (
              <div className="flex gap-2 min-w-0">
                <dt className="text-muted-foreground shrink-0">英文名</dt>
                <dd className="truncate">{site.titleEn}</dd>
              </div>
            )}
            {checkedDay && (
              <div className="flex gap-2">
                <dt className="text-muted-foreground shrink-0">最近巡检</dt>
                <dd>
                  {checkedDay}
                  {site.health?.httpStatus ? ` · HTTP ${site.health.httpStatus}` : ''}
                </dd>
              </div>
            )}
          </dl>
          {botBlocked && healthState ? (
            <p className="text-xs leading-relaxed text-amber-700 dark:text-amber-400">
              最近一次巡检：{healthState.label}——对方站点拒绝了自动访问（反爬、登录墙或按 IP 限流），
              不代表站点无法打开。点「立即直达」通常仍可正常访问，巡检恢复后本条会自动更新。
            </p>
          ) : null}
          {/*
            这一段**刻意不复述标题、简介与标签**——它们在首屏卡片与标签区已经出现，
            重复一遍只是把字数刷上去，对读者和搜索引擎都没有增量。
            这里只写页面上别处没有的事实：站内位置、收录时长、巡检状态、条目来源。
          */}
          <p className="text-xs leading-relaxed text-muted-foreground">
            {site.title} 位于「{category?.title ?? '未分类'}」分类
            {categoryCount > 1 ? (
              <>，该分类下另有 {categoryCount - 1} 个同类条目</>
            ) : hasRelatedSection ? (
              <>，下方有同类站点</>
            ) : (
              ''
            )}
            {/*
              N7：按钮只在相关区（滚动目标）实际存在时出现，条件与相关区渲染
              条件同源（hasRelatedSection），不再只看 categoryCount > 1。
              档案句只陈述「同类条目」的分类成员数，不再暗示这 N 个全部可比——
              只有已收藏的候选才能勾选（见按钮 title 与各卡片的 pick-state）。
            */}
            {hasRelatedSection && (
              <button
                type="button"
                onClick={scrollToRelated}
                className="inline-flex min-h-11 sm:min-h-6 items-center py-0.5 text-primary hover:underline"
                title="去相关站点区勾选同类站点，横向对比（不用登录）"
              >
                可横向对比
              </button>
            )}
            {archivedForDays !== null ? (archivedForDays < 1 ? `；本条自 ${createdDay} 收录，收录不足 1 天` : `；本条自 ${createdDay} 收录，已收录 ${archivedForDays} 天`) : ''}
            {checkedDay
              ? `。最近一次可达性巡检于 ${checkedDay} 完成${site.health?.httpStatus ? `，返回 HTTP ${site.health.httpStatus}` : ''}`
              : ''}
            {sourceLabel ? `；条目来源为${sourceLabel}` : ''}。
          </p>
        </section>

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
                            href={siteDetailPath({ id: alt.targetSiteId, slug: alt.targetSlug })}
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
                        title={alt.targetTitle} context={{ source: 'detail_alt_list' }}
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
                          className="inline-flex min-h-11 min-w-11 sm:min-h-0 sm:min-w-0 items-center justify-center p-1 rounded-md bg-background/90 border border-border/80 shadow-xs hover:border-primary transition-colors cursor-pointer"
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
        {alternatives.length === 0 && alternativesFallback.length > 0 && (site.status !== 'active' || healthState?.state === 'dead') && (
          <div id="alternatives-section" className="space-y-3.5 scroll-m-16">
            <div className="flex items-center justify-between">
              <h2 className="text-sm sm:text-base font-bold flex items-center gap-2 text-foreground">
                <GitFork className="w-4 h-4 text-amber-500" />
                <span>替代站点</span>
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
                        href={siteDetailPath(alt)}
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
                        className="inline-flex min-h-11 min-w-11 sm:min-h-0 sm:min-w-0 items-center justify-center p-1 rounded-md bg-background/90 border border-border/80 shadow-xs hover:border-primary transition-colors cursor-pointer"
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
                          <Link href={siteDetailPath({ id: eco.targetSiteId, slug: eco.targetSlug })} className="hover:text-primary hover:underline">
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

        {/* 相关站点：服务端下发的站内 /site 内链（爬虫可见），
            与客户端 KNN 外链推荐分开——前者补内链图，后者做发现。
            分类只有自己 1 条时退回父分类子树或全站清单，避免整块消失后
            详情页一条可爬的 /site 内链都不剩。 */}
        {(relatedCandidates.length > 0 || (category && canLinkCategory)) && (
          <section aria-labelledby="related-sites-heading" className="space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <h2
                id="related-sites-heading"
                className="text-sm sm:text-base font-bold flex items-center gap-2 text-foreground"
              >
                <LayoutGrid className="w-4 h-4 text-sky-500" />
                <span>{relatedScope === 'similar' ? '相似站点推荐' : relatedScope === 'parent' ? '同类目站点' : relatedScope === 'more' ? '更多站点' : '同分类站点'}</span>
              </h2>
              <div className="flex items-center gap-2">
                {relatedCandidates.length > initialRelated.length && (
                  <span className="text-xs text-muted-foreground shrink-0">含共享标签相似</span>
                )}
                {relatedLabel && (
                  <span className="text-xs text-muted-foreground font-mono truncate">{relatedLabel}</span>
                )}
              </div>
            </div>
            {/* N5：pick 栏与平替区、兜底平替区共用 renderComparePickBar，同一份 */}
            {relatedCandidates.length > 0 && renderComparePickBar()}
            {relatedCandidates.length > 0 && (
              <ul className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3.5">
                {relatedCandidates.map((s) => (
                  <li
                    key={s.id}
                    className={cn(
                      'rounded-xl border border-border/70 bg-card p-3.5 hover:border-sky-500/40 transition-all shadow-2xs',
                      comparePicked.includes(s.id) && 'border-primary ring-1 ring-primary/40 bg-primary/5',
                    )}
                  >
                    <div className="flex items-center gap-2">
                      <Link
                        href={siteDetailPath(s)}
                        className="flex min-w-0 flex-1 items-center gap-3 group"
                      >
                        <div data-site-icon-frame="" className="flex-shrink-0 w-9 h-9 rounded-none bg-muted/60 border border-border/50 p-1 flex items-center justify-center overflow-hidden">
                          <SiteFavicon
                            title={s.title}
                            url={s.url}
                            icon={s.iconKey ?? undefined}
                            className="w-full h-full object-contain rounded-none"
                          />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-xs sm:text-sm font-semibold truncate group-hover:text-primary transition-colors">
                            {s.title}
                          </div>
                          {s.description && (
                            <div className="text-xs text-muted-foreground line-clamp-1 mt-0.5">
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
                        className="inline-flex min-h-11 min-w-11 sm:min-h-0 sm:min-w-0 items-center justify-center p-1 rounded-md bg-background/90 border border-border/80 shadow-xs hover:border-primary transition-colors cursor-pointer shrink-0"
                      >
                        {comparePicked.includes(s.id) ? (
                          <CheckSquare className="w-4 h-4 text-primary" />
                        ) : (
                          <Square className="w-4 h-4 text-muted-foreground" />
                        )}
                      </button>
                      <SiteOutboundLink siteId={s.id} title={s.title} href={safeHref(s.url)} className="inline-flex min-h-11 min-w-11 sm:min-h-0 sm:min-w-0 items-center justify-center text-muted-foreground hover:text-primary p-1" rel={externalRel} ariaLabel={`访问 ${s.title} 官网`}>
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

        {/* 关联技术视频频道一键联动 */}
        <section aria-label="相关精选技术视频" className="rounded-2xl border border-blue-500/25 bg-blue-500/5 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-2xs">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-blue-500/10 text-blue-700 dark:text-blue-400 flex items-center justify-center shrink-0">
              <MonitorPlay className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-semibold text-foreground truncate">
                想深入学习「{site.title}」？
              </div>
              <div className="text-xs text-muted-foreground truncate mt-0.5">
                在精选技术视频库中检索相关实战视频与核心原理解析课程
              </div>
            </div>
          </div>
          <Link
            href={`/videos?q=${encodeURIComponent(site.title)}`}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-medium text-xs shrink-0 transition-all shadow-2xs self-start sm:self-auto"
          >
            <span>搜索相关教程</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </section>

        {/* 向量图谱相似推荐 (KNN) */}
        {similar.length > 0 && (
          <div className="space-y-3.5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm sm:text-base font-bold flex items-center gap-2 text-foreground">
                <Sparkles className="w-4 h-4 text-primary" />
                <span>向量图谱相似站点推荐 (KNN)</span>
              </h2>
              <span className="text-xs text-muted-foreground font-mono">{similar.length} 个推荐项</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3.5">
              {similar.map((s) => (
                <div
                  key={s.id}
                  className="group relative rounded-xl border border-border/70 glass-surface subtle-mesh p-3.5 transition-all hover:shadow-md hover:border-primary/40 hover:-translate-y-0.5 flex flex-col justify-between"
                >
                  <div className="flex items-center gap-2">
                    <Link
                      href={siteDetailPath(s)}
                      className="flex min-w-0 flex-1 items-center gap-3 group"
                    >
                      <div data-site-icon-frame="" className="flex-shrink-0 w-9 h-9 rounded-none bg-muted/60 border border-border/50 p-1 flex items-center justify-center overflow-hidden">
                        <SiteFavicon
                          title={s.title}
                          url={s.url}
                          icon={s.iconKey ?? undefined}
                          className="w-full h-full object-contain rounded-none"
                        />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs sm:text-sm font-semibold truncate group-hover:text-primary transition-colors">
                          {s.title}
                        </div>
                        {s.description && (
                          <div className="text-xs text-muted-foreground line-clamp-1 mt-0.5">
                            {s.description}
                          </div>
                        )}
                      </div>
                    </Link>
                    <SiteOutboundLink siteId={s.id} title={s.title} href={safeHref(s.url)} className="inline-flex min-h-11 min-w-11 sm:min-h-0 sm:min-w-0 items-center justify-center text-muted-foreground hover:text-primary p-1 shrink-0" rel={externalRel} ariaLabel={`访问 ${s.title} 官网`}>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </SiteOutboundLink>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 跨生态精选视频推荐：连接工具与实战教程 */}
        {relatedVideos.length > 0 ? (
          <section aria-labelledby="site-videos-heading" className="space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <h2
                id="site-videos-heading"
                className="text-sm sm:text-base font-bold flex items-center gap-2 text-foreground"
              >
                <MonitorPlay className="w-4 h-4 text-violet-500" />
                <span>「{site.title}」相关实战视频与精品教程</span>
              </h2>
              <Link
                href={`/videos?q=${encodeURIComponent(site.title)}`}
                className="text-xs text-primary hover:underline flex items-center gap-1 font-medium"
              >
                <span>在视频中心查看更多</span>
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
                  className="group rounded-xl border border-border/70 bg-card overflow-hidden hover:border-violet-500/40 hover:shadow-md transition-all flex flex-col justify-between"
                >
                  <div className="relative aspect-video w-full bg-muted overflow-hidden">
                    {video.icon || video.mediaProxyIconUrl ? (
                      // /api/videos?q=... 已下发预签名代理封面；B 站 hdslb 直链常被 ORB/403
                      // 拦截成破图（与速览面板同口径），优先用代理、无代理再回落直链。
                      <img
                        src={video.mediaProxyIconUrl || (video.icon?.startsWith('//') ? `https:${video.icon}` : video.icon)}
                        alt={video.title}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                        loading="lazy"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center bg-violet-500/5 text-violet-500/40">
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
        ) : (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-xl border border-primary/20 bg-primary/5 text-xs text-foreground">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="p-2 rounded-lg bg-primary/10 text-primary shrink-0">
                <MonitorPlay className="w-4 h-4" />
              </span>
              <div className="min-w-0">
                <span className="font-semibold text-foreground block text-sm">想看「{site.title}」的视频教程与实操演练？</span>
                <span className="text-muted-foreground text-xs block truncate">
                  本站技术视频库收录开发者视频、实操讲解与系统课程
                </span>
              </div>
            </div>
            <Link
              href={`/videos?q=${encodeURIComponent(site.title)}`}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground font-medium hover:bg-primary/90 transition-colors shrink-0 text-xs shadow-2xs"
            >
              <span>在视频中心检索相关资源</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        )}
      </div>
      {/* U-7 对比托盘：跨页选择态在详情页也可见可达 */}
      <CompareTray />
      <Footer />
    </Container>
  )
}
