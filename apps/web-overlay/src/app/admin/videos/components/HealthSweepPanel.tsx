'use client'

import { useEffect, useRef, useState } from 'react'
import useSWR from 'swr'
import { Button } from '@/registry/new-york/ui/button'
import { ShieldCheck, Play, RefreshCw, Loader2, AlertTriangle } from 'lucide-react'
import { formatZhDate } from '@/lib/date-format'
import { readApiJson } from '@/lib/video-api-response'

/**
 * 视频健康巡检面板（管理端视频页）。
 *
 * 显示的是真实状态，不是写死的文案：调度器是否启动/间隔/下次运行、
 * 断点检查点（本轮扫到哪）、上次巡检结果，都来自 `GET /api/videos/health-sweep`；
 * 两个按钮都真实触发巡检（`POST /api/videos/health-sweep`），跑完后按返回的
 * coverage 刷新数字；已有巡检在跑时按钮禁用，后端也会回 409。
 */

interface HealthSweepStatus {
  scheduler: {
    started: boolean
    enabled: boolean
    intervalMs: number
    nextRunAt: number | null
    lastRunAt: number | null
    lastOutcome: string | null
    running: boolean
  }
  run: { running: boolean; scope: string | null; startedAt: number | null }
  checkpoint: {
    runId: string
    cursor: string | null
    scanned: number
    total: number
    updatedAt: number
    done: boolean
    lastHealthy?: number
    lastDead?: number
    lastUnverified?: number
    lastPruned?: number
  } | null
  metrics: { runs: number; failed: number; healthy: number; dead: number; unverified: number; pruned: number }
  lastError: string | null
  config: { enabled: boolean; intervalMs: number; pageSize: number }
}

interface SweepRunResponse {
  success: boolean
  error?: string
  coverage?: { runId: string; total: number; scanned: number; remaining: number; done: boolean }
  report?: { healthyCount: number; brokenCount: number; unverifiedCount?: number; prunedCount?: number }
  pages?: number
  nextCursor?: string | null
  done?: boolean
}

// 响应解析守卫：反向代理超时/上游故障会回 HTML 错误页，裸 res.json()
// 只会抛 Unexpected token '<' 且无从定位。先判状态与 content-type，
// 非 JSON 时把 HTTP 状态如实带进错误文案。
async function parseJsonResponse<T>(res: Response): Promise<T> {
  const contentType = res.headers.get('content-type') ?? ''
  if (!contentType.includes('application/json')) {
    throw new Error(`巡检接口返回非 JSON 响应（HTTP ${res.status}），多半是反向代理超时或上游故障`)
  }
  return JSON.parse(await res.text()) as T
}

// 拉取健康巡检状态的 SWR 取数器，失败时抛错
async function statusFetcher(url: string): Promise<HealthSweepStatus> {
  const res = await fetch(url)
  const parsed = await readApiJson<HealthSweepStatus>(res)
  if (!parsed.ok || !parsed.data) {
    throw new Error(parsed.error ?? `读取巡检状态失败（HTTP ${res.status}）`)
  }
  return parsed.data
}


// 时间戳转本地日期时间，空值显示破折号
function formatTime(ts: number | null): string {
  if (!ts) return '—'
  return formatZhDate(ts)
}

// 毫秒间隔转“每 x 小时/分钟”
function formatInterval(ms: number): string {
  if (ms >= 60 * 60 * 1000) return `每 ${Math.round(ms / (60 * 60 * 1000))} 小时`
  return `每 ${Math.round(ms / 60000)} 分钟`
}

/**
 * 视频健康巡检面板：状态轮询与手动触发全库巡检。
 * 数据来自 /api/videos/health-sweep。
 */
export function HealthSweepPanel() {
  const { data, error, isLoading, mutate } = useSWR<HealthSweepStatus>(
    '/api/videos/health-sweep',
    statusFetcher,
    { revalidateOnFocus: false },
  )
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  useEffect(() => () => abortRef.current?.abort(), [])

  const running = busy || data?.run.running === true || data?.scheduler.running === true
  const checkpoint = data?.checkpoint ?? null
  const hasResumePoint = checkpoint !== null && !checkpoint.done && checkpoint.cursor !== null
  const coveragePct =
    checkpoint && checkpoint.total > 0 ? Math.round((checkpoint.scanned / checkpoint.total) * 100) : null

  // 触发全库健康巡检：客户端逐页驱动（每请求一页 full:false），
  // 单页时长远低于反向代理超时；进度逐页刷新，断点由服务端检查点续扫。
  // 409 表示已有巡检在跑。
  async function triggerSweep(cursor: string | null) {
    if (busy) return
    const controller = new AbortController()
    abortRef.current = controller
    setBusy(true)
    setResult(null)
    let nextCursor = cursor
    let pages = 0
    let healthy = 0
    let broken = 0
    let unverified = 0
    const MAX_SWEEP_PAGES = 1000
    const seenCursors = new Set<string>()
    let lastScanned = -1
    try {
      for (;;) {
        if (pages >= MAX_SWEEP_PAGES) {
          throw new Error(`巡检超过 ${MAX_SWEEP_PAGES} 页仍未完成，已停止逐页驱动（断点已保存）`)
        }
        const res = await fetch('/api/videos/health-sweep', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ full: false, cursor: nextCursor, pageSize: 50, timeoutMs: 3000 }),
          signal: typeof AbortSignal.any === 'function' && typeof AbortSignal.timeout === 'function' ? AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]) : controller.signal,
        })
        const payload = await parseJsonResponse<SweepRunResponse>(res)
        if (!res.ok || !payload.success) {
          setResult(res.status === 409 ? '已有巡检在跑，稍后再试。' : `巡检失败：${payload.error ?? `HTTP ${res.status}`}`)
          return
        }
        pages++
        healthy += payload.report?.healthyCount ?? 0
        broken += payload.report?.brokenCount ?? 0
        unverified += payload.report?.unverifiedCount ?? 0
        nextCursor = payload.nextCursor ?? null
        const coverage = payload.coverage
        if (!payload.done && !coverage?.done) {
          const scanned = coverage?.scanned ?? 0
          if (nextCursor && seenCursors.has(nextCursor)) {
            throw new Error('巡检无进展：服务端重复返回同一断点游标，已停止（断点已保存）')
          }
          if (scanned <= lastScanned) {
            throw new Error('巡检无进展：已扫条数未增加，已停止（断点已保存）')
          }
          if (nextCursor) seenCursors.add(nextCursor)
          lastScanned = scanned
        }
        if (payload.done || coverage?.done) {
          setResult(
            `已扫完全库：${coverage?.scanned ?? 0}/${coverage?.total ?? 0} 条（本段 ${pages} 页，本段健康 ${healthy} / 失效 ${broken} / 未确认 ${unverified}）。`,
          )
          return
        }
        setResult(`巡检进行中：已扫 ${coverage?.scanned ?? 0}/${coverage?.total ?? 0} 条（第 ${pages} 页），剩余 ${coverage?.remaining ?? 0} 条…`)
        void mutate()
        if (!nextCursor) {
          setResult(`本轮扫到 ${coverage?.scanned ?? 0}/${coverage?.total ?? 0} 条，剩余 ${coverage?.remaining ?? 0} 条，下次自动续扫。`)
          return
        }
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setResult(`巡检失败：${err instanceof Error ? err.message : '网络错误'}（断点已保存，可从断点续扫）`)
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null
        setBusy(false)
        void mutate()
      }
    }
  }

  return (
    <div className="relative overflow-hidden rounded-xl border border-border/80 bg-card p-4 sm:p-5 shadow-xs">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <div className="p-1.5 rounded-md bg-emerald-500/10 text-emerald-700 dark:text-emerald-400">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <h2 className="text-base sm:text-lg font-bold tracking-tight">视频健康巡检</h2>
            {data && (
              <span className="text-xs rounded-full border px-2 py-0.5 text-muted-foreground">
                {data.scheduler.started
                  ? `定时运行中 · ${formatInterval(data.scheduler.intervalMs)}`
                  : data.scheduler.enabled
                    ? '定时已配置（服务启动后生效）'
                    : '定时已禁用'}
              </span>
            )}
          </div>
          <p className="text-xs text-muted-foreground leading-relaxed">
            按页扫完全库（不是只扫前几十条），断点写进检查点，中断后下轮自动续扫；空库时报告 0 条待查。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {hasResumePoint && (
            <Button
              variant="outline"
              size="sm"
              disabled={running}
              onClick={() => void triggerSweep(checkpoint?.cursor ?? null)}
              className="gap-1.5 text-xs h-9"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
              <span>从断点续扫（已扫 {checkpoint?.scanned ?? 0}/{checkpoint?.total ?? 0}）</span>
            </Button>
          )}
          <Button size="sm" disabled={running} onClick={() => void triggerSweep(null)} className="gap-1.5 text-xs h-9">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
            <span>{running ? '巡检进行中…' : '立即巡检全库'}</span>
          </Button>
        </div>
      </div>

      {/* 读取失败必须可见：此前只有覆盖率单元格写「读取失败」，原因与重试入口都没有 */}
      {error && (
        <div
          role="alert"
          className="mt-4 flex flex-col gap-2 rounded-lg border border-destructive/30 bg-destructive/15 p-3 text-xs text-destructive-text sm:flex-row sm:items-center sm:justify-between"
        >
          <span className="flex items-start gap-1.5 leading-relaxed">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{error instanceof Error ? error.message : '读取巡检状态失败'}</span>
          </span>
          <Button variant="outline" size="sm" className="h-7 shrink-0 text-xs" onClick={() => void mutate()}>
            重试
          </Button>
        </div>
      )}

      <div className="mt-4 pt-3.5 border-t border-border/60 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
        <div className="space-y-0.5">
          <span className="text-muted-foreground">全库覆盖</span>
          <div className="text-base font-semibold text-foreground">
            {isLoading ? '…' : error ? '读取失败' : checkpoint ? `${checkpoint.scanned}/${checkpoint.total} 条${coveragePct !== null ? `（${coveragePct}%）` : ''}` : '尚未巡检'}
          </div>
        </div>
        <div className="space-y-0.5">
          <span className="text-muted-foreground">本轮结果（健康 / 失效 / 未确认）</span>
          <div className="text-base font-semibold text-foreground">
            {isLoading
              ? '…'
              : checkpoint
                ? `${checkpoint.lastHealthy ?? 0} / ${checkpoint.lastDead ?? 0} / ${checkpoint.lastUnverified ?? 0}`
                : '—'}
          </div>
        </div>
        <div className="space-y-0.5">
          <span className="text-muted-foreground">上次巡检</span>
          <div className="text-base font-semibold text-foreground">
            {isLoading ? '…' : formatTime(checkpoint?.updatedAt ?? null)}
          </div>
        </div>
        <div className="space-y-0.5">
          <span className="text-muted-foreground">下次定时巡检</span>
          <div className="text-base font-semibold text-foreground">
            {isLoading ? '…' : formatTime(data?.scheduler.nextRunAt ?? null)}
          </div>
        </div>
      </div>

      {result && <p className="mt-3 text-xs leading-relaxed text-muted-foreground">{result}</p>}
      {data?.scheduler.lastOutcome && !result && (
        <p className="mt-3 text-xs leading-relaxed text-muted-foreground">上轮调度：{data.scheduler.lastOutcome}</p>
      )}
      {data?.lastError && (
        <p className="mt-3 rounded-lg border border-destructive/40 bg-destructive/15 px-3 py-2 text-xs leading-relaxed text-destructive-text">
          上次巡检失败原因（已持久化，刷新不丢）：{data.lastError}
        </p>
      )}
    </div>
  )
}
