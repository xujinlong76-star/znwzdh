'use client'

/**
 * 管理端：url-health 异步体检任务列表（B8）。
 *
 * 入口：管理台侧边栏「插件市场 / 体检任务」与 /admin/plugin-health 页头
 * 「体检任务」按钮（此前任务 API 只有 API 测试调用，界面上无入口）。
 * 列表走分页接口 GET /api/plugins/url-health/jobs?page=&limit=，行点进详情页。
 */

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, ChevronLeft, ChevronRight, LayoutDashboard, ListChecks, RefreshCw } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { hubGet } from '@/lib/navhub-api/core';
import { formatZhDate } from '@/lib/date-format'

type AuditJobState = 'pending' | 'running' | 'done' | 'failed' | 'canceled'

interface UrlHealthJobSummary {
  id: string
  slug: string
  state: AuditJobState
  progress: { cursor: number; total: number; ok: number; blocked: number; suspicious: number; broken: number }
  createdAt: number
  updatedAt: number
  attempt: number
  nextRunAt?: number | null
  error?: string
}

interface UrlHealthJobsPage {
  ok: boolean
  items: UrlHealthJobSummary[]
  page: number
  limit: number
  total: number
  totalPages: number
  hasMore: boolean
}

const PAGE_SIZE = 20

const STATE_LABEL: Record<AuditJobState, string> = {
  pending: '排队中',
  running: '进行中',
  done: '已完成',
  failed: '已失败',
  canceled: '已取消',
}

function stateVariant(state: AuditJobState): 'default' | 'secondary' | 'destructive' | 'outline' {
  if (state === 'done') return 'default'
  if (state === 'failed') return 'destructive'
  if (state === 'canceled') return 'outline'
  return 'secondary'
}

function shortId(id: string): string {
  return id.length > 12 ? id.slice(0, 8) + '…' + id.slice(-4) : id
}

export default function AdminUrlHealthJobsPage() {
  const [page, setPage] = useState(1)
  const [data, setData] = useState<UrlHealthJobsPage | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async (targetPage: number) => {
    setLoading(true)
    setError(null)
    try {
      const res = await hubGet<UrlHealthJobsPage>(
        `/api/plugins/url-health/jobs?page=${targetPage}&limit=${PAGE_SIZE}`,
      )
      setData(res)
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载失败')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load(page)
  }, [load, page])

  const totalPages = data?.totalPages ?? 1
  const total = data?.total ?? 0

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
          <span className="text-foreground font-medium">体检任务</span>
        </nav>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" asChild className="h-7 text-xs px-2.5">
            <Link href="/admin/plugin-health">
              <ArrowLeft className="h-3.5 w-3.5 mr-1" />
              返回体检工作台
            </Link>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs px-2.5"
            onClick={() => load(page)}
            disabled={loading}
          >
            <RefreshCw className="h-3.5 w-3.5 mr-1" />
            刷新
          </Button>
        </div>
      </div>

      <header className="space-y-1">
        <h1 className="text-2xl font-bold tracking-tight">体检任务</h1>
        <p className="text-xs sm:text-sm text-muted-foreground">
          异步体检任务（批量净网等长任务）的真实进度与结果；点一行进详情查看逐条探活结果，可取消或重试。
        </p>
      </header>

      <Card>
        <CardHeader>
          <CardTitle>任务列表</CardTitle>
          <CardDescription>
            {data ? `共 ${total} 个任务，第 ${data.page} / ${totalPages} 页` : '正在加载任务列表…'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loading && !data ? (
            <div className="space-y-3" aria-busy="true" aria-label="正在加载任务列表">
              <div className="h-10 animate-pulse rounded-xl border bg-muted/40" />
              <div className="h-64 animate-pulse rounded-xl border bg-muted/40" />
            </div>
          ) : error ? (
            <EmptyState
              icon={ListChecks}
              title="任务列表加载失败"
              description={error}
              action={
                <Button variant="outline" size="sm" onClick={() => load(page)}>
                  重试
                </Button>
              }
            />
          ) : !data || data.items.length === 0 ? (
            <EmptyState
              icon={ListChecks}
              title="暂无体检任务"
              description="还没有异步体检任务。在体检工作台发起批量体检后，任务会出现在这里。"
              action={
                <Button variant="outline" size="sm" asChild>
                  <Link href="/admin/plugin-health">去体检工作台</Link>
                </Button>
              }
            />
          ) : (
            <div className="space-y-4">
              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b bg-muted/50 text-left text-xs text-muted-foreground">
                      <th className="px-3 py-2 font-medium">任务</th>
                      <th className="px-3 py-2 font-medium">插件包</th>
                      <th className="px-3 py-2 font-medium">状态</th>
                      <th className="px-3 py-2 font-medium">进度</th>
                      <th className="px-3 py-2 font-medium">创建时间</th>
                      <th className="px-3 py-2 font-medium">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.items.map((job) => (
                      <tr key={job.id} className="border-b last:border-0 hover:bg-muted/30">
                        <td className="px-3 py-2 font-mono text-xs" title={job.id}>
                          {shortId(job.id)}
                        </td>
                        <td className="px-3 py-2">{job.slug}</td>
                        <td className="px-3 py-2">
                          <Badge variant={stateVariant(job.state)}>{(Object.hasOwn(STATE_LABEL, job.state) ? STATE_LABEL[job.state] : undefined) ?? job.state}</Badge>
                          {job.nextRunAt && job.state !== 'done' ? (
                            <span className="ml-2 text-xs text-muted-foreground">
                              将于 {formatZhDate(job.nextRunAt)} 重试
                            </span>
                          ) : null}
                        </td>
                        <td className="px-3 py-2 tabular-nums">
                          {job.progress.cursor}/{job.progress.total}
                          {job.state === 'done' ? (
                            <span className="ml-2 text-xs text-muted-foreground">
                              健康 {job.progress.ok} · 死链 {job.progress.broken}
                            </span>
                          ) : null}
                        </td>
                        <td className="px-3 py-2 text-xs text-muted-foreground">
                          {formatZhDate(job.createdAt)}
                        </td>
                        <td className="px-3 py-2">
                          <Button variant="link" size="sm" asChild className="h-auto p-0 text-xs">
                            <Link href={`/admin/plugin-health/jobs/${job.id}`}>查看详情</Link>
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
                <span>
                  第 {data.page} / {totalPages} 页（共 {total} 个任务）
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs"
                    disabled={page <= 1 || loading}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                  >
                    <ChevronLeft className="h-3.5 w-3.5 mr-1" />
                    上一页
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs"
                    disabled={!data.hasMore || loading}
                    onClick={() => setPage((p) => p + 1)}
                  >
                    下一页
                    <ChevronRight className="h-3.5 w-3.5 ml-1" />
                  </Button>
                </div>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
