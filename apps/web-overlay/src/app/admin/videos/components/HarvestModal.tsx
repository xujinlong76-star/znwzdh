'use client'

import { useEffect, useRef, useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from '@/registry/new-york/ui/dialog'
import { Button } from '@/registry/new-york/ui/button'
import { Badge } from '@/registry/new-york/ui/badge'
import { Input } from '@/registry/new-york/ui/input'
import { useToast } from '@/registry/new-york/hooks/use-toast'
import type { VideoHarvestReport } from '@/lib/video-harvester'
import { Sparkles, Play, CheckCircle2, ArrowRight, Filter, Check, Radar } from 'lucide-react'
import { VIDEO_PLATFORM_REGISTRY, lookupVideoPlatform } from '@/lib/video-platform-registry'
import type { VideoPlatformType } from '@/types/navigation'
import { cn } from '@/lib/utils'

const HARVEST_PLATFORMS: Array<{ id: VideoPlatformType; label: string; color: string }> = [
  { id: 'bilibili', label: '哔哩哔哩 (B站)', color: '#00A1D6' },
  { id: 'youtube', label: 'YouTube', color: '#FF0000' },
  { id: 'dailymotion', label: 'Dailymotion', color: '#0066DC' },
  { id: 'ted', label: 'TED Talks', color: '#E62B1E' },
]

const CATEGORIES_OPTIONS = [
  { id: 'all', title: '🌐 全部 12 个技术领域巡航 (默认全量)' },
  { id: 'cat_ai_engineering', title: '🤖 AI 与大模型工程' },
  { id: 'cat_fullstack_architecture', title: '🚀 现代全栈与微服务架构' },
  { id: 'cat_devops_cloud', title: '☁️ 云原生与 DevOps 实战' },
  { id: 'cat_systems_perf', title: '⚡ 系统底层与高性能计算' },
  { id: 'cat_database_bigdata', title: '🗄️ 现代存储引擎与海量数据架构' },
  { id: 'cat_tools_indie', title: '🚢 开源神器与独立开发出海' },
  { id: 'cat_mobile_multiplatform', title: '📱 移动端与跨平台全栈开发' },
  { id: 'cat_security_network', title: '🛡️ 网络安全与攻防工程' },
  { id: 'cat_algorithms_interview', title: '🧠 算法精粹与系统设计' },
  { id: 'cat_game_graphics', title: '🎮 游戏开发与 3D 图形渲染' },
  { id: 'cat_embedded_iot', title: '🔌 嵌入式系统与物联网硬件' },
  { id: 'cat_qa_performance', title: '🎯 软件测试与自动化效能工程' },
]

interface HarvestModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  categories?: Array<{ id: string; title: string }>
  /** 从某分类「轮换此分类」打开时预选该分类（上下文不丢） */
  initialCategoryId?: string
  /** 各平台库内现存数：通道可选不等于已有产出，逐通道如实标注 */
  platformCounts?: Record<string, number>
  onCompleted?: () => void
}

interface HarvestTaskView {
  id: string
  status: 'pending' | 'running' | 'completed' | 'failed'
  progress?: { percent: number; stage: string }
  report?: VideoHarvestReport
  error?: string
}

// 响应解析守卫：非 JSON（反代 HTML 错误页）时如实报 HTTP 状态
async function parseJson<T>(res: Response): Promise<T> {
  const contentType = res.headers.get('content-type') ?? ''
  if (!contentType.includes('application/json')) {
    throw new Error(`采集接口返回非 JSON 响应（HTTP ${res.status}），多半是反向代理超时或上游故障`)
  }
  return JSON.parse(await res.text()) as T
}

/**
 * 视频采集弹窗：选分类、平台与关键词，支持先预演后执行。
 * 采集走 /api/videos/harvest。
 */
export function HarvestModal({
  open,
  onOpenChange,
  categories,
  initialCategoryId,
  platformCounts,
  onCompleted,
}: HarvestModalProps) {
  const { toast } = useToast()
  const [loading, setLoading] = useState(false)
  const [selectedCategory, setSelectedCategory] = useState<string>('all')
  const [taskStage, setTaskStage] = useState<string | null>(null)
  const [taskError, setTaskError] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  // 打开弹窗时按入口预选分类（「轮换此分类」带分类上下文进来）
  useEffect(() => {
    if (open) {
      setSelectedCategory(initialCategoryId ?? 'all')
      setTaskError(null)
      setTaskStage(null)
      setReport(null)
      setMode('idle')
    } else {
      abortRef.current?.abort()
    }
  }, [open, initialCategoryId])
  const [customKeywords, setCustomKeywords] = useState<string>('')
  const [selectedPlatforms, setSelectedPlatforms] = useState<VideoPlatformType[]>([
    'bilibili',
    'youtube',
    'dailymotion',
    'ted',
  ])
  const [report, setReport] = useState<VideoHarvestReport | null>(null)
  const [mode, setMode] = useState<'idle' | 'previewed' | 'applied'>('idle')
  const categoryOptions = categories && categories.length > 0
    ? [{ id: 'all', title: '🌐 全部技术领域巡航 (默认全量)' }, ...categories.map(c => ({ id: c.id, title: c.title }))]
    : CATEGORIES_OPTIONS

  /**
   * 每次打开都按入口上下文重置。
   *
   * 此前 `selectedCategory` 只在首次挂载时初始化为 'all'，从「轮换此分类」打开弹窗时
   * 目标分类丢失（用户还得手动再选一遍，选错就采错分类）。现在入口传
   * `initialCategoryId`，打开即以它预选；从顶栏「热点采集」进入则仍是全量。
   */
  useEffect(() => {
    if (!open) return
    setSelectedCategory(initialCategoryId && initialCategoryId !== 'all' ? initialCategoryId : 'all')
    setReport(null)
    setMode('idle')
  }, [open, initialCategoryId])

  // 勾选/取消勾选一个采集平台，至少保留一个
  const togglePlatform = (p: VideoPlatformType) => {
    if (loading) return
    setSelectedPlatforms((prev) => {
      if (prev.includes(p)) {
        if (prev.length <= 1) return prev
        return prev.filter((x) => x !== p)
      }
      return [...prev, p]
    })
  }

  // 执行一次采集：走异步任务（入队 + 轮询），全量采集分钟级时长不再
  // 压在单个 HTTP 请求上被反向代理截断。dryRun 只预演，否则落盘。
  // 失败原因常驻 taskError 展示（任务快照已落盘，刷新后仍可回读）。
  const handleHarvest = async (dryRun: boolean) => {
    const controller = new AbortController()
    abortRef.current?.abort()
    abortRef.current = controller
    setLoading(true)
    setTaskError(null)
    setTaskStage('正在入队采集任务…')
    try {
      const res = await fetch('/api/videos/harvest/task', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dryRun,
          categoryId: selectedCategory === 'all' ? undefined : selectedCategory,
          forceKeywords: customKeywords.trim()
            ? customKeywords.split(/[,，\s]+/).filter(Boolean)
            : undefined,
          platforms: selectedPlatforms,
          trigger: 'admin',
        }),
        signal: typeof AbortSignal.any === 'function' && typeof AbortSignal.timeout === 'function' ? AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]) : controller.signal,
      })
      const enqueued = await parseJson<{ success?: boolean; taskId?: string; queued?: boolean; message?: string; error?: string }>(res)
      if (!res.ok || !enqueued.taskId) {
        throw new Error(enqueued.message ?? enqueued.error ?? `入队失败（HTTP ${res.status}）`)
      }
      if (enqueued.queued) setTaskStage('已有采集在跑，本任务已排队…')

      const taskId = enqueued.taskId
      const deadline = Date.now() + 15 * 60 * 1000
      let pollFailures = 0
      for (;;) {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 2000)
          controller.signal.addEventListener('abort', () => {
            clearTimeout(timer)
            reject(new DOMException('Aborted', 'AbortError'))
          }, { once: true })
        })
        let task: HarvestTaskView
        try {
          const pollRes = await fetch(`/api/videos/harvest/task?taskId=${encodeURIComponent(taskId)}`, {
            signal: typeof AbortSignal.any === 'function' && typeof AbortSignal.timeout === 'function' ? AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]) : controller.signal,
          })
          const polled = await parseJson<{ task?: HarvestTaskView; error?: string }>(pollRes)
          if (!pollRes.ok || !polled.task) {
            throw new Error(polled.error ?? `任务状态读取失败（HTTP ${pollRes.status}）`)
          }
          task = polled.task
          pollFailures = 0
        } catch (pollErr) {
          if (controller.signal.aborted) throw pollErr
          pollFailures++
          if (pollFailures > 5) throw pollErr
          setTaskStage(`任务状态读取暂时失败，正在重试（${pollFailures}/5）…`)
          continue
        }
        if (task.progress) {
          setTaskStage(`${task.progress.stage}（${task.progress.percent}%）`)
        }
        if (task.status === 'completed') {
          const report = task.report
          if (!report) throw new Error('采集任务完成但未返回报告')
          setReport(report)
          setMode(dryRun ? 'previewed' : 'applied')
          if (!dryRun) {
            toast({
              title: '自动化采集与轮换完成',
              description: `成功新增 ${report.totalAddedCount || 0} 个优质视频，淘汰替换 ${report.totalReplacedCount || 0} 个过时内容`,
            })
            onCompleted?.()
          } else {
            // 预演必须有可见结果：只渲染报告没有提示时，试运行看起来像「点了没反应」
            toast({
              title: '试运行完成（未落库）',
              description: `候选 ${report.totalHarvestedCount} 条，符合入库 ${report.totalAddedCount} 条，拟替换 ${report.totalReplacedCount} 条；被拒原因见弹窗明细。`,
            })
          }
          return
        }
        if (task.status === 'failed') {
          throw new Error(task.error ?? '采集任务执行失败（任务快照已记录）')
        }
        if (Date.now() > deadline) {
          throw new Error('采集任务等待超时（15 分钟），任务仍在后台运行，可稍后在任务状态中查看')
        }
      }
    } catch (err) {
      if (controller.signal.aborted) return
      const message = (err as Error).message || '任务失败'
      setTaskError(message)
      toast({
        title: '采集失败',
        description: message,
        variant: 'destructive',
      })
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null
        setLoading(false)
        setTaskStage(null)
      }
    }
  }

  // 清空采集报告，回到初始态
  const handleReset = () => {
    setReport(null)
    setMode('idle')
  }
  const handleClose = () => {
    abortRef.current?.abort()
    handleReset()
    onOpenChange(false)
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) handleClose()
        else onOpenChange(v)
      }}
    >
      <DialogContent className="max-w-2xl max-h-[85vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-amber-500" />
            <span>智能热点采集与过时内容淘汰轮换</span>
          </DialogTitle>
          <DialogDescription>
            自动联动分类关键词与站内热点，发现高质量视频；通过智能语义路由器自动分流至 36 个最佳子方向。
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto py-2 space-y-4 text-sm">
          {taskStage && (
            <div className="p-2.5 rounded-lg border border-primary/30 bg-primary/5 text-xs text-foreground" role="status">
              {taskStage}
            </div>
          )}
          {taskError && (
            <div className="p-2.5 rounded-lg border border-destructive/40 bg-destructive/15 text-xs text-destructive-text" role="alert">
              采集失败原因：{taskError}（已记录在任务快照，可重试或查看任务状态）
            </div>
          )}
          {mode === 'idle' && (
            <div className="space-y-3.5">
              {/* 定向配置项 */}
              <div className="p-3.5 rounded-xl border bg-muted/20 space-y-3">
                <div className="font-medium text-xs text-foreground flex items-center gap-1.5">
                  <Filter className="w-3.5 h-3.5 text-primary" />
                  <span>定向采集范围与技术栈参数</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <label htmlFor="harvest-target-category" className="text-[11px] text-muted-foreground font-medium">目标技术分类</label>
                    <select
                      id="harvest-target-category"
                      aria-label="目标技术分类"
                      value={selectedCategory}
                      onChange={(e) => setSelectedCategory(e.target.value)}
                      disabled={loading}
                      className="w-full h-8 px-2.5 text-xs rounded-lg border border-border bg-background text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                    >
                      {categoryOptions.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.title}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="harvest-custom-keywords" className="text-[11px] text-muted-foreground font-medium">自定义强制检索词 (选填)</label>
                    <Input
                      id="harvest-custom-keywords"
                      aria-label="自定义强制检索词"
                      value={customKeywords}
                      onChange={(e) => setCustomKeywords(e.target.value)}
                      placeholder="逗号或空格分隔，如: DeepSeek-V3, ArkTS"
                      disabled={loading}
                      className="h-8 text-xs"
                    />
                  </div>
                </div>

                {/* 采集平台通道选择：实测如实标注接入状态，不再谎称 4/4 全部接入 */}
                <div className="space-y-1.5 pt-1">
                  <div className="text-[11px] font-medium text-muted-foreground flex items-center justify-between">
                    <span className="flex items-center gap-1">
                      <Radar className="w-3 h-3 text-primary" />
                      <span>采集平台通道（已接入 B站与 YouTube 真实链路，其余 0）</span>
                    </span>
                    <span className="text-[10px]">多平台并发检索 · 自动提取直链与封面</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {HARVEST_PLATFORMS.map((p) => {
                      const active = selectedPlatforms.includes(p.id)
                      const isConnected = p.id === 'bilibili' || p.id === 'youtube'
                      return (
                        <button
                          key={p.id}
                          type="button"
                          disabled={loading}
                          onClick={() => togglePlatform(p.id)}
                          className={cn(
                            'px-2.5 py-1 rounded-md text-[11px] font-medium transition-all flex items-center gap-1.5 border cursor-pointer',
                            active
                              ? 'bg-background border-border text-foreground shadow-2xs'
                              : 'opacity-40 bg-muted/30 border-transparent text-muted-foreground hover:opacity-75'
                          )}
                          title={isConnected ? '已完整接入真实检索与解析通道' : '该平台尚未接入真实后端适配器，勾选时不执行有效检索'}
                        >
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: p.color }}
                          />
                          <span>{p.label}</span>
                          <span className="text-[10px] text-muted-foreground">
                            {platformCounts === undefined
                              ? '库内数量读取中'
                              : (platformCounts[p.id] ?? 0) > 0
                                ? `库内现存 ${platformCounts[p.id]} 条`
                                : '尚无入库'}
                          </span>
                          {!isConnected && (
                            <span className="text-[9px] px-1 rounded bg-muted text-muted-foreground">未接入</span>
                          )}
                          {active && <Check className="w-3 h-3 text-emerald-500" />}
                        </button>
                      )
                    })}
                  </div>
                </div>

                <div className="text-[11px] text-muted-foreground flex items-center gap-1.5 pt-1 border-t border-border/40">
                  <span className="w-2 h-2 rounded-full bg-emerald-500" />
                  <span>启用智能语义分流: 采集入库时自动映射至该分类下最相关的子方向（如 ArkUI -&gt; HarmonyOS NEXT）</span>
                </div>
              </div>

              {/* 机制说明 */}
              <div className="space-y-3 p-4 rounded-xl border bg-muted/30">
                <div className="font-medium text-foreground text-xs">采集与替换机制说明：</div>
                <ul className="list-disc list-inside space-y-1.5 text-xs text-muted-foreground leading-relaxed">
                  <li>
                    <strong className="text-foreground">热点源与关键词：</strong>
                    自动扫描各分类启用的采集关键词与站内高频热门技术栈。
                  </li>
                  <li>
                    <strong className="text-foreground">质量评分过滤：</strong>
                    按播放量、高收藏率（干货教程关键指标）、投币比与时长要求筛选。
                  </li>
                  <li>
                    <strong className="text-foreground">锁定防替换保护：</strong>
                    凡是标记为「📌 锁定」的经典视频，绝不会被自动轮换替换。
                  </li>
                  <li>
                    <strong className="text-foreground">温水替换防抖：</strong>
                    仅当候选新视频评分显著超越旧视频（门槛差值 ≥ 12 分）或旧视频时效严重老化（有效分 &lt; 45）时才触发替换，并完整记录审计轨迹支持一键回滚。
                  </li>
                </ul>
              </div>
            </div>
          )}

          {report && (
            <div className="space-y-4">
              <div className="grid grid-cols-3 gap-2.5 p-3 rounded-lg bg-muted/40 border text-center">
                <div>
                  <div className="text-xs text-muted-foreground">检索候选</div>
                  <div className="text-lg font-bold text-foreground mt-0.5">
                    {report.totalHarvestedCount}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">符合新增</div>
                  <div className="text-lg font-bold text-emerald-700 dark:text-emerald-400 mt-0.5">
                    +{report.totalAddedCount}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">淘汰替换</div>
                  <div className="text-lg font-bold text-amber-700 dark:text-amber-400 mt-0.5">
                    ~{report.totalReplacedCount}
                  </div>
                </div>
              </div>

              {mode === 'previewed' && (
                <div className="p-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 text-xs text-amber-700 dark:text-amber-300">
                  ⚠️ 当前为<strong>预览模式 (Dry Run)</strong>，尚未修改实际视频库。确认方案后点击下方「立即执行更新」即可落盘生效。
                </div>
              )}

              {report.additions.length === 0 && report.replacements.length === 0 && (
                <div className="p-2.5 rounded-lg border border-border bg-muted/40 text-xs text-muted-foreground">
                  本轮无可入库候选（检索 {report.totalHarvestedCount} 条，新增 0、替换 0）。常见原因：候选未过入库严标准、与库内重复、或平台通道降级——逐条原因见下方降级清单。
                </div>
              )}

              {report.degradedKeywords.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-muted-foreground">未入库/降级原因 ({report.degradedKeywords.length}{report.degradedKeywords.length >= 200 ? '，清单已截断至 200 条' : ''}):</div>
                  <div className="space-y-1 max-h-32 overflow-y-auto pr-1">
                    {report.degradedKeywords.slice(0, 30).map((d, idx) => (
                      <div key={idx} className="text-[11px] text-muted-foreground leading-relaxed">
                        <span className="font-medium text-foreground">{d.keyword}</span>：{d.reason}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {mode === 'applied' && (
                <div className="p-2.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>已成功应用采集与轮换结果至视频库！可在历史记录中随时查看并回滚。</span>
                </div>
              )}

              {report.additions.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-muted-foreground">新增候选视频 ({report.additions.length}):</div>
                  <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                    {report.additions.map((item, idx) => (
                      <div key={idx} className="p-2.5 rounded-lg border bg-card text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2 shadow-2xs">
                        <div className="space-y-1 min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            {item.item.videoConfig?.type && (
                              <span
                                className="px-1.5 py-0.5 rounded text-[10px] font-semibold text-white shrink-0 shadow-2xs"
                                style={{
                                  backgroundColor:
                                    (lookupVideoPlatform(item.item.videoConfig.type as VideoPlatformType)).badgeColor,
                                }}
                              >
                                {(lookupVideoPlatform(item.item.videoConfig.type as VideoPlatformType)).shortName}
                              </span>
                            )}
                            <span className="font-semibold text-foreground truncate">
                              {item.item.title}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1 text-[10px] text-muted-foreground">
                            <span className="px-1.5 py-0.5 rounded bg-primary/10 text-primary font-medium">
                              {item.subCategoryTitle ? `${item.categoryTitle} · ${item.subCategoryTitle}` : item.categoryTitle}
                            </span>
                            {item.item.videoConfig?.difficulty && (
                              <span className="px-1.5 py-0.5 rounded bg-muted font-medium text-foreground">
                                {item.item.videoConfig.difficulty === 'beginner' ? '入门' : item.item.videoConfig.difficulty === 'intermediate' ? '进阶' : '高阶'}
                              </span>
                            )}
                            {item.item.videoConfig?.tags && item.item.videoConfig.tags.length > 0 && (
                              <span className="text-muted-foreground">
                                [{item.item.videoConfig.tags.slice(0, 3).join(', ')}]
                              </span>
                            )}
                          </div>
                        </div>
                        <Badge variant="outline" className="text-[11px] shrink-0 text-emerald-700 dark:text-emerald-400 font-mono">
                          评分: {typeof item.item.videoConfig?.freshnessScore === 'number' ? item.item.videoConfig.freshnessScore : '—'}
                        </Badge>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {report.replacements.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-muted-foreground">替换过时视频 ({report.replacements.length}):</div>
                  <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                    {report.replacements.map((rec, idx) => (
                      <div key={idx} className="p-2.5 rounded-lg border bg-card text-xs space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-medium text-muted-foreground">[{rec.categoryTitle}]</span>
                          <span className="text-amber-700 dark:text-amber-400 font-mono">分差提升: +{rec.scoreDiff}</span>
                        </div>
                        <div className="flex items-center gap-2 text-muted-foreground">
                          <span className="line-through truncate flex-1">{rec.oldItem.title}</span>
                          <ArrowRight className="h-3 w-3 shrink-0 text-muted-foreground" />
                          <span className="font-medium text-foreground truncate flex-1">{rec.newItem.title}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <DialogFooter className="gap-2 sm:gap-0 pt-2 border-t">
          {mode === 'idle' ? (
            <>
              <Button
                variant="outline"
                size="sm"
                disabled={loading}
                onClick={() => handleHarvest(true)}
              >
                {loading ? '正在分析...' : '先演练预览 (Dry Run)'}
              </Button>
              <Button
                size="sm"
                disabled={loading}
                onClick={() => handleHarvest(false)}
                className="gap-1.5 font-semibold bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-600 hover:to-orange-600 text-white"
              >
                <Play className="h-3.5 w-3.5 fill-white" />
                <span>{loading ? '正在采集与轮换...' : '立即执行全量更新'}</span>
              </Button>
            </>
          ) : mode === 'previewed' ? (
            <>
              <Button variant="outline" size="sm" onClick={handleReset}>
                重新配置
              </Button>
              <Button
                size="sm"
                disabled={loading}
                onClick={() => handleHarvest(false)}
                className="gap-1.5 font-semibold bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-600 hover:to-orange-600 text-white"
              >
                <Play className="h-3.5 w-3.5 fill-white" />
                <span>{loading ? '正在落盘执行...' : '确认并立即应用方案'}</span>
              </Button>
            </>
          ) : (
            <Button size="sm" onClick={handleClose}>
              完成
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
