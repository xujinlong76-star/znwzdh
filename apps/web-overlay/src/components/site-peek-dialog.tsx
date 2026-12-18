'use client'

import { useState, useEffect, useRef } from 'react'
import Link from 'next/link'
import type { NavigationSubItem, SiteAction, SiteLiveMetrics, SiteRelation } from '@/types/navigation'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog'
import { SiteFavicon } from '@/components/site-favicon'
import { ExternalLink, Star, Sparkles, Zap, ArrowRight, Eye, EyeOff, Search, AlertTriangle, History, Pin, Copy, FileText, Activity, Check, Loader2, ArrowLeft, RefreshCw, Layers, PlayCircle } from 'lucide-react'
import { formatDuration } from '@/lib/video-format'
import { matchVideosForTool, type LinkableVideoEntry } from '@/lib/tool-video-linker'
import {
  isProxyRequiredSite,
  markSiteUserBlocked,
  unmarkSiteUserBlocked,
  useNetworkMode,
} from '@/lib/network-mode'
import { useToast } from '@/components/ui/use-toast'
import { copyText } from '@/lib/clipboard'
import { pinSiteToWorkbench } from '@/lib/modular/workbench-bridge'
import { useFeatureMask } from '@/lib/modular/feature-mask-store'
import { Button } from '@/registry/new-york/ui/button'
import { FavoriteButton } from '@/components/favorite-button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { isSafeHttpUrl, safeHref, safeSrc, safeWindowOpen } from '@/lib/safe-url'
import { getIdentity } from '@/lib/identity'
import { reportClick } from '@/lib/navhub-api/search'
import { recordOfflineVisit } from '@/lib/offline-recent'
import { buildWaybackSnapshotUrl } from '@/lib/wayback-resolver'
import { healthDotClass, isCheckedHealthFailure, isHealthChecked, siteHealthState, siteHealthTitle } from '@/lib/site-health'
import { probeSiteLatency, type PingResult } from '@/lib/site-ping'
import {
  useAlternativesPrefetch,
  useSiteAlternatives,
  type AlternativeSite,
  type AlternativesStrategy,
} from '@/hooks/use-site-alternatives'
import {
  reportSiteIssue,
  SITE_REPORT_DETAIL_MAX,
  SITE_REPORT_DETAIL_MIN,
  SITE_REPORT_KIND_LABELS,
  SITE_REPORT_KINDS,
  type SiteReportKind,
} from '@/lib/site-report'
import { readRaw, writeRaw } from '@/lib/browser-storage'


let cachedVideoIndexPromise: Promise<LinkableVideoEntry[]> | null = null
function loadVideoIndexOnce(): Promise<LinkableVideoEntry[]> {
  if (!cachedVideoIndexPromise) {
    cachedVideoIndexPromise = fetch('/api/videos?view=index')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        const list: LinkableVideoEntry[] = []
        const cats = Array.isArray(data?.navigationItems) ? data.navigationItems : []
        for (const c of cats) {
          if (c?.enabled === false) continue
          for (const it of c?.items || []) {
            if (it && it.enabled !== false && it.hasVideoConfig && it.id && it.title) {
              list.push({ id: it.id, title: it.title, durationSec: it.durationSec })
            }
          }
          for (const sub of c?.subCategories || []) {
            if (sub?.enabled === false) continue
            for (const it of sub?.items || []) {
              if (it && it.enabled !== false && it.hasVideoConfig && it.id && it.title) {
                list.push({ id: it.id, title: it.title, durationSec: it.durationSec })
              }
            }
          }
        }
        return list
      })
      .catch(() => [])
  }
  return cachedVideoIndexPromise
}

/** 平替列表骨架屏：3 行，结构与真实卡片一一对应（40×40 图标 / 标题+徽标 / 两行描述 / 32×32 外链位） */
function AlternativesSkeleton() {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5" aria-busy="true" aria-label="正在加载同类平替推荐">
      {[0, 1, 2].map((idx) => (
        <div
          key={idx}
          className="flex items-center gap-3 p-3 rounded-xl border border-border/60 bg-card animate-pulse"
        >
          <div className="w-10 h-10 shrink-0 rounded-xl bg-muted" />
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex items-center gap-2">
              <div className="h-3.5 w-24 rounded bg-muted" />
              <div className="h-4 w-12 rounded-full bg-muted/70" />
            </div>
            <div className="h-3 w-full rounded bg-muted/60" />
            <div className="h-3 w-3/4 rounded bg-muted/60" />
          </div>
          <div className="w-8 h-8 shrink-0 rounded-lg bg-muted/70" />
        </div>
      ))}
    </div>
  )
}

/**
 * 分级相似度徽标。
 * 阈值按中枢 alternativeScore 的真实分布标定（抽样 8 个站点 top5 落在 0.588–0.674）：
 * ≥65% 高置信、60–64% 相关、<60% 弱相关；语义不可用时只写「同分类热门」，不伪造百分比。
 */
function SimilarityBadge({
  alt,
  strategy,
}: {
  alt: AlternativeSite
  strategy: AlternativesStrategy | null
}) {
  if (strategy === 'category_fallback') {
    return (
      <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
        同分类热门
      </span>
    )
  }
  const percent = Math.min(99, Math.max(1, Math.round(alt.score * 100)))
  const toneClass =
    percent >= 65
      ? 'bg-success/10 text-success-foreground border-success/20'
      : percent >= 60
        ? 'bg-primary/10 text-primary border-primary/20'
        : 'bg-muted text-muted-foreground border-transparent'
  return (
    <span
      title={`语义相似度 ${percent}%${alt.sameCategory ? ' · 同分类' : ''}`}
      className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold tabular-nums border ${toneClass}`}
    >
      {percent}% 相似
    </span>
  )
}

/**
 * 抽屉内单条平替卡片。
 * 只给左侧「原地查看」主体绑定静默预取（hover/focus 150ms 后预取下一级），
 * 右侧 ↗ 是外链直达，用户并不想在这里打开速览，不该浪费一次请求。
 */
function AlternativeRow({
  alt,
  currentSiteId,
  strategy,
  onInspect,
}: {
  alt: AlternativeSite
  currentSiteId: string
  strategy: AlternativesStrategy | null
  onInspect: (alt: AlternativeSite) => void
}) {
  const { prefetchProps, cancelPrefetch } = useAlternativesPrefetch(alt.id)

  return (
    <div className="flex items-center justify-between gap-2 p-3 rounded-xl border border-border/60 bg-card hover:border-cyan-500/40 transition-all shadow-2xs group">
      <button
        type="button"
        {...prefetchProps}
        onClick={() => {
          // 已由抽屉接管，不必再等防抖计时器
          cancelPrefetch()
          onInspect(alt)
        }}
        className="flex items-start gap-2.5 min-w-0 flex-1 text-left"
        title={`查看 ${alt.title} 的速览与平替`}
      >
        <span className="w-10 h-10 shrink-0 rounded-xl bg-muted/60 border border-border/50 flex items-center justify-center p-1.5">
          <SiteFavicon
            title={alt.title}
            url={alt.url}
            icon={alt.icon ?? undefined}
            className="w-full h-full object-contain"
          />
        </span>
        <span className="min-w-0 flex-1 space-y-1">
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-semibold truncate group-hover:text-cyan-600 transition-colors">
              {alt.title}
            </span>
            <SimilarityBadge alt={alt} strategy={strategy} />
            {alt.pricing && (
              <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                {alt.pricing}
              </span>
            )}
          </span>
          {alt.description && (
            <span className="block text-xs text-muted-foreground line-clamp-2 leading-relaxed">
              {alt.description}
            </span>
          )}
        </span>
      </button>
      <div className="flex items-center gap-1 shrink-0">
        <Link
          href={`/compare?ids=${encodeURIComponent(currentSiteId)},${encodeURIComponent(alt.id)}`}
          className="inline-flex h-8 items-center justify-center rounded-lg border border-border/70 bg-muted/40 px-2 text-[10px] font-semibold text-muted-foreground hover:border-primary/40 hover:bg-primary/10 hover:text-primary transition-colors"
          title={`将当前站点与 ${alt.title} 横向对比`}
          data-testid="alt-vs-compare-link"
        >
          VS
        </Link>
        <Button
          size="icon"
          variant="ghost"
          className="h-11 w-11 rounded-lg shrink-0"
          onClick={() => {
            if (!isSafeHttpUrl(alt.url)) return
            window.open(alt.url, '_blank', 'noopener,noreferrer')
          }}
          title={`直达 ${alt.title}`}
          aria-label={`访问 ${alt.title}`}
        >
          <ExternalLink className="w-3 h-3 text-muted-foreground group-hover:text-foreground" aria-hidden />
        </Button>
      </div>
    </div>
  )
}

interface SitePeekDialogProps {
  item: NavigationSubItem | null
  open: boolean
  onOpenChange: (open: boolean) => void
  /**
   * 该条目在首页所属的分类。只有从首页卡片打开时才有值；
   * 其它入口（标签页/专题页）没有分类上下文，置顶动作就不出现。
   */
  categoryId?: string
  isPinnedInCategory?: boolean
  onTogglePinInCategory?: (siteId: string) => void
  /**
   * 速览坞钉选：与卡片上的 Zap 按钮同源（pinToSpeedDial / unpinFromSpeedDial）。
   * 返回本次操作的结果，弹窗据此 toast——坞满 9 个时不谎报成功。
   * 不传则不渲染钉入按钮（其它入口的弹窗没有速览坞上下文）。
   */
  isSpeedDialPinned?: boolean
  onToggleSpeedDialPin?: (siteId: string) => 'pinned' | 'unpinned' | 'full'
  /**
   * 关闭时接管焦点归还。Radix 默认把焦点还给 DialogTrigger，本仓库的速览
   * 没有 Trigger（由卡片键盘触发），默认行为会把焦点丢到 body；
   * 交给调用方按需还原到触发它的那张卡片上。
   */
  onCloseAutoFocus?: (event: Event) => void
}

/**
 * 站点速览弹窗：站点简介、视觉图、雷达图、实时延迟与举报。
 * @param item 速览的站点
 * @param open 是否打开弹窗
 * @param onOpenChange 开关变化回调
 * @param categoryId 首页分类 id（仅首页卡片打开时有）
 * @param isPinnedInCategory 是否已在分类内置顶
 * @param onTogglePinInCategory 分类内置顶切换回调
 * @param onCloseAutoFocus 关闭后焦点回调
 * @returns 站点速览弹窗
 */
export function SitePeekDialog({
  item: itemProp,
  open,
  onOpenChange,
  categoryId,
  isPinnedInCategory = false,
  onTogglePinInCategory,
  isSpeedDialPinned = false,
  onToggleSpeedDialPin,
  onCloseAutoFocus,
}: SitePeekDialogProps) {
  const { toast } = useToast()
  const { removeFeature } = useFeatureMask()
  const { isCnDirectOnly, userBlockedIds, setMode: setNetworkMode } = useNetworkMode()
  /**
   * 平替连跳（2026-12-13）：抽屉里点一个平替 → 原地换成那个站的速览，
   * 并把上一站压栈，顶部给出「返回上一站」。overrideItem 为 null 时
   * 一律以外部传入的 item 为准（开关/换站由父级驱动）。
   */
  const [overrideItem, setOverrideItem] = useState<NavigationSubItem | null>(null)
  const [alternativesTrail, setAlternativesTrail] = useState<NavigationSubItem[]>([])
  /** 弹窗内容区（DialogContent 自身即滚动容器）：换站时回到顶部 */
  const scrollRef = useRef<HTMLDivElement>(null)
  const item = overrideItem ?? itemProp

  // 外部换站或关窗：连跳栈与覆盖项一并作废，避免下次打开还是上一轮的站
  useEffect(() => {
    setOverrideItem(null)
    setAlternativesTrail([])
  }, [itemProp?.id, open])
  const [actionInputs, setActionInputs] = useState<Record<string, string>>({})
  const [showIframe, setShowIframe] = useState(false)

  // P1-20：速览弹窗补齐卡片上 <640px 被藏起的两项（工作台固定、隐藏站点）。
  // 复制链接本就已在弹窗里；这两项与卡片按钮同源（同一 pinSiteToWorkbench /
  // removeFeature），移动端用户无需回卡片即可操作。
  const handleWorkbenchPin = () => {
    if (!item) return
    const res = pinSiteToWorkbench({
      siteId: item.id,
      title: item.title,
      href: item.href,
      icon: item.icon,
      description: item.description,
    })
    toast({
      title: res.ok ? '📌 已固定到工作台' : '固定提示',
      description: res.message,
    })
  }
  /**
   * 速览坞钉选（2026-12-01 进化轮）：手机正常态的唯一钉入入口——
   * 卡片上的 Zap 按钮只在 DIY 编辑态渲染，速览弹窗里补上这一颗，
   * 用户不用进编辑态就能把正在看的站钉到首屏速览坞。
   * 钉入后故意不关弹窗：用户要能原地看到按钮翻成「已钉入」态、
   * 并一键取消钉入；照抄 handleHideSite 那样钉完就关弹窗会
   * 把这条路断掉。满 9 个时 toggle 返回 'full'，这里如实提示不谎报成功。
   */
  const handleToggleSpeedDialPin = () => {
    if (!item || !onToggleSpeedDialPin) return
    const res = onToggleSpeedDialPin(item.id)
    if (res === 'full') {
      toast({
        title: '速览坞已满（9 个）',
        description: '先从速览坞移出一个站点，再钉入新站。',
      })
      return
    }
    toast({
      title: res === 'pinned' ? `📌 已钉入速览坞：${item.title}` : `已从速览坞移除：${item.title}`,
    })
  }
  const handleHideSite = () => {
    if (!item) return
    removeFeature({
      id: `site:${item.id}`,
      level: 'L3_SITE',
      title: item.title,
      parentTitle: categoryId ? `所属分类 (${categoryId})` : '站点卡片',
    })
    toast({
      title: `🙈 已隐藏站点「${item.title}」`,
      description: '已移入时间轴回收站，按 Ctrl/Cmd+Z 可立即撤销，或在 DIY 恢复中心随时还原。',
    })
    // 站点已隐藏，弹窗所指内容不再存在，直接关闭。
    onOpenChange(false)
  }
  /** 速览 iframe 状态：loading 中显示加载态，超时未 load 判定为被对方禁嵌并给兜底（A6） */
  const [previewState, setPreviewState] = useState<'idle' | 'loading' | 'loaded' | 'blocked'>('idle')
  /**
   * 同类平替：异步拉取 + 内存缓存 + 失败重试（见 hooks/use-site-alternatives.ts）。
   * 仅在弹窗打开且已知站点时才启用 siteId——关窗退场期间不发无意义请求。
   * hubId 缺省即等于 id（首屏瘦身约定），这里必须 `hubId ?? id`。
   */
  const {
    alternatives,
    strategy: alternativesStrategy,
    loading: alternativesLoading,
    error: alternativesError,
    retry: retryAlternatives,
  } = useSiteAlternatives(open && item ? item.hubId ?? item.id : null, { limit: 4 })
  const [livePing, setLivePing] = useState<PingResult | null>(null)
  const [isPinging, setIsPinging] = useState(false)
  /**
   * 本机标记：只表示「这台设备上标过该站异常」，用于刷新后仍能提示；
   * 它**不代表**平台已收到反馈——真正的上报走 reportSiteIssue（见 submitBrokenReport）。
   */
  const [hasReportedBroken, setHasReportedBroken] = useState(() => {
    try {
      return typeof window !== 'undefined' && Boolean(readRaw(`navhub:reported-broken:${item?.id ?? ''}`))
    } catch { return false }
  })
  /** 反馈表单是否展开（原地展开，不新开弹窗、不跳页） */
  const [reportFormOpen, setReportFormOpen] = useState(false)
  const [reportKinds, setReportKinds] = useState<SiteReportKind[]>(['dead-link'])
  const [reportDetail, setReportDetail] = useState('')
  const [reportContact, setReportContact] = useState('')
  const [reportSubmitting, setReportSubmitting] = useState(false)
  const [reportError, setReportError] = useState<string | null>(null)
  // P0-C：轻量真相反馈（真免费 / 实际已收费 / 国内打不开），本机去重记录并支持一键填报异常
  type TruthVoteKey = 'free_ok' | 'actually_paid' | 'cn_blocked'
  const [truthVote, setTruthVote] = useState<TruthVoteKey | null>(null)
  // P1-A：站内高相关上手教程视频（懒拉一次索引缓存，客户端精准匹配）
  const [linkedVideos, setLinkedVideos] = useState<LinkableVideoEntry[]>([])
  const [radar, setRadar] = useState<{
    summary: string
    pricingType: string
    pricingWarning: string
    accessRequirement?: string
    bestForScenarios?: string[]
    pros: string[]
    cons: string[]
    directAlternatives: string[]
    peerLinks?: Array<{ id: string; title: string; url: string }>
  } | null>(null)
  const [radarLoading, setRadarLoading] = useState(false)
  const [radarLoaded, setRadarLoaded] = useState(false)
  const [visualUrl, setVisualUrl] = useState<string | null>(null)
  const [visualLoading, setVisualLoading] = useState(false)
  /**
   * U-36 瘦身投影 C：分片里的站点只带渲染字段，重字段（actions/relations/
   * liveMetrics/workspaces）不在分片里；弹窗打开时按站懒取单站详情补齐。
   * 取不到（中枢不可达/站点无此数据）时回落到 item 自带值——与改造前一致
   * （processNavigationSubItem 本就把这些字段裁掉，取不到即不显示，不报错）。
   */
  const [siteDetail, setSiteDetail] = useState<{
    actions?: SiteAction[]
    relations?: SiteRelation[]
    liveMetrics?: SiteLiveMetrics
    workspaces?: string[]
  } | null>(null)

  // 拉取站点视觉图：进行中重复调用忽略。失败必须出声（fullscan-1211 F4：
  // 未配置图像模型时服务端恒 400，此前静默吞错，按钮转圈后无任何反馈）。
  const fetchVisual = async () => {
    if (!item?.id || visualLoading) return
    setVisualLoading(true)
    try {
      const res = await fetch(`/api/hub/sites/${encodeURIComponent(item.id)}/visual`, { method: 'POST' })
      const data = await res.json().catch(() => { /* 非 JSON 按无预览图处理，保留占位 */ return null })
      if (res.ok && data?.imageUrl) {
        setVisualUrl(data.imageUrl)
      } else {
        toast({
          title: '架构图暂不可用',
          description: data?.message ?? '图像生成功能暂不可用，稍后再试。',
          variant: 'destructive',
        })
      }
    } catch {
      toast({ title: '架构图生成失败', description: '网络异常，稍后再试。', variant: 'destructive' })
    } finally {
      setVisualLoading(false)
    }
  }

  // 拉取站点雷达图：进行中重复调用忽略
  const fetchRadar = async () => {
    if (!item?.id || radarLoading) return
    setRadarLoading(true)
    try {
      const res = await fetch(`/api/hub/sites/${encodeURIComponent(item.id)}/radar`)
      if (res.ok) {
        const data = await res.json()
        if (data.radar) {
          setRadar(data.radar)
          setRadarLoaded(true)
        }
      }
    } catch {
      // 容错降级
    } finally {
      setRadarLoading(false)
    }
  }

  useEffect(() => {
    if (!open || !item?.id) {
      setLivePing(null)
      setIsPinging(false)
      setHasReportedBroken(false)
      // 关窗即清空反馈表单：换一个站点时不能带着上一个站的说明
      setReportFormOpen(false)
      setReportKinds(['dead-link'])
      setReportDetail('')
      setReportContact('')
      setReportSubmitting(false)
      setReportError(null)
      setRadar(null)
      setRadarLoading(false)
      setRadarLoaded(false)
      setVisualUrl(null)
      setVisualLoading(false)
      setSiteDetail(null)
      setLinkedVideos([])
      return
    }
    // 打开某个站时读回它在本机的标记（上面刚清成 false；不读回等于本机标记形同虚设）
    try {
      const marked = readRaw(`navhub:reported-broken:${item.id}`)
      if (marked) setHasReportedBroken(true)
      const savedVote = window.localStorage.getItem(`navhub:truth-vote:${item.id}`)
      if (savedVote === 'free_ok' || savedVote === 'actually_paid' || savedVote === 'cn_blocked') {
        setTruthVote(savedVote)
      } else {
        setTruthVote(null)
      }
    } catch { /* 读不到本机存储就当没标记 */ }
    let cancelled = false
    // U-36：按站懒取重字段（actions/relations/liveMetrics/workspaces）
    fetch(`/api/hub/sites/${encodeURIComponent(item.id)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data && typeof data === 'object') {
          setSiteDetail({
            actions: Array.isArray(data.actions) ? data.actions : undefined,
            relations: Array.isArray(data.relations) ? data.relations : undefined,
            liveMetrics: (data.liveMetrics ?? undefined) as SiteLiveMetrics | undefined,
            workspaces: Array.isArray(data.workspaces) ? data.workspaces : undefined,
          })
        }
      })
      .catch(() => {
        // 取不到就按 item 自带值渲染（与改造前一致），不报错
      })
    // P1-A：精准匹配站内上手教程视频（仅命中高置信结果时展示）
    void loadVideoIndexOnce().then((allVids) => {
      if (!cancelled) {
        setLinkedVideos(matchVideosForTool({ title: item.title, href: item.href }, allVids, 3))
      }
    })
    return () => {
      cancelled = true
    }
  }, [open, item?.id])

  // 速览 iframe 失败兜底（DEV_BACKLOG A6）：不少站点用 X-Frame-Options / CSP
  // frame-ancestors 禁止被内嵌，这类失败既不触发 iframe 的 error 事件、
  // 也没有可靠的 JS 检测手段，此前用户点开只会看到一块白屏、没有任何解释，
  // 以为是本站坏了。这里以 load 事件为成功信号：5 秒未 load 即判定大概率
  // 被对方禁嵌，撤掉白屏、给出说明与「打开原站」入口。
  useEffect(() => {
    if (!open || !showIframe || !item?.href || !safeSrc(item.href)) {
      setPreviewState('idle')
      return
    }
    setPreviewState('loading')
    const timer = window.setTimeout(() => {
      setPreviewState((s) => (s === 'loading' ? 'blocked' : s))
    }, 5000)
    return () => window.clearTimeout(timer)
  }, [open, showIframe, item?.id, item?.href])

  if (!item) return null

  // U-36：重字段优先用懒取的单站详情，取不到时回落 item 自带值（改造前即 undefined）
  const liveMetrics = siteDetail?.liveMetrics ?? item.liveMetrics
  const actions = siteDetail?.actions ?? item.actions
  const relations = siteDetail?.relations ?? item.relations

  // 测站点实时延迟：进行中重复点击忽略，探针异常时给未连通反馈
  const handleLivePing = async () => {
    if (!item?.href || isPinging) return
    setIsPinging(true)
    try {
      const res = await probeSiteLatency(item.href)
      setLivePing(res)
    } catch {
      // 容错降级：本地探针异常时不中断界面，直接给出未连通反馈
      setLivePing({
        reachable: false,
        quality: 'unreachable',
        label: '⚠️ 探测失败',
        testedAt: Date.now(),
        error: '本地探测未成功',
      })
    } finally {
      setIsPinging(false)
    }
  }

  /** 本机标记（刷新不丢）。它只影响这台设备的提示，不等于平台收到了反馈。 */
  const markBrokenLocally = () => {
    setHasReportedBroken(true)
    try {
      writeRaw(`navhub:reported-broken:${item?.id ?? ''}`, String(Date.now()))
    } catch { /* 写不进本机存储则仅本次会话有效 */ }
  }

  /**
   * 点「反馈失效」：原地展开上报表单。
   * 接口硬约束是 detail 5–2000 字 + kinds ≥1，一键直提在契约上不成立，
   * 所以这里不替用户编造理由，只把表单展开，由用户补一句具体情况。
   */
  const handleReportBroken = () => {
    setReportError(null)
    setReportKinds(['dead-link'])
    setReportDetail('')
    setReportContact('')
    setReportFormOpen(true)
  }

  // 勾选 / 取消举报类型
  const toggleReportKind = (kind: SiteReportKind) => {
    setReportKinds((prev) =>
      prev.includes(kind) ? prev.filter((k) => k !== kind) : [...prev, kind],
    )
  }

  // 取消举报：提交中不响应，关闭表单并清空错误
  const cancelReport = () => {
    if (reportSubmitting) return
    setReportFormOpen(false)
    setReportError(null)
  }

  /**
   * 真正上报：失败时表单不关、已填内容保留、原地显示后端 err.message（429 透传）。
   * 成功才收起表单并 toast；本机标记同时写上，用于下次打开时的本地提示。
   */
  const submitBrokenReport = async (e?: React.FormEvent) => {
    e?.preventDefault()
    if (!item?.id || reportSubmitting) return
    setReportSubmitting(true)
    setReportError(null)
    try {
      await reportSiteIssue({
        siteId: item.id,
        kinds: reportKinds,
        detail: reportDetail,
        contact: reportContact || undefined,
        source: 'peek',
      })
      markBrokenLocally()
      setReportFormOpen(false)
      toast({
        title: '已提交到平台，等待人工复核',
        description: '复核通过后会修正该站点的信息；本站也已在你这台设备上标记为异常。',
      })
    } catch (err) {
      // 不关表单、不清内容：用户刚写的说明还在，改一处就能重提
      setReportError(err instanceof Error ? err.message : '提交失败，请稍后再试')
    } finally {
      setReportSubmitting(false)
    }
  }

  // 出站访问上报（A8，第 36 轮 F-N5-1）：速览弹窗是首页卡片主旅程，
  // 此前整文件零上报——「访问主站」/平替/快捷深链点完访问历史恒空。
  const reportOutboundVisit = (siteId: string, title: string, href: string) => {
    if (!siteId) return
    recordOfflineVisit({ id: siteId, title, href })
    reportClick(siteId, getIdentity())
  }

  // 提交站点快捷操作：按模板拼目标地址，仅允许 http/https 深链
  const handleActionSubmit = (action: SiteAction, e?: React.FormEvent) => {
    e?.preventDefault()
    const val = (Object.hasOwn(actionInputs, action.id) ? actionInputs[action.id] : undefined) || ''
    const targetUrl = action.urlTemplate.includes('{q}')
      ? action.urlTemplate.replace('{q}', encodeURIComponent(val))
      : action.urlTemplate
    // 安全：仅允许 http/https 深链，非法模板直接拒绝打开（防 javascript: XSS）
    if (!isSafeHttpUrl(targetUrl)) return
    reportOutboundVisit(item.id, item.title, item.href)
    window.open(targetUrl, '_blank', 'noopener,noreferrer')
  }

  /**
   * 点平替卡片：不跳页，原地把弹窗内容换成该站速览，并把当前站压入回退栈。
   * 换站后 useSiteAlternatives 会以新站 id 继续拉下一级平替，形成「平替的平替」链路。
   */
  const handleInspectAlternative = (alt: AlternativeSite) => {
    if (!item) return
    setAlternativesTrail((prev) => [...prev, item])
    setOverrideItem({
      id: alt.id,
      title: alt.title,
      href: alt.url,
      description: alt.description,
      icon: alt.icon ?? undefined,
      tags: alt.tags,
    })
    setShowIframe(false)
    // 换站后内容整体变化，滚动条留在原位会让人看到「半个新站」
    scrollRef.current?.scrollTo({ top: 0, behavior: 'auto' })
  }

  /** 顶部「返回上一站」：出栈即回，平替结果命中 Hook 的内存缓存，不会重新闪骨架屏 */
  const handleBackAlternative = () => {
    setAlternativesTrail((prev) => {
      if (prev.length === 0) return prev
      setOverrideItem(prev[prev.length - 1])
      return prev.slice(0, -1)
    })
    setShowIframe(false)
    scrollRef.current?.scrollTo({ top: 0, behavior: 'auto' })
  }

  // iframe 预览源：非法 URL 直接不渲染（safeSrc 返回 undefined）
  const previewSrc = safeSrc(item.href)
  const healthState = siteHealthState(item.health)

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o)
        if (!o) setShowIframe(false)
      }}
    >
      <DialogContent
        ref={scrollRef}
        onCloseAutoFocus={onCloseAutoFocus}
        className="w-[calc(100%-2rem)] max-w-2xl max-h-[calc(100dvh-2.5rem)] overflow-y-auto p-4 sm:p-7 glass-surface subtle-mesh border-border/80 shadow-2xl rounded-2xl">
        <DialogHeader className="space-y-3 pb-3 border-b border-border/50 pr-8 sm:pr-10">
          {alternativesTrail.length > 0 && (
            <button
              type="button"
              onClick={handleBackAlternative}
              className="inline-flex w-fit items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span className="max-w-[220px] truncate">
                返回 {alternativesTrail[alternativesTrail.length - 1].title}
              </span>
            </button>
          )}
          <div className="flex flex-col gap-3 min-w-0">
            <div className="flex items-start gap-3.5 min-w-0">
              <div className="w-11 h-11 p-2 rounded-xl bg-muted/60 border border-border/60 shadow-xs flex-shrink-0 flex items-center justify-center">
                <SiteFavicon
                  title={item.title}
                  url={item.href}
                  icon={item.icon}
                  useDefaultIcon={item.useDefaultIcon}
                  className="w-full h-full object-contain"
                />
              </div>
              <div className="min-w-0 flex-1">
                <DialogTitle className="text-lg sm:text-xl font-bold flex flex-wrap items-center gap-2 break-words">
                  <span>{item.title}</span>
                  {liveMetrics?.openSource && (
                    <Badge variant="secondary" className="text-xs bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/20 font-medium">
                      开源
                    </Badge>
                  )}
                  {liveMetrics?.githubStars && (
                    <Badge variant="outline" className="text-xs flex items-center gap-1 font-mono border-amber-500/30 bg-amber-500/5 text-amber-700 dark:text-amber-400">
                      <Star className="w-3 h-3 text-amber-500 fill-amber-500" />
                      {(liveMetrics.githubStars / 1000).toFixed(1)}k
                    </Badge>
                  )}
                </DialogTitle>
                <DialogDescription className="text-xs sm:text-sm text-muted-foreground line-clamp-2 mt-1 leading-relaxed">
                  {item.description || '无详细描述'}
                </DialogDescription>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {/**
                * 键盘/读屏用户的等价入口：卡片上的置顶、收藏按钮已退出 Tab 序列
                * （整卡只保留主链接一个停留点），必须在这里给出同样的动作，
                * 否则「方向键进操作区」对只用读屏浏览模式的用户仍是断头路。
                */}
              {onTogglePinInCategory && categoryId ? (
                <Button
                  variant="outline"
                  size="sm"
                  aria-pressed={isPinnedInCategory}
                  className="gap-1.5 min-h-11 px-3 shadow-2xs font-medium text-xs border-border/70"
                  title={isPinnedInCategory ? '取消当前分类置顶' : '置顶到当前分类首位'}
                  onClick={() => onTogglePinInCategory(item.id)}
                >
                  <Pin className={isPinnedInCategory ? 'w-3.5 h-3.5 fill-amber-500 text-amber-500' : 'w-3.5 h-3.5'} />
                  <span className="hidden sm:inline">{isPinnedInCategory ? '取消置顶' : '置顶'}</span>
                </Button>
              ) : null}
              {onToggleSpeedDialPin ? (
                <Button
                  variant="outline"
                  size="sm"
                  aria-pressed={isSpeedDialPinned}
                  className="gap-1.5 min-h-11 px-3 shadow-2xs font-medium text-xs border-border/70"
                  title={isSpeedDialPinned ? '从首屏速览坞取消固定' : '📌 钉入首屏速览坞'}
                  aria-label={isSpeedDialPinned ? `从速览坞取消固定：${item.title}` : `钉入速览坞：${item.title}`}
                  onClick={handleToggleSpeedDialPin}
                >
                  <Zap className={isSpeedDialPinned ? 'w-3.5 h-3.5 fill-amber-500 text-amber-500' : 'w-3.5 h-3.5'} />
                  <span className="hidden sm:inline">{isSpeedDialPinned ? '取消钉入' : '钉入速览坞'}</span>
                </Button>
              ) : null}
              <FavoriteButton
                site={{
                  siteId: item.id,
                  title: item.title,
                  href: item.href,
                  icon: item.icon,
                  description: item.description,
                }}
                className="h-8.5 w-8.5 rounded-lg border border-border/70 bg-background/60"
              />
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5 min-h-11 px-3 shadow-2xs font-medium text-xs text-muted-foreground hover:text-foreground border-border/70"
                title="调取 Internet Archive Wayback 历史归档快照"
                onClick={() => {
                  const snap = buildWaybackSnapshotUrl(item.href)
                  if (snap) safeWindowOpen(snap)
                }}
              >
                <History className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">历史快照</span>
              </Button>
              {/* P1-20：卡片上 <640px 被藏起的两项，在速览弹窗里补齐（移动端等效入口）。 */}
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5 min-h-11 px-3 shadow-2xs font-medium text-xs text-muted-foreground hover:text-emerald-500 border-border/70"
                title="📌 固定到工作台"
                aria-label={`固定到工作台：${item.title}`}
                onClick={handleWorkbenchPin}
              >
                <Pin className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">工作台</span>
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5 min-h-11 px-3 shadow-2xs font-medium text-xs text-muted-foreground hover:text-destructive-text hover:bg-destructive/15 border-border/70"
                title="🙈 隐藏此站点（移入回收站，可按 Ctrl+Z 撤销或随时还原）"
                aria-label={`隐藏站点：${item.title}`}
                onClick={handleHideSite}
              >
                <EyeOff className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">隐藏</span>
              </Button>
              <Button
                variant="default"
                size="sm"
                className="gap-1.5 shrink-0 min-h-11 px-3.5 shadow-xs font-medium"
                onClick={() => {
                  const u = safeHref(item.href, '')
                  if (!u || !isSafeHttpUrl(u)) return
                  reportOutboundVisit(item.id, item.title, u)
                  window.open(u, '_blank', 'noopener,noreferrer')
                }}
              >
                <span>访问主站</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </Button>
            </div>
          </div>
        </DialogHeader>

        {/* 站点连通性与健康异常提示（03 §3：文案取 siteHealthState() 的分级，
            不再直接读 ok/error 猜原因） */}
        {healthState && healthState.state !== 'accessible' && (
          <div className="mt-3 p-3 rounded-xl border border-amber-500/30 bg-amber-500/10 text-xs flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
            <div className="flex-1 space-y-1">
              <div className="font-semibold text-amber-900 dark:text-amber-200">
                站点连通性提示：{healthState.label}
              </div>
              <div className="text-amber-900 dark:text-amber-200 leading-relaxed">
                建议优先使用下方「平替雷达」中的可用替代产品，或点击右上角「历史快照」调取网页归档。
              </div>
            </div>
          </div>
        )}

        {/* 用户反馈或本地探测异常提示（跨域策略限制测速不算异常，不误报红框） */}
        {item.health?.ok !== false && (hasReportedBroken || (livePing && livePing.quality === 'unreachable')) && (
          <div className="mt-3 p-3 rounded-xl border border-rose-500/30 bg-rose-500/10 text-xs flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
            <div className="flex-1 space-y-1">
              <div className="font-semibold text-rose-900 dark:text-rose-200">
                {hasReportedBroken ? '你已在本机标记该站点异常：它可能已下线或受网络策略阻隔' : `本地探测异常：${livePing?.label || '连接超时'}`}
              </div>
              <div className="text-rose-900 dark:text-rose-200 leading-relaxed">
                建议优先使用下方为您推导的「平替雷达」替代方案，或调取右上角「历史快照」访问网页镜像。
              </div>
            </div>
          </div>
        )}

        {/* 核心行动区：深链微动作 (Deep Actions) */}
        {actions && actions.length > 0 && (
          <div className="mt-4 p-4 rounded-xl border border-primary/20 bg-primary/5 space-y-3 shadow-2xs">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-primary">
              <Zap className="w-4 h-4 text-amber-500" />
              <span>直达微动作 (Deep-Launch)</span>
            </div>
            <div className="space-y-2.5">
              {actions.map((act) => {
                const hasParam = act.urlTemplate.includes('{q}')
                return (
                  <div key={act.id} className="flex items-center gap-2">
                    {hasParam ? (
                      <form
                        onSubmit={(e) => handleActionSubmit(act, e)}
                        className="flex-1 flex items-center gap-2"
                      >
                        <div className="relative flex-1">
                          <Search className="absolute left-2.5 top-2.5 w-3.5 h-3.5 text-muted-foreground" />
                          <Input aria-label={act.placeholder || `快速执行 ${act.label}`}
                            placeholder={act.placeholder || `快速执行 ${act.label}...`}
                            value={(Object.hasOwn(actionInputs, act.id) ? actionInputs[act.id] : undefined) || ''}
                            onChange={(e) => setActionInputs({ ...actionInputs, [act.id]: e.target.value })}
                            className="h-11 pl-8 text-xs bg-background border-border/70 focus-visible:ring-primary/40"
                          />
                        </div>
                        <Button type="submit" size="sm" variant="secondary" className="min-h-11 text-xs gap-1 px-3 border border-border/60">
                          {act.label}
                          <ArrowRight className="w-3 h-3" />
                        </Button>
                      </form>
                    ) : (
                      <Button
                        size="sm"
                        variant="secondary"
                        className="min-h-11 text-xs gap-1.5 border border-border/60"
                        onClick={() => handleActionSubmit(act)}
                      >
                        <span>{act.label}</span>
                        <ArrowRight className="w-3 h-3" />
                      </Button>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {/* 平替雷达与技术栈生态 (AlternativeTo & Ecosystem) */}
        {relations && relations.length > 0 && (
          <div className="mt-4 space-y-2.5">
            <div className="flex items-center justify-between text-xs font-semibold text-muted-foreground">
              <span className="flex items-center gap-1.5">
                <Sparkles className="w-4 h-4 text-indigo-500" />
                <span>平替雷达与生态推荐 (AlternativeTo)</span>
              </span>
              <span className="text-xs font-mono text-muted-foreground">{relations.length} 个候选</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {relations.map((rel, idx) => (
                <div
                  key={idx}
                  className="flex items-start justify-between p-3 rounded-xl border border-border/60 bg-card hover:border-primary/40 transition-all shadow-2xs group"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-semibold group-hover:text-primary transition-colors">{rel.targetTitle}</span>
                      {rel.isFreeOrOpenSource && (
                        <span className="text-xs px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 font-medium">
                          开源/免费
                        </span>
                      )}
                      <span className="text-xs px-2 py-0.5 rounded bg-muted text-muted-foreground font-mono">
                        {rel.relationType === 'alternative' ? '平替' : rel.relationType === 'mirror' ? '镜像' : '技术生态'}
                      </span>
                    </div>
                    {rel.note && <p className="text-xs text-muted-foreground leading-normal">{rel.note}</p>}
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="访问该站点"
                    title={`在新标签页打开 ${rel.targetTitle}`}
                    className="h-11 w-11 shrink-0 rounded-lg hover:bg-muted"
                    onClick={() => {
                      if (!isSafeHttpUrl(rel.targetUrl)) return
                      window.open(rel.targetUrl, '_blank', 'noopener,noreferrer')
                    }}
                  >
                    <ExternalLink className="w-3 h-3 text-muted-foreground group-hover:text-foreground" />
                  </Button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 巡检哨兵防劫持与死链安全告警横幅 */}
        {isCheckedHealthFailure(item.health) && (
          <div className="mt-3 p-3.5 rounded-xl border border-rose-500/30 bg-rose-500/10 space-y-2.5 text-xs text-rose-700 dark:text-rose-400">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="font-semibold">安全哨兵告警：该站点当前响应异常或疑似失效</div>
                <div className="text-muted-foreground">
                  系统后台可用性巡检检测到该外链响应超时或状态异常，建议优先使用下方为您实时推导的洛伦兹双曲平替站点，或通过时间机器调取历史归档。
                </div>
              </div>
            </div>
            <div className="pt-0.5 pl-6.5 flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                className="min-h-11 px-2.5 text-xs gap-1.5 border-rose-500/40 bg-background/80 hover:bg-rose-500/15 text-rose-700 dark:text-rose-300 font-medium"
                onClick={() => {
                  const snap = buildWaybackSnapshotUrl(item.href)
                  if (snap) safeWindowOpen(snap)
                }}
              >
                <History className="w-3.5 h-3.5" />
                <span>访问时间机器历史镜像 (Wayback Machine)</span>
              </Button>
            </div>
          </div>
        )}

        {/* AI 全景深度透视与收费排雷 (AI Deep Radar) */}
        <div className="mt-4 p-4 rounded-xl border border-primary/25 bg-gradient-to-br from-primary/5 via-card to-background space-y-3 shadow-xs">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="p-1 rounded-md bg-primary/10 text-primary">
                <Sparkles className="w-4 h-4" />
              </span>
              <div>
                <span className="text-xs font-bold text-foreground">AI 全景透视与收费排雷</span>
              </div>
            </div>
            {!radarLoaded && (
              <Button
                size="sm"
                variant="outline"
                className="min-h-11 text-xs gap-1.5 border-primary/30 text-primary hover:bg-primary/10 cursor-pointer"
                onClick={fetchRadar}
                disabled={radarLoading}
              >
                {radarLoading ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>透视推导中...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>即刻透视</span>
                  </>
                )}
              </Button>
            )}
          </div>

          {radarLoading && (
            <div className="py-3 flex items-center justify-center gap-2 text-xs text-muted-foreground animate-pulse">
              <Loader2 className="w-4 h-4 animate-spin text-primary" />
              <span>正在调取 AI 深度分析站点定位与真实收费门槛...</span>
            </div>
          )}

          {radarLoaded && radar && (
            <div className="space-y-3 pt-1 text-xs">
              <div className="p-2.5 rounded-lg bg-background/80 border border-border/60 text-muted-foreground leading-relaxed">
                <span className="font-semibold text-foreground">💡 核心画像：</span>
                {radar.summary}
              </div>

              <div className="flex flex-wrap items-start gap-2 p-2.5 rounded-lg border border-border/60 bg-muted/30">
                <Badge
                  variant="outline"
                  className={
                    radar.pricingType.includes('免费') || radar.pricingType.includes('开源')
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 font-semibold'
                      : radar.pricingType.includes('订阅')
                      ? 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400 font-semibold'
                      : 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-400 font-semibold'
                  }
                >
                  {radar.pricingType}
                </Badge>
                {radar.accessRequirement && (
                  <Badge variant="secondary" className="text-[11px] font-medium">
                    AI 透视门槛（非巡检）：{radar.accessRequirement}{isHealthChecked(item.health) ? '' : ' · 本站尚未巡检'}
                  </Badge>
                )}
                <span className="text-muted-foreground flex-1 min-w-[180px] pt-0.5">
                  <span className="font-semibold text-foreground">收费排雷：</span>
                  {radar.pricingWarning}
                </span>
              </div>

              {radar.bestForScenarios && radar.bestForScenarios.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-muted-foreground font-semibold">适用高频场景：</span>
                  {radar.bestForScenarios.map((sc, i) => (
                    <Badge key={i} variant="outline" className="text-[11px] px-2 py-0.5 border-primary/25 bg-primary/5 text-primary font-normal">
                      {sc}
                    </Badge>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {radar.pros && radar.pros.length > 0 && (
                  <div className="space-y-1 p-2 rounded-lg bg-emerald-500/5 border border-emerald-500/20">
                    <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
                      <Check className="w-3 h-3" />
                      核心亮点
                    </span>
                    <ul className="list-disc list-inside space-y-0.5 text-muted-foreground">
                      {radar.pros.map((p, i) => (
                        <li key={i} className="truncate">{p}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {radar.cons && radar.cons.length > 0 && (
                  <div className="space-y-1 p-2 rounded-lg bg-amber-500/5 border border-amber-500/20">
                    <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-400 flex items-center gap-1">
                      <AlertTriangle className="w-3 h-3" />
                      使用门槛 / 局限
                    </span>
                    <ul className="list-disc list-inside space-y-0.5 text-muted-foreground">
                      {radar.cons.map((c, i) => (
                        <li key={i} className="truncate">{c}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>

              {((radar.peerLinks && radar.peerLinks.length > 0) || (radar.directAlternatives && radar.directAlternatives.length > 0)) && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-border/40">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-muted-foreground font-semibold">AI 甄选平替直达：</span>
                    {radar.peerLinks && radar.peerLinks.length > 0
                      ? radar.peerLinks.map((pl, i) => (
                          <Button
                            key={i}
                            variant="secondary"
                            size="sm"
                            className="min-h-11 text-[11px] px-2 py-0 gap-1 font-medium hover:text-primary"
                            onClick={() => safeWindowOpen(pl.url)}
                          >
                            <span>{pl.title}</span>
                            <ExternalLink className="w-2.5 h-2.5" />
                          </Button>
                        ))
                      : radar.directAlternatives.map((alt, i) => (
                          <Badge key={i} variant="secondary" className="text-[11px] px-2 py-0.5 font-normal">
                            {alt}
                          </Badge>
                        ))}
                  </div>
                  {!visualUrl && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="min-h-11 text-[11px] px-2 gap-1 text-muted-foreground hover:text-primary"
                      onClick={fetchVisual}
                      disabled={visualLoading}
                    >
                      {visualLoading ? (
                        <>
                          <Loader2 className="w-3 h-3 animate-spin" />
                          <span>生成架构图中...</span>
                        </>
                      ) : (
                        <>
                          <Sparkles className="w-3 h-3 text-primary" />
                          <span>📐 生成架构与数据流示意图</span>
                        </>
                      )}
                    </Button>
                  )}
                </div>
              )}

              {visualUrl && (
                <div className="space-y-2 pt-1">
                  <div className="relative rounded-lg overflow-hidden border border-border/60 aspect-video bg-muted/40 max-h-56 shadow-md">
                    {/* 2026-11-06 深扫 F-6：visualUrl 来自服务端下发的 data.imageUrl（外部可控），
                        统一过 safeSrc 与 safeWindowOpen。 */}
                    <img src={safeSrc(visualUrl)} alt={`${item.title} 架构与数据流示意图`} className="w-full h-full object-cover" />
                  </div>
                  <div className="flex justify-end gap-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="min-h-11 text-[11px] text-muted-foreground"
                      onClick={() => safeWindowOpen(visualUrl)}
                    >
                      <ExternalLink className="w-3 h-3 mr-1" />
                      查看高清架构图
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* 同类平替推荐：骨架屏 → 失败重试 → 列表（分级相似度徽标）→ 空态 */}
        <div className="mt-4 pt-3.5 border-t border-border/50">
          <div className="flex items-center justify-between mb-2.5 gap-2">
            <span className="text-xs font-medium text-muted-foreground flex items-center gap-1.5 min-w-0">
              <Layers className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">同类平替推荐</span>
            </span>
            {!alternativesLoading && !alternativesError && alternatives.length > 0 && (
              <span className="text-[11px] text-muted-foreground shrink-0">
                {alternativesStrategy === 'category_fallback'
                  ? `同分类热门 · ${alternatives.length} 个`
                  : `语义匹配 · ${alternatives.length} 个`}
              </span>
            )}
          </div>

          {alternativesLoading ? (
            <AlternativesSkeleton />
          ) : alternativesError ? (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-border/60 bg-muted/20 px-3.5 py-3">
              <div className="flex min-w-0 items-center gap-2.5">
                <AlertTriangle className="w-4 h-4 shrink-0 text-rose-500" />
                <div className="min-w-0">
                  <p className="text-xs font-medium text-foreground">平替推荐加载失败</p>
                  <p className="truncate text-[11px] text-muted-foreground">
                    连接异常（{alternativesError}），可点击右侧重试
                  </p>
                </div>
              </div>
              <Button
                variant="outline"
                size="sm"
                className="shrink-0 min-h-9 gap-1 text-xs border-border/70 hover:bg-muted"
                onClick={retryAlternatives}
              >
                <RefreshCw className="w-3.5 h-3.5" />
                重试
              </Button>
            </div>
          ) : alternatives.length > 0 ? (() => {
            const visibleAlts = isCnDirectOnly
              ? alternatives.filter(
                  (alt) =>
                    !isProxyRequiredSite(
                      { id: alt.id, title: alt.title, href: alt.url, description: alt.description, tags: alt.tags },
                      userBlockedIds,
                    ),
                )
              : alternatives
            const hiddenAltCount = alternatives.length - visibleAlts.length
            return (
              <div className="space-y-2">
                {visibleAlts.length > 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {visibleAlts.map((alt) => (
                      <AlternativeRow
                        key={alt.id}
                        alt={alt}
                        currentSiteId={item.hubId ?? item.id}
                        strategy={alternativesStrategy}
                        onInspect={handleInspectAlternative}
                      />
                    ))}
                  </div>
                ) : null}
                {hiddenAltCount > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/20 px-3 py-1.5 text-[11px] text-muted-foreground">
                    <span>已按「仅国内直连」隐藏 {hiddenAltCount} 个需海外网络平替</span>
                    <button
                      type="button"
                      onClick={() => setNetworkMode('all')}
                      className="font-medium text-primary hover:underline cursor-pointer"
                    >
                      切换为全部站点
                    </button>
                  </div>
                )}
              </div>
            )
          })() : (
            <div className="p-4 rounded-xl border border-dashed border-border/60 text-center text-xs text-muted-foreground bg-muted/10">
              暂无同类平替收录，欢迎投稿补充优质替代工具
            </div>
          )}
        </div>

        {/* P0-C：实测真相轻投票（直击假免费/需魔法痛点，点异常项可顺手展开上报） */}
        <div
          data-testid="site-truth-votes"
          className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/60 bg-muted/20 px-3 py-2 text-xs"
        >
          <span className="text-[11px] text-muted-foreground">实测体验如何？帮后来者避坑：</span>
          <div className="flex flex-wrap items-center gap-1.5">
            {([
              { key: 'free_ok', label: '✅ 实测免费/可用' },
              { key: 'actually_paid', label: '💸 实际已收费' },
              { key: 'cn_blocked', label: '🚧 国内打不开' },
            ] as const).map((opt) => {
              const active = truthVote === opt.key
              return (
                <button
                  key={opt.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setTruthVote(opt.key)
                    try {
                      window.localStorage.setItem(`navhub:truth-vote:${item.id}`, opt.key)
                    } catch { /* ignore */ }
                    if (opt.key === 'cn_blocked') {
                      markSiteUserBlocked(item.id)
                    } else if (opt.key === 'free_ok') {
                      unmarkSiteUserBlocked(item.id)
                    }
                    toast({
                      title: `已记录实测反馈：${opt.label}`,
                      description:
                        opt.key === 'cn_blocked'
                          ? '已加入本机不可直连清单，开启「仅国内直连」时将自动隐藏。'
                          : opt.key === 'free_ok'
                            ? '感谢实测核验，帮助更多用户放心使用。'
                            : '如需同步给平台复核修正，可点击下方「反馈失效」补充详情。',
                    })
                  }}
                  className={
                    active
                      ? 'rounded-full border border-primary/40 bg-primary/10 px-2.5 py-1 text-[11px] font-medium text-primary transition-colors cursor-pointer'
                      : 'rounded-full border border-border/70 bg-background px-2.5 py-1 text-[11px] text-muted-foreground hover:text-foreground hover:border-primary/40 transition-colors cursor-pointer'
                  }
                >
                  {opt.label}
                </button>
              )
            })}
          </div>
        </div>

        {/* P1-A：站内精选上手教程（工具库 ↔ 视频库双向联动，仅在精准命中时展示） */}
        {linkedVideos.length > 0 && (
          <div data-testid="peek-linked-videos" className="mt-4 space-y-2">
            <div className="flex items-center justify-between text-xs font-semibold text-muted-foreground">
              <span className="flex items-center gap-1.5">
                <PlayCircle className="w-3.5 h-3.5 text-primary" />
                <span>站内实战上手教程</span>
              </span>
              <span className="text-[11px] text-muted-foreground">{linkedVideos.length} 节精选视频</span>
            </div>
            <div className="space-y-1.5">
              {linkedVideos.map((vid) => (
                <Link
                  key={vid.id}
                  href={`/videos/player?id=${encodeURIComponent(vid.id)}`}
                  className="flex items-center justify-between gap-2 rounded-xl border border-border/60 bg-card px-3 py-2 text-xs hover:border-primary/40 hover:bg-accent/40 transition-colors"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <PlayCircle className="w-3.5 h-3.5 text-primary shrink-0" />
                    <span className="truncate font-medium text-foreground">{vid.title}</span>
                  </span>
                  {vid.durationSec ? (
                    <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                      {formatDuration(vid.durationSec)}
                    </span>
                  ) : null}
                </Link>              ))}
            </div>
          </div>
        )}

        {/* 实时沙箱速览切换 */}
        <div className="mt-4 pt-3.5 border-t border-border/50">
          <div className="flex items-center justify-between mb-2.5">
            <span className="text-xs font-medium text-muted-foreground flex items-center gap-1.5">
              <Eye className="w-3.5 h-3.5" />
              <span>沙箱快速预览 (Sandboxed Preview)</span>
            </span>
            <Button
              variant="outline"
              size="sm"
              className="min-h-11 text-xs border-border/70 hover:bg-muted"
              onClick={() => setShowIframe(!showIframe)}
            >
              {showIframe ? '关闭预览窗' : '呼出即时沙箱'}
            </Button>
          </div>

          {showIframe ? (
            previewSrc ? (
            <div className="relative w-full h-80 rounded-xl border border-border/70 overflow-hidden bg-muted/20 shadow-inner">
              {/* 安全说明：故意不给 allow-same-origin —— 它和 allow-scripts 同时出现时，
                  被嵌入页面可以自我解除沙箱并顺着同源访问本站（XSS）。代价是少数
                  依赖同源存储的站点预览不完整，但预览本就不该有这种权限。 */}
              <iframe
                src={previewSrc}
                className="w-full h-full border-0"
                sandbox="allow-scripts allow-forms allow-popups"
                loading="lazy"
                title={`Preview of ${item.title}`}
                onLoad={() => setPreviewState((s) => (s === 'loading' ? 'loaded' : s))}
              />
              {previewState === 'loading' && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-muted/30 text-xs text-muted-foreground">
                  <Loader2 className="w-5 h-5 animate-spin" />
                  <span>正在加载 {item.title} 的预览…</span>
                </div>
              )}
              {previewState === 'blocked' && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-card p-6 text-center">
                  <AlertTriangle className="w-6 h-6 text-amber-500" />
                  <p className="text-sm font-medium">这个站点没能在预览窗里打开</p>
                  <p className="text-xs text-muted-foreground leading-relaxed max-w-sm">
                    不少站点（如 GitHub、知乎）出于安全策略禁止被嵌入到其他网页中，这不是本站故障。你可以直接去原站查看：
                  </p>
                  <Button size="sm" className="gap-1.5" onClick={() => safeWindowOpen(previewSrc)}>
                    <ExternalLink className="w-3.5 h-3.5" />
                    打开原站
                  </Button>
                </div>
              )}
            </div>
            ) : (
              <div className="p-4 rounded-xl border border-dashed border-rose-500/40 text-center text-xs text-muted-foreground bg-muted/10">
                该站点地址不安全，已拦截预览（仅允许 http/https）。
              </div>
            )
          ) : (
            <div className="p-4 rounded-xl border border-dashed border-border/60 text-center text-xs text-muted-foreground bg-muted/10">
              点击上方“呼出即时沙箱”可在安全隔离环境中即刻体验该站点，无需新开标签页。
            </div>
          )}
        </div>

        {/* 底部元数据状态条 */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground pt-3 border-t border-border/50">
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            <span className="shrink-0">网址:</span>
            <span className="font-mono text-foreground/80 truncate max-w-[180px] sm:max-w-[280px] select-all">{item.href}</span>
            <Button
              variant="outline"
              size="sm"
              className="min-h-11 px-2 text-[11px] gap-1 text-muted-foreground hover:text-foreground shrink-0 border-border/60"
              title="复制网址链接"
              onClick={async () => {
                const res = await copyText(item.href)
                if (res.ok) {
                  toast({ title: '已复制网址', description: item.href })
                } else {
                  toast({ title: '复制失败', description: res.reason, variant: 'destructive' })
                }
              }}
            >
              <Copy className="w-3 h-3" />
              <span>复制链接</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="min-h-11 px-2 text-[11px] gap-1 text-muted-foreground hover:text-foreground shrink-0 border-border/60"
              title="复制 Markdown 引用 [标题](链接)"
              onClick={async () => {
                const md = `[${item.title}](${item.href})`
                const res = await copyText(md)
                if (res.ok) {
                  toast({ title: '已复制 Markdown', description: md })
                } else {
                  toast({ title: '复制失败', description: res.reason, variant: 'destructive' })
                }
              }}
            >
              <FileText className="w-3 h-3" />
              <span>Markdown</span>
            </Button>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {healthState && (
              <div
                className="flex items-center gap-1.5 font-mono"
                title={siteHealthTitle(item.health) ?? '服务端远端巡检结果'}
              >
                <span className={`w-2 h-2 rounded-full ${healthDotClass(healthState)}`} />
                <span>{healthState.label}</span>
              </div>
            )}

            {/* 本地测速探针 */}
            {livePing ? (
                <span
                  className={`inline-flex items-center gap-1 text-[11px] font-mono px-2 py-0.5 rounded-full border ${
                    livePing.reachable
                      ? 'bg-success/10 text-success-foreground border-success/20'
                      : livePing.quality === 'restricted'
                        ? 'bg-muted text-muted-foreground border-border/70'
                        : 'bg-destructive/15 text-destructive-text border-destructive/20'
                  }`}
                title={`本机浏览器探测：${livePing.error || livePing.label}`}
              >
                <Activity className="w-3 h-3" />
                <span>{livePing.label}</span>
              </span>
            ) : (
              <Button
                variant="outline"
                size="sm"
                disabled={isPinging}
                onClick={handleLivePing}
                className="min-h-11 px-2 text-[11px] gap-1 text-muted-foreground hover:text-foreground shrink-0 border-border/60"
                title="在本地浏览器测试当前对该站点的实际访问延迟"
              >
                {isPinging ? <Loader2 className="w-3 h-3 animate-spin" /> : <Activity className="w-3 h-3" />}
                <span>{isPinging ? '测速中…' : '测速'}</span>
              </Button>
            )}

            {/* 反馈失效：点开在原地展开上报表单（不新开弹窗、不跳页），
                真正调 reportSiteIssue 上报平台。左侧小字只是「本机标记」，
                与「已提交平台」是两件事，文案上必须分开说。 */}
            {hasReportedBroken && (
              <span
                className="text-[11px] text-muted-foreground flex items-center gap-1 px-1"
                title="本机标记：只在这台设备上记过该站异常，不代表平台已收到反馈"
              >
                <Check className="w-3 h-3 text-emerald-500" />
                <span>本机已标记</span>
              </span>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={reportFormOpen ? cancelReport : handleReportBroken}
              aria-expanded={reportFormOpen}
              aria-controls="site-peek-report-form"
              className="min-h-11 px-2 text-[11px] gap-1 text-muted-foreground hover:text-destructive-text hover:border-destructive/40 shrink-0 border-border/60"
              title="向平台反馈该网站打不开、连接超时或死链"
            >
              <AlertTriangle className="w-3 h-3" />
              <span>{reportFormOpen ? '收起反馈' : '反馈失效'}</span>
            </Button>
          </div>
        </div>

        {/* 失效反馈表单（原地展开，不新开弹窗）：契约要求 kinds ≥1 且 detail 5–2000 字，
            所以必须让用户自己写一句具体情况，不能一键直提。 */}
        {reportFormOpen && (
          <form
            id="site-peek-report-form"
            onSubmit={submitBrokenReport}
            className="mt-3 rounded-xl border border-border/70 bg-muted/20 p-3 sm:p-4 space-y-3"
          >
            <p className="text-xs text-muted-foreground leading-relaxed">
              提交后会进入平台人工复核队列，不会立刻改数据。你写的具体情况越具体，复核越快。
            </p>
            <fieldset>
              <legend className="text-xs font-medium mb-1.5">问题类型（可多选）</legend>
              <div className="flex flex-wrap gap-1.5">
                {SITE_REPORT_KINDS.map((kind) => (
                  <label
                    key={kind}
                    className="inline-flex items-center gap-1.5 rounded-full border border-border/70 px-2.5 py-1 text-[11px] cursor-pointer hover:bg-accent has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
                  >
                    <input
                      type="checkbox"
                      checked={reportKinds.includes(kind)}
                      onChange={() => toggleReportKind(kind)}
                      className="accent-primary"
                    />
                    {SITE_REPORT_KIND_LABELS[kind]}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="space-y-1">
              <label htmlFor="site-peek-report-detail" className="text-xs font-medium">
                具体情况
              </label>
              <textarea
                id="site-peek-report-detail"
                value={reportDetail}
                onChange={(e) => setReportDetail(e.target.value)}
                rows={3}
                maxLength={SITE_REPORT_DETAIL_MAX}
                aria-describedby="site-peek-report-detail-hint"
                placeholder={`请具体说明哪里不对（${SITE_REPORT_DETAIL_MIN}–${SITE_REPORT_DETAIL_MAX} 字），比如：点开是 404 / 一直连接超时…`}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
              <p id="site-peek-report-detail-hint" className="text-[11px] text-muted-foreground text-right">
                {reportDetail.trim().length}/{SITE_REPORT_DETAIL_MAX} 字（至少 {SITE_REPORT_DETAIL_MIN} 字）
              </p>
            </div>
            <div className="space-y-1">
              <label htmlFor="site-peek-report-contact" className="text-xs font-medium">
                联系方式（可选）
              </label>
              <input
                id="site-peek-report-contact"
                type="text"
                value={reportContact}
                onChange={(e) => setReportContact(e.target.value)}
                maxLength={200}
                placeholder="邮箱或其它联系方式，方便我们追问"
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </div>
            {reportError && (
              <p role="alert" className="text-xs text-destructive-text">
                {reportError}
              </p>
            )}
            <DialogFooter className="gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={cancelReport}
                disabled={reportSubmitting}
                className="min-h-11 cursor-pointer"
              >
                取消
              </Button>
              <Button type="submit" size="sm" disabled={reportSubmitting} className="min-h-11 cursor-pointer gap-1.5">
                {reportSubmitting && <Loader2 className="w-3 h-3 animate-spin" />}
                {reportSubmitting ? '提交中…' : '提交到平台'}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
