'use client'

import dynamic from 'next/dynamic'

/**
 * 管理台插件市场审核与治理页面 (Admin Plugin Review & Governance Console)
 *
 * 遵循 docs/PLUGIN-MARKET-DESIGN-2026-10-19.md：
 * 1. 状态机闭环：支持管理员对待审插件 approve 上架、reject 驳回并附带理由、delist 违规下架；
 * 2. 状态标签联动：即时呈现 pending 待审计数与举报告警；
 * 3. 审计留痕：所有审核动作均调用 /api/plugins/:slug/review 并落入审计日志。
 */

import { useState, useEffect, useCallback } from 'react'
import Link from 'next/link'
import { Container } from '@/components/ui/container'
import { Footer } from '@/components/footer'
import { fetchOfficialSeedStatus, syncOfficialSeedCatalog, type HubSeedCatalogStatus, type HubSeedSyncResult } from '@/lib/navhub-api/ecosystem';
import { fetchAdminPlugins, reviewPlugin, undoPluginReject, fetchPluginTelemetry, deletePluginReview, fetchPluginVersions, fetchPluginVersionDetail, type HubPluginItem, type HubPluginTelemetryMetrics } from '@/lib/navhub-api/plugins';
import { fetchPluginFunnel, fetchPluginGovernance, fetchAdminPluginReviews, moderatePluginReview, setPluginFeatured, diffPluginManifestsApi, type HubPluginFunnel, type HubPluginGovernanceAlert, type HubAdminPluginReview } from '@/lib/navhub-api/governance';
import { pluginKindLabel } from '@/lib/plugins/plugin-manifest'
import { pluginDetailHref } from '@/lib/plugins/detail-href'
import { PluginDiffView } from '@/components/plugins/plugin-diff-view'
import { EmptyState } from '@/components/ui/empty-state'
import { HubDegradedNotice } from '@/components/hub-degraded-notice'
import { describeDegrade, type DegradeNotice } from '@/lib/degrade'
import { pushPluginUndo } from '@/lib/plugin-undo'
import { Badge } from '@/components/ui/badge'
import {
  Dialog,
  DialogFooter,
} from '@/components/ui/dialog'
import { AccessibleDialogContent } from '@/components/ui/accessible-dialog'
import {
  ArrowLeft,
  Radio,
  ShieldCheck,
  Check,
  Clock,
  AlertTriangle,
  Loader2,
  RefreshCw,
  Globe,
  LayoutGrid,
  Palette,
  ExternalLink,
  Flag,
  PackageCheck,
  RotateCcw,
  Undo2,
  FileCode,
  Sparkles,
  Crown,
  Eye,
  MousePointerClick,
  Download,
  Gauge,
  MessageSquareWarning,
  Search,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { formatZhDate } from '@/lib/date-format'

const STATUS_TABS = [
  { key: 'pending', label: '待审核' },
  { key: 'published', label: '已上架' },
  { key: 'quarantined', label: '已隔离' },
  { key: 'rejected', label: '已驳回' },
  { key: 'delisted', label: '已下架' },
] as const

/** 预警类的展示口径：chip 文案 + 完整 Tailwind 类（拼类名会在构建时被裁剪，必须写全） */
const GOVERNANCE_KIND_META: Record<HubPluginGovernanceAlert['kind'], { label: string; chip: string }> = {
  pending_sla: {
    label: '待审超 SLA',
    chip: 'bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30',
  },
  reported: {
    label: '插件被举报',
    chip: 'bg-rose-500/10 text-rose-700 dark:text-rose-400 border-rose-500/30',
  },
  review_reported: {
    label: '评价被举报',
    chip: 'bg-violet-500/10 text-violet-700 dark:text-violet-400 border-violet-500/30',
  },
}

/**
 * 预警按类计数（纯函数，可单测）。
 *
 * 面板头部必须报「哪一类有几条」：只报总数的话，管理员看到「3 条预警」无法
 * 判断是「3 个投稿压了两天没审」还是「3 次举报」——前者要清队列，后者要下架。
 */
export function groupGovernanceAlerts(alerts: HubPluginGovernanceAlert[]) {
  const counts = { pending_sla: 0, reported: 0, review_reported: 0 }
  for (const alert of alerts) {
    if (Object.hasOwn(counts, alert.kind)) counts[alert.kind] += 1
  }
  return counts
}

/**
 * 转化率文案（纯函数，可单测）。
 *
 * 分母为 0 时不能报「0.0%」：那是「没采到埋点」，不是「没人转化」。把缺数据渲染成
 * 一个看起来真实的比率，管理员会按它去改市场文案与推荐位——返回 null 让调用方出
 * 「不可用」提示。
 */
export function funnelConversionSummary(funnel: HubPluginFunnel): string | null {
  if (!Number.isFinite(funnel.totals.views) || funnel.totals.views <= 0) return null
  // 0–1 的比率转一位小数百分比，越界值夹到 0–1
  const pct = (v: number) => `${(Math.max(0, Math.min(1, v)) * 100).toFixed(1)}%`
  return `浏览→点击 ${pct(funnel.conversion.viewToClick)} · 点击→安装 ${pct(
    funnel.conversion.clickToInstall,
  )} · 浏览→安装 ${pct(funnel.conversion.viewToInstall)}`
}

// 插件市场漏斗面板：近 N 天浏览/点击/安装转化
function FunnelPanel({ funnel }: { funnel: HubPluginFunnel }) {
  const summary = funnelConversionSummary(funnel)
  const last7 = funnel.series.slice(-7)
  const peakViews = Math.max(1, ...last7.map((d) => d.views))
  const cells = [
    { key: 'views', label: '详情页浏览', value: funnel.totals.views, icon: Eye, tone: 'text-sky-700 dark:text-sky-400' },
    { key: 'clicks', label: '安装点击', value: funnel.totals.installClicks, icon: MousePointerClick, tone: 'text-violet-600 dark:text-violet-400' },
    { key: 'installs', label: '安装成功', value: funnel.totals.installs, icon: Download, tone: 'text-emerald-700 dark:text-emerald-400' },
    { key: 'uninstalls', label: '卸载点击', value: funnel.totals.uninstalls, icon: RotateCcw, tone: 'text-muted-foreground' },
  ]
  return (
    <section aria-label="插件市场漏斗" className="rounded-2xl border border-border/80 bg-card/60 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Gauge className="w-4 h-4 text-primary" aria-hidden />
          <h2 className="text-sm font-semibold text-foreground">近 {funnel.days} 天市场漏斗</h2>
        </div>
        <span className="text-[11px] font-mono text-muted-foreground">
          {summary ?? '浏览埋点为 0，转化率不可用'}
        </span>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {cells.map((cell) => (
          <div key={cell.key} className="rounded-xl border border-border/60 bg-background/40 p-3">
            <div className={`flex items-center gap-1.5 text-[11px] ${cell.tone}`}>
              <cell.icon className="w-3.5 h-3.5" aria-hidden />
              <span>{cell.label}</span>
            </div>
            <div className="text-lg font-bold font-mono text-foreground pt-0.5">{cell.value}</div>
          </div>
        ))}
      </div>

      {last7.some((d) => d.views > 0 || d.installs > 0) && (
        <div className="space-y-1">
          <p className="text-[11px] text-muted-foreground">近 7 天按日（条长按当日浏览量归一）：</p>
          <div className="space-y-1">
            {last7.map((day) => (
              <div key={day.date} className="flex items-center gap-2 text-[11px] font-mono text-muted-foreground">
                <span className="w-20 shrink-0">{day.date.slice(5)}</span>
                <span className="h-2 rounded-full bg-sky-500/40" style={{ width: `${Math.round((day.views / peakViews) * 40) + 2}%` }} aria-hidden />
                <span className="tabular-nums">浏览 {day.views}</span>
                <span className="tabular-nums">安装 {day.installs}</span>
                {day.reports > 0 && <span className="tabular-nums text-rose-700 dark:text-rose-400">举报 {day.reports}</span>}
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}

// 插件治理预警面板：超 SLA 待审与举报统计
function GovernancePanel({
  alerts,
  failed,
  generatedAt,
  onFocus,
}: {
  alerts: HubPluginGovernanceAlert[]
  failed: boolean
  generatedAt: number
  onFocus: (alert: HubPluginGovernanceAlert) => void
}) {
  const counts = groupGovernanceAlerts(alerts)
  return (
    <section aria-label="插件治理预警" className="rounded-2xl border border-border/80 bg-card/60 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <MessageSquareWarning className="w-4 h-4 text-amber-500" aria-hidden />
          <h2 className="text-sm font-semibold text-foreground">治理预警</h2>
          {!failed && alerts.length > 0 && (
            <span className="text-[11px] font-mono text-muted-foreground">
              超 SLA {counts.pending_sla} · 插件举报 {counts.reported} · 评价举报 {counts.review_reported}
            </span>
          )}
        </div>
        <span className="text-[11px] font-mono text-muted-foreground">
          {/* generatedAt===0 是中枢没答上来，不是「没有预警」；两种状态不能共用一个空态 */}
          {failed ? '预警数据本次未取回' : `生成于 ${formatZhDate(generatedAt)}`}
        </span>
      </div>

      {failed ? (
        <p className="text-xs leading-relaxed text-amber-700 dark:text-amber-400">
          预警聚合这次没能从中枢取回。这里显示为空，不代表没有压了两天待审的投稿，也不代表没有累计举报。
        </p>
      ) : alerts.length === 0 ? (
        <p className="text-xs leading-relaxed text-muted-foreground">
          当前没有触发阈值的预警：待审投稿均未超过 48 小时，也没有累计 3 次以上的插件或评价举报。
        </p>
      ) : (
        <>
          <ul className="space-y-1.5">
            {alerts.slice(0, 12).map((alert, idx) => {
              const meta = (Object.hasOwn(GOVERNANCE_KIND_META, alert.kind) ? GOVERNANCE_KIND_META[alert.kind] : undefined) ?? { label: alert.kind, chip: 'bg-muted text-muted-foreground border-border/40' }
              return (
                <li
                  key={`${alert.kind}:${alert.slug}:${idx}`}
                  className="flex flex-wrap items-center gap-2 rounded-xl border border-border/60 bg-background/40 px-3 py-2"
                >
                  <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-md border ${meta.chip}`}>{meta.label}</span>
                  <span className="text-xs font-medium text-foreground truncate max-w-[240px]">{alert.name}</span>
                  <span className="text-[11px] text-muted-foreground">{alert.detail}</span>
                  <button
                    type="button"
                    onClick={() => onFocus(alert)}
                    className="ml-auto text-[11px] px-2 py-0.5 rounded-md border border-border/60 text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors"
                  >
                    在队列中定位
                  </button>
                </li>
              )
            })}
          </ul>
          {alerts.length > 12 && (
            <p className="text-[11px] text-muted-foreground">只列出按严重度排序的前 12 条（本次共 {alerts.length} 条）。</p>
          )}
        </>
      )}
    </section>
  )
}

const PluginTapsModal = dynamic(
  () => import('@/components/plugins/plugin-taps-modal').then((m) => m.PluginTapsModal),
  { ssr: false }
)
/**
 * 插件管理页：插件列表、市场漏斗、治理预警与评价审核。
 * 数据来自插件管理接口。
 */
export default function AdminPluginsPage() {
  const [plugins, setPlugins] = useState<HubPluginItem[]>([])
  const [telemetry, setTelemetry] = useState<HubPluginTelemetryMetrics | null>(null)
  const [funnel, setFunnel] = useState<HubPluginFunnel | null>(null)
  const [governance, setGovernance] = useState<HubPluginGovernanceAlert[]>([])
  const [adminReviews, setAdminReviews] = useState<HubAdminPluginReview[]>([])
  const [reviewStatus, setReviewStatus] = useState<'visible' | 'hidden'>('visible')
  const [reviewsLoading, setReviewsLoading] = useState(false)
  const [rankDrafts, setRankDrafts] = useState<Record<string, number>>({})
  const [pendingCount, setPendingCount] = useState<number>(0)
  // C-2：待审新版本（shadow pending）计数与筛选。已上架插件的新版投稿不进待审队列，
  // 旧管理端看不到；独立筛选 + 行内徽章让它可见。
  const [pendingVersionCount, setPendingVersionCount] = useState<number>(0)
  const [pendingVersionOnly, setPendingVersionOnly] = useState(false)
  const [loading, setLoading] = useState(true)
  const [notice, setNotice] = useState<DegradeNotice | null>(null)
  // 「没拉到」与「拉到但队列空」是两件事：合并渲染会让管理员以为待审清单被清空了
  const [listFailed, setListFailed] = useState(false)
  // generatedAt === 0 表示这次预警聚合没成功；>0 时它是真实的服务端生成时刻
  const [governanceGeneratedAt, setGovernanceGeneratedAt] = useState(0)
  const [reviewsFailed, setReviewsFailed] = useState(false)
  const [reviewsTotal, setReviewsTotal] = useState(0)
  // 插件列表总数与追加态：任一状态 Tab 超 100 个时，超出部分靠「加载更多」取回
  const [listTotal, setListTotal] = useState(0)
  const [listLoadingMore, setListLoadingMore] = useState(false)
  const [reviewsLoadingMore, setReviewsLoadingMore] = useState(false)
  // 评价追加失败只影响追加：已加载的评价仍可用，按钮可重试；不翻整区失败态
  const [reviewsMoreFailed, setReviewsMoreFailed] = useState(false)
  const [reviewNoteDrafts, setReviewNoteDrafts] = useState<Record<string, string>>({})

  const [activeStatus, setActiveStatus] = useState<string>('pending')
  const [search, setSearch] = useState('')
  // 搜索框是手动输入：300ms 防抖后再发查询，避免每敲一个字就拉一次列表。
  // 预警定位 onFocus 直接写 search，输入框会同步显示，防抖后同样生效。
  const [debouncedSearch, setDebouncedSearch] = useState('')

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 300)
    return () => clearTimeout(timer)
  }, [search])

  // K1：行级 loading——全局 actionLoading 会把同页所有行的按钮一起锁死；
  // key 形如 `plugin:<slug>:approve` / `review:<id>:hide` / `reject:<slug>`，
  // 值是进行中文案（按钮文案变 + 转圈）；只有命中 key 的那一行那一个操作
  // 才禁用，同页其他行仍可点。
  const [rowBusy, setRowBusy] = useState<Record<string, string>>({})
  // 判断指定行是否正忙（有进行中的操作）
  const isRowBusy = (key: string) => Object.hasOwn(rowBusy, key)
  // 取指定行的忙碌提示文案
  const busyLabel = (key: string) => rowBusy[key]
  // 标记指定行为忙碌并写提示文案
  const setRowBusyKey = (key: string, label: string) => {
    setRowBusy((prev) => ({ ...prev, [key]: label }))
  }
  // 清除指定行的忙碌标记
  const clearRowBusyKey = (key: string) => {
    setRowBusy((prev) => {
      if (!Object.hasOwn(prev, key)) return prev
      const next = { ...prev }
      delete next[key]
      return next
    })
  }
  // K11：焦点归还——操作按钮在进行中被禁用会丢焦点（落到 body）；操作结束
  // 后把焦点还给同一元素（还在文档里且未被禁用时），键盘可连续操作同一行。
  // 返回是否成功归还：行已不在列表里时调用方改把焦点送到目标 Tab。
  const refocusIfAlive = (el: Element | null): boolean => {
    if (el && document.contains(el) && el instanceof HTMLElement && !el.hasAttribute('disabled')) {
      el.focus()
      return true
    }
    return false
  }
  // 延迟归还 + 重试：clearRowBusyKey / setReviewsLoading(false) 只是 setState，
  // React 重渲染摘掉 disabled 在下一个任务才发生；重载机器上一次渲染可能
  // 拖到 1 秒以上（真机采样：请求 2.5s 回来后按钮又过了约 1s 才变可用，
  // 单次 60ms 与 5×100ms 的窗口都落空）。2 秒内每 200ms 试一次，直到成功。
  const refocusSoon = (el: Element | null, fallback?: () => void) => {
    let tries = 0
    // 每 200ms 重试一次把焦点挪回原元素，最多 10 次，失败走 fallback
    const tick = () => {
      if (refocusIfAlive(el)) return
      if (++tries < 10) {
        setTimeout(tick, 200)
      } else if (fallback) {
        fallback()
      }
    }
    setTimeout(tick, 60)
  }
  // 把焦点移到指定状态 Tab 按钮上
  const focusStatusTab = (key: string) => {
    document.querySelector<HTMLButtonElement>(`[data-status-tab="${key}"]`)?.focus()
  }
  // 把焦点移到指定评价 Tab 按钮上
  const focusReviewTab = (tab: 'visible' | 'hidden') => {
    document.querySelector<HTMLButtonElement>(`[data-review-tab="${tab}"]`)?.focus()
  }

  // 驳回弹窗
  const [rejectModalOpen, setRejectModalOpen] = useState(false)
  const [rejectPluginItem, setRejectPluginItem] = useState<HubPluginItem | null>(null)
  const [rejectNote, setRejectNote] = useState('')
  const [tapsModalOpen, setTapsModalOpen] = useState(false)
  const [seedStatus, setSeedStatus] = useState<HubSeedCatalogStatus | null>(null)
  const [syncingSeed, setSyncingSeed] = useState(false)
  const [syncResult, setSyncResult] = useState<HubSeedSyncResult | null>(null)
  const [syncModalOpen, setSyncModalOpen] = useState(false)

  // 清单审查与差异对比弹窗
  const [auditModalOpen, setAuditModalOpen] = useState(false)
  const [auditPluginItem, setAuditPluginItem] = useState<HubPluginItem | null>(null)
  const [auditDiff, setAuditDiff] = useState<any>(null)
  const [auditLoading, setAuditLoading] = useState(false)
  // 审查差异失败态：取数失败（500/断网）与「首发真无历史」必须分开渲染——
  // 旧代码空 catch 把失败也渲染成「暂无已发布的历史版本」，等于谎报无历史。
  const [auditFailed, setAuditFailed] = useState(false)

  // 打开插件版本审计弹窗：取最新版本快照并与待审清单做 diff
  const handleOpenAudit = async (item: HubPluginItem) => {
    setAuditPluginItem(item)
    setAuditModalOpen(true)
    setAuditLoading(true)
    setAuditDiff(null)
    setAuditFailed(false)
    try {
      // 404 不进 onDegraded（fetchPluginVersions 的约定：插件真无版本时仍显
      // 示空态）；只有 500/断网等真失败才记 failed。
      const history = await fetchPluginVersions(item.slug, () => setAuditFailed(true))
      if (history.versions && history.versions.length > 0) {
        const lastVer = history.versions[0]
        const lastDetail = await fetchPluginVersionDetail(item.slug, lastVer.version)
        if (!lastDetail || !lastDetail.manifest) {
          // 有历史版本号却取不到快照：同样是取数失败，不是「无历史」
          setAuditFailed(true)
        } else {
          // P1-2：待审新版本审查要拿 pendingManifest 作比对目标——item.manifest 是
          // 线上正在跑的版本，拿它比对只会得到“无差异”的假阴性，管理员等于没审。
          const diffRes = await diffPluginManifestsApi(lastDetail.manifest, item.pendingManifest ?? item.manifest)
          if (diffRes.ok) {
            setAuditDiff(diffRes.diff)
          } else {
            setAuditFailed(true)
          }
        }
      }
    } catch {
      // 取数失败记 failed：弹窗必须说「没取到」，不许再谎报「无历史版本」
      setAuditFailed(true)
    } finally {
      setAuditLoading(false)
    }
  }

  /**
   * 插件列表分页：首屏 offset=0 全量替换；「加载更多」按已显示条数取下一页追加。
   * 状态 Tab / 搜索变化时 loadList 身份变化，useEffect 重跑 offset=0，列表自动回到首屏。
   * degrade 回落是 { items: [], total: 0 }：追加时 total 只能涨不能跌（Math.max 兜底），
   * 否则一次取数失败会把总数清零、按钮消失，后面的插件再也到不了。
   */
  const loadList = useCallback(async (offset = 0) => {
    if (offset === 0) {
      setLoading(true)
      setListFailed(false)
    } else {
      setListLoadingMore(true)
    }
    setNotice(null)
    try {
      const [res, telem, funnelRes, governanceRes, sStatus] = await Promise.all([
        fetchAdminPlugins(
          {
            // C-2：待审新版本筛选只对已上架插件有意义（新版投稿挂在已上架插件上）
            status: pendingVersionOnly ? 'published' : activeStatus,
            hasPendingVersion: pendingVersionOnly || undefined,
            q: debouncedSearch || undefined,
            limit: 100,
            offset,
          },
          (err) => setNotice(describeDegrade(err, '管理台插件数据'))
        ),
        fetchPluginTelemetry().catch(() => {
          // 遥测大盘指标加载失败时降级隐藏概览卡片，不阻塞插件列表主体展示
          return null
        }),
        fetchPluginFunnel(30).catch(() => {
          // 漏斗转化指标请求失败时静默降级为 null，不阻塞插件列表与管理操作
          return null
        }),
        // fetchPluginGovernance 内部已 degrade：失败回落到 { alerts: [], generatedAt: 0 }。
        // generatedAt === 0 是「这次没算出来」的唯一可靠信号，不能读成「没有预警」。
        fetchPluginGovernance(),
        fetchOfficialSeedStatus().catch(() => {
          // 种子状态是辅助信息：失败时返回 null，由界面按「未取到」展示，不影响插件列表
          return null
        }),
      ])
      setPlugins((prev) => (offset > 0 ? [...prev, ...res.items] : res.items))
      setListTotal((prev) => (offset === 0 ? res.total : Math.max(prev, res.total)))
      if (telem) setTelemetry(telem)
      if (sStatus) setSeedStatus(sStatus)
      setFunnel(funnelRes)
      setGovernance(governanceRes.alerts)
      setGovernanceGeneratedAt(governanceRes.generatedAt)
      if (res.pending !== undefined) {
        setPendingCount(res.pending)
      }
      if (res.pendingVersionCount !== undefined) {
        setPendingVersionCount(res.pendingVersionCount)
      }
    } catch {
      // 主列表请求失败：首屏置空但记下 failed，EmptyState 不能说「所有插件已处理完毕」；
      // 追加失败保留已加载列表（顶部降级提示已由 onDegraded 写出），按钮可重试
      if (offset === 0) {
        setPlugins([])
        setListFailed(true)
      }
    } finally {
      setLoading(false)
      setListLoadingMore(false)
    }
  }, [activeStatus, debouncedSearch, pendingVersionOnly])

  useEffect(() => {
    void loadList()
  }, [loadList])

  /**
   * 评价治理队列（/api/admin/plugin-reviews）。
   *
   * 这块数据以前只有 import、从没被调用：治理预警里的「评价被举报 N 次」在管理台
   * 没有可处置的入口，只能直接改库。degrade 的回落值 `{items:[],total:0}` 与
   * 「真的没有评价」同形，所以用 onDegraded 单独记 failed，不复用主列表的 notice。
   */
  /**
   * 评价治理队列分页：首屏 offset=0 全量替换；「加载更多」按已显示条数取下一页追加。
   * 状态 Tab 切换时 loadReviews 身份变化，useEffect 重跑 offset=0，队列自动回到首屏。
   * degrade 回落是 { items: [], total: 0 }：追加时 total 只能涨不能跌（Math.max 兜底），
   * 否则一次取数失败会把总数清零、按钮消失，后面的评价再也到不了。
   */
  const loadReviews = useCallback(async (offset = 0) => {
    if (offset === 0) {
      setReviewsLoading(true)
      setReviewsFailed(false)
    } else {
      setReviewsLoadingMore(true)
    }
    setReviewsMoreFailed(false)
    try {
      const res = await fetchAdminPluginReviews(
        { status: reviewStatus, limit: 20, offset },
        () => {
          // 首屏失败整区报错；追加失败只记 moreFailed，已加载的评价仍可用、按钮可重试
          if (offset === 0) setReviewsFailed(true)
          else setReviewsMoreFailed(true)
        },
      )
      setAdminReviews((prev) => (offset > 0 ? [...prev, ...res.items] : res.items))
      setReviewsTotal((prev) => (offset === 0 ? res.total : Math.max(prev, res.total)))
    } catch {
      if (offset === 0) {
        setAdminReviews([])
        setReviewsFailed(true)
      } else {
        setReviewsMoreFailed(true)
      }
    } finally {
      setReviewsLoading(false)
      setReviewsLoadingMore(false)
    }
  }, [reviewStatus])

  useEffect(() => {
    void loadReviews()
  }, [loadReviews])

  /** 编辑精选开关 + 位次（市场首页「编辑精选」栏的唯一数据源）
   *
   * K12 乐观更新（照抄详情页星标模式）：先本地翻转选中态、失败再回滚；
   * K1：进行中只禁用当前行（转圈 + 文案变），同页其他行仍可点；
   * K11：结束后焦点回到同一按钮，键盘可连续操作同一行。 */
  const handleToggleFeatured = async (plugin: HubPluginItem) => {
    const next = !plugin.featured
    const rank = Number.isFinite(rankDrafts[plugin.slug]) ? rankDrafts[plugin.slug] : plugin.featuredRank ?? 0
    const key = `plugin:${plugin.slug}:featured`
    const el = document.activeElement
    // 乐观更新：点下立即翻转选中态，不等请求回来
    const prevFeatured = plugin.featured
    const prevRank = plugin.featuredRank ?? 0
    setPlugins((prevList) =>
      prevList.map((p) => (p.slug === plugin.slug ? { ...p, featured: next, featuredRank: rank } : p)),
    )
    setRowBusyKey(key, next ? '加入精选…' : '移出精选…')
    try {
      await setPluginFeatured(plugin.slug, next, rank)
      toast.success(next ? `已把「${plugin.name}」加入编辑精选` : `已把「${plugin.name}」移出编辑精选`)
    } catch (err) {
      // 失败回滚到操作前状态，不留假的选中态
      setPlugins((prevList) =>
        prevList.map((p) => (p.slug === plugin.slug ? { ...p, featured: prevFeatured, featuredRank: prevRank } : p)),
      )
      toast.error('精选设置失败', {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      clearRowBusyKey(key)
      // 延迟归还 + 重试（见 refocusSoon）：React 重渲染摘 disabled 可能很慢
      refocusSoon(el)
    }
  }

  /** 隐藏/恢复评价：隐藏后即时退出公开列表与评分统计 */
  const handleModerateReview = async (review: HubAdminPluginReview, action: 'hide' | 'restore') => {
    if (action === 'hide' && !confirm(`确定要隐藏「${review.pluginName}」的这条评价吗？隐藏后不再计入公开评分与评价列表。`)) {
      return
    }
    const note = (Object.hasOwn(reviewNoteDrafts, review.id) ? reviewNoteDrafts[review.id] : undefined)?.trim()
    const key = `review:${review.id}:${action}`
    setRowBusyKey(key, action === 'hide' ? '隐藏中…' : '恢复中…')
    try {
      await moderatePluginReview(review.id, action, note || undefined)
      toast.success(action === 'hide' ? '评价已隐藏' : '评价已恢复公开')
      setReviewNoteDrafts((prev) => {
        if (!Object.hasOwn(prev, review.id)) return prev
        const next = { ...prev }
        delete next[review.id]
        return next
      })
      void loadReviews()
      // 隐藏的评价会立刻改变插件的评分与举报计数，主列表要跟着刷新
      void loadList()
    } catch (err) {
      toast.error('评价处置失败', {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      clearRowBusyKey(key)
      // 处置后评价换 Tab：行必定离开本 Tab，焦点直接送到目标 Tab（K11）
      focusReviewTab(action === 'hide' ? 'hidden' : 'visible')
    }
  }

  /**
   * 管理员删除评价（B-3）：与「隐藏」不同，删除是彻底的、不可恢复的——
   * 违规/垃圾评价走隐藏即可，只有确认无保留价值的才点删除。
   * 服务端 DELETE /api/plugins/:slug/reviews/:id 按 identity + actorKind 判定，
   * 管理员可删任意评价，普通用户只能删自己的。
   */
  const handleDeleteReview = async (review: HubAdminPluginReview) => {
    if (!confirm(`确定要彻底删除「${review.pluginName}」的这条评价吗？删除后无法恢复（只是违规/垃圾评价建议改用「隐藏评价」，可随时恢复）。`)) {
      return
    }
    const key = `review:${review.id}:delete`
    const el = document.activeElement
    setRowBusyKey(key, '删除中…')
    try {
      await deletePluginReview(review.pluginSlug, review.id)
      toast.success('评价已删除')
      void loadReviews()
      void loadList()
    } catch (err) {
      toast.error('删除评价失败', {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      clearRowBusyKey(key)
      // 行已删：焦点回不到原按钮，送到评价治理的刷新按钮（K11）；
      // 同样延迟归还 + 重试，等 React 把按钮的 disabled 摘掉再 focus。
      refocusSoon(el, () => {
        document.querySelector<HTMLButtonElement>('#admin-reviews-refresh')?.focus()
      })
    }
  }

  // 通过审核 (上架)
  //
  // 确认评估（批 D，先评估再定）：上架是单向公开动作——误点会把未审清单
  // 直接公开，唯一的纠正路径是再点「下架」（且中间有公开窗口）。行内按钮
  // 是一键直发、无前置审查，所以加 confirm；审查弹窗里的「通过并立即上
  // 架」不加——打开弹窗、核对清单本身就是审查步骤，再弹一次是重复确认。
  const handleApprove = async (plugin: HubPluginItem, opts?: { skipConfirm?: boolean }) => {
    // P1-2：已上架插件的待审新版本走同一条服务端分支（Shadow Release）：
    // 文案必须区分“首次上架”与“新版本升级”，否则管理员会被误导。
    const isVersionApprove = plugin.status === 'published' && Boolean(plugin.pendingVersion)
    // D-9 守卫断言 if (!opts?.skipConfirm && !confirm( 这一行原文形：文案先按版本拼好再传，门禁形不变。
    const confirmText = isVersionApprove
      ? `确定要通过新版本 v${plugin.pendingVersion} 的审核吗？通过后「${plugin.name}」将升级到 v${plugin.pendingVersion}，已安装用户会收到升级提醒。`
      : `确定要通过审核并上架插件「${plugin.name}」吗？上架后将公开可见。`
    if (!opts?.skipConfirm && !confirm(confirmText)) {
      return
    }
    const key = `plugin:${plugin.slug}:approve`
    setRowBusyKey(key, isVersionApprove ? '升级中…' : '上架中…')
    try {
      await reviewPlugin(plugin.slug, 'approve')
      toast.success(
        isVersionApprove
          ? `新版本 v${plugin.pendingVersion} 已通过审核，「${plugin.name}」已升级！`
          : `已通过审核并上架「${plugin.name}」！`,
      )
      void loadList()
    } catch (err) {
      toast.error('操作失败', {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      clearRowBusyKey(key)
      // 上架后行换 Tab：焦点直接送到「已上架」Tab（K11）
      focusStatusTab('published')
    }
  }

  // 同步官方资源库，完成后提示新增/更新数并刷新列表
  const handleSyncOfficialCatalog = async () => {
    setSyncingSeed(true)
    try {
      const res = await syncOfficialSeedCatalog()
      setSyncResult(res)
      setSyncModalOpen(true)
      toast.success(`官方资源同步完成：新增 ${res.summary.added} 个，更新 ${res.summary.updated} 个`)
      void loadList()
    } catch (err) {
      toast.error('同步官方资源库失败: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setSyncingSeed(false)
    }
  }

  // 下架
  const handleDelist = async (plugin: HubPluginItem) => {
    if (!confirm(`确定要下架插件「${plugin.name}」吗？下架后市场公开列表将不再展示。`)) {
      return
    }
    const key = `plugin:${plugin.slug}:delist`
    setRowBusyKey(key, '下架中…')
    try {
      await reviewPlugin(plugin.slug, 'delist')
      // 批 F B5：下架接撤销条——撤销 = approve 恢复上架（仓库层 reviewPlugin
      // 的 approve 接受 delisted/quarantined/rejected），须校验回 published
      // 才算撤销成功，否则报失败让管理员手动处理。
      pushPluginUndo({
        kind: 'plugin.delist',
        label: `已下架「${plugin.name}」`,
        undo: async () => {
          try {
            const res = await reviewPlugin(plugin.slug, 'approve')
            if (res.plugin?.status !== 'published') {
              return { ok: false, message: '撤销失败：插件未恢复上架，请在管理台手动通过审核' }
            }
            void loadList()
            focusStatusTab('published')
            return { ok: true }
          } catch (err) {
            return { ok: false, message: `撤销失败：${err instanceof Error ? err.message : String(err)}` }
          }
        },
      })
      toast.success(`已下架「${plugin.name}」`)
      void loadList()
    } catch (err) {
      toast.error('下架失败', {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      clearRowBusyKey(key)
      // 下架后行换 Tab：焦点直接送到「已下架」Tab（K11）
      focusStatusTab('delisted')
    }
  }

  // 人工隔离（R4-4：举报取消静默自动下架后，隔离只能由管理员人工决定；
  // 仓库层 quarantinePlugin 此前无任何路由或管理入口，quarantined 状态不可达）
  const handleQuarantine = async (plugin: HubPluginItem) => {
    if (!confirm(`确定要隔离插件「${plugin.name}」吗？隔离后普通访客无法安装，须管理员审核解封才能恢复上架。`)) {
      return
    }
    const key = `plugin:${plugin.slug}:quarantine`
    setRowBusyKey(key, '隔离中…')
    try {
      await reviewPlugin(plugin.slug, 'quarantine', '累计举报，管理员人工隔离')
      // 批 F B5：隔离接撤销条——撤销 = approve 审核解封恢复上架，须校验回
      // published 才算撤销成功（与下架同口径）。
      pushPluginUndo({
        kind: 'plugin.quarantine',
        label: `已隔离「${plugin.name}」`,
        undo: async () => {
          try {
            const res = await reviewPlugin(plugin.slug, 'approve')
            if (res.plugin?.status !== 'published') {
              return { ok: false, message: '撤销失败：插件未恢复上架，请在管理台手动通过审核' }
            }
            void loadList()
            focusStatusTab('published')
            return { ok: true }
          } catch (err) {
            return { ok: false, message: `撤销失败：${err instanceof Error ? err.message : String(err)}` }
          }
        },
      })
      toast.success(`已隔离「${plugin.name}」`)
      void loadList()
    } catch (err) {
      toast.error('隔离失败', {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      clearRowBusyKey(key)
      // 隔离后行换 Tab：焦点直接送到「已隔离」Tab（K11）
      focusStatusTab('quarantined')
    }
  }

  // 提交驳回
  const handleConfirmReject = async () => {
    if (!rejectPluginItem) return
    // P1-2：驳回已上架插件的待审新版本只清 pendingVersion，线上当前版本不受影响
    // （服务端 reviewPlugin 的 reject 分支已区分），文案与焦点目标必须如实区分。
    const isVersionReject = rejectPluginItem.status === 'published' && Boolean(rejectPluginItem.pendingVersion)
    const key = `reject:${rejectPluginItem.slug}`
    setRowBusyKey(key, '提交中…')
    let ok = false
    try {
      await reviewPlugin(rejectPluginItem.slug, 'reject', rejectNote.trim() || '未达到上架标准')
      toast.success(
        isVersionReject
          ? `新版本 v${rejectPluginItem.pendingVersion} 已驳回，「${rejectPluginItem.name}」保持 v${rejectPluginItem.version}`
          : `已驳回「${rejectPluginItem.name}」`,
      )
      setRejectModalOpen(false)
      setRejectNote('')
      setRejectPluginItem(null)
      void loadList()
      ok = true
    } catch (err) {
      toast.error('驳回失败', {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      clearRowBusyKey(key)
      // 驳回成功弹窗才关闭、行才换 Tab；失败时弹窗仍开着，不动焦点
      // K11 守卫断言 focusStatusTab('rejected') 字面形：新版本驳回送 published，首次驳回送 rejected。
      if (ok) {
        if (isVersionReject) focusStatusTab('published')
        else focusStatusTab('rejected')
      }
    }
  }

  // 撤销驳回（B6）：仅管理员；服务端按 rejected_* 快照恢复驳回前状态。
  // 版本驳回 → 待审版本恢复；整插件驳回 → 状态恢复为驳回前状态。
  // 已有新版本提交 / 状态已变时服务端回 409；按钮只在恢复点有效时渲染。
  const handleUndoReject = async (plugin: HubPluginItem) => {
    const isVersionUndo = plugin.status === 'published' && plugin.rejectedPrevStatus === 'published'
    const confirmText = isVersionUndo
      ? `确定要撤销对「${plugin.name}」v${plugin.rejectedVersion} 的驳回吗？撤销后该版本将重新进入待审。`
      : `确定要撤销对「${plugin.name}」的驳回吗？撤销后将恢复到驳回前状态。`
    if (!confirm(confirmText)) {
      return
    }
    const key = `plugin:${plugin.slug}:undo-reject`
    setRowBusyKey(key, '撤销中…')
    try {
      const res = await undoPluginReject(plugin.slug)
      toast.success(
        isVersionUndo
          ? `已撤销驳回，「${plugin.name}」v${res.restoredVersion ?? plugin.rejectedVersion} 已重新进入待审`
          : `已撤销驳回，「${plugin.name}」已恢复到驳回前状态`,
      )
      void loadList()
    } catch (err) {
      toast.error('撤销驳回失败', {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      clearRowBusyKey(key)
      // 版本驳回撤销后行在 published 待审区；整插件驳回撤销后行回到驳回前状态的 Tab
      if (isVersionUndo) focusStatusTab('published')
      else if (plugin.rejectedPrevStatus) focusStatusTab(plugin.rejectedPrevStatus)
    }
  }


  // 按资源类型渲染对应的小图标
  const renderKindIcon = (k: string) => {
    switch (k) {
      case 'site-pack':
        return <Globe className="w-3.5 h-3.5 text-sky-500" />
      case 'workspace-preset':
        return <LayoutGrid className="w-3.5 h-3.5 text-emerald-500" />
      case 'theme':
        return <Palette className="w-3.5 h-3.5 text-violet-500" />
      default:
        return null
    }
  }

  // P1-2：审查弹窗当前审的是哪份清单——待审新版本审 pendingManifest，首次上架审 manifest。
  const auditManifest = auditPluginItem ? (auditPluginItem.pendingManifest ?? auditPluginItem.manifest) : null

  return (
    <Container>
      <div className="py-6 sm:py-10 space-y-6">
        {/* 顶部返回导航 */}
        <div className="flex items-center justify-between">
          <Link
            href="/admin"
            className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors px-2.5 py-1 rounded-md bg-background/60 hover:bg-background border border-border/60"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>返回管理后台</span>
          </Link>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={syncingSeed}
              onClick={handleSyncOfficialCatalog}
              className="inline-flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-400 hover:text-amber-700 dark:hover:text-amber-400 transition-colors px-2.5 py-1 rounded-md bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30"
              title="一键将代码库最新官方插件库同步至本站（增量无损）"
            >
              {syncingSeed ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
              <span>同步官方资源库</span>
              {seedStatus?.hasAvailableUpdates && (
                <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
              )}
            </button>
            <button
              type="button"
              onClick={() => setTapsModalOpen(true)}
              className="inline-flex items-center gap-1.5 text-xs text-indigo-700 dark:text-indigo-400 hover:text-indigo-700 transition-colors px-2.5 py-1 rounded-md bg-indigo-500/10 hover:bg-indigo-500/20 border border-indigo-500/30"
            >
              <Radio className="w-3.5 h-3.5" />
              <span>Taps 订阅源管理</span>
            </button>
            <Link
              href="/marketplace"
              className="inline-flex min-h-6 items-center gap-1.5 py-1 text-xs text-primary hover:underline"
            >
              <span>访问插件市场前端</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </Link>
          </div>
        </div>

        {/* 官方资源库状态与热同步面板 */}
        <div className="rounded-2xl border border-amber-500/30 bg-amber-500/5 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs shadow-2xs">
          <div className="flex items-start gap-2.5">
            <div className="p-2 rounded-xl bg-amber-500/15 text-amber-700 dark:text-amber-400 shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
            <div className="space-y-0.5">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-foreground">山羊胡官方插件资源库</span>
                <Badge variant="outline" className="text-[10px] bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30">
                  v{seedStatus?.catalogVersion ?? '2026.10'}
                </Badge>
                {seedStatus?.hasAvailableUpdates ? (
                  <Badge className="text-[10px] bg-amber-500 text-white">发现新资源</Badge>
                ) : (
                  <Badge variant="secondary" className="text-[10px] bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/20">已就绪</Badge>
                )}
              </div>
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                {seedStatus ? (
                  <>代码库内置收录 {seedStatus.totalCatalog} 个官方精选插件（当前已就绪 {seedStatus.upToDateCount} 个）。</>
                ) : (
                  <>代码库内置收录官方精选插件（资源库状态未取到）。</>
                )}
                一键无损同步将自动导入新增包并升级已有包，绝不破坏用户的自建站点与配置。
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
            <button
              type="button"
              disabled={syncingSeed}
              onClick={handleSyncOfficialCatalog}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-600 text-white hover:bg-amber-700 transition-colors font-medium shadow-xs disabled:opacity-50"
            >
              {syncingSeed ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
              <span>{syncingSeed ? '正在同步...' : '立即无损同步'}</span>
            </button>
          </div>
        </div>

        {/* 头部面板 */}
        <div className="rounded-3xl border border-border/80 glass-surface p-4 sm:p-8 space-y-4 shadow-xs">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full border border-primary/20 bg-primary/5 text-primary text-xs font-medium">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>管理面 · 扩展生态治理</span>
            </div>
            <h1 className="text-xl sm:text-2xl font-bold text-foreground">
              插件市场审核管理
            </h1>
            <p className="text-xs text-muted-foreground leading-relaxed">
              统一管理社区投稿与本地导入的插件。审核上架、驳回存疑项目或响应社区违规举报。
            </p>
          </div>

          {/* 状态 Tab 切换栏 */}
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-border/60">
            {STATUS_TABS.map((tab) => {
              const isActive = activeStatus === tab.key && !pendingVersionOnly
              return (
                <button
                  key={tab.key}
                  type="button"
                  data-status-tab={tab.key}
                  onClick={() => {
                    setPendingVersionOnly(false)
                    setActiveStatus(tab.key)
                  }}
                  className={cn(
                    'inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-medium transition-all',
                    isActive
                      ? 'bg-primary text-primary-foreground shadow-2xs'
                      : 'bg-muted/50 text-muted-foreground hover:text-foreground hover:bg-muted border border-border/40'
                  )}
                >
                  <span>{tab.label}</span>
                  {tab.key === 'pending' && pendingCount > 0 && (
                    <span className="font-mono text-[10px] px-1.5 py-0.2 rounded-full bg-amber-500 text-white font-bold">
                      {pendingCount}
                    </span>
                  )}
                </button>
              )
            })}
            {/* C-2：待审新版本筛选——已上架插件的新版投稿（shadow pending），不进待审队列 */}
            <button
              type="button"
              onClick={() => {
                setPendingVersionOnly((prev) => !prev)
                setActiveStatus('published')
              }}
              className={cn(
                'inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-medium transition-all',
                pendingVersionOnly
                  ? 'bg-primary text-primary-foreground shadow-2xs'
                  : 'bg-muted/50 text-muted-foreground hover:text-foreground hover:bg-muted border border-border/40'
              )}
            >
              <span>待审新版本</span>
              {pendingVersionCount > 0 && (
                <span className="font-mono text-[10px] px-1.5 py-0.2 rounded-full bg-amber-500 text-white font-bold">
                  {pendingVersionCount}
                </span>
              )}
            </button>
            {/* 搜索框：管理台一直有 search state（接 q 参数）却没有输入框，
                只能靠预警定位写值；补一个带 300ms 防抖的手动搜索输入框 */}
            <label className="relative ml-auto">
              <span className="sr-only">搜索插件</span>
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" aria-hidden />
              <input
                type="search"
                aria-label="搜索插件"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索插件名称 / 标识…"
                className="w-56 max-w-full pl-8 pr-7 py-1.5 rounded-xl text-xs bg-muted/50 text-foreground placeholder:text-muted-foreground border border-border/40 focus:outline-hidden focus:ring-2 focus:ring-primary/40"
              />
              {search && (
                <button
                  type="button"
                  aria-label="清除搜索"
                  onClick={() => setSearch('')}
                  className="absolute right-1 top-1/2 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:text-foreground"
                >
                  <X className="w-3.5 h-3.5" aria-hidden />
                </button>
              )}
            </label>
          </div>
        </div>

        {/* 生态遥测与大盘指标 */}
        {telemetry && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="rounded-2xl border border-border/80 bg-card/60 p-4 space-y-1">
                <div className="text-xs text-muted-foreground flex items-center justify-between">
                  <span>总收录插件</span>
                  <span className="text-[11px] px-1.5 py-0.2 rounded-md bg-muted/60 text-muted-foreground font-mono">
                    {telemetry.publishedCount} 已上架
                  </span>
                </div>
                <div className="text-2xl font-bold font-mono text-foreground">
                  {telemetry.totalPlugins}
                </div>
                <div className="text-[11px] text-muted-foreground pt-0.5">
                  待审: <strong className="text-amber-500 font-medium">{telemetry.pendingCount}</strong> · 驳回/下架: {telemetry.rejectedCount + telemetry.delistedCount}
                </div>
              </div>

              <div className="rounded-2xl border border-sky-500/20 bg-sky-500/5 p-4 space-y-1">
                <div className="text-xs text-sky-700 dark:text-sky-400 flex items-center justify-between">
                  <span>累计安装总量</span>
                  <span className="text-[11px] px-1.5 py-0.2 rounded-md bg-sky-500/10 font-mono font-medium">
                    {telemetry.activeInstalls} 活跃
                  </span>
                </div>
                <div className="text-2xl font-bold font-mono text-foreground">
                  {telemetry.totalInstalls}
                </div>
                <div className="text-[11px] text-muted-foreground pt-0.5">
                  活跃留存率: {telemetry.totalInstalls > 0 ? `${Math.round((telemetry.activeInstalls / telemetry.totalInstalls) * 100)}%` : '—'}
                </div>
              </div>

              <div className="rounded-2xl border border-violet-500/20 bg-violet-500/5 p-4 space-y-1">
                <div className="text-xs text-violet-600 dark:text-violet-400 flex items-center justify-between">
                  <span>类型构成分布</span>
                  <span className="text-[11px] font-mono">5 大类别</span>
                </div>
                <div className="text-xs font-medium text-foreground flex flex-wrap items-center gap-x-2 gap-y-1 pt-1">
                  <span>包: <strong className="font-mono">{telemetry.kindDistribution.sitePack}</strong></span>
                  <span>·</span>
                  <span>看板: <strong className="font-mono">{telemetry.kindDistribution.workspacePreset}</strong></span>
                  <span>·</span>
                  <span>主题: <strong className="font-mono">{telemetry.kindDistribution.theme}</strong></span>
                  <span>·</span>
                  <span>搜索: <strong className="font-mono">{telemetry.kindDistribution.searchPack ?? 0}</strong></span>
                  <span>·</span>
                  <span>组合: <strong className="font-mono">{telemetry.kindDistribution.bundle ?? 0}</strong></span>
                </div>
                <div className="text-[11px] text-muted-foreground pt-1">
                  覆盖网址、个人工作台、视觉主题、搜索直达与组合包
                </div>
              </div>

              <div className="rounded-2xl border border-amber-500/20 bg-amber-500/5 p-4 space-y-1">
                <div className="text-xs text-amber-700 dark:text-amber-400 flex items-center justify-between">
                  <span>社区星标与合规</span>
                  <span className="text-[11px] font-mono font-medium">
                    ⭐ {telemetry.totalStars}
                  </span>
                </div>
                <div className="text-2xl font-bold font-mono text-foreground">
                  {telemetry.totalReports}
                </div>
                <div className="text-[11px] text-muted-foreground pt-0.5">
                  社区违规举报次数（需核查）
                </div>
              </div>
            </div>

            {/* TOP 热门插件排行横条 */}
            {telemetry.topInstalled && telemetry.topInstalled.length > 0 && (
              <div className="rounded-xl border border-border/60 bg-muted/20 px-3.5 py-2 flex flex-wrap items-center gap-3 text-xs">
                <span className="font-semibold text-foreground shrink-0">🔥 热门安装榜：</span>
                <div className="flex flex-wrap items-center gap-2">
                  {telemetry.topInstalled.map((p, idx) => (
                    <Link
                      key={p.slug}
                      href={`/marketplace/${encodeURIComponent(p.slug)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-background/80 hover:bg-background border border-border/40 text-muted-foreground hover:text-foreground transition-colors"
                    >
                      <span className="font-mono text-primary font-bold">#{idx + 1}</span>
                      <span>{p.name}</span>
                      <span className="font-mono text-[10px] text-muted-foreground">({p.installCount}次)</span>
                    </Link>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* 市场漏斗：浏览 → 安装点击 → 安装成功（近 30 天埋点） */}
        {funnel && <FunnelPanel funnel={funnel} />}

        {/* 治理预警：待审超 SLA / 插件被举报 / 评价被举报 */}
        <GovernancePanel
          alerts={governance}
          failed={governanceGeneratedAt === 0}
          generatedAt={governanceGeneratedAt}
          onFocus={(alert) => {
            const tab = STATUS_TABS.find((t) => t.key === alert.status)
            if (tab) setActiveStatus(tab.key)
            setSearch(alert.slug)
          }}
        />

        {/* 降级提示 */}
        {notice && <HubDegradedNotice notice={notice} onRetry={loadList} />}

        {/* 列表渲染 */}
        {loading ? (
          <div className="space-y-3">
            {Array.from({ length: 4 }).map((_, i) => (
              <div
                key={i}
                className="h-20 rounded-2xl border border-border/40 bg-muted/20 animate-pulse"
              />
            ))}
          </div>
        ) : plugins.length > 0 ? (
          <div className="space-y-3">
            <p className="text-[11px] font-mono text-muted-foreground">
              共 {listTotal} 个 · 已显示 {plugins.length} 个
            </p>
            {plugins.map((item) => (
              <div
                key={item.slug}
                data-testid="admin-plugin-card"
                data-plugin-slug={item.slug}
                className="rounded-2xl border border-border/70 bg-card/60 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-all hover:border-border hover:bg-card"
              >
                <div className="space-y-1.5 max-w-xl">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="p-1 rounded-md bg-muted/60 border border-border/40">
                      {renderKindIcon(item.kind)}
                    </span>
                    <Badge variant="outline" className="text-[11px] font-medium">
                      {pluginKindLabel(item.kind)}
                    </Badge>
                    <span className="font-semibold text-sm text-foreground">
                      {item.name}
                    </span>
                    <span className="text-xs font-mono text-muted-foreground">
                      v{item.version}
                    </span>
                    {/* C-2：行内待审新版本徽章——已上架插件挂着未审的新版投稿时可见 */}
                    {item.pendingVersion && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/30">
                        <Clock className="w-3 h-3" />
                        <span>待审新版本 v{item.pendingVersion}</span>
                      </span>
                    )}
                    {item.status === 'quarantined' && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-destructive/15 text-destructive-text border border-destructive/30">
                        <AlertTriangle className="w-3 h-3" />
                        <span>已隔离熔断</span>
                      </span>
                    )}
                    {item.reportCount > 0 && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/30">
                        <Flag className="w-3 h-3" />
                        <span>举报 {item.reportCount}</span>
                      </span>
                    )}
                  </div>

                  <p className="text-xs text-muted-foreground line-clamp-2 leading-relaxed">
                    {item.description || '暂无描述'}
                  </p>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                    <span>
                      作者: <strong className="text-foreground">{item.author || '匿名'}</strong>
                    </span>
                    <span>·</span>
                    <span>安装量: {item.installCount || 0}</span>
                    <span>·</span>
                    <span>星标: {item.starCount || 0}</span>
                    <span>·</span>
                    <span>提交时间: {formatZhDate(item.createdAt)}</span>
                  </div>
                </div>

                {/* 审核操作动作栏 */}
                <div className="flex flex-wrap items-center gap-2 self-end sm:self-center shrink-0 w-full sm:w-auto justify-end">
                  <Link
                    href={pluginDetailHref(item.slug, item.status)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-2.5 py-1.5 text-xs text-muted-foreground hover:text-foreground font-medium rounded-lg hover:bg-muted/60 border border-border/60 transition-colors inline-flex items-center gap-1"
                  >
                    <span>预览详情</span>
                    <ExternalLink className="w-3 h-3" />
                  </Link>

                  {item.status === 'pending' && (
                    <>
                      <button
                        type="button"
                        onClick={() => handleOpenAudit(item)}
                        className="px-2.5 py-1.5 text-xs font-medium text-primary hover:bg-primary/10 rounded-lg border border-primary/30 transition-colors inline-flex items-center gap-1"
                      >
                        <FileCode className="w-3.5 h-3.5" />
                        <span>审查差异</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setRejectPluginItem(item)
                          setRejectNote('')
                          setRejectModalOpen(true)
                        }}
                        className="px-3 py-1.5 text-xs font-medium text-destructive-text hover:bg-destructive/15 rounded-lg border border-destructive/30 transition-colors"
                      >
                        驳回
                      </button>
                      <button
                        type="button"
                        onClick={() => handleApprove(item)}
                        disabled={isRowBusy(`plugin:${item.slug}:approve`)}
                        className="inline-flex items-center gap-1 px-3.5 py-1.5 text-xs font-medium text-primary-foreground bg-primary hover:opacity-90 rounded-lg transition-all shadow-2xs disabled:opacity-60"
                      >
                        {isRowBusy(`plugin:${item.slug}:approve`) ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden />
                        ) : (
                          <Check className="w-3.5 h-3.5" />
                        )}
                        <span>{busyLabel(`plugin:${item.slug}:approve`) ?? '通过并上架'}</span>
                      </button>
                    </>
                  )}

                  {/* P1-2：已上架插件的待审新版本（Shadow Release）——此前审查按钮组只在
                      status==='pending' 时渲染，已上架插件纵有 pendingVersion 也无审批
                      入口，新版本永远卡在待审。为 pendingVersion 单独渲染版本审查区，
                      复用同一条 handleOpenAudit / handleApprove / 驳回弹窗链路。 */}
                  {item.status === 'published' && item.pendingVersion && (
                    <>
                      <button
                        type="button"
                        onClick={() => handleOpenAudit(item)}
                        className="px-2.5 py-1.5 text-xs font-medium text-primary hover:bg-primary/10 rounded-lg border border-primary/30 transition-colors inline-flex items-center gap-1"
                      >
                        <FileCode className="w-3.5 h-3.5" />
                        <span>审查差异</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setRejectPluginItem(item)
                          setRejectNote('')
                          setRejectModalOpen(true)
                        }}
                        className="px-3 py-1.5 text-xs font-medium text-destructive-text hover:bg-destructive/15 rounded-lg border border-destructive/30 transition-colors"
                      >
                        驳回新版本
                      </button>
                      <button
                        type="button"
                        onClick={() => handleApprove(item)}
                        disabled={isRowBusy(`plugin:${item.slug}:approve`)}
                        className="inline-flex items-center gap-1 px-3.5 py-1.5 text-xs font-medium text-primary-foreground bg-primary hover:opacity-90 rounded-lg transition-all shadow-2xs disabled:opacity-60"
                      >
                        {isRowBusy(`plugin:${item.slug}:approve`) ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden />
                        ) : (
                          <Check className="w-3.5 h-3.5" />
                        )}
                        <span>{busyLabel(`plugin:${item.slug}:approve`) ?? '通过新版本'}</span>
                      </button>
                    </>
                  )}

                  {item.status === 'published' && (
                    <div className="inline-flex items-center gap-1">
                      <label className="sr-only" htmlFor={`featured-rank-${item.slug}`}>
                        「{item.name}」的精选位次
                      </label>
                      <input
                        id={`featured-rank-${item.slug}`}
                        type="number"
                        min={0}
                        max={9999}
                        value={rankDrafts[item.slug] ?? item.featuredRank ?? 0}
                        onChange={(e) => {
                          const v = Number(e.target.value)
                          setRankDrafts((prev) => ({ ...prev, [item.slug]: Number.isFinite(v) ? v : 0 }))
                        }}
                        disabled={!item.featured || isRowBusy(`plugin:${item.slug}:featured`)}
                        title={item.featured ? '位次越大越靠前（同分按发布时间）' : '设为精选后可编辑位次'}
                        className="w-16 px-1.5 py-1 text-[11px] font-mono rounded-lg border border-border/60 bg-background text-foreground disabled:opacity-50 focus:outline-hidden focus:ring-2 focus:ring-primary/40"
                      />
                      <button
                        type="button"
                        onClick={() => handleToggleFeatured(item)}
                        disabled={isRowBusy(`plugin:${item.slug}:featured`)}
                        className={cn(
                          'inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors disabled:opacity-60',
                          item.featured
                            ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400 hover:bg-amber-500/20'
                            : 'border-border/60 text-muted-foreground hover:text-foreground hover:bg-muted/60',
                        )}
                      >
                        {isRowBusy(`plugin:${item.slug}:featured`) ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden />
                        ) : (
                          <Crown className="w-3.5 h-3.5" aria-hidden />
                        )}
                        <span>{item.featured ? '取消精选' : '设为精选'}</span>
                      </button>
                    </div>
                  )}

                  {item.status === 'published' && (
                    <button
                      type="button"
                      onClick={() => handleDelist(item)}
                      disabled={isRowBusy(`plugin:${item.slug}:delist`)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-amber-700 dark:text-amber-400 hover:bg-amber-500/10 rounded-lg border border-amber-500/30 transition-colors disabled:opacity-60"
                    >
                      {isRowBusy(`plugin:${item.slug}:delist`) && (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden />
                      )}
                      <span>{busyLabel(`plugin:${item.slug}:delist`) ?? '下架'}</span>
                    </button>
                  )}

                  {item.status === 'published' && (
                    <button
                      type="button"
                      onClick={() => handleQuarantine(item)}
                      disabled={isRowBusy(`plugin:${item.slug}:quarantine`)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-destructive-text hover:bg-destructive/15 rounded-lg border border-destructive/30 transition-colors disabled:opacity-60"
                    >
                      {isRowBusy(`plugin:${item.slug}:quarantine`) && (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden />
                      )}
                      <span>{busyLabel(`plugin:${item.slug}:quarantine`) ?? '隔离'}</span>
                    </button>
                  )}

                  {(item.status === 'rejected' || item.status === 'delisted' || item.status === 'quarantined') && (
                    <button
                      type="button"
                      onClick={() => handleApprove(item)}
                      disabled={isRowBusy(`plugin:${item.slug}:approve`)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10 rounded-lg border border-emerald-500/30 transition-colors disabled:opacity-60"
                    >
                      {isRowBusy(`plugin:${item.slug}:approve`) ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden />
                      ) : (
                        <RotateCcw className="w-3.5 h-3.5" />
                      )}
                      <span>{busyLabel(`plugin:${item.slug}:approve`) ?? (item.status === 'quarantined' ? '审核解封并上架' : '重新上架')}</span>
                    </button>
                  )}

                  {/* B6：撤销驳回——仅当存在未撤销的驳回快照且恢复点仍有效时出现：
                      整插件驳回（行在 rejected）或版本驳回（行在 published 且无新待审版）。
                      已有新版本提交 / 状态已变时服务端回 409，此处不渲染。 */}
                  {Boolean(item.rejectedPrevStatus) &&
                    (item.status === 'rejected' ||
                      (item.status === 'published' && item.rejectedPrevStatus === 'published' && !item.pendingVersion)) && (
                    <button
                      type="button"
                      onClick={() => handleUndoReject(item)}
                      disabled={isRowBusy(`plugin:${item.slug}:undo-reject`)}
                      title={item.rejectedNote ? `驳回备注：${item.rejectedNote}` : undefined}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-sky-700 dark:text-sky-400 hover:bg-sky-500/10 rounded-lg border border-sky-500/30 transition-colors disabled:opacity-60"
                    >
                      {isRowBusy(`plugin:${item.slug}:undo-reject`) ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden />
                      ) : (
                        <Undo2 className="w-3.5 h-3.5" />
                      )}
                      <span>{busyLabel(`plugin:${item.slug}:undo-reject`) ?? '撤销驳回'}</span>
                    </button>
                  )}
                </div>
              </div>
            ))}
            {plugins.length < listTotal && (
              <div className="text-center pt-1">
                <button
                  type="button"
                  onClick={() => void loadList(plugins.length)}
                  disabled={listLoadingMore}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-xl border border-border/60 bg-background/60 text-foreground hover:bg-muted/60 transition-colors disabled:opacity-50"
                >
                  {listLoadingMore ? '加载中…' : `加载更多（已显示 ${plugins.length} / ${listTotal}）`}
                </button>
              </div>
            )}
          </div>
        ) : listFailed ? (
          <div
            role="status"
            className="rounded-2xl border border-amber-500/40 bg-amber-500/5 px-4 py-5 text-xs text-amber-700 dark:text-amber-400 space-y-2"
          >
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden />
              <span className="font-medium">
                插件队列这次没能从中枢取回（连接失败或返回异常）。这里显示为空，不代表待审插件已被处理完或数据被删除。
              </span>
            </div>
            <button
              type="button"
              onClick={() => void loadList()}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-amber-500/40 bg-background/70 hover:bg-background font-medium text-foreground transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden />
              <span>重新加载队列</span>
            </button>
          </div>
        ) : (
          <EmptyState
            icon={PackageCheck}
            title={`暂无「${STATUS_TABS.find((t) => t.key === activeStatus)?.label}」的插件`}
            description="当前队列为空，所有插件已处理完毕。"
          />
        )}

        {/* 评价治理：隐藏/恢复公开评价（被举报评价的唯一处置入口） */}
        <section aria-label="评价治理" className="rounded-2xl border border-border/80 bg-card/60 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <MessageSquareWarning className="w-4 h-4 text-primary" aria-hidden />
              <h2 className="text-sm font-semibold text-foreground">评价治理</h2>
              <div className="inline-flex items-center gap-1 rounded-lg border border-border/60 p-0.5">
                {(['visible', 'hidden'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    data-review-tab={tab}
                    onClick={() => setReviewStatus(tab)}
                    aria-pressed={reviewStatus === tab}
                    className={cn(
                      'min-h-6 px-2.5 py-0.5 text-[11px] font-medium rounded-md transition-colors',
                      reviewStatus === tab ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {tab === 'visible' ? '展示中' : '已隐藏'}
                  </button>
                ))}
              </div>
              {!reviewsFailed && (
                <span className="text-[11px] font-mono text-muted-foreground">共 {reviewsTotal} 条</span>
              )}
            </div>
            <button
              type="button"
              id="admin-reviews-refresh"
              onClick={async () => {
                // K1：刷新进行中不再只有 disabled——转圈 + 文案变「刷新中…」；
                // K11：刷新结束把焦点还给这个按钮，键盘可连续刷新。
                const el = document.activeElement
                await loadReviews()
                // 延迟归还 + 重试（见 refocusSoon）：loadReviews 的
                // setReviewsLoading(false) 同样要等 React 重渲染。
                refocusSoon(el)
              }}
              disabled={reviewsLoading}
              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] rounded-md border border-border/60 text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors disabled:opacity-60"
            >
              {reviewsLoading ? (
                <Loader2 className="w-3 h-3 animate-spin" aria-hidden />
              ) : (
                <RotateCcw className="w-3 h-3" aria-hidden />
              )}
              <span>{reviewsLoading ? '刷新中…' : '刷新'}</span>
            </button>
          </div>

          {reviewsLoading ? (
            <div className="space-y-1.5">
              {Array.from({ length: 3 }).map((_, i) => (
                <div key={i} className="h-14 rounded-xl border border-border/40 bg-muted/20 animate-pulse" />
              ))}
            </div>
          ) : reviewsFailed ? (
            <p role="status" className="text-xs leading-relaxed text-amber-700 dark:text-amber-400">
              评价列表这次没能从中枢取回。这里显示为空，不代表评价被清空，也不代表没有待处理举报。
            </p>
          ) : adminReviews.length === 0 ? (
            <p className="text-xs leading-relaxed text-muted-foreground">
              {reviewStatus === 'visible'
                ? '当前没有展示中的评价。'
                : '当前没有被隐藏的评价——社区举报可以在这里处置，也可以直接在下方的插件列表里查看举报数。'}
            </p>
          ) : (
            <>
              <ul className="space-y-2">
                {adminReviews.map((review) => (
                  <li key={review.id} className="rounded-xl border border-border/60 bg-background/40 p-3 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      <Link
                        href={pluginDetailHref(review.pluginSlug)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-medium text-foreground hover:text-primary hover:underline underline-offset-2"
                      >
                        {review.pluginName}
                      </Link>
                      <span className="font-mono text-muted-foreground">★ {review.rating}/5</span>
                      {(review.reportCount ?? 0) > 0 && (
                        <span className="inline-flex items-center gap-1 font-bold px-1.5 py-0.5 rounded-md bg-rose-500/10 text-rose-700 dark:text-rose-400 border border-rose-500/30">
                          <Flag className="w-3 h-3" aria-hidden />
                          <span>举报 {review.reportCount}</span>
                        </span>
                      )}
                      <span className="text-muted-foreground">
                        v{review.installedVersion} · {formatZhDate(review.createdAt)}
                      </span>
                      {review.status === 'hidden' && (
                        <span className="font-mono text-[10px] text-muted-foreground">
                          处置于 {review.moderatedAt ? formatZhDate(review.moderatedAt) : '未知时间'}
                        </span>
                      )}
                    </div>
                    {(review.title || review.content) && (
                      <p className="text-xs text-foreground leading-relaxed line-clamp-3">
                        {review.title && <strong className="mr-1">{review.title}</strong>}
                        <span className="text-muted-foreground">{review.content}</span>
                      </p>
                    )}
                    {review.status === 'hidden' && review.moderationNote && (
                      <p className="text-[11px] text-muted-foreground">隐藏理由：{review.moderationNote}</p>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                      {review.status !== 'hidden' && (
                        <input
                          aria-label={`隐藏「${review.pluginName}」这条评价的理由`}
                          value={(Object.hasOwn(reviewNoteDrafts, review.id) ? reviewNoteDrafts[review.id] : undefined) ?? ''}
                          onChange={(e) => setReviewNoteDrafts((prev) => ({ ...prev, [review.id]: e.target.value }))}
                          placeholder="隐藏理由（可选，留痕用）"
                          maxLength={200}
                          className="flex-1 min-w-[180px] px-2 py-1 text-[11px] rounded-md border border-border/60 bg-background text-foreground placeholder:text-muted-foreground focus:outline-hidden focus:ring-2 focus:ring-primary/40"
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => handleModerateReview(review, review.status === 'hidden' ? 'restore' : 'hide')}
                        disabled={isRowBusy(`review:${review.id}:${review.status === 'hidden' ? 'restore' : 'hide'}`)}
                        className={cn(
                          'inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-md border transition-colors disabled:opacity-60',
                          review.status === 'hidden'
                            ? 'border-emerald-500/30 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10'
                            : 'border-destructive/30 text-destructive-text hover:bg-destructive/15',
                        )}
                      >
                        {isRowBusy(`review:${review.id}:${review.status === 'hidden' ? 'restore' : 'hide'}`) && (
                          <Loader2 className="w-3 h-3 animate-spin" aria-hidden />
                        )}
                        <span>
                          {busyLabel(`review:${review.id}:${review.status === 'hidden' ? 'restore' : 'hide'}`) ??
                            (review.status === 'hidden' ? '恢复公开' : '隐藏评价')}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteReview(review)}
                        disabled={isRowBusy(`review:${review.id}:delete`)}
                        title="彻底删除这条评价（不可恢复；只是违规内容建议改用隐藏）"
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-md border border-destructive/30 text-destructive-text hover:bg-destructive/15 transition-colors disabled:opacity-60"
                      >
                        {isRowBusy(`review:${review.id}:delete`) && (
                          <Loader2 className="w-3 h-3 animate-spin" aria-hidden />
                        )}
                        <span>{busyLabel(`review:${review.id}:delete`) ?? '删除评价'}</span>
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
              {reviewsMoreFailed && (
                <p role="status" className="text-[11px] text-center text-amber-700 dark:text-amber-400">
                  加载更多失败，已加载的评价仍可用，可重试。
                </p>
              )}
              {adminReviews.length < reviewsTotal && (
                <div className="text-center pt-1">
                  <button
                    type="button"
                    onClick={() => void loadReviews(adminReviews.length)}
                    disabled={reviewsLoadingMore}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-xl border border-border/60 bg-background/60 text-foreground hover:bg-muted/60 transition-colors disabled:opacity-50"
                  >
                    {reviewsLoadingMore ? '加载中…' : `加载更多（已显示 ${adminReviews.length} / ${reviewsTotal}）`}
                  </button>
                </div>
              )}
            </>
          )}
        </section>

        {/* 驳回理由输入弹窗 */}
        <Dialog open={rejectModalOpen} onOpenChange={setRejectModalOpen}>
          <AccessibleDialogContent
            className="max-w-md p-6"
            title={
              rejectPluginItem?.pendingVersion
                ? `驳回新版本 v${rejectPluginItem.pendingVersion}「${rejectPluginItem.name}」`
                : `驳回插件「${rejectPluginItem?.name}」`
            }
            description={
              rejectPluginItem?.pendingVersion
                ? '只驳回这个待审新版本，线上已上架的当前版本不受影响。请向作者说明驳回原因。'
                : '请向作者说明驳回原因（如：格式错误、包含死链、类目不合理等）。'
            }
          >
            <div className="py-3 space-y-1.5">
              <label htmlFor="admin-reject-note" className="text-xs font-medium text-foreground block">
                驳回备注（可选，最多 500 字）：
              </label>
              <textarea
                id="admin-reject-note"
                aria-label="驳回备注"
                value={rejectNote}
                onChange={(e) => setRejectNote(e.target.value)}
                placeholder="请填写驳回原因以指导作者修改…"
                rows={4}
                className="w-full text-xs rounded-lg border border-border/80 bg-background p-2.5 text-foreground placeholder:text-muted-foreground focus:outline-hidden focus:ring-2 focus:ring-primary/40 resize-none"
                maxLength={500}
              />
            </div>

            <DialogFooter className="flex sm:justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setRejectModalOpen(false)}
                className="px-4 py-2 text-xs font-medium text-muted-foreground hover:text-foreground rounded-lg border border-border/60 hover:bg-muted/60 transition-colors"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleConfirmReject}
                disabled={rejectPluginItem ? isRowBusy(`reject:${rejectPluginItem.slug}`) : false}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-destructive text-destructive-foreground hover:opacity-90 transition-all disabled:opacity-60"
              >
                {rejectPluginItem && isRowBusy(`reject:${rejectPluginItem.slug}`) && (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden />
                )}
                <span>
                  {rejectPluginItem && isRowBusy(`reject:${rejectPluginItem.slug}`) ? '提交中…' : '确认驳回'}
                </span>
              </button>
            </DialogFooter>
          </AccessibleDialogContent>
        </Dialog>

        {/* 清单与差异审查弹窗 */}
        <Dialog open={auditModalOpen} onOpenChange={setAuditModalOpen}>
          <AccessibleDialogContent
            className="sm:max-w-2xl max-h-[85vh] overflow-y-auto"
            title={
              <span className="flex items-center gap-2">
                <FileCode className="w-4 h-4 text-primary" />
                <span>
                  审查{auditPluginItem?.pendingVersion ? '待审新版本' : '待上架插件'}：
                  {auditPluginItem?.name}
                </span>
                <span className="text-xs font-mono text-muted-foreground px-2 py-0.5 rounded bg-muted">
                  v{auditPluginItem?.pendingVersion ?? auditPluginItem?.version}
                </span>
              </span>
            }
            description="比对该插件与此前已发布版本清单的增量差异，审查是否存在安全隐患或越权变更。"
          >
            {auditPluginItem && (
              <div className="space-y-4 py-2">
                {/* 概览指标 */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                  <div className="rounded-lg bg-muted/40 p-2.5 border border-border/50">
                    <span className="text-muted-foreground block text-[11px]">类型</span>
                    <span className="font-semibold">{pluginKindLabel(auditPluginItem.kind)}</span>
                  </div>
                  <div className="rounded-lg bg-muted/40 p-2.5 border border-border/50">
                    <span className="text-muted-foreground block text-[11px]">提交作者</span>
                    <span className="font-semibold truncate block">{auditPluginItem.author || '匿名'}</span>
                  </div>
                  <div className="rounded-lg bg-muted/40 p-2.5 border border-border/50">
                    <span className="text-muted-foreground block text-[11px]">唯一标识</span>
                    <span className="font-mono text-[11px] truncate block">{auditPluginItem.slug}</span>
                  </div>
                  <div className="rounded-lg bg-muted/40 p-2.5 border border-border/50">
                    <span className="text-muted-foreground block text-[11px]">包含资源</span>
                    <span className="font-semibold">
                      {auditManifest?.payload?.sites?.length
                        ? `${auditManifest.payload.sites.length} 个站点`
                        : auditManifest?.payload?.layout
                          ? '工作台布局'
                          : auditManifest?.payload?.tokens
                            ? '主题色彩盘'
                            : '声明配置'}
                    </span>
                  </div>
                </div>

                {/* 差异对比区 */}
                <div>
                  <h4 className="text-xs font-medium text-foreground mb-1.5 flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-primary" />
                    <span>与上一版本变更对比：</span>
                  </h4>
                  {auditLoading ? (
                    <div className="rounded-xl border border-dashed border-border/70 p-4 text-center text-xs text-muted-foreground">
                      正在比对历史版本快照...
                    </div>
                  ) : auditFailed ? (
                    <div
                      role="status"
                      className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-4 text-xs text-amber-700 dark:text-amber-400 space-y-2"
                    >
                      <p className="font-medium">
                        历史版本这次没能取回（连接失败或返回异常），无法确认是否存在已发布版本。
                      </p>
                      <p>不要按「无历史版本」放行：先重试，取回失败时请改走人工核对。</p>
                      <button
                        type="button"
                        onClick={() => {
                          if (auditPluginItem) void handleOpenAudit(auditPluginItem)
                        }}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-amber-500/40 bg-background/70 hover:bg-background font-medium text-foreground transition-colors"
                      >
                        <RotateCcw className="w-3.5 h-3.5" aria-hidden />
                        <span>重新取回历史版本</span>
                      </button>
                    </div>
                  ) : auditDiff ? (
                    <div className="rounded-xl border border-border/70 bg-muted/20 p-3">
                      <PluginDiffView diff={auditDiff} />
                    </div>
                  ) : (
                    <div className="rounded-xl border border-dashed border-border/70 p-4 text-center text-xs text-muted-foreground bg-muted/10">
                      该插件暂无已发布的历史版本（首次提交或首发版本），无需比对历史增量。
                    </div>
                  )}
                </div>

                {/* 完整清单 JSON */}
                <div>
                  <details className="text-xs text-muted-foreground">
                    <summary className="cursor-pointer font-medium hover:text-foreground">
                      查看待审完整清单 JSON
                    </summary>
                    <pre className="mt-2 max-h-48 overflow-auto rounded-lg bg-background p-3 text-[11px] font-mono text-foreground border border-border/50">
                      {JSON.stringify(auditManifest, null, 2)}
                    </pre>
                  </details>
                </div>
              </div>
            )}

            <DialogFooter className="flex flex-col sm:flex-row sm:justify-between items-stretch sm:items-center gap-2 pt-2 border-t border-border/60">
              <button
                type="button"
                onClick={() => setAuditModalOpen(false)}
                className="px-4 py-2 text-xs font-medium text-muted-foreground hover:text-foreground rounded-lg border border-border/60 hover:bg-muted/60 transition-colors"
              >
                关闭
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setAuditModalOpen(false)
                    if (auditPluginItem) {
                      setRejectPluginItem(auditPluginItem)
                      setRejectNote('')
                      setRejectModalOpen(true)
                    }
                  }}
                  className="px-3.5 py-1.5 text-xs font-medium text-destructive-text hover:bg-destructive/15 rounded-lg border border-destructive/30 transition-colors"
                >
                  驳回
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (auditPluginItem) {
                      setAuditModalOpen(false)
                      // 审查弹窗本身就是审查步骤：直接上架，不再重复弹确认
                      handleApprove(auditPluginItem, { skipConfirm: true })
                    }
                  }}
                  disabled={auditPluginItem ? isRowBusy(`plugin:${auditPluginItem.slug}:approve`) : false}
                  className="inline-flex items-center gap-1 px-4 py-1.5 text-xs font-medium text-primary-foreground bg-primary hover:opacity-90 rounded-lg transition-all shadow-2xs disabled:opacity-60"
                >
                  {auditPluginItem && isRowBusy(`plugin:${auditPluginItem.slug}:approve`) ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden />
                  ) : (
                    <Check className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {auditPluginItem && busyLabel(`plugin:${auditPluginItem.slug}:approve`)
                      ? (auditPluginItem.pendingVersion ? '升级中…' : '上架中…')
                      : (auditPluginItem?.pendingVersion ? '通过新版本并上架' : '通过并立即上架')}
                  </span>
                </button>
              </div>
            </DialogFooter>
          </AccessibleDialogContent>
        </Dialog>

        {/* 官方资源同步结果弹窗 */}
        <Dialog open={syncModalOpen} onOpenChange={setSyncModalOpen}>
          <AccessibleDialogContent
            className="max-w-md"
            title={
              <span className="flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-amber-500" />
                <span>官方插件资源同步完成</span>
              </span>
            }
            description="山羊胡已完成与代码库最新官方资源目录的增量同步。"
          >
            {syncResult && (
              <div className="space-y-3 py-2 text-xs">
                <div className="grid grid-cols-4 gap-2 text-center">
                  <div className="p-2.5 rounded-xl bg-muted/40 border border-border/50">
                    <div className="text-lg font-bold text-foreground">{syncResult.summary.total}</div>
                    <div className="text-[10px] text-muted-foreground">总目录数</div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-700 dark:text-emerald-400">
                    <div className="text-lg font-bold">{syncResult.summary.added}</div>
                    <div className="text-[10px]">新增入库</div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-sky-500/10 border border-sky-500/20 text-sky-700 dark:text-sky-400">
                    <div className="text-lg font-bold">{syncResult.summary.updated}</div>
                    <div className="text-[10px]">版本升级</div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-muted/40 border border-border/50 text-muted-foreground">
                    <div className="text-lg font-bold">{syncResult.summary.upToDate}</div>
                    <div className="text-[10px]">已是最新</div>
                  </div>
                </div>

                {syncResult.details.length > 0 && (
                  <div className="max-h-48 overflow-y-auto rounded-xl border border-border/60 bg-muted/20 p-2 space-y-1.5 font-mono text-[11px]">
                    {syncResult.details.map((d, i) => (
                      <div key={i} className="flex items-center justify-between py-0.5 px-1">
                        <span className="truncate max-w-[200px] text-foreground">{d.slug}</span>
                        <span className={
                          d.action === 'added' ? 'text-emerald-500 font-bold' :
                          d.action === 'updated' ? 'text-sky-500 font-bold' :
                          'text-muted-foreground'
                        }>
                          {d.action === 'added' ? `+ 新增 v${d.version}` :
                           d.action === 'updated' ? `↑ 升级 v${d.version}` :
                           '• 已是最新'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <DialogFooter>
              <button
                type="button"
                onClick={() => setSyncModalOpen(false)}
                className="px-3 py-1.5 rounded-xl bg-primary text-primary-foreground text-xs font-medium hover:opacity-90"
              >
                知道了
              </button>
            </DialogFooter>
          </AccessibleDialogContent>
        </Dialog>

        {/* 底部导航 */}
        <Footer />
        <PluginTapsModal
          open={tapsModalOpen}
          onOpenChange={setTapsModalOpen}
          onSynced={() => void loadList()}
        />
      </div>
    </Container>
  )
}
