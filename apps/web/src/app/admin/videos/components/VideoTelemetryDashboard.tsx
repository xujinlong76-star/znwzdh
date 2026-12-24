'use client'

import { useState, useMemo } from 'react'
import useSWR from 'swr'
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Flame,
  Loader2,
  RotateCw,
  Sparkles,
  TrendingUp,
  Zap
} from 'lucide-react'
import { Button } from '@/registry/new-york/ui/button'
import { Badge } from '@/registry/new-york/ui/badge'
import { Progress } from '@/registry/new-york/ui/progress'
import { useToast } from '@/registry/new-york/hooks/use-toast'
import type { NavigationItem, NavigationSubItem } from '@/types/navigation'

interface VideoHarvestTaskState {
  id: string
  status: 'pending' | 'running' | 'completed' | 'failed'
  dryRun: boolean
  progress: {
    percent: number
    stage: string
    harvestedCount: number
    replacedCount: number
  }
  categoryId?: string
  error?: string
  createdAt?: number
  completedAt?: number
}

interface TaskResponse {
  activeTask: VideoHarvestTaskState | null
  recentTasks: VideoHarvestTaskState[]
  lock: { locked: boolean; owner?: string; remainingSec?: number }
  queueDepth?: number
}

// 通用 SWR 取数器：GET 后返回 JSON，失败时抛错
async function fetcher(url: string) {
  const res = await fetch(url)
  if (!res.ok) throw new Error('Failed to fetch')
  return res.json()
}

interface VideoTelemetryDashboardProps {
  categories: NavigationItem[]
  onTriggerHarvest: (categoryId?: string, dryRun?: boolean) => void
  onRefreshCategories: () => void
}

/**
 * 视频遥测仪表盘：任务队列轮询与健康分箱统计。
 * 任务状态来自 /api/videos/harvest/task。
 */
export function VideoTelemetryDashboard({
  categories,
  onTriggerHarvest,
  onRefreshCategories
}: VideoTelemetryDashboardProps) {
  const { toast } = useToast()
  const [isStartingAsync, setIsStartingAsync] = useState(false)
  // 轮换清单分页渲染：5969 条全量 DOM 会卡死页面（2026-12-12 实测），
  // 首屏 50 条 + 展开更多逐批加 100
  const [urgentVisible, setUrgentVisible] = useState(50)

  // 任务队列状态轮询：仅在存在活动任务时每 2.5 秒轮询，平时静默避免无谓的网络消耗与后台开销
  const { data: taskData, mutate: mutateTask } = useSWR<TaskResponse>(
    '/api/videos/harvest/task',
    fetcher,
    { refreshInterval: (data) => (data?.activeTask ? 2500 : 0) }
  )

  const activeTask = taskData?.activeTask

  // 记忆化健康分箱计算：防止每次重渲染遍历 6000+ 条目导致长任务卡顿
  const { total, excellent, good, warning, urgent, urgentList } = useMemo(() => {
    const list: Array<{ item: NavigationSubItem; category: NavigationItem }> = []
    categories.forEach(cat => {
      if (cat.enabled === false) return
      ;(cat.items || []).forEach(it => {
        if (it.enabled !== false && it.videoConfig) list.push({ item: it, category: cat })
      })
      ;(cat.subCategories || []).forEach(sub => {
        if (sub.enabled === false) return
        ;(sub.items || []).forEach(it => {
          if (it.enabled !== false && it.videoConfig) list.push({ item: it, category: cat })
        })
      })
    })

    let exc = 0
    let gd = 0
    let wrn = 0
    let urg = 0
    const urgList: Array<{ item: NavigationSubItem; category: NavigationItem; score: number }> = []

    list.forEach(({ item, category }) => {
      // 缺分就是 0 分（2026-11-13 去垫高：旧 ?? 75 把无分视频算进「良好」档）。
      const sc = item.videoConfig?.freshnessScore ?? 0
      if (sc >= 90) exc++
      else if (sc >= 70) gd++
      else if (sc >= 50) wrn++
      else {
        urg++
        urgList.push({ item, category, score: sc })
      }
    })

    return {
      total: list.length,
      excellent: exc,
      good: gd,
      warning: wrn,
      urgent: urg,
      urgentList: urgList,
    }
  }, [categories])

  // 触发异步后台长任务
  const handleLaunchAsyncTask = async (dryRun: boolean = false) => {
    setIsStartingAsync(true)
    try {
      const res = await fetch('/api/videos/harvest/task', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dryRun, trigger: 'admin' })
      })

      const data = await res.json()
      if (!res.ok) {
        throw new Error(data.details || data.error || '启动失败')
      }

      mutateTask()
      toast({
        title: dryRun ? '已启动演练长任务' : '已启动后台采集与轮换',
        description: `任务 ID: ${data.taskId}，可在控制台实时查看处理进度。`
      })
    } catch (err) {
      toast({
        title: '启动任务失败',
        description: (err as Error).message,
        variant: 'destructive'
      })
    } finally {
      setIsStartingAsync(false)
    }
  }

  return (
    <div className="space-y-4">
      {/* 实时后台采集长任务进度卡片 */}
      {activeTask && (
        <div className="rounded-xl border border-primary/30 bg-primary/5 p-4 shadow-xs space-y-3 animate-in fade-in">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2.5">
              <Loader2 className="w-4 h-4 text-primary animate-spin" />
              <span className="font-semibold text-sm">
                后台长任务执行中 ({activeTask.dryRun ? '试运行' : '真实生效'})
              </span>
              <Badge variant="outline" className="font-mono text-[11px] bg-background">
                {activeTask.id.slice(0, 16)}...
              </Badge>
            </div>
            <span className="text-xs font-mono font-medium text-primary">
              {activeTask.progress.percent}%
            </span>
          </div>

          <Progress value={activeTask.progress.percent} className="h-2" />

          <div className="flex items-center justify-between text-xs text-muted-foreground flex-wrap gap-2">
            <span>{activeTask.progress.stage}</span>
            <div className="flex items-center gap-3">
              <span>已采集: <strong>{activeTask.progress.harvestedCount}</strong></span>
              <span>已轮换淘汰: <strong>{activeTask.progress.replacedCount}</strong></span>
            </div>
          </div>
        </div>
      )}

      <div className="rounded-xl border bg-card p-4 space-y-2 shadow-xs">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h3 className="text-sm font-semibold">视频采集任务队列</h3>
          <span className="text-[11px] text-muted-foreground">排队 {taskData?.queueDepth ?? 0} 个 · 独立于站点任务队列</span>
        </div>
        {(taskData?.recentTasks ?? []).length === 0 ? (
          <p className="text-xs text-muted-foreground">暂无采集任务记录；触发全量或定向采集后，任务与失败原因会常驻显示在这里。</p>
        ) : (
          <div className="space-y-1.5">
            {(taskData?.recentTasks ?? []).slice(0, 5).map((task) => (
              <div key={task.id} className="rounded-lg border border-border/60 px-2.5 py-1.5 text-[11px] leading-relaxed">
                <span className="font-mono text-muted-foreground">{task.id.slice(0, 16)}</span>{' '}
                <span className="font-medium text-foreground">
                  {task.status === 'completed' ? '已完成' : task.status === 'failed' ? '已失败' : task.status === 'running' ? '执行中' : '排队中'}
                </span>
                <span className="text-muted-foreground"> · {task.dryRun ? '试运行' : '真实采集'}{task.categoryId ? ` · 分类 ${task.categoryId}` : ' · 全量'} · {task.progress.stage}（{task.progress.percent}%）</span>
                {task.error ? <span className="block text-destructive-text">失败原因：{task.error}</span> : null}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 核心看板区：时效分分布直方图 + 亟需轮换预警列表 */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* 左侧 2/3：时效衰减分布直方图 */}
        <div className="lg:col-span-2 rounded-xl border bg-card p-4 space-y-4 shadow-xs">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-violet-500" />
              <h3 className="text-sm font-semibold">视频时效分布直方图 (Freshness Histogram)</h3>
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                className="h-7 text-xs gap-1.5"
                disabled={Boolean(activeTask) || isStartingAsync}
                onClick={() => handleLaunchAsyncTask(true)}
              >
                <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                试运行演练 (Dry Run)
              </Button>
              <Button
                variant="default"
                size="sm"
                className="h-7 text-xs gap-1.5"
                disabled={Boolean(activeTask) || isStartingAsync}
                onClick={() => handleLaunchAsyncTask(false)}
              >
                <Zap className="w-3.5 h-3.5" />
                立即全量异步采集
              </Button>
            </div>
          </div>

          <div className="space-y-3 pt-1">
            {/* 分箱 1: 卓越时效 */}
            <div className="space-y-1">
              <div className="flex justify-between text-xs">
                <span className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 font-medium">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  卓越新鲜 (90~100分) · 新收录 / 热门精选
                </span>
                <span className="font-mono text-muted-foreground">
                  {excellent} 部 ({total > 0 ? Math.round((excellent / total) * 100) : 0}%)
                </span>
              </div>
              <div className="w-full h-2.5 bg-muted rounded-full overflow-hidden">
                <div
                  className="h-full bg-emerald-500 rounded-full transition-all duration-500"
                  style={{ width: `${total > 0 ? (excellent / total) * 100 : 0}%` }}
                />
              </div>
            </div>

            {/* 分箱 2: 良好有效 */}
            <div className="space-y-1">
              <div className="flex justify-between text-xs">
                <span className="flex items-center gap-1.5 text-blue-600 dark:text-blue-400 font-medium">
                  <TrendingUp className="w-3.5 h-3.5" />
                  良好有效 (70~89分) · 正常展示中
                </span>
                <span className="font-mono text-muted-foreground">
                  {good} 部 ({total > 0 ? Math.round((good / total) * 100) : 0}%)
                </span>
              </div>
              <div className="w-full h-2.5 bg-muted rounded-full overflow-hidden">
                <div
                  className="h-full bg-blue-500 rounded-full transition-all duration-500"
                  style={{ width: `${total > 0 ? (good / total) * 100 : 0}%` }}
                />
              </div>
            </div>

            {/* 分箱 3: 临界衰减 */}
            <div className="space-y-1">
              <div className="flex justify-between text-xs">
                <span className="flex items-center gap-1.5 text-amber-700 dark:text-amber-400 font-medium">
                  <Clock className="w-3.5 h-3.5" />
                  临界衰减 (50~69分) · 接近半衰期阈值
                </span>
                <span className="font-mono text-muted-foreground">
                  {warning} 部 ({total > 0 ? Math.round((warning / total) * 100) : 0}%)
                </span>
              </div>
              <div className="w-full h-2.5 bg-muted rounded-full overflow-hidden">
                <div
                  className="h-full bg-amber-500 rounded-full transition-all duration-500"
                  style={{ width: `${total > 0 ? (warning / total) * 100 : 0}%` }}
                />
              </div>
            </div>

            {/* 分箱 4: 亟需轮换 */}
            <div className="space-y-1">
              <div className="flex justify-between text-xs">
                <span className="flex items-center gap-1.5 text-red-600 dark:text-red-400 font-medium">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  亟需轮换 (&lt;50分) · 时效严重过期或热度过低
                </span>
                <span className="font-mono text-muted-foreground">
                  {urgent} 部 ({total > 0 ? Math.round((urgent / total) * 100) : 0}%)
                </span>
              </div>
              <div className="w-full h-2.5 bg-muted rounded-full overflow-hidden">
                <div
                  className="h-full bg-red-500 rounded-full transition-all duration-500"
                  style={{ width: `${total > 0 ? (urgent / total) * 100 : 0}%` }}
                />
              </div>
            </div>
          </div>
        </div>

        {/* 右侧 1/3：过时预警与一键定向清洗 */}
        <div className="rounded-xl border bg-card p-4 space-y-3 shadow-xs flex flex-col justify-between">
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <Flame className="w-4 h-4 text-orange-500" />
              <h3 className="text-sm font-semibold">亟需轮换预警清单</h3>
            </div>
            <p className="text-xs text-muted-foreground leading-relaxed">
              评分低于 50 的视频将在下次触发采集时被优先轮换淘汰（已置顶锁定的内容除外）。
            </p>

            <div className="space-y-2 pt-1 max-h-48 overflow-y-auto pr-1">
              {total === 0 ? (
                <div className="text-center py-6 space-y-1">
                  <p className="text-xs text-muted-foreground">暂无视频可评估新鲜度</p>
                </div>
              ) : urgentList.length === 0 ? (
                <div className="text-center py-6 space-y-1">
                  <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto opacity-70" />
                  <p className="text-xs text-muted-foreground">当前全库视频新鲜度极佳，无待淘汰项</p>
                </div>
              ) : (
                urgentList.slice(0, urgentVisible).map(({ item, category, score }) => (
                  <div
                    key={item.id}
                    className="p-2 rounded-lg border border-red-500/20 bg-red-500/5 text-xs flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="font-medium line-clamp-1">{item.title}</p>
                      <p className="text-[11px] text-muted-foreground line-clamp-1">
                        所属: {category.title} · 当前得分: <span className="font-mono font-bold text-red-500">{score}</span>
                      </p>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 text-[11px] px-2 text-primary hover:bg-primary/10 shrink-0"
                      onClick={() => onTriggerHarvest(category.id, false)}
                    >
                      轮换此分类
                    </Button>
                  </div>
                ))
              )}
              {urgentList.length > urgentVisible && (
                <button
                  type="button"
                  onClick={() => setUrgentVisible((v) => v + 100)}
                  className="w-full py-1.5 text-[11px] text-primary hover:underline cursor-pointer"
                >
                  展开更多（已显示 {Math.min(urgentVisible, urgentList.length)} / {urgentList.length} 条）
                </button>
              )}
            </div>
          </div>

          <div className="pt-2 border-t text-[11px] text-muted-foreground flex items-center justify-between">
            <span>总容量: {total} 部视频</span>
            <button
              onClick={onRefreshCategories}
              className="inline-flex min-h-6 items-center gap-1 py-1 text-primary hover:underline cursor-pointer"
            >
              <RotateCw className="w-3 h-3" />
              刷新看板
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
