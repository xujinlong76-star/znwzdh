'use client'

/**
 * 管理端：url-health 异步体检任务详情（B8）。
 *
 * 由任务列表页点进；展示任务全量信息与逐条探活结果，支持取消（未完成）与
 * 重试（已失败/已取消）。任务不存在时服务端按 URL_HEALTH_JOB_NOT_FOUND
 * 分码 404，这里直接展示服务端文案（不猜原因）。
 */

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { ArrowLeft, LayoutDashboard, ListChecks, RefreshCw } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { hubGet, hubSend } from '@/lib/navhub-api/core';
import { formatZhDate } from '@/lib/date-format'

type AuditJobState = 'pending' | 'running' | 'done' | 'failed' | 'canceled'
type ProbeOutcomeKind = 'ok' | 'blocked' | 'parked' | 'dead' | 'unverified' | 'server-error'

interface AuditJob {
  id: string
  slug: string
  urls: string[]
  state: AuditJobState
  progress: { cursor: number; total: number; ok: number; blocked: number; suspicious: number; broken: number }
  results: Array<{ kind: ProbeOutcomeKind; status?: number } | null>
  createdAt: number
  updatedAt: number
  attempt: number
  nextRunAt?: number | null
  error?: string
}

const STATE_LABEL: Record<AuditJobState, string> = {
  pending: '排队中',
  running: '进行中',
  done: '已完成',
  failed: '已失败',
  canceled: '已取消',
}

const KIND_LABEL: Record<ProbeOutcomeKind, string> = {
  ok: '健康',
  blocked: '拒绝爬虫',
  parked: '疑似停放',
  dead: '已失效',
  unverified: '未测准',
  'server-error': '服务端异常',
}

function stateVariant(state: AuditJobState): 'default' | 'secondary' | 'destructive' | 'outline' {
  if (state === 'done') return 'default'
  if (state === 'failed') return 'destructive'
  if (state === 'canceled') return 'outline'
  return 'secondary'
}

function formatTime(value: number | null | undefined): string {
  if (!value) return '—'
  return formatZhDate(value)
}

export default function AdminUrlHealthJobDetailPage() {
  const params = useParams()
  const id = typeof params?.id === 'string' ? params.id : ''
  const [job, setJob] = useState<AuditJob | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [acting, setActing] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!id) return
    setLoading(true)
    setError(null)
    try {
      const res = await hubGet<{ ok: boolean; job: AuditJob }>(`/api/plugins/url-health/jobs/${id}`)
      setJob(res.job)
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载失败')
    } finally {
      setLoading(false)
    }
  }, [id])

  useEffect(() => {
    load()
  }, [load])

  const act = useCallback(
    async (action: 'cancel' | 'retry') => {
      if (!id) return
      setActing(true)
      setNotice(null)
      try {
        const res = await hubSend<{ ok: boolean; state: AuditJobState }>(
          `/api/plugins/url-health/jobs/${id}/${action}`,
          'POST',
          {},
        )
        const stateText = (Object.hasOwn(STATE_LABEL, res.state) ? STATE_LABEL[res.state] : undefined) ?? res.state
        setNotice(action === 'cancel' ? `已取消（状态：${stateText}）` : `已重试（状态：${stateText}）`)
        await load()
      } catch (err) {
        setNotice(err instanceof Error ? err.message : '操作失败')
      } finally {
        setActing(false)
      }
    },
    [id, load],
  )

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-muted-foreground border-b pb-3">
        <nav className="flex items-center gap-1.5 flex-wrap" aria-label="面包屑导航">
          <Link href="/admin" className="hover:text-foreground transition-colors flex items-center gap-1">
            <LayoutDashboard className="h-3.5 w-3.5" />
            <span>管理后台</span>
          </Link>
          <span aria-hidden="true">/</span>
          <Link href="/admin/plugin-health" className="hover:text-foreground transition-colors">
            网址智能体检与 AI 自愈
          </Link>
          <span aria-hidden="true">/</span>
          <Link href="/admin/plugin-health/jobs" className="hover:text-foreground transition-colors">
            体检任务
          </Link>
          <span aria-hidden="true">/</span>
          <span className="text-foreground font-medium">任务详情</span>
        </nav>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" asChild className="h-7 text-xs px-2.5">
            <Link href="/admin/plugin-health/jobs">
              <ArrowLeft className="h-3.5 w-3.5 mr-1" />
              返回任务列表
            </Link>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs px-2.5"
            onClick={() => load()}
            disabled={loading}
          >
            <RefreshCw className="h-3.5 w-3.5 mr-1" />
            刷新
          </Button>
        </div>
      </div>

      <header className="space-y-1">
        <h1 className="text-2xl font-bold tracking-tight">任务详情</h1>
        <p className="text-xs sm:text-sm text-muted-foreground font-mono break-all">{id || '—'}</p>
      </header>

      {notice ? (
        <p className="text-xs rounded-lg border bg-muted/50 px-3 py-2" role="status">
          {notice}
        </p>
      ) : null}

      {loading && !job ? (
        <div className="space-y-3" aria-busy="true" aria-label="正在加载任务详情">
          <div className="h-12 animate-pulse rounded-xl border bg-muted/40" />
          <div className="h-64 animate-pulse rounded-xl border bg-muted/40" />
        </div>
      ) : error ? (
        <EmptyState
          icon={ListChecks}
          title="任务加载失败"
          description={error}
          action={
            <Button variant="outline" size="sm" onClick={() => load()}>
              重试
            </Button>
          }
        />
      ) : job ? (
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                {job.slug}
                <Badge variant={stateVariant(job.state)}>{(Object.hasOwn(STATE_LABEL, job.state) ? STATE_LABEL[job.state] : undefined) ?? job.state}</Badge>
              </CardTitle>
              <CardDescription>
                进度 {job.progress.cursor}/{job.progress.total} · 健康 {job.progress.ok} · 拒绝爬虫{' '}
                {job.progress.blocked} · 疑似停放 {job.progress.suspicious} · 死链 {job.progress.broken}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
                <div>
                  <dt className="text-xs text-muted-foreground">创建时间</dt>
                  <dd>{formatTime(job.createdAt)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">更新时间</dt>
                  <dd>{formatTime(job.updatedAt)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">重试次数</dt>
                  <dd>{job.attempt}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">下次重试</dt>
                  <dd>{formatTime(job.nextRunAt)}</dd>
                </div>
              </dl>
              {job.error ? <p className="mt-3 text-xs text-destructive-text">错误：{job.error}</p> : null}
              <div className="mt-4 flex items-center gap-2">
                {(job.state === 'pending' || job.state === 'running') && (
                  <Button variant="outline" size="sm" disabled={acting} onClick={() => act('cancel')}>
                    取消任务
                  </Button>
                )}
                {(job.state === 'failed' || job.state === 'canceled') && (
                  <Button variant="outline" size="sm" disabled={acting} onClick={() => act('retry')}>
                    重试任务
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>逐条探活结果</CardTitle>
              <CardDescription>与任务入队时的 URL 列表同序；未测的显示为待测。</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b bg-muted/50 text-left text-xs text-muted-foreground">
                      <th className="px-3 py-2 font-medium">#</th>
                      <th className="px-3 py-2 font-medium">URL</th>
                      <th className="px-3 py-2 font-medium">结论</th>
                      <th className="px-3 py-2 font-medium">HTTP 状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    {job.urls.map((url, index) => {
                      const result = job.results[index] ?? null
                      return (
                        <tr key={`${url}-${index}`} className="border-b last:border-0 hover:bg-muted/30">
                          <td className="px-3 py-2 tabular-nums text-xs text-muted-foreground">{index + 1}</td>
                          <td className="px-3 py-2 break-all text-xs">{url}</td>
                          <td className="px-3 py-2">
                            {result ? KIND_LABEL[result.kind] : '待测'}
                          </td>
                          <td className="px-3 py-2 tabular-nums">
                            {result?.status !== undefined ? result.status : '—'}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>
        </div>
      ) : null}
    </div>
  )
}
