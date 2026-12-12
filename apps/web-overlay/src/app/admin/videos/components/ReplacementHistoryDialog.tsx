'use client'

import { useState, useEffect } from 'react'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/registry/new-york/ui/dialog'
import { Button } from '@/registry/new-york/ui/button'
import { Badge } from '@/registry/new-york/ui/badge'
import { useToast } from '@/registry/new-york/hooks/use-toast'
import type { VideoReplacementRecord } from '@/types/navigation'
import { RotateCcw, ArrowRight, ChevronLeft, ChevronRight } from 'lucide-react'
import { formatZhDate, formatZhDateOnly } from '@/lib/date-format'
import { HISTORY_PAGE_SIZE_DEFAULT } from '@/lib/video-history-pagination'
import { readApiJson } from '@/lib/video-api-response'

interface ReplacementHistoryDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onRolledBack?: () => void
}

interface HistoryPageResponse {
  ok?: boolean
  history: VideoReplacementRecord[]
  total?: number
  page?: number
  pageSize?: number
  totalPages?: number
}

/**
 * 视频替换历史弹窗：查看自动替换记录并可回滚。
 * 数据来自 `/api/videos/history`，**服务端分页**（默认每页 20 条）。
 *
 * 分页原因：历史上这里一次渲染全量历史（实测 5969 条 / 约 1.1 MB DOM / 6145 元素），
 * 弹窗一打开主线程就卡死。现在只渲染当前页；条数徽标用服务端 `total`，
 * 与采集总览的「替换历史」徽标同源，不再出现 17 与 52 两个数字。
 */
export function ReplacementHistoryDialog({
  open,
  onOpenChange,
  onRolledBack,
}: ReplacementHistoryDialogProps) {
  const { toast } = useToast()
  const [history, setHistory] = useState<VideoReplacementRecord[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(HISTORY_PAGE_SIZE_DEFAULT)
  const [totalPages, setTotalPages] = useState(1)
  const [loading, setLoading] = useState(false)
  const [rollingBackId, setRollingBackId] = useState<string | null>(null)

  useEffect(() => {
    if (open) {
      setPage(1)
      void fetchHistory(1)
    }
  }, [open])

  // 拉取指定页的替换历史（服务端分页，只渲染一页）
  const fetchHistory = async (targetPage: number) => {
    setLoading(true)
    try {
      const res = await fetch(`/api/videos/history?page=${targetPage}&pageSize=${pageSize}`)
      const parsed = await readApiJson<HistoryPageResponse>(res)
      if (!parsed.ok || !parsed.data) throw new Error(parsed.error ?? `HTTP ${parsed.status}`)
      const data = parsed.data
      setHistory(data.history || [])
      setTotal(data.total ?? (data.history || []).length)
      setPage(data.page ?? targetPage)
      setTotalPages(data.totalPages ?? 1)
      if (data.pageSize) setPageSize(data.pageSize)
    } catch (err) {
      toast({
        title: '错误',
        description: `加载替换历史失败：${(err as Error).message || '未知原因'}`,
        variant: 'destructive',
      })
    } finally {
      setLoading(false)
    }
  }

  // 回滚一条替换记录并加锁保护，成功后刷新当前页
  const handleRollback = async (record: VideoReplacementRecord) => {
    setRollingBackId(record.id)
    try {
      const res = await fetch('/api/videos/history', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'rollback',
          recordId: record.id,
        }),
      })

      const parsed = await readApiJson<{ message?: string; error?: string }>(res)
      if (!parsed.ok) throw new Error(parsed.error ?? `HTTP ${parsed.status}`)
      const data = parsed.data || {}

      toast({
        title: '回滚成功',
        description: data.message || `已成功还原视频并加锁保护`,
      })

      await fetchHistory(page)
      onRolledBack?.()
    } catch (err) {
      toast({
        title: '回滚失败',
        description: (err as Error).message || '操作失败',
        variant: 'destructive',
      })
    } finally {
      setRollingBackId(null)
    }
  }

  // 按替换原因返回对应的徽章
  const getReasonBadge = (reason: VideoReplacementRecord['reason']) => {
    switch (reason) {
      case 'freshness_decay':
        return <Badge variant="destructive" className="text-[11px]">时效自然老化</Badge>
      case 'year_outdated':
        return <Badge variant="destructive" className="text-[11px]">年份旧版本过时</Badge>
      case 'broken':
        return <Badge variant="destructive" className="text-[11px]">原视频失效/删除</Badge>
      case 'hot_superseded':
        return <Badge variant="secondary" className="text-[11px] bg-amber-500/10 text-amber-700 dark:text-amber-400">更优新视频超越</Badge>
      default:
        return <Badge variant="outline" className="text-[11px]">自动替换</Badge>
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[85vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <span>过时视频替换与轮换历史</span>
            <Badge variant="outline" className="text-xs">共 {total} 条记录</Badge>
            {totalPages > 1 && (
              <Badge variant="secondary" className="text-xs font-mono">
                第 {page}/{totalPages} 页
              </Badge>
            )}
          </DialogTitle>
          <DialogDescription>
            查看系统自动采集与淘汰替换的审计轨迹；可对误淘汰的经典视频进行一键回滚与锁定保护
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto pr-1 py-2 space-y-3">
          {loading ? (
            <div className="text-center py-12 text-sm text-muted-foreground">加载历史记录中...</div>
          ) : history.length === 0 ? (
            <div className="text-center py-12 text-sm text-muted-foreground">
              暂无视频替换记录（当开启自动采集并在容量满或视频过时后触发替换时会记录于此）
            </div>
          ) : (
            history.map((record) => (
              <div
                key={record.id}
                className="p-3.5 rounded-lg border bg-card text-card-foreground shadow-xs text-xs space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-foreground text-sm">
                      {record.categoryTitle}
                    </span>
                    {getReasonBadge(record.reason)}
                    {record.trendKeyword && (
                      <span className="px-1.5 py-0.5 rounded bg-muted text-[11px] text-muted-foreground">
                        触发热词: {record.trendKeyword}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] text-muted-foreground">
                      {formatZhDate(record.timestamp)}
                    </span>
                    {record.rolledBack ? (
                      <Badge variant="outline" className="text-[11px] text-muted-foreground">
                        已回滚
                      </Badge>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={rollingBackId === record.id}
                        onClick={() => handleRollback(record)}
                        className="h-7 text-xs gap-1 px-2.5"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>{rollingBackId === record.id ? '还原中...' : '一键还原'}</span>
                      </Button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-2.5 rounded-md bg-muted/40 border border-border/60">
                  <div className="space-y-1">
                    <div className="text-[11px] text-muted-foreground flex items-center justify-between">
                      <span className="text-red-500 font-medium">被淘汰旧内容</span>
                      <span>评分: {record.oldItem.videoConfig?.freshnessScore ?? '未知'}</span>
                    </div>
                    <div className="font-medium text-foreground line-clamp-1">
                      {record.oldItem.title}
                    </div>
                    <div className="text-[11px] text-muted-foreground truncate">
                      UP主: {record.oldItem.videoConfig?.author || '未知'} · 发布于: {record.oldItem.videoConfig?.publishedAt ? formatZhDateOnly(new Date(record.oldItem.videoConfig.publishedAt)) : '未知'}
                    </div>
                  </div>

                  <div className="space-y-1 sm:border-l sm:pl-3 sm:border-border/60">
                    <div className="text-[11px] text-muted-foreground flex items-center justify-between">
                      <span className="text-emerald-500 font-medium flex items-center gap-1">
                        <ArrowRight className="h-3 w-3" />
                        新引入优质视频
                      </span>
                      <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                        评分: {record.newItem.videoConfig?.freshnessScore ?? '未知'} (+{record.scoreDiff})
                      </span>
                    </div>
                    <div className="font-medium text-foreground line-clamp-1">
                      {record.newItem.title}
                    </div>
                    <div className="text-[11px] text-muted-foreground truncate">
                      UP主: {record.newItem.videoConfig?.author || '未知'} · 发布于: {record.newItem.videoConfig?.publishedAt ? formatZhDateOnly(new Date(record.newItem.videoConfig.publishedAt)) : '未知'}
                    </div>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>

        {/* 分页控制栏（服务端分页：防止 5000+ 条全量渲染卡死） */}
        {totalPages > 1 && (
          <div className="flex items-center justify-between pt-2 border-t text-xs text-muted-foreground">
            <span>
              显示第 {(page - 1) * pageSize + 1} - {Math.min(total, page * pageSize)} 条，共 {total} 条
            </span>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={page <= 1 || loading}
                onClick={() => void fetchHistory(page - 1)}
                className="h-7 text-xs gap-1"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                <span>上一页</span>
              </Button>
              <span className="font-mono px-2">
                {page} / {totalPages}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={page >= totalPages || loading}
                onClick={() => void fetchHistory(page + 1)}
                className="h-7 text-xs gap-1"
              >
                <span>下一页</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
