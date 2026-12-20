'use client'

/**
 * 网址包体检面板的数据层：状态、列表加载（带 AbortController 取消）、
 * 本地「已修复」标记与派生指标。由 plugin-url-health-panel.tsx 拆分（Wave 3 §6.3）。
 */

import { startTransition, useCallback, useEffect, useMemo, useRef, useState, useDeferredValue } from 'react'
import {
  SitePackListItem,
  HistoricalSummary,
  AuditResult,
  HealthTrendResult,
  DeepDiagnoseResult,
  AiHealResult,
} from './types'
import { hubGet } from '@/lib/navhub-api/core'
import {
  computeCounts,
  computeGlobalMetrics,
  filterPacks,
  selectCheckedPacks,
  selectIssueAndUntestedPacks,
} from './panel-derivations'

export function useUrlHealthData() {
  const [packs, setPacks] = useState<SitePackListItem[]>([])
  const [history, setHistory] = useState<Record<string, HistoricalSummary>>({})
  const [results, setResults] = useState<Record<string, AuditResult>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // 抽样深度选项（15条快速 / 30条标准 / 100条全量）
  const [sampleLimit, setSampleLimit] = useState<number>(30)

  // 单包运行状态
  const [runningSingle, setRunningSingle] = useState<string | null>(null)

  // 批量队列运行状态
  const [batchState, setBatchState] = useState<{
    isRunning: boolean
    currentSlug: string | null
    completed: number
    total: number
    mode?: 'audit' | 'auto-heal'
  }>({
    isRunning: false,
    currentSlug: null,
    completed: 0,
    total: 0,
    mode: 'audit',
  })
  const cancelBatchRef = useRef(false)

  // 批量执行结束的通知条状态
  const [batchCompleteNotice, setBatchCompleteNotice] = useState<string | null>(null)

  // 展开抽屉
  const [expandedPacks, setExpandedPacks] = useState<Set<string>>(new Set())

  // 各包详情抽屉内的激活 Tab
  const [packTabs, setPackTabs] = useState<Record<string, 'issues' | 'broken' | 'suspicious' | 'blocked' | 'ai'>>({})

  // 多选选中的包集合
  const [selectedPacks, setSelectedPacks] = useState<Set<string>>(new Set())

  // AI 智能诊断自愈与净网修复状态
  const [aiHealResults, setAiHealResults] = useState<Record<string, AiHealResult>>({})
  const [aiLoadingPacks, setAiLoadingPacks] = useState<Record<string, boolean>>({})
  const [fixingPacks, setFixingPacks] = useState<Record<string, boolean>>({})
  const [fixSuccessPacks, setFixSuccessPacks] = useState<Record<string, string>>({})

  // 单站点深度取证（按需触发，不做首屏预载）
  const [deepResults, setDeepResults] = useState<Record<string, DeepDiagnoseResult>>({})
  const [deepLoading, setDeepLoading] = useState<{ slug: string; url: string } | null>(null)

  // 体检历史趋势（同样按需加载：50 个包各查一次会把「秒开」变成「转圈」）
  const [trendResults, setTrendResults] = useState<Record<string, HealthTrendResult>>({})
  const [trendLoading, setTrendLoading] = useState<string | null>(null)

  // 筛选、搜索与排序
  const [filter, setFilter] = useState<'all' | 'issues' | 'healthy' | 'untested'>('all')
  const [searchTerm, setSearchTerm] = useState('')
  const deferredSearch = useDeferredValue(searchTerm)
  const [sortBy, setSortBy] = useState<'default' | 'reachability_asc' | 'broken_desc' | 'name'>('default')

  // 分页状态（默认 20 条，减轻 DOM 压力）
  const [pageSize, setPageSize] = useState<number>(20)
  const [currentPage, setCurrentPage] = useState<number>(1)

  // 在途请求取消句柄：loadCtrlRef 管列表加载（新一轮取消上一轮），
  // actionCtrlRef 管全部写/探活动作（卸载时取消，批量循环据此停）
  const loadCtrlRef = useRef<AbortController | null>(null)
  const actionCtrlRef = useRef<AbortController | null>(null)
  const actionSignal = useCallback(() => {
    if (!actionCtrlRef.current || actionCtrlRef.current.signal.aborted) {
      actionCtrlRef.current = new AbortController()
    }
    return actionCtrlRef.current.signal
  }, [])
  useEffect(() => {
    return () => {
      loadCtrlRef.current?.abort()
      actionCtrlRef.current?.abort()
    }
  }, [])

  const searchInputRef = useRef<HTMLInputElement>(null)

  // 快捷键支持（'/' 键聚焦搜索，'Escape' 键清除）
  useEffect(() => {
    // 面板快捷键：「/」聚焦搜索，Esc 清空搜索
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === '/' && !e.shiftKey && document.activeElement !== searchInputRef.current && !['INPUT', 'TEXTAREA'].includes((document.activeElement as HTMLElement)?.tagName)) {
        e.preventDefault()
        searchInputRef.current?.focus()
      } else if (e.key === 'Escape') {
        if (searchTerm) setSearchTerm('')
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [searchTerm])


  useEffect(() => {
    setCurrentPage(1)
  }, [filter, deferredSearch, sortBy, pageSize])


  // 加载列表与批量历史快照
  const loadData = useCallback(async () => {
    // 新一轮加载取消上一轮在途请求；卸载时由 cleanup 一并取消
    loadCtrlRef.current?.abort()
    const ctrl = new AbortController()
    loadCtrlRef.current = ctrl
    setLoading(true)
    setError(null)
    try {
      const [pluginsRes, summaryRes] = await Promise.allSettled([
        hubGet<{ items: SitePackListItem[] }>('/plugins?kind=site-pack&limit=200', ctrl.signal),
        hubGet<{ summaries: Record<string, HistoricalSummary> }>('/plugins/url-health/summary', ctrl.signal),
      ])

      if (ctrl.signal.aborted) return
      if (pluginsRes.status === 'fulfilled') {
        setPacks(pluginsRes.value.items ?? [])
      } else {
        throw new Error('加载网址包列表失败')
      }

      if (summaryRes.status === 'fulfilled' && summaryRes.value.summaries) {
        setHistory(summaryRes.value.summaries)
      }
    } catch (err) {
      if (ctrl.signal.aborted) return
      setError(err instanceof Error ? err.message : '初始化体检数据失败')
    } finally {
      if (!ctrl.signal.aborted) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadData()
  }, [loadData])

  // 将已平替或剔除的网址在本地状态中即时标记为已修复（秒级反馈，无需再次等待全量重扫）
  /**
   * 治愈后的本地状态收敛：**标记待复检，不推算健康度**。
   *
   * 旧实现把 `replacedCount` 直接加到 `okCount` 上并重算 `reachability` ——
   * 但替换目标从未被探活，那个百分比是算出来的，不是测出来的。
   * 这里保留「已采纳平替」的记录（诊断条目仍标 resolved），但把所有健康计数清空，
   * 徽标转为「待复检」，由用户点一次真实体检拿回数字。
   */
  const markPackUrlsHealed = useCallback(
    (slug: string, healedUrls: string[], _replacedCount: number, removedCount: number, remainingSites?: number) => {
      const healedSet = new Set(healedUrls.map((u) => u.trim().toLowerCase()))
      setResults((prev) => {
        const cur = Object.hasOwn(prev, slug) ? prev[slug] : undefined
        if (!cur) return prev
        return {
          ...prev,
          [slug]: {
            ...cur,
            stale: true,
            declared: remainingSites ?? Math.max(1, (cur.declared || 0) - removedCount),
            sampled: 0,
            okCount: 0,
            blockedCount: 0,
            suspiciousCount: 0,
            brokenCount: 0,
            redirected: 0,
            brokenItems: [],
            suspiciousItems: [],
            blockedItems: [],
            brokenByReason: undefined,
            reachability: null,
          },
        }
      })
      setHistory((prev) => ({
        ...prev,
        [slug]: {
          auditedAt: null,
          stale: true,
          healedAt: Date.now(),
          declared: remainingSites ?? (Object.hasOwn(prev, slug) ? prev[slug]?.declared : undefined) ?? null,
          sampled: null,
          okCount: null,
          blockedCount: null,
          suspiciousCount: null,
          brokenCount: null,
          reachability: null,
        },
      }))
      setAiHealResults((prev) => {
        const cur = Object.hasOwn(prev, slug) ? prev[slug] : undefined
        if (!cur || !cur.diagnoses) return prev
        return {
          ...prev,
          [slug]: {
            ...cur,
            diagnoses: cur.diagnoses.map((d) =>
              healedSet.has(d.url.trim().toLowerCase()) ? { ...d, resolved: true } : d,
            ),
          },
        }
      })
      /**
       * 清单被改写后，旧的深检证据与趋势缓存立刻过期。
       *
       * 不清理会出现本功能最自相矛盾的一种界面：横幅写着「健康度待复检（没有有效测量值）」，
       * 下面却挂着修复前那份「确认不可达」的六层证据，旁边还是修复前的趋势柱——
       * 用户没法判断眼前这些结论说的是旧 URL 还是新 URL。
       */
      setDeepResults((prev) => {
        if (!Object.hasOwn(prev, slug)) return prev
        const next = { ...prev }
        delete next[slug]
        return next
      })
      setTrendResults((prev) => {
        if (!Object.hasOwn(prev, slug)) return prev
        const next = { ...prev }
        delete next[slug]
        return next
      })
    },
    [],
  )


  // 展开/折叠抽屉
  const toggleExpand = useCallback((slug: string) => {
    startTransition(() => {
      setExpandedPacks((prev) => {
        const next = new Set(prev)
        if (next.has(slug)) next.delete(slug)
        else next.add(slug)
        return next
      })
    })
  }, [])

  // 多选切换
  const toggleSelect = useCallback((slug: string) => {
    startTransition(() => {
      setSelectedPacks((prev) => {
        const next = new Set(prev)
        if (next.has(slug)) next.delete(slug)
        else next.add(slug)
        return next
      })
    })
  }, [])

  // 全选/取消全选
  const toggleSelectAll = useCallback(() => {
    startTransition(() => {
      setSelectedPacks((prev) => {
        if (prev.size === packs.length) return new Set()
        return new Set(packs.map((p) => p.slug))
      })
    })
  }, [packs])

  // 切换单包内 Tab
  const handleSetTab = useCallback((slug: string, tab: 'issues' | 'broken' | 'suspicious' | 'blocked' | 'ai') => {
    startTransition(() => {
      setPackTabs((prev) => ({ ...prev, [slug]: tab }))
    })
  }, [])

  // 关闭单包修复成功横幅
  const handleDismissFixSuccess = useCallback((slug: string) => {
    setFixSuccessPacks((prev) => ({ ...prev, [slug]: '' }))
  }, [])

  /** 关闭某包的深度取证面板（只清该包的结果，不影响其它包） */
  const handleCloseDeep = useCallback((slug: string) => {
    setDeepResults((prev) => {
      if (!Object.hasOwn(prev, slug)) return prev
      const next = { ...prev }
      delete next[slug]
      return next
    })
  }, [])

  // 6 维全局实时汇总指标
  const globalMetrics = useMemo(() => computeGlobalMetrics(packs, results, history), [packs, results, history])

  const counts = useMemo(() => computeCounts(packs, results, history), [packs, results, history])

  const filteredPacks = useMemo(
    () => filterPacks(packs, results, history, filter, deferredSearch, sortBy),
    [packs, results, history, filter, deferredSearch, sortBy],
  )

  // 分页切片计算
  const totalPages = Math.max(1, Math.ceil(filteredPacks.length / (pageSize === 0 ? filteredPacks.length || 1 : pageSize)))
  const validCurrentPage = Math.min(Math.max(1, currentPage), totalPages)

  const pagedPacks = useMemo(() => {
    if (pageSize === 0) return filteredPacks
    const start = (validCurrentPage - 1) * pageSize
    return filteredPacks.slice(start, start + pageSize)
  }, [filteredPacks, validCurrentPage, pageSize])


  // 有问题或未体检的包（批量体检目标集）
  const issueAndUntestedPacks = useMemo(
    () => selectIssueAndUntestedPacks(packs, results, history),
    [packs, results, history],
  )

  // 勾选中的包实体列表
  const checkedPackItems = useMemo(() => selectCheckedPacks(packs, selectedPacks), [packs, selectedPacks])

  return {
    packs,
    history,
    results,
    setResults,
    setHistory,
    loading,
    error,
    setError,
    sampleLimit,
    setSampleLimit,
    filter,
    setFilter,
    searchTerm,
    setSearchTerm,
    sortBy,
    setSortBy,
    runningSingle,
    setRunningSingle,
    expandedPacks,
    setExpandedPacks,
    selectedPacks,
    setSelectedPacks,
    packTabs,
    setPackTabs,
    aiHealResults,
    setAiHealResults,
    aiLoadingPacks,
    setAiLoadingPacks,
    fixingPacks,
    setFixingPacks,
    fixSuccessPacks,
    setFixSuccessPacks,
    deepResults,
    setDeepResults,
    deepLoading,
    setDeepLoading,
    trendResults,
    setTrendResults,
    trendLoading,
    setTrendLoading,
    batchState,
    setBatchState,
    cancelBatchRef,
    batchCompleteNotice,
    setBatchCompleteNotice,
    currentPage,
    setCurrentPage,
    pageSize,
    setPageSize,
    loadData,
    searchInputRef,
    markPackUrlsHealed,
    actionSignal,
    toggleSelect,
    toggleSelectAll,
    toggleExpand,
    handleSetTab,
    handleDismissFixSuccess,
    handleCloseDeep,
    globalMetrics,
    counts,
    filteredPacks,
    pagedPacks,
    totalPages,
    validCurrentPage,
    issueAndUntestedPacks,
    checkedPackItems,
  }
}

export type UrlHealthData = ReturnType<typeof useUrlHealthData>
