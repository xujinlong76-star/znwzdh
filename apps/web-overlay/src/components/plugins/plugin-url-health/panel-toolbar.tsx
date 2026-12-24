'use client'

/**
 * 网址包体检面板的头部区：标题与导出、6 维指标大盘、批量控制台、搜索筛选与多选条。
 * 由 plugin-url-health-panel.tsx 拆分（Wave 3 §6.3），行为不变。
 */

import { startTransition } from 'react'
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  CheckSquare,
  Download,
  Filter,
  Gauge,
  Globe,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Square,
  Wand2,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { formatRelativeTime } from './types'
import type { UrlHealthData } from './use-url-health-data'
import type { UrlHealthActions } from './use-url-health-actions'
import type { UrlHealthBatch } from './use-url-health-batch'

export function PanelToolbar({
  data,
  actions,
  batch,
}: {
  data: UrlHealthData
  actions: UrlHealthActions
  batch: UrlHealthBatch
}) {
  const {
    packs,
    loading,
    sampleLimit,
    setSampleLimit,
    filter,
    setFilter,
    searchTerm,
    setSearchTerm,
    sortBy,
    setSortBy,
    selectedPacks,
    batchState,
    batchCompleteNotice,
    setBatchCompleteNotice,
    loadData,
    searchInputRef,
    setExpandedPacks,
    setSelectedPacks,
    toggleSelectAll,
    globalMetrics,
    counts,
    filteredPacks,
    issueAndUntestedPacks,
    checkedPackItems,
  } = data
  const { startBatchAudit, startBatchAutoHeal, stopBatch, exportReport } = batch

  return (
    <>
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2.5 text-lg font-semibold tracking-tight">
              <Gauge className="h-5 w-5 text-primary" />
              网址包智能体检与 AI 自愈指挥台
            </CardTitle>
            <CardDescription className="text-xs sm:text-sm">
              对各网址包开展真实探活、L2 内容级防劫持（Shannon 信息熵与停放黑词识别）及 L3 后端 AI 模型平替与一键自愈。
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => void loadData()} disabled={loading || batchState.isRunning}>
              {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              <span className="ml-1.5">同步快照</span>
            </Button>
            <Button variant="outline" size="sm" onClick={() => exportReport('json')} disabled={loading}>
              <Download className="h-3.5 w-3.5" />
              <span className="ml-1.5">导出 JSON</span>
            </Button>
            <Button variant="outline" size="sm" onClick={() => exportReport('md')} disabled={loading}>
              <Download className="h-3.5 w-3.5" />
              <span className="ml-1.5">导出 Markdown</span>
            </Button>
          </div>
        </div>

        {/* 6 维全局实时健康度大盘（带顶部渐变强调条） */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 pt-1">
          <div className="rounded-lg border bg-card/80 p-2.5 shadow-sm border-t-2 border-t-primary/80 transition-all hover:shadow">
            <div className="text-[11px] font-medium text-muted-foreground">已体检包数</div>
            <div className="mt-1 flex items-baseline gap-1">
              <span className="text-xl font-bold tracking-tight">{globalMetrics.auditedPacks}</span>
              <span className="text-xs text-muted-foreground">/ {globalMetrics.totalPacks}</span>
            </div>
          </div>
          <div className="rounded-lg border bg-card/80 p-2.5 shadow-sm border-t-2 border-t-slate-400 transition-all hover:shadow">
            <div className="text-[11px] font-medium text-muted-foreground">累计抽样 URL</div>
            <div className="mt-1 flex items-baseline gap-1">
              <span className="text-xl font-bold tracking-tight">{globalMetrics.totalSampled}</span>
              <span className="text-xs text-muted-foreground">条</span>
            </div>
          </div>
          <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/5 p-2.5 shadow-sm border-t-2 border-t-emerald-500 transition-all hover:shadow">
            <div className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
              <CheckCircle2 className="h-3 w-3" /> 真健康站点
            </div>
            <div className="mt-1 flex items-baseline gap-1">
              <span className="text-xl font-bold tracking-tight text-emerald-600 dark:text-emerald-400">
                {globalMetrics.totalOk}
              </span>
              <span className="text-xs text-muted-foreground">条</span>
            </div>
          </div>
          <div className="rounded-lg border border-sky-500/20 bg-sky-500/5 p-2.5 shadow-sm border-t-2 border-t-sky-400 transition-all hover:shadow">
            <div className="text-[11px] font-medium text-sky-700 dark:text-sky-400 flex items-center gap-1">
              <Globe className="h-3 w-3" /> WAF 拦截放行
            </div>
            <div className="mt-1 flex items-baseline gap-1">
              <span className="text-xl font-bold tracking-tight text-sky-700 dark:text-sky-400">
                {globalMetrics.totalBlocked}
              </span>
              <span className="text-xs text-muted-foreground">条</span>
            </div>
          </div>
          <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 p-2.5 shadow-sm border-t-2 border-t-amber-400 transition-all hover:shadow">
            <div className="text-[11px] font-medium text-amber-700 dark:text-amber-400 flex items-center gap-1">
              <AlertTriangle className="h-3 w-3" /> 疑似停放/软404
            </div>
            <div className="mt-1 flex items-baseline gap-1">
              <span className="text-xl font-bold tracking-tight text-amber-600 dark:text-amber-400">
                {globalMetrics.totalSuspicious}
              </span>
              <span className="text-xs text-muted-foreground">条</span>
            </div>
          </div>
          <div className="rounded-lg border border-destructive/20 bg-destructive/5 p-2.5 shadow-sm border-t-2 border-t-rose-500 transition-all hover:shadow">
            <div className="text-[11px] font-medium text-destructive-text flex items-center gap-1">
              <AlertCircle className="h-3 w-3" /> 确认死链
            </div>
            <div className="mt-1 flex items-baseline gap-1">
              <span className="text-xl font-bold tracking-tight text-destructive-text">{globalMetrics.totalBroken}</span>
              <span className="text-xs text-muted-foreground">条</span>
            </div>
          </div>
        </div>

        {/* 批量完成提示横幅 */}
        {batchCompleteNotice && (
          <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs flex items-center justify-between text-emerald-800 dark:text-emerald-200 animate-in fade-in">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400" />
              <span>{batchCompleteNotice}</span>
            </div>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="ghost" className="h-6 text-xs px-2 text-emerald-700 dark:text-emerald-300" onClick={() => setFilter('issues')}>
                仅看问题包
              </Button>
              <button type="button" onClick={() => setBatchCompleteNotice(null)} className="text-muted-foreground hover:text-foreground">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* 一键体检控制台与批量编排条 */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/30 p-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">抽样深度：</span>
              <select
                aria-label="抽样深度选择"
                value={sampleLimit}
                onChange={(e) => setSampleLimit(Number(e.target.value))}
                disabled={batchState.isRunning}
                className="h-8 rounded-md border bg-background px-2.5 text-xs font-medium focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring shadow-sm"
              >
                <option value={15}>快速抽样 (15条/包)</option>
                <option value={30}>标准体检 (30条/包)</option>
                <option value={100}>全量深度 (100条/包)</option>
              </select>
            </div>

            {batchState.isRunning ? (
              <Button size="sm" variant="destructive" onClick={stopBatch} className="shadow-sm">
                <Square className="h-3.5 w-3.5" />
                <span className="ml-1.5">终止任务</span>
              </Button>
            ) : (
              <>
                <Button
                  size="sm"
                  className="bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm font-medium"
                  disabled={packs.length === 0}
                  onClick={() => void startBatchAutoHeal(issueAndUntestedPacks.length > 0 ? issueAndUntestedPacks : packs)}
                >
                  <Wand2 className="h-3.5 w-3.5" />
                  <span className="ml-1.5">
                    傻瓜式一键全自动体检并平替 ({issueAndUntestedPacks.length > 0 ? issueAndUntestedPacks.length : packs.length} 个包)
                  </span>
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  className="shadow-sm"
                  disabled={packs.length === 0}
                  onClick={() => void startBatchAudit(packs)}
                >
                  <Play className="h-3.5 w-3.5" />
                  <span className="ml-1.5">仅全量体检 ({packs.length} 个包)</span>
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={issueAndUntestedPacks.length === 0}
                  onClick={() => void startBatchAudit(issueAndUntestedPacks)}
                  className="shadow-sm"
                >
                  <Sparkles className="h-3.5 w-3.5 text-primary" />
                  <span className="ml-1.5">仅体检异常/未测 ({issueAndUntestedPacks.length} 个包)</span>
                </Button>
              </>
            )}
          </div>

          {/* 搜索与过滤 */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
              <input
                ref={searchInputRef}
                type="text"
                aria-label="搜索网址包（包名或 Slug）"
                placeholder="搜索包名或 Slug（按 / 快速聚焦）…"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="h-8 w-48 sm:w-64 rounded-md border bg-background pl-8 pr-7 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring shadow-sm"
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => setSearchTerm('')}
                  className="absolute right-1 top-1/2 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:text-foreground"
                  aria-label="清空搜索"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
            <select
              aria-label="排序规则"
              value={sortBy}
              onChange={(e) => {
                const val = e.target.value as any
                startTransition(() => {
                  setSortBy(val)
                })
              }}
              className="h-8 rounded-md border bg-background px-2 text-xs font-medium focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring shadow-sm"
            >
              <option value="default">默认顺序</option>
              <option value="reachability_asc">健康度升序 (危险优先)</option>
              <option value="broken_desc">死链数最多</option>
              <option value="name">包名称 (A-Z)</option>
            </select>
          </div>
        </div>

        {/* 交互式过滤芯片 (Filter Chips) 与多选批量操作条 */}
        <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-muted-foreground text-[11px] mr-1 flex items-center gap-1">
              <Filter className="h-3 w-3" /> 过滤：
            </span>
            <button
              type="button"
              onClick={() => {
                startTransition(() => {
                  setFilter('all')
                })
              }}
              className={`px-2.5 py-1 rounded-full text-xs font-medium transition-all ${
                filter === 'all'
                  ? 'bg-primary text-primary-foreground shadow-sm'
                  : 'bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground'
              }`}
            >
              全部 ({packs.length})
            </button>
            <button
              type="button"
              onClick={() => {
                startTransition(() => {
                  setFilter('issues')
                })
              }}
              className={`px-2.5 py-1 rounded-full text-xs font-medium transition-all flex items-center gap-1 ${
                filter === 'issues'
                  ? 'bg-destructive text-destructive-foreground shadow-sm'
                  : 'bg-destructive/15 text-destructive-text hover:bg-destructive/20'
              }`}
            >
              <AlertCircle className="h-3 w-3" />
              含死链/停放 ({counts.issues})
            </button>
            <button
              type="button"
              onClick={() => {
                startTransition(() => {
                  setFilter('healthy')
                })
              }}
              className={`px-2.5 py-1 rounded-full text-xs font-medium transition-all flex items-center gap-1 ${
                filter === 'healthy'
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/20'
              }`}
            >
              <CheckCircle2 className="h-3 w-3" />
              健康良好 ({counts.healthy})
            </button>
            <button
              type="button"
              onClick={() => {
                startTransition(() => {
                  setFilter('untested')
                })
              }}
              className={`px-2.5 py-1 rounded-full text-xs font-medium transition-all ${
                filter === 'untested'
                  ? 'bg-secondary text-secondary-foreground shadow-sm'
                  : 'bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground'
              }`}
              title="包含两类：从未体检过，以及清单刚被改动、需要重新体检的包"
            >
              无有效数据 ({counts.untested})
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleSelectAll}
              className="inline-flex min-h-9 items-center gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
            >
              {selectedPacks.size === packs.length && packs.length > 0 ? (
                <>
                  <CheckSquare className="h-3.5 w-3.5 text-primary" />
                  <span>取消全选</span>
                </>
              ) : (
                <>
                  <Square className="h-3.5 w-3.5" />
                  <span>全选本页</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* 多选勾选浮动执行栏 */}
        {selectedPacks.size > 0 && (
          <div className="rounded-lg border border-primary/40 bg-primary/10 px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 animate-in fade-in slide-in-from-top-1 text-xs">
            <div className="flex items-center gap-2 font-medium text-primary">
              <Layers className="h-4 w-4" />
              <span>已选中 {selectedPacks.size} 个网址包</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                className="h-7 text-xs bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm font-medium"
                disabled={batchState.isRunning}
                onClick={() => void startBatchAutoHeal(checkedPackItems)}
              >
                <Wand2 className="h-3 w-3 mr-1" />
                傻瓜式全自动平替所选 ({selectedPacks.size} 包)
              </Button>
              <Button
                size="sm"
                className="h-7 text-xs bg-primary text-primary-foreground shadow-sm"
                disabled={batchState.isRunning}
                onClick={() => void startBatchAudit(checkedPackItems)}
              >
                <Play className="h-3 w-3 mr-1" />
                仅体检所选 ({selectedPacks.size} 包)
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                onClick={() => {
                  startTransition(() => {
                    setExpandedPacks((prev) => {
                      const next = new Set(prev)
                      for (const s of selectedPacks) next.add(s)
                      return next
                    })
                  })
                }}
              >
                展开所选
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 text-xs text-muted-foreground hover:text-foreground"
                onClick={() => {
                  startTransition(() => {
                    setSelectedPacks(new Set())
                  })
                }}
              >
                清除勾选
              </Button>
            </div>
          </div>
        )}

        {/* 批量体检进行中的流式进度条 */}
        {batchState.isRunning && (
          <div className="rounded-lg border border-primary/30 bg-primary/5 p-3 space-y-2 animate-in fade-in duration-300">
            <div className="flex items-center justify-between text-xs">
              <div className="flex items-center gap-2 font-medium text-primary">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                正在处理: <code>{batchState.currentSlug}</code>
              </div>
              <span className="text-muted-foreground">
                进度: {batchState.completed} / {batchState.total} ({Math.round((batchState.completed / (batchState.total || 1)) * 100)}%)
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-primary/20">
              <div
                className="h-full bg-primary transition-all duration-300"
                style={{ width: `${Math.round((batchState.completed / (batchState.total || 1)) * 100)}%` }}
              />
            </div>
          </div>
        )}
    </>
  )
}
