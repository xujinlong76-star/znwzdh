'use client'

/**
 * 管理端：任务队列与自动化调度面板。
 *
 * 全面集成：
 * 1. 原生 SSE 实时流式事件推送 (/api/hub/jobs/stream)
 * 2. 各大任务类型即时触发 (可用性巡检/元数据刷新/热度重排/全文重建/死链自愈/凭据查杀/垃圾箱终极清理/数据保留)
 * 3. 任务多维状态统计、筛选与可读错误追溯
 */

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { VisualJobDetail } from './visual-job-detail'
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  DatabaseBackup,
  History,
  Play,
  Radio,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Trash2,
  Wrench,
  Zap,
} from 'lucide-react'
import { ListChecks } from 'lucide-react'
import { EmptyState } from '@/components/ui/empty-state'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { hubGet, hubSend } from '@/lib/navhub-api/core';
import { describeDegrade } from '@/lib/degrade'
import { telemetryState } from '@/lib/telemetry-status'
import { formatZhDate } from '@/lib/date-format'
import { NotificationDeliveryPanel } from '@/components/admin/notification-delivery-panel'
import { useToast } from '@/components/ui/use-toast'
interface Job {
  id: string
  kind: string
  payload?: Record<string, unknown> | null
  status: 'pending' | 'running' | 'cancelling' | 'done' | 'failed' | 'retrying' | 'cancelled'
  attempts: number
  error: string | null
  createdAt: number
  updatedAt: number
}

interface RetentionPreview {
  mode: 'rollup' | 'cleanup'
  apply: boolean
  rows?: number
  groups?: number
  scanned?: number
  truncated?: boolean[]
  telemetry: { days: number; healthChecks: number; llmUsage: number }
  userRetention: { usersAffected?: number; rowsDeleted?: number; error?: string }
}

/** 任务列表一页的大小；翻页用 offset（服务端返回 nextOffset/hasMore，P1-7） */
const JOB_PAGE_SIZE = 100

interface JobPage {
  items: Job[]
  nextOffset: number
  hasMore: boolean
}

const KIND_CONFIG: Record<
  string,
  { label: string; desc: string; icon: React.ComponentType<{ className?: string }> }
> = {
  // 有意不设入口的 kind（第 33 轮 F3 登记）：plugin_tap_sync 需 tapId，
  // 走订阅源专用面 POST /api/plugins/taps/:id/sync；crawl_moderate 的
  // schema 是严格空对象、裸入队技术上可跑，但已有采集运维专用手动
  // 触发面（crawl-operations），不在此重复设入口；plugin_audit 需
  // slug/urls 且通用入队面已拒绝该 kind（第 34 轮 F5），走体检专用面
  // POST /api/plugins/url-health/jobs；favorite_ask_backfill 需 userId，
  // 由问答检索按需自动入队，管理台无按用户裸触发的正规面。任务行
  // 仍按 cfg?.label ?? kind 渲染。
  health_check: {
    label: '健康巡检',
    desc: '基于 Weibull 寿命衰减模型，优先巡检老旧及高危失效站点',
    icon: Activity,
  },
  refetch_metadata: {
    label: '元数据刷新',
    desc: '重新抓取站点标题、描述与图标，自动更新陈旧信息',
    icon: RefreshCw,
  },
  recompute_rank: {
    label: '热度重算',
    desc: '按近 7 天点击次数 + 收藏次数 − 年龄衰减更新 TrendScore',
    icon: Zap,
  },
  reindex: {
    label: '检索重建',
    desc: '全量重算 FTS5 CJK 二元分词与多音字拼音线索',
    icon: Search,
  },
  site_self_healing: {
    label: '死链自愈',
    desc: '触发故障诊断，分析死链根因并基于图谱匹配同类替代候选（未做新鲜巡检可用宣称）',
    icon: Sparkles,
  },
  token_audit: {
    label: '凭据巡检',
    desc: '扫描临期、过期与长期未使用的僵尸 API 凭据并落审计',
    icon: ShieldAlert,
  },
  purge_trash: {
    label: '清理回收站',
    desc: '彻底物理抹除软删除超过 30 天的垃圾站点与相关向量',
    icon: Trash2,
  },
  taxonomy_audit: {
    label: '分类治理巡检',
    desc: '扫描未分类/重复/低置信度分类并给出治理建议（默认只读）',
    icon: ListChecks,
  },
  data_retention: {
    label: '数据保留',
    desc: 'events/audit_logs 聚合与清理：默认 rollup 预演（不删），确认后再手动带 apply 执行',
    icon: History,
  },
  plugin_governance: {
    label: '插件治理巡检',
    desc: '扫描待审超 SLA、插件举报与评价举报，只写告警审计，不自动下架',
    icon: Wrench,
  },
  user_data_audit: {
    label: '用户数据审计',
    desc: '扫描用户留存与数据归属，只读审计不改动',
    icon: ShieldAlert,
  },
  backup_restore: {
    label: '备份恢复（不可逆）',
    desc: '整库恢复属不可逆操作，点击前往冷备恢复三步向导',
    icon: History,
  },
  scheduled_backup: {
    label: '定时全量备份',
    desc: '每日整库物理快照 + sha256 校验登记，保留日备 7 份 + 周备 4 份；状态见维护页备份清单',
    icon: DatabaseBackup,
  },
  hotlist_refresh: {
    label: '热门榜刷新',
    desc: '刷新热门站点榜单的排序与权重',
    icon: Zap,
  },
  daily_brief: {
    label: '每日简报',
    desc: '生成站点与内容的每日运营简报',
    icon: Clock,
  },
  drama_update_check: {
    label: '剧集更新检查',
    desc: '检查追剧列表的剧集更新并落通知',
    icon: RefreshCw,
  },
  drama_calendar_refresh: {
    label: '剧集日历刷新',
    desc: '刷新追剧日历的排期与播出状态',
    icon: Activity,
  },
  drama_rankings_refresh: {
    label: '剧集榜单刷新',
    desc: '刷新剧集热度榜单与排名',
    icon: Zap,
  },
  drama_unified_refresh: {
    label: '剧集统一快照',
    desc: '由日历与榜单快照重生成短剧页统一数据',
    icon: RefreshCw,
  },
  plugin_url_health: {
    label: '插件链接健康',
    desc: '巡检插件官网与下载链接的可用性',
    icon: Activity,
  },
  mcp_audit_reconciliation: {
    label: 'MCP 审计对账',
    desc: '对账 MCP 调用审计与事件账，只读核对',
    icon: ShieldAlert,
  },
  search_ctr_aggregate: {
    label: 'CTR 先验聚合',
    desc: '聚合搜索点击与曝光为 query→site 先验分（只存聚合计数）',
    icon: Activity,
  },
  screenshot_capture: {
    label: '站点截图采集',
    desc: '按到期口径截站点首屏图，回填详情页截图槽',
    icon: Activity,
  },
  crawl_fetch: {
    label: '采集执行器',
    desc: '扫到期采集源发现 URL 入队，限速抓取产出站点候选（每小时 tick）',
    icon: Radio,
  },
  tap_sync: {
    label: '订阅源同步',
    desc: '每日遍历启用的插件订阅源抓取更新，版本递增走待审复检',
    icon: RefreshCw,
  },
  plugin_seed_sync: {
    label: '官方种子同步',
    desc: '把代码库最新内置插件同步至数据库（手动触发）',
    icon: RefreshCw,
  },
}

const STATUS_MAP: Record<
  string,
  { label: string; color: string; badgeVariant: 'default' | 'secondary' | 'destructive' | 'outline' }
> = {
  pending: { label: '等待执行', color: 'text-amber-500', badgeVariant: 'secondary' },
  running: { label: '正在执行', color: 'text-blue-500', badgeVariant: 'default' },
  // 「已要求停手、handler 还没确认」：此刻不能给重试入口——重试会和仍在跑的执行体并发写
  cancelling: { label: '正在收尾', color: 'text-indigo-500', badgeVariant: 'secondary' },
  done: { label: '已完成', color: 'text-emerald-500', badgeVariant: 'outline' },
  retrying: { label: '退避重试', color: 'text-orange-500', badgeVariant: 'secondary' },
  failed: { label: '失败终止', color: 'text-rose-500', badgeVariant: 'destructive' },
  cancelled: { label: '已取消', color: 'text-zinc-500', badgeVariant: 'outline' },
}

/**
 * 后台任务管理页：任务队列、入队触发、数据保留与遥测。
 * 数据来自 /api/hub/jobs，状态更新经 /api/hub/jobs/stream SSE 推送。
 */
export default function AdminJobsPage() {
  const router = useRouter()
  const { toast } = useToast()
  const [jobs, setJobs] = useState<Job[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<unknown>(null)
  // 翻页忙碌态与全局加载独立。
  const [hasMore, setHasMore] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  /**
   * 当前已展开的行数。20 秒轮询不能把用户翻出来的历史页吞回去：
   * 刷新时按这个宽度重取，列表保持连续；用户点「加载更多」才增长。
   */
  const loadedCountRef = useRef(JOB_PAGE_SIZE)
  // 连着 SSE 但消息解析失败时，列表会悄悄停止更新 —— 必须能说出来
  const [sseParseFailures, setSseParseFailures] = useState(0)
  const [enqueuing, setEnqueuing] = useState<string | null>(null)
  const [sseConnected, setSseConnected] = useState(false)
  const [statusFilter, setStatusFilter] = useState<string>('all')
  const [actingJobId, setActingJobId] = useState<string | null>(null)
  const [pruning, setPruning] = useState(false)
  const [retentionMode, setRetentionMode] = useState<'rollup' | 'cleanup'>('rollup')
  const [telemetryDays, setTelemetryDays] = useState(90)
  const [retentionPreview, setRetentionPreview] = useState<RetentionPreview | null>(null)
  const [retentionBusy, setRetentionBusy] = useState<'preview' | 'apply' | null>(null)
  const [retentionError, setRetentionError] = useState<string | null>(null)
  const [targetSiteId, setTargetSiteId] = useState('')

  const load = useCallback(async () => {
    try {
      const data = await hubGet<JobPage | Job[]>(`/api/hub/jobs?limit=${loadedCountRef.current}`)
      // 兼容「前端已升级、中枢仍是旧版」的滚动部署：旧版返回裸数组。
      const items = Array.isArray(data) ? data : data?.items ?? []
      setJobs(items)
      setHasMore(Array.isArray(data) ? items.length >= loadedCountRef.current : Boolean(data?.hasMore))
      setLoadError(null)
    } catch (err) {
      // 以前只 console.error：拉取失败时 jobs 保持为空，页面把它渲染成
      // 「暂无匹配任务记录」—— 把故障说成「没有任务」。这里记下来交给 UI。
      console.error('[jobs] 加载任务失败:', err)
      setLoadError(err)
    } finally {
      setLoading(false)
    }
  }, [])

  /**
   * 翻到下一页。
   *
   * 用 offset 而不是「把已加载的 id 发给服务端」：任务历史是只追加的，offset
   * 足够；按钮只出现在 hasMore 为真时。追加时按 id 去重 —— 轮询/SSE 期间新任务
   * 插到头部会让下一页的窗口右移，边界行可能重复出现。
   */
  const loadMore = useCallback(async () => {
    if (loadingMore) return
    setLoadingMore(true)
    try {
      const data = await hubGet<JobPage | Job[]>(
        `/api/hub/jobs?limit=${JOB_PAGE_SIZE}&offset=${loadedCountRef.current}`,
      )
      const items = Array.isArray(data) ? data : data?.items ?? []
      setJobs((prev) => {
        const seen = new Set(prev.map((j) => j.id))
        const merged = [...prev, ...items.filter((j) => !seen.has(j.id))]
        loadedCountRef.current = merged.length
        return merged
      })
      setHasMore(Array.isArray(data) ? items.length >= JOB_PAGE_SIZE : Boolean(data?.hasMore))
      setLoadError(null)
    } catch (err) {
      console.error('[jobs] 加载更多任务失败:', err)
      // 翻页失败不覆盖已有列表：把错误交给同一个降级横幅，列表保持可读。
      setLoadError(err)
    } finally {
      setLoadingMore(false)
    }
  }, [loadingMore])

  // 建立 SSE 实时监听通道，并在断开时自动重连与定时轮询兜底
  useEffect(() => {
    load()

    let es: EventSource | null = null
    let reconnectTimeout: ReturnType<typeof setTimeout> | null = null
    let isSubscribed = true

    // 建立任务状态 SSE 连接，收到 job 事件后更新列表
    const setupSSE = () => {
      try {
        es = new EventSource('/api/hub/jobs/stream')
        es.onopen = () => {
          if (isSubscribed) setSseConnected(true)
        }
        es.addEventListener('job', (event: MessageEvent) => {
          try {
            const update = JSON.parse(event.data) as {
              jobId: string
              kind: string
              status: Job['status']
              attempts?: number
              error?: string | null
              timestamp: number
            }
            const appeared = { current: false }
            setJobs((prev) => {
              const idx = prev.findIndex((j) => j.id === update.jobId)
              if (idx >= 0) {
                const next = [...prev]
                next[idx] = {
                  ...next[idx],
                  status: update.status,
                  attempts: update.attempts ?? next[idx].attempts,
                  error: update.error !== undefined ? update.error : next[idx].error,
                  updatedAt: update.timestamp,
                }
                return next
              }
              appeared.current = true
              return prev
            })
            // 新出现的任务异步增量刷新。
            // 注意：副作用必须放在 updater 之外——React 要求 updater 纯函数，
            // StrictMode 下会被双跑，此前在 updater 内直接 load() 会重复发请求。
            if (appeared.current) load()
            setSseParseFailures(0)
          } catch {
            // 解析不了就不能再宣称「实时推流已就绪」：计数，让徽标如实说话。
            // （还有 20 秒轮询兜底，所以这是降级，不是断流。）
            setSseParseFailures((n) => n + 1)
          }
        })
        es.onerror = () => {
          if (isSubscribed) {
            setSseConnected(false)
            es?.close()
            reconnectTimeout = setTimeout(setupSSE, 5000)
          }
        }
      } catch {
        if (isSubscribed) setSseConnected(false)
      }
    }

    setupSSE()
    const fallbackPoll = setInterval(load, 20_000)

    return () => {
      isSubscribed = false
      es?.close()
      if (reconnectTimeout) clearTimeout(reconnectTimeout)
      clearInterval(fallbackPoll)
    }
  }, [load])

  // 手动触发一类后台任务；backup_restore 例外，跳去冷备恢复向导
  const enqueue = async (kind: string) => {
    // backup_restore 是手动专属（MANUAL_ONLY_KINDS）的不可逆任务：裸 POST 缺
    // stagingPath 会被 payload 契约挡在 400，且没有正规 staging 计划可恢复。
    // 唯一合法入口是冷备恢复三步向导（预演 → 勾选 → /api/backup/restore/async）。
    if (kind === 'backup_restore') {
      router.push('/admin/data/restore')
      return
    }
    // admin 门槛的破坏性 kind（后端 jobEnqueueScope 判 admin）裸入队会被
    // confirm 门槛挡 400：先让管理员二次确认，再显式带 confirm: true。
    const needsConfirm = kind === 'purge_trash' || kind === 'scheduled_backup' || kind === 'tap_sync' || kind === 'plugin_seed_sync'
    if (needsConfirm && !confirm(`「${KIND_CONFIG[kind]?.label ?? kind}」会真实写入或删除数据，确定触发吗？`)) return
    setEnqueuing(kind)
    try {
      const needsSite = kind === 'refetch_metadata' || kind === 'site_self_healing'
      const siteId = targetSiteId.trim()
      if (needsSite && !siteId) throw new Error('请先填写目标站点 ID')
      await hubSend(
        '/api/hub/jobs',
        'POST',
        needsSite ? { kind, payload: { siteId } } : needsConfirm ? { kind, confirm: true } : { kind },
      )
      await load()
    } catch (err) {
      // 以前只 console.error：点「触发」后列表毫无变化，用户会以为按钮坏了
      console.error('[jobs] 入队失败:', err)
      toast({
        variant: 'destructive',
        title: '触发任务失败',
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setEnqueuing(null)
    }
  }

  // 预演数据保留：只算结果不执行
  const previewRetention = async () => {
    setRetentionBusy('preview')
    setRetentionError(null)
    try {
      const preview = await hubSend<RetentionPreview>('/api/hub/jobs/retention/preview', 'POST', {
        mode: retentionMode,
        apply: false,
        maxDays: 30,
        telemetryDays,
      })
      setRetentionPreview(preview)
    } catch (err) {
      setRetentionPreview(null)
      setRetentionError(err instanceof Error ? err.message : String(err))
    } finally {
      setRetentionBusy(null)
    }
  }

  // 二次确认后执行刚才预演的数据保留（仅 rollup 模式）
  const applyRetention = async () => {
    if (!retentionPreview || retentionMode !== 'rollup' || retentionPreview.userRetention.error) return
    const message = `确认按刚才的预演执行数据保留吗？\n\n将聚合 ${retentionPreview.rows ?? 0} 行过期明细，并清理 ${retentionPreview.telemetry.healthChecks + retentionPreview.telemetry.llmUsage} 行过期遥测与 ${retentionPreview.userRetention.rowsDeleted ?? 0} 行用户历史。\n\n任务只会入队，实际结果请在下方队列中确认。`
    if (!confirm(message)) return
    setRetentionBusy('apply')
    setRetentionError(null)
    try {
      await hubSend('/api/hub/jobs', 'POST', {
        kind: 'data_retention',
        // apply:true 属 admin 档破坏性任务，后端强制 confirm:true（第 34 轮 R3）
        confirm: true,
        payload: { mode: 'rollup', apply: true, maxDays: 30, telemetryDays },
      })
      setRetentionPreview(null)
      await load()
    } catch (err) {
      setRetentionError(err instanceof Error ? err.message : String(err))
    } finally {
      setRetentionBusy(null)
    }
  }

  // 取消指定任务，列表状态以服务端回报为准
  const handleCancel = async (jobId: string) => {
    setActingJobId(jobId)
    try {
      // 用服务端回报的真实状态，而不是本地猜 'cancelled'：执行中的任务只会先进
      // 'cancelling'（handler 在分片边界停手后才落 cancelled）。写死终态会让界面
      // 立刻给出「重试」入口，而重试会和仍在写数据的执行体并发跑同一批任务。
      const res = await hubSend<{ ok: boolean; status: 'cancelled' | 'cancelling' }>(
        `/api/jobs/${jobId}/cancel`,
        'POST',
        {},
      )
      const next = res?.status === 'cancelling' ? 'cancelling' : 'cancelled'
      setJobs((prev) => prev.map((j) => (j.id === jobId ? { ...j, status: next } : j)))
    } catch (err) {
      console.error('[jobs] 取消任务失败:', err)
      toast({
        variant: 'destructive',
        title: '取消任务失败',
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setActingJobId(null)
    }
  }

  // 重试指定任务，服务端返回新任务对象则直接替换
  const handleRetry = async (jobId: string) => {
    setActingJobId(jobId)
    try {
      const res = await hubSend<{ ok: boolean; job: Job }>(`/api/jobs/${jobId}/retry`, 'POST', {})
      if (res?.job) {
        setJobs((prev) => prev.map((j) => (j.id === jobId ? res.job : j)))
      } else {
        await load()
      }
    } catch (err) {
      console.error('[jobs] 重试任务失败:', err)
      toast({
        variant: 'destructive',
        title: '重试任务失败',
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setActingJobId(null)
    }
  }

  // 二次确认后清理 7 天前已完结的历史任务
  const handlePrune = async () => {
    if (!confirm('确定清理 7 天前已完成、已失败或已取消的历史任务吗？')) return
    setPruning(true)
    try {
      const res = await hubSend<{ ok: boolean; pruned: number }>('/api/jobs/prune', 'POST', {
        olderThanDays: 7,
        statuses: ['done', 'failed', 'cancelled'],
      })
      toast({ title: '已成功清理 ' + res.pruned + ' 条历史任务记录' })
      await load()
    } catch (err) {
      console.error('[jobs] 清理历史任务失败:', err)
      toast({
        variant: 'destructive',
        title: '清理失败',
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setPruning(false)
    }
  }

  // 状态分类统计
  const stats = useMemo(() => {
    const total = jobs.length
    const running = jobs.filter((j) => j.status === 'running').length
    const pending = jobs.filter((j) => j.status === 'pending').length
    const failed = jobs.filter((j) => j.status === 'failed' || j.status === 'retrying').length
    const done = jobs.filter((j) => j.status === 'done').length
    return { total, running, pending, failed, done }
  }, [jobs])

  const filteredJobs = useMemo(() => {
    if (statusFilter === 'all') return jobs
    if (statusFilter === 'failed') return jobs.filter((j) => j.status === 'failed' || j.status === 'retrying')
    return jobs.filter((j) => j.status === statusFilter)
  }, [jobs, statusFilter])

  const jobTelemetry = telemetryState(sseConnected ? 'connected' : 'connecting', sseParseFailures)
  const degradeNotice = loadError ? describeDegrade(loadError) : null

  return (
    <div className="p-3 sm:p-6 max-w-6xl mx-auto space-y-5 sm:space-y-6">
      <Suspense fallback={null}><VisualJobDetail /></Suspense>
      {/* 顶栏与 SSE 状态 */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight">任务调度与自动化中心</h1>
            <Badge
              variant="outline"
              title={
                jobTelemetry === 'stale'
                  ? `最近 ${sseParseFailures} 条推流消息无法解析，列表可能停在旧状态；20 秒轮询仍在兜底。`
                  : undefined
              }
              className={
                jobTelemetry === 'live'
                  ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800'
                  : 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 border-amber-300'
              }
            >
              <Radio className={`w-3 h-3 mr-1.5 ${jobTelemetry === 'live' ? 'animate-pulse text-emerald-500' : 'text-amber-500'}`} />
              {jobTelemetry === 'live'
                ? 'SSE 实时推流已就绪'
                : jobTelemetry === 'stale'
                ? `SSE 消息解析失败（${sseParseFailures} 条）· 轮询兜底`
                : '轮询监测中'}
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground mt-1">
            监控分布式与单实例异步作业，支持 Weibull 可用性探测、死链自愈、热度重排与回收站物理抹除。
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </Button>
        </div>
      </div>

      {/* 核心指标统计卡片 */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <Card
          className={`cursor-pointer transition-colors ${statusFilter === 'all' ? 'border-primary ring-1 ring-primary/20' : ''}`}
          onClick={() => setStatusFilter('all')}
        >
          <CardHeader className="p-4 pb-1">
            <CardTitle className="text-xs text-muted-foreground font-medium flex items-center justify-between">
              总任务数
              <Clock className="w-3.5 h-3.5 text-muted-foreground" />
            </CardTitle>
          </CardHeader>
          <CardContent className="p-4 pt-1">
            <div className="text-2xl font-bold">{stats.total}</div>
          </CardContent>
        </Card>

        <Card
          className={`cursor-pointer transition-colors ${statusFilter === 'running' ? 'border-blue-500 ring-1 ring-blue-500/20' : ''}`}
          onClick={() => setStatusFilter('running')}
        >
          <CardHeader className="p-4 pb-1">
            <CardTitle className="text-xs text-blue-600 dark:text-blue-400 font-medium flex items-center justify-between">
              执行中
              <RefreshCw className="w-3.5 h-3.5 text-blue-500 animate-spin" />
            </CardTitle>
          </CardHeader>
          <CardContent className="p-4 pt-1">
            <div className="text-2xl font-bold text-blue-600 dark:text-blue-400">{stats.running}</div>
          </CardContent>
        </Card>

        <Card
          className={`cursor-pointer transition-colors ${statusFilter === 'pending' ? 'border-amber-500 ring-1 ring-amber-500/20' : ''}`}
          onClick={() => setStatusFilter('pending')}
        >
          <CardHeader className="p-4 pb-1">
            <CardTitle className="text-xs text-amber-700 dark:text-amber-400 font-medium flex items-center justify-between">
              排队等待
              <Clock className="w-3.5 h-3.5 text-amber-500" />
            </CardTitle>
          </CardHeader>
          <CardContent className="p-4 pt-1">
            <div className="text-2xl font-bold text-amber-600 dark:text-amber-400">{stats.pending}</div>
          </CardContent>
        </Card>

        <Card
          className={`cursor-pointer transition-colors ${statusFilter === 'done' ? 'border-emerald-500 ring-1 ring-emerald-500/20' : ''}`}
          onClick={() => setStatusFilter('done')}
        >
          <CardHeader className="p-4 pb-1">
            <CardTitle className="text-xs text-emerald-700 dark:text-emerald-400 font-medium flex items-center justify-between">
              执行完成
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
            </CardTitle>
          </CardHeader>
          <CardContent className="p-4 pt-1">
            <div className="text-2xl font-bold text-emerald-600 dark:text-emerald-400">{stats.done}</div>
          </CardContent>
        </Card>

        <Card
          className={`cursor-pointer transition-colors ${statusFilter === 'failed' ? 'border-rose-500 ring-1 ring-rose-500/20' : ''}`}
          onClick={() => setStatusFilter('failed')}
        >
          <CardHeader className="p-4 pb-1">
            <CardTitle className="text-xs text-rose-700 dark:text-rose-400 font-medium flex items-center justify-between">
              失败 / 告警
              <AlertTriangle className="w-3.5 h-3.5 text-rose-500" />
            </CardTitle>
          </CardHeader>
          <CardContent className="p-4 pt-1">
            <div className="text-2xl font-bold text-rose-700 dark:text-rose-400">{stats.failed}</div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="p-4 pb-2">
          <CardTitle className="text-sm font-semibold flex items-center gap-1.5">
            <History className="w-4 h-4 text-primary" />
            数据保留：先预演，再执行
          </CardTitle>
          <CardDescription className="text-xs">
            预演不建聚合表、不删除事件、遥测或用户历史。只有 rollup 支持在确认后入队执行；原样 cleanup 请走带归档的 CLI。
          </CardDescription>
        </CardHeader>
        <CardContent className="p-4 pt-2 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="space-y-1.5 text-xs">
              <span className="font-medium">处理模式</span>
              <select
                className="flex h-9 w-full rounded-md border border-border-strong bg-background px-3 text-sm"
                value={retentionMode}
                disabled={retentionBusy !== null}
                onChange={(event) => {
                  setRetentionMode(event.target.value as 'rollup' | 'cleanup')
                  setRetentionPreview(null)
                  setRetentionError(null)
                }}
              >
                <option value="rollup">rollup：保留日统计，删除过期明细</option>
                <option value="cleanup">cleanup：原样明细清理预演</option>
              </select>
            </label>
            <label className="space-y-1.5 text-xs">
              <span className="font-medium">遥测保留天数</span>
              <input
                type="number"
                min={1}
                max={3650}
                className="flex h-9 w-full rounded-md border border-border-strong bg-background px-3 text-sm"
                value={telemetryDays}
                disabled={retentionBusy !== null}
                onChange={(event) => {
                  setTelemetryDays(Math.max(1, Math.min(3650, Number(event.target.value) || 1)))
                  setRetentionPreview(null)
                  setRetentionError(null)
                }}
              />
            </label>
            <div className="flex items-end">
              <Button className="w-full" variant="outline" disabled={retentionBusy !== null} onClick={() => void previewRetention()}>
                <Search className={`w-3.5 h-3.5 mr-1.5 ${retentionBusy === 'preview' ? 'animate-pulse' : ''}`} />
                {retentionBusy === 'preview' ? '正在只读预演…' : '第一步：只读预演'}
              </Button>
            </div>
          </div>

          {retentionError && (
            <div role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive-text">
              操作失败：{retentionError}
            </div>
          )}

          {retentionPreview && (
            <div aria-live="polite" className="rounded-md border bg-muted/20 p-3 space-y-3">
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                <div>
                  <div className="text-muted-foreground">过期明细</div>
                  <div className="text-lg font-semibold">{retentionPreview.mode === 'rollup' ? retentionPreview.rows ?? 0 : retentionPreview.scanned ?? 0}</div>
                  <div>{retentionPreview.mode === 'rollup' ? `将写入 ${retentionPreview.groups ?? 0} 个日聚合` : '仅统计，不提供任务内删除'}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">巡检历史</div>
                  <div className="text-lg font-semibold">{retentionPreview.telemetry.healthChecks}</div>
                  <div>超过 {retentionPreview.telemetry.days} 天</div>
                </div>
                <div>
                  <div className="text-muted-foreground">LLM 用量</div>
                  <div className="text-lg font-semibold">{retentionPreview.telemetry.llmUsage}</div>
                  <div>超过 {retentionPreview.telemetry.days} 天</div>
                </div>
                <div>
                  <div className="text-muted-foreground">用户搜索历史</div>
                  <div className="text-lg font-semibold">{retentionPreview.userRetention.rowsDeleted ?? 0}</div>
                  <div>{retentionPreview.userRetention.error ?? `涉及 ${retentionPreview.userRetention.usersAffected ?? 0} 个显式配置用户`}</div>
                </div>
              </div>
              {retentionPreview.truncated?.some(Boolean) && (
                <p className="text-xs text-amber-700 dark:text-amber-400">本轮达到处理上限，仅覆盖部分过期数据；执行后需继续预演下一轮。</p>
              )}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-t pt-3">
                <p className="text-xs text-muted-foreground">以上是预演快照。配置变更后须重新预演，执行结果以队列终态为准。</p>
                <Button
                  variant={retentionMode === 'rollup' ? 'default' : 'outline'}
                  disabled={retentionBusy !== null || retentionMode !== 'rollup' || Boolean(retentionPreview.userRetention.error)}
                  title={
                    retentionMode === 'cleanup'
                      ? '原样删除必须先由 CLI 写归档，任务内不可执行'
                      : retentionPreview.userRetention.error
                        ? '用户历史影响范围未能完整统计，请修正配置后重新预演'
                        : undefined
                  }
                  onClick={() => void applyRetention()}
                >
                  <Play className="w-3.5 h-3.5 mr-1.5" />
                  {retentionBusy === 'apply' ? '正在入队…' : retentionMode === 'rollup' ? '第二步：确认并入队执行' : 'cleanup 仅支持预演'}
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* 快捷入队操作面板 */}
      <Card>
        <CardHeader className="p-4 pb-2">
          <CardTitle className="text-sm font-semibold flex items-center gap-1.5">
            <Play className="w-4 h-4 text-primary" />
            即时发起后台任务
          </CardTitle>
          <CardDescription className="text-xs">
            点击入队后由 Runner 在后台以指数退避重试安全消费，不影响前端请求。
          </CardDescription>
        </CardHeader>
        <CardContent className="p-4 pt-2 space-y-3">
          <label className="flex flex-col sm:flex-row sm:items-center gap-2 text-xs">
            <span className="shrink-0 font-medium">目标站点 ID（元数据刷新 / 死链自愈）</span>
            <input
              className="flex h-9 w-full sm:max-w-md rounded-md border border-border-strong bg-background px-3 text-sm"
              value={targetSiteId}
              disabled={Boolean(enqueuing)}
              onChange={(event) => setTargetSiteId(event.target.value)}
              placeholder="输入站点 ID 后再触发定向任务"
            />
          </label>
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
            {Object.entries(KIND_CONFIG).map(([kind, cfg]) => {
              const Icon = cfg.icon
              const isEnqueuingThis = enqueuing === kind
              const needsSite = kind === 'refetch_metadata' || kind === 'site_self_healing'
              return (
                <Button
                  key={kind}
                  variant="outline"
                  size="sm"
                  className="h-auto min-w-0 whitespace-normal py-2 px-2.5 flex flex-col items-start text-left justify-center hover:border-primary/50 transition-all"
                  disabled={Boolean(enqueuing) || (needsSite && !targetSiteId.trim())}
                  title={needsSite && !targetSiteId.trim() ? '请先填写目标站点 ID' : undefined}
                  onClick={() => void enqueue(kind)}
                >
                  <div className="flex items-center gap-1.5 w-full mb-1">
                    <Icon className={`w-3.5 h-3.5 text-primary ${isEnqueuingThis ? 'animate-spin' : ''}`} />
                    <span className="font-medium text-xs break-words">{cfg.label}</span>
                  </div>
                  <span className="text-[10px] text-muted-foreground line-clamp-2 leading-tight break-words">
                    {cfg.desc}
                  </span>
                </Button>
              )
            })}
          </div>
        </CardContent>
      </Card>

      {/* 通知与投递审计：管理员收件箱 + outbox 逐渠道状态 */}
      <NotificationDeliveryPanel />

      {/* 任务列表明细 */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-medium text-muted-foreground">任务运行日志与状态队列</h2>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              className="h-7 text-xs text-muted-foreground hover:text-foreground"
              disabled={pruning}
              onClick={() => void handlePrune()}
            >
              <Trash2 className="w-3.5 h-3.5 mr-1 text-muted-foreground" />
              {pruning ? '清理中…' : '清理 7d 历史'}
            </Button>
            {statusFilter !== 'all' && (
              <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setStatusFilter('all')}>
                清除过滤 (当前: {STATUS_MAP[statusFilter]?.label ?? statusFilter})
              </Button>
            )}
          </div>
        </div>

        {/* 刷新失败但列表还有内容：明说这是旧数据，而不是静静显示过时任务 */}
        {degradeNotice && jobs.length > 0 && (
          <div
            role="status"
            className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive-text"
          >
            <span>本次刷新失败，下面是上一次成功获取的任务列表。{degradeNotice.message}</span>
            <Button variant="outline" size="sm" className="h-7 shrink-0 text-xs" onClick={() => void load()}>
              重试
            </Button>
          </div>
        )}

        {loading ? (
          <div className="rounded-md border p-8 text-center text-muted-foreground text-sm flex items-center justify-center gap-2">
            <RefreshCw className="w-4 h-4 animate-spin text-primary" />
            正在装载任务队列…
          </div>
        ) : filteredJobs.length === 0 && degradeNotice ? (
          <div
            role="status"
            className="rounded-md border border-destructive/30 bg-destructive/5 p-8 text-center text-sm text-destructive-text space-y-3"
          >
            <p>没能取到任务列表。{degradeNotice.message}</p>
            <Button variant="outline" size="sm" onClick={() => void load()}>
              <RefreshCw className="w-4 h-4 mr-1.5" />
              重试
            </Button>
          </div>
        ) : filteredJobs.length === 0 ? (
          <EmptyState
            icon={ListChecks}
            title="暂无匹配任务记录"
            description="调整筛选条件，或到任务面板派发一个新任务。"
          />
        ) : (
          <div className="space-y-3">
            <div className="rounded-md border overflow-x-auto no-scrollbar touch-pan-x">
              <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/40 text-xs text-muted-foreground">
                  <th className="text-left px-4 py-2.5 font-medium">任务类型</th>
                  <th className="text-left px-4 py-2.5 font-medium">状态</th>
                  <th className="text-left px-4 py-2.5 font-medium">尝试次数</th>
                  <th className="text-left px-4 py-2.5 font-medium">详情 / 异常</th>
                  <th className="text-left px-4 py-2.5 font-medium">创建时间</th>
                  <th className="text-right px-4 py-2.5 font-medium">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filteredJobs.map((j) => {
                  const cfg = KIND_CONFIG[j.kind]
                  const statusInfo = (Object.hasOwn(STATUS_MAP, j.status) ? STATUS_MAP[j.status] : undefined) ?? {
                    label: j.status,
                    badgeVariant: 'outline' as const,
                    color: 'text-muted-foreground',
                  }
                  const Icon = cfg?.icon ?? Wrench
                  return (
                    <tr key={j.id} className="hover:bg-muted/20 transition-colors">
                      <td className="px-4 py-3 font-medium">
                        <div className="flex items-center gap-2">
                          <Icon className="w-4 h-4 text-primary shrink-0" />
                          <span className="truncate">{cfg?.label ?? j.kind}</span>
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <Badge variant={statusInfo.badgeVariant} className="text-xs font-normal">
                          {j.status === 'running' && (
                            <RefreshCw className="w-3 h-3 mr-1 animate-spin text-blue-500" />
                          )}
                          {statusInfo.label}
                        </Badge>
                      </td>
                      <td className="px-4 py-3 text-xs text-muted-foreground">
                        {j.attempts > 0 ? (
                          <span className={j.attempts >= 3 ? 'text-rose-500 font-semibold' : ''}>
                            {j.attempts} / 3 次
                          </span>
                        ) : (
                          '0'
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs max-w-[140px] sm:max-w-[320px]">
                        {j.error ? (
                          <div
                            className="text-rose-700 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 p-1.5 rounded border border-rose-200 dark:border-rose-900 truncate"
                            title={j.error}
                          >
                            {j.error}
                          </div>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-muted-foreground whitespace-nowrap">
                        {formatZhDate(j.createdAt)}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        {(j.status === 'pending' || j.status === 'running') && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 px-2 text-xs text-rose-700 hover:text-rose-700 hover:bg-rose-50 dark:text-rose-400 dark:hover:text-rose-400 dark:hover:bg-rose-950/40"
                            disabled={actingJobId === j.id}
                            onClick={() => void handleCancel(j.id)}
                          >
                            {actingJobId === j.id ? '取消中…' : '取消'}
                          </Button>
                        )}
                        {(j.status === 'failed' || j.status === 'cancelled') && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 px-2 text-xs text-primary hover:bg-primary/10"
                            disabled={actingJobId === j.id}
                            onClick={() => void handleRetry(j.id)}
                          >
                            {actingJobId === j.id ? '重试中…' : '重试'}
                          </Button>
                        )}
                        {j.status === 'done' && (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            </div>
            {hasMore && (
              <div className="flex justify-center">
                <Button variant="outline" size="sm" onClick={() => void loadMore()} disabled={loadingMore}>
                  {loadingMore ? '正在加载更早的任务…' : `加载更早的任务（已显示 ${jobs.length} 条）`}
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
