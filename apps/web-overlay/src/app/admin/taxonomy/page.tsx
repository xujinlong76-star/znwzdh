'use client'

/**
 * 管理端：分类与标签体系智能治理 (Taxonomy Governance & AI Auditing - Phase 4)
 *
 * 核心功能：
 * 1. 全站分类/标签健康度一键审计与定时治理提案发现
 * 2. 站点归类契合度、标签大小写/形近合并、零结果检索缺口提案审核
 * 3. 单条与批量人工审批闸门（采纳 / 驳回），AI 只提案不静默落库
 */

import { useCallback, useEffect, useState } from 'react'
import {
  Sparkles,
  RefreshCw,
  Check,
  X,
  AlertCircle,
  Tag,
  FolderTree,
  Search,
  CheckCircle2,
  Clock,
  ArrowRight,
  SlidersHorizontal,
  Layers,
  Copy,
  type LucideIcon,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { hubGet, hubSend } from '@/lib/navhub-api/core';
import { describeLoadFailure } from '@/lib/admin-load-failure'
import { formatZhDateOnly } from '@/lib/date-format'

interface TaxonomyProposal {
  id: string
  kind:
    | 'categorization_mismatch'
    | 'tag_consolidation'
    | 'zero_result_gap'
    | 'facet_gap'
    | 'category_gap'
    | 'leaf_too_small'
    | 'duplicate_title'
  targetId: string
  targetTitle?: string
  currentValue?: string
  suggestedValue: string
  confidence: number
  reason: string
  status: 'pending' | 'applied' | 'dismissed'
  meta?: Record<string, unknown>
  createdAt: number
  appliedAt?: number | null
}

interface CategoryOption {
  id: string
  title: string
  slug?: string | null
}

const KIND_META: Record<TaxonomyProposal['kind'], { label: string; icon: LucideIcon; color: string; bg: string }> = {
  tag_consolidation: {
    label: '标签冗余收敛',
    icon: Tag,
    color: 'text-indigo-600 dark:text-indigo-400',
    bg: 'bg-indigo-50 dark:bg-indigo-950/40 border-indigo-200 dark:border-indigo-800',
  },
  categorization_mismatch: {
    label: '站点归类迁移',
    icon: FolderTree,
    color: 'text-amber-700 dark:text-amber-400',
    bg: 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800',
  },
  zero_result_gap: {
    label: '零结果需求缺口',
    icon: Search,
    color: 'text-emerald-700 dark:text-emerald-400',
    bg: 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800',
  },
  facet_gap: {
    label: '分面属性缺失',
    icon: SlidersHorizontal,
    color: 'text-purple-600 dark:text-purple-400',
    bg: 'bg-purple-50 dark:bg-purple-950/40 border-purple-200 dark:border-purple-800',
  },
  category_gap: {
    label: '类目缺口',
    icon: FolderTree,
    color: 'text-sky-700 dark:text-sky-400',
    bg: 'bg-sky-50 dark:bg-sky-950/40 border-sky-200 dark:border-sky-800',
  },
  leaf_too_small: {
    label: '叶子过小',
    icon: Layers,
    color: 'text-rose-700 dark:text-rose-400',
    bg: 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800',
  },
  duplicate_title: {
    label: '同级重名',
    icon: Copy,
    color: 'text-orange-600 dark:text-orange-400',
    bg: 'bg-orange-50 dark:bg-orange-950/40 border-orange-200 dark:border-orange-800',
  },
}

interface TagLongTailStats {
  total: number
  usedByOne: number
  usedByLteTwo: number
  usedByGteFive: number
  ratioByOne: number
  ratioByLteTwo: number
}

/**
 * 已通过 isSafeEditDistanceOne 安全闸、人工逐条核对的 10 条别名合并候选
 * （deep-scan-report-2026-10-31.md 第八节）。前端绝不展示未经此清单核过的合并，
 * 采纳路径复用既有 applyTaxonomyProposal（/api/taxonomy/proposals/:id/apply），
 * 不在此处发明任何新的写逻辑。
 */
const VETTED_SAFE_MERGES: Array<[string, string]> = [
  ['国产工具', '国产'],
  ['AI 工具', 'AI'],
  ['安全框架', '安全'],
  ['扩展框架', '扩展'],
  ['零运行时', '运行时'],
  ['Web 框架', 'Web'],
  ['全栈框架', '全栈'],
  ['多数据库', '数据库'],
  ['高性价比', '性价比'],
  ['终端工具', '终端'],
]
const VETTED_SAFE_MERGE_SET = new Set(VETTED_SAFE_MERGES.map(([l, h]) => `${l}->${h}`))

// 判断提案是否为已核准的安全别名合并
function isVettedSafeMerge(p: TaxonomyProposal): boolean {
  if (p.meta?.action !== 'alias') return false
  const key = `${(p.currentValue ?? p.targetId)}->${p.suggestedValue}`
  return VETTED_SAFE_MERGE_SET.has(key)
}

// 统计小格：标签 + 数值 + 可选副文案
function StatCell({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg bg-muted/40 border px-3 py-2.5">
      <div className="text-[11px] text-muted-foreground">{label}</div>
      <div className="mt-0.5 flex items-baseline gap-1.5">
        <span className="text-xl font-bold tabular-nums">{value}</span>
        {sub && <span className="text-[11px] text-muted-foreground">{sub}</span>}
      </div>
    </div>
  )
}

// 安全合并候选区：只列已通过安全闸的待采纳别名合并
function SafeMergeCandidates({
  proposals,
  adoptingId,
  onAdopt,
}: {
  proposals: TaxonomyProposal[]
  adoptingId: string | null
  onAdopt: (p: TaxonomyProposal) => void
}) {
  const candidates = proposals.filter((p) => p.status === 'pending' && isVettedSafeMerge(p))
  return (
    <div className="bg-card border rounded-xl p-4 sm:p-5 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-500" />
          <h2 className="text-sm font-semibold">安全合并候选</h2>
          <span className="text-[11px] text-muted-foreground">
            仅已通过安全闸的别名合并（{candidates.length} 条）
          </span>
        </div>
      </div>
      {candidates.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          当前没有待采纳的已核准合并候选。运行「一键全站体检」后，审计产出的别名提案若命中下方清单会在此出现。
        </p>
      ) : (
        <div className="divide-y rounded-lg border">
          {candidates.map((p) => (
            <div key={p.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
              <div className="flex items-center gap-2 text-sm">
                <span className="font-mono text-muted-foreground line-through">{p.currentValue ?? p.targetId}</span>
                <ArrowRight className="w-3.5 h-3.5 text-muted-foreground" />
                <span className="font-semibold text-primary">{p.suggestedValue}</span>
                <span className="text-[11px] text-muted-foreground">
                  置信度 {(p.confidence * 100).toFixed(0)}%
                </span>
              </div>
              <Button
                size="sm"
                className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs h-8 px-3"
                disabled={adoptingId === p.id}
                onClick={() => onAdopt(p)}
              >
                <Check className="w-3.5 h-3.5 mr-1" />
                {adoptingId === p.id ? '采纳中…' : '采纳'}
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * 分类治理页：审计提案的采纳/驳回与批量操作。
 * 数据来自 /api/taxonomy/proposals。
 */
export default function AdminTaxonomyPage() {
  const [proposals, setProposals] = useState<TaxonomyProposal[]>([])
  const [loading, setLoading] = useState(true)
  const [auditing, setAuditing] = useState(false)
  const [statusFilter, setStatusFilter] = useState<'pending' | 'applied' | 'dismissed' | 'all'>('pending')
  const [kindFilter, setKindFilter] = useState<string>('all')
  const [searchTerm, setSearchTerm] = useState('')
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null)
  // category_gap 采纳时由审核人选定父级：一级根的数量是编辑决策，不由提案决定
  const [roots, setRoots] = useState<CategoryOption[]>([])
  /** 一级类目没加载出来：下拉只剩占位项，采纳会点不动，必须说明原因并给重试 */
  const [rootsError, setRootsError] = useState<string | null>(null)
  const [rootsRetryToken, setRootsRetryToken] = useState(0)
  const [gapParent, setGapParent] = useState<Record<string, string>>({})

  // 标签长尾分布统计（来自 /api/taxonomy/tags/stats，只读、不触发审计）
  const [tagStats, setTagStats] = useState<TagLongTailStats | null>(null)
  const [tagStatsLoading, setTagStatsLoading] = useState(false)
  // 安全合并候选的采纳中状态（避免重复点击；采纳走既有 apply 路径）
  const [adoptingSafeId, setAdoptingSafeId] = useState<string | null>(null)

  // 显示一条 4 秒后自动消失的反馈提示
  const showFeedback = (type: 'success' | 'error', message: string) => {
    setFeedback({ type, message })
    setTimeout(() => setFeedback(null), 4000)
  }

  const loadProposals = useCallback(async () => {
    setLoading(true)
    try {
      const q = new URLSearchParams()
      if (statusFilter !== 'all') q.set('status', statusFilter)
      if (kindFilter !== 'all') q.set('kind', kindFilter)
      q.set('limit', '100')

      const res = await hubGet<{ items: TaxonomyProposal[]; total: number }>(`/api/taxonomy/proposals?${q.toString()}`)
      setProposals(res.items || [])
      setSelectedIds([])
    } catch (err) {
      showFeedback('error', '加载治理提案失败: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setLoading(false)
    }
  }, [statusFilter, kindFilter])

  useEffect(() => {
    void loadProposals()
  }, [loadProposals])

  useEffect(() => {
    // 只取根：/api/categories/page 有界，避免整棵树进浏览器包
    let cancelled = false
    setRootsError(null)
    hubGet<{ items: CategoryOption[] }>('/api/categories/page?parentId=null&limit=500')
      .then((res) => {
        if (cancelled) return
        setRoots((res.items ?? []).filter((c) => c.id !== 'cat-uncategorized'))
      })
      .catch((err) => {
        if (cancelled) return
        // 失败不能只清空选项：那样下拉框看起来就是「本站还没有一级类目」，
        // 管理员会以为类目被删了，而实际只是这一次请求没成功
        setRoots([])
        setRootsError(describeLoadFailure(err, '一级类目'))
      })
    return () => {
      cancelled = true
    }
  }, [rootsRetryToken])

  const loadTagStats = useCallback(async () => {
    setTagStatsLoading(true)
    try {
      const res = await hubGet<TagLongTailStats>('/api/taxonomy/tags/stats')
      setTagStats(res)
    } catch (err) {
      showFeedback('error', '加载标签长尾统计失败: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setTagStatsLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadTagStats()
  }, [loadTagStats])

  // 采纳一条安全合并候选（走单条采纳路径，防重复点击）
  const handleAdoptSafe = async (proposal: TaxonomyProposal) => {
    setAdoptingSafeId(proposal.id)
    try {
      await handleApplySingle(proposal)
    } finally {
      setAdoptingSafeId(null)
    }
  }

  // 触发全站体检审计，完成后刷新提案列表
  const handleRunAudit = async () => {
    setAuditing(true)
    try {
      const res = await hubSend<{ ok: boolean; proposalsCount: number; byKind?: Record<string, number> }>(
        '/api/taxonomy/audit',
        'POST',
        { dryRun: false, siteLimit: 500 },
      )
      const summary = Object.entries(res.byKind ?? {})
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4)
        .map(([kind, count]) => `${KIND_META[kind as TaxonomyProposal['kind']]?.label ?? kind} ${count}`)
        .join(' / ')
      showFeedback(
        'success',
        `全站体检审计完成！共发现/更新 ${res.proposalsCount} 条治理提案${summary ? `（${summary}）` : ''}`,
      )
      await loadProposals()
    } catch (err) {
      showFeedback('error', '触发审计失败: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setAuditing(false)
    }
  }

  // 采纳单条提案，category_gap 需附审核人选定的父级
  const handleApplySingle = async (proposal: TaxonomyProposal) => {
    const payload =
      proposal.kind === 'category_gap' ? { parentId: gapParent[proposal.id] || null } : undefined
    try {
      const res = await hubSend<{ ok: boolean; message: string }>(
        `/api/taxonomy/proposals/${encodeURIComponent(proposal.id)}/apply`,
        'POST',
        payload,
      )
      showFeedback('success', res.message || '提案采纳成功')
      await loadProposals()
    } catch (err) {
      showFeedback('error', '采纳失败: ' + (err instanceof Error ? err.message : String(err)))
    }
  }

  // 驳回单条提案
  const handleDismissSingle = async (id: string) => {
    try {
      await hubSend(`/api/taxonomy/proposals/${encodeURIComponent(id)}/dismiss`, 'POST')
      showFeedback('success', '提案已驳回')
      await loadProposals()
    } catch (err) {
      showFeedback('error', '驳回失败: ' + (err instanceof Error ? err.message : String(err)))
    }
  }

  // 批量采纳或驳回勾选的提案
  const handleBatchAction = async (action: 'apply' | 'dismiss') => {
    if (selectedIds.length === 0) return
    try {
      const res = await hubSend<{ successCount: number; failedCount: number }>(
        '/api/taxonomy/proposals/batch',
        'POST',
        { ids: selectedIds, action },
      )
      showFeedback('success', `批量操作完成：成功 ${res.successCount} 条，失败 ${res.failedCount} 条`)
      await loadProposals()
    } catch (err) {
      showFeedback('error', '批量操作失败: ' + (err instanceof Error ? err.message : String(err)))
    }
  }

  // 勾选/取消勾选一条提案
  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const filteredProposals = proposals.filter((p) => {
    if (!searchTerm.trim()) return true
    const term = searchTerm.toLowerCase()
    return (
      p.targetTitle?.toLowerCase().includes(term) ||
      p.targetId.toLowerCase().includes(term) ||
      p.suggestedValue.toLowerCase().includes(term) ||
      p.reason.toLowerCase().includes(term)
    )
  })

  return (
    <div className="container max-w-7xl mx-auto py-4 sm:py-8 px-3 sm:px-6 space-y-5 sm:space-y-6">
      {/* 头部标题与审计触发 */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b pb-6">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight">分类与标签智能治理</h1>
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-primary/10 text-primary border border-primary/20">
              <Sparkles className="w-3.5 h-3.5" />
              AI 闭环治理
            </span>
          </div>
          <p className="text-muted-foreground text-sm mt-1">
            基于启发式规则、词频统计与零结果检索信号的智能归类、标签归一与缺口发现闭环。AI 仅提案，采纳全由人工把关。
          </p>
        </div>

        <div className="flex items-center gap-3">
          <Button
            variant="outline"
            size="sm"
            onClick={loadProposals}
            disabled={loading}
            className="gap-2"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </Button>

          <Button
            size="sm"
            onClick={handleRunAudit}
            disabled={auditing}
            className="gap-2 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white shadow-sm"
          >
            <Sparkles className={`w-4 h-4 ${auditing ? 'animate-spin' : ''}`} />
            {auditing ? '全站深度审计中...' : '一键全站体检'}
          </Button>
        </div>
      </div>

      {/* 提示反馈栏 */}
      {feedback && (
        <div
          className={`p-4 rounded-xl border flex items-center gap-3 text-sm transition-all ${
            feedback.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
              : 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-800 text-red-800 dark:text-red-300'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-5 h-5 flex-shrink-0" />
          ) : (
            <AlertCircle className="w-5 h-5 flex-shrink-0" />
          )}
          <span>{feedback.message}</span>
        </div>
      )}

      {/* 标签长尾分布统计卡 */}
      <div className="bg-card border rounded-xl p-4 sm:p-5 min-h-[180px]">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Tag className="w-4 h-4 text-indigo-500" />
            <h2 className="text-sm font-semibold">标签长尾分布</h2>
            <span className="text-[11px] text-muted-foreground">（来自 /api/taxonomy/tags/stats）</span>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={loadTagStats}
            disabled={tagStatsLoading}
            className="gap-1.5 text-xs text-muted-foreground"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${tagStatsLoading ? 'animate-spin' : ''}`} />
            刷新
          </Button>
        </div>
        {tagStats ? (
          <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3">
            <StatCell label="标签总数" value={String(tagStats.total)} />
            <StatCell label="仅 1 站使用" value={String(tagStats.usedByOne)} sub={`${(tagStats.ratioByOne * 100).toFixed(0)}%`} />
            <StatCell label="≤2 站使用" value={String(tagStats.usedByLteTwo)} sub={`${(tagStats.ratioByLteTwo * 100).toFixed(0)}%`} />
            <StatCell
              label="≥5 站使用（主标签）"
              value={String(tagStats.usedByGteFive)}
              sub={`${(tagStats.usedByGteFive / Math.max(1, tagStats.total) * 100).toFixed(1)}%`}
            />
          </div>
        ) : (
          <div className="mt-4 text-sm text-muted-foreground">
            {tagStatsLoading ? '加载中…' : '暂无数据'}
          </div>
        )}
      </div>

      {/* 安全合并候选：仅展示已通过安全闸 (isSafeEditDistanceOne) 的别名提案，采纳走既有 apply 路径 */}
      <SafeMergeCandidates
        proposals={proposals}
        adoptingId={adoptingSafeId}
        onAdopt={handleAdoptSafe}
      />

      {/* 状态与类型过滤控制面板 */}
      <div className="flex flex-col md:flex-row gap-4 items-stretch md:items-center justify-between bg-muted/40 p-4 rounded-xl border">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center rounded-lg border bg-background p-1 text-xs overflow-x-auto no-scrollbar touch-pan-x shrink-0">
            {(['pending', 'applied', 'dismissed', 'all'] as const).map((s) => (
              <button
                key={s}
                onClick={() => setStatusFilter(s)}
                className={`px-3 py-1.5 rounded-md font-medium transition-all ${
                  statusFilter === s
                    ? 'bg-primary text-primary-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {s === 'pending' ? '待审核' : s === 'applied' ? '已采纳' : s === 'dismissed' ? '已驳回' : '全部'}
              </button>
            ))}
          </div>

          <div className="flex items-center rounded-lg border bg-background p-1 text-xs overflow-x-auto no-scrollbar touch-pan-x shrink-0">
            {[
              { id: 'all', label: '全部类型' },
              { id: 'category_gap', label: '类目缺口' },
              { id: 'leaf_too_small', label: '叶子过小' },
              { id: 'duplicate_title', label: '同级重名' },
              { id: 'tag_consolidation', label: '标签收敛' },
              { id: 'categorization_mismatch', label: '跨类迁移' },
              { id: 'zero_result_gap', label: '零结果发现' },
            ].map((k) => (
              <button
                key={k.id}
                onClick={() => setKindFilter(k.id)}
                className={`px-3 py-1.5 rounded-md font-medium transition-all ${
                  kindFilter === k.id
                    ? 'bg-primary text-primary-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {k.label}
              </button>
            ))}
          </div>
        </div>

        <div className="w-full md:w-64">
          <Input aria-label="搜索提案关键词 / 站点"
            placeholder="搜索提案关键词 / 站点..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="h-9 text-xs"
          />
        </div>
      </div>

      {/* 批量操作工具坞 */}
      {selectedIds.length > 0 && (
        <div className="bg-primary/5 border border-primary/20 p-3 rounded-xl flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 text-sm animate-in fade-in slide-in-from-top-2">
          <div className="flex items-center gap-2 font-medium">
            <span>已选择 {selectedIds.length} 项提案</span>
            <button
              onClick={() => setSelectedIds([])}
              className="text-xs text-muted-foreground hover:underline ml-2"
            >
              取消选择
            </button>
          </div>

          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              className="gap-1.5 text-xs text-red-600 border-red-200 hover:bg-red-50"
              onClick={() => handleBatchAction('dismiss')}
            >
              <X className="w-3.5 h-3.5" />
              批量驳回
            </Button>
            <Button
              size="sm"
              className="gap-1.5 text-xs bg-emerald-600 hover:bg-emerald-700 text-white"
              onClick={() => handleBatchAction('apply')}
            >
              <Check className="w-3.5 h-3.5" />
              批量采纳
            </Button>
          </div>
        </div>
      )}

      {/* 提案列表 */}
      {loading ? (
        <div className="p-16 text-center text-muted-foreground space-y-3">
          <RefreshCw className="w-6 h-6 animate-spin mx-auto text-primary" />
          <p className="text-sm">正在加载治理提案...</p>
        </div>
      ) : filteredProposals.length === 0 ? (
        <div className="p-16 text-center border rounded-2xl bg-muted/10 space-y-3">
          <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto" />
          <h3 className="text-base font-semibold">暂无待处理提案</h3>
          <p className="text-muted-foreground text-sm max-w-md mx-auto">
            全站分类与标签健康状况良好。你可以点击右上角「一键全站体检」启动新一轮智能巡检。
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex items-center justify-between px-2 text-xs text-muted-foreground">
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                aria-label="Select all visible proposals"
                checked={selectedIds.length > 0 && selectedIds.length === filteredProposals.length}
                onChange={(e) => {
                  if (e.target.checked) setSelectedIds(filteredProposals.map((p) => p.id))
                  else setSelectedIds([])
                }}
                className="rounded border-border-strong"
              />
              <span>全选可见提案（共 {filteredProposals.length} 条）</span>
            </div>
            <span>按置信度从高到低排序</span>
          </div>

          <div className="grid grid-cols-1 gap-3">
            {filteredProposals.map((proposal) => {
              const meta = (Object.hasOwn(KIND_META, proposal.kind) ? KIND_META[proposal.kind] : undefined) || {
                label: proposal.kind,
                icon: AlertCircle,
                color: 'text-muted-foreground',
                bg: 'bg-muted/50 border-border',
              }
              const Icon = meta.icon
              const isSelected = selectedIds.includes(proposal.id)

              return (
                <div
                  key={proposal.id}
                  className={`p-4 rounded-xl border transition-all flex flex-col md:flex-row md:items-center justify-between gap-4 ${
                    isSelected ? 'ring-2 ring-primary border-primary bg-primary/5' : 'bg-card hover:border-foreground/20'
                  }`}
                >
                  <div className="flex items-start gap-3.5">
                    <input
                      type="checkbox"
                      aria-label={`Select proposal ${proposal.id}`}
                      checked={isSelected}
                      onChange={() => toggleSelect(proposal.id)}
                      className="mt-1 rounded border-border-strong"
                    />

                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold border ${meta.bg} ${meta.color}`}
                        >
                          <Icon className="w-3.5 h-3.5" />
                          {meta.label}
                        </span>

                        <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-mono bg-muted text-muted-foreground">
                          置信度: {(proposal.confidence * 100).toFixed(0)}%
                        </span>

                        {proposal.status !== 'pending' && (
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium ${
                              proposal.status === 'applied'
                                ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                                : 'bg-muted text-muted-foreground'
                            }`}
                          >
                            {proposal.status === 'applied' ? <Check className="w-3 h-3" /> : <X className="w-3 h-3" />}
                            {proposal.status === 'applied' ? '已采纳' : '已驳回'}
                          </span>
                        )}
                      </div>

                      {/* 转换实体 */}
                      <div className="flex items-center gap-2 text-sm font-semibold">
                        {proposal.targetTitle && <span className="text-foreground">{proposal.targetTitle}</span>}
                        {proposal.currentValue && (
                          <span className="text-muted-foreground line-through text-xs font-normal">
                            {proposal.currentValue}
                          </span>
                        )}
                        {proposal.currentValue && <ArrowRight className="w-3.5 h-3.5 text-muted-foreground" />}
                        <span className="text-primary font-bold">{proposal.suggestedValue}</span>
                      </div>

                      {/* 理由说明 */}
                      <p className="text-xs text-muted-foreground leading-relaxed">
                        {proposal.reason}
                      </p>

                      {/* 类目健康提案的处置线索：采纳不会自动合并，审核人要手动去类目管理执行 */}
                      {proposal.kind === 'duplicate_title' && (
                        <p className="text-[11px] text-muted-foreground font-mono">
                          保留项：{String(proposal.meta?.keepTitle ?? '')} · {String(proposal.meta?.keepId ?? '')}
                        </p>
                      )}
                      {proposal.kind === 'leaf_too_small' && (
                        <p className="text-[11px] text-muted-foreground font-mono">
                          站点 {String(proposal.meta?.sites ?? 0)} / 健康线 {String(proposal.meta?.minSites ?? 20)} ·{' '}
                          {proposal.meta?.actionHint === 'demote_to_tags' ? '建议降级为标签' : '建议与兄弟叶合并'}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* 右侧动作按钮 */}
                  {proposal.status === 'pending' ? (
                    <div className="flex flex-col items-end gap-2 self-end md:self-center">
                      {proposal.kind === 'category_gap' && (
                        <div className="flex flex-col items-end gap-1">
                        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                          <span>挂到</span>
                          <select
                            aria-label={`为提案 ${proposal.id} 选择父类目`}
                            value={gapParent[proposal.id] ?? ''}
                            onChange={(e) => setGapParent((prev) => ({ ...prev, [proposal.id]: e.target.value }))}
                            className="h-8 rounded-md border border-border-strong bg-background px-2 text-xs"
                          >
                            <option value="">选择一级类目…</option>
                            {roots.map((r) => (
                              <option key={r.id} value={r.id}>
                                {r.title}
                              </option>
                            ))}
                          </select>
                        </label>
                        {rootsError && roots.length === 0 ? (
                          // 下拉框空着 ≠ 没有类目：不说明，管理员只会以为类目被删了，
                          // 或者反复点「采纳」却等按钮变亮
                          <p className="flex items-center gap-1.5 text-[11px] text-amber-700 dark:text-amber-400">
                            <span>{rootsError}</span>
                            <button
                              type="button"
                              className="underline underline-offset-2 hover:no-underline"
                              onClick={() => setRootsRetryToken((n) => n + 1)}
                            >
                              重试
                            </button>
                          </p>
                        ) : null}
                        </div>
                      )}
                      <div className="flex items-center gap-2">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => handleDismissSingle(proposal.id)}
                          className="text-muted-foreground hover:text-red-600 hover:bg-red-50 text-xs h-8 px-2.5"
                        >
                          <X className="w-3.5 h-3.5 mr-1" />
                          驳回
                        </Button>
                        <Button
                          size="sm"
                          onClick={() => handleApplySingle(proposal)}
                          disabled={proposal.kind === 'category_gap' && !gapParent[proposal.id]}
                          className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs h-8 px-3"
                        >
                          <Check className="w-3.5 h-3.5 mr-1" />
                          {proposal.kind === 'leaf_too_small' || proposal.kind === 'duplicate_title'
                            ? '记录决议'
                            : '采纳'}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="text-xs text-muted-foreground flex items-center gap-1 self-end md:self-center">
                      <Clock className="w-3.5 h-3.5" />
                      <span>{formatZhDateOnly(proposal.appliedAt || proposal.createdAt)}</span>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
