'use client'

/**
 * 首页避坑筛选共享状态（顶栏/移动端极简「筛选 ▾」下拉 ↔ 首页分类流零 prop 穿透同步）。
 * 与纯函数模块 site-decision-badges.ts 分离，确保纯 RSC 页面（/search）可安全导入后者。
 */
import { useCallback, useEffect, useState } from 'react'
import {
  EMPTY_DECISION_FILTERS,
  type DecisionFilterKey,
  type DecisionFilterState,
} from '@/lib/site-decision-badges'

const DECISION_FILTERS_EVENT = 'navhub:home-decision-filters-change'
let sharedDecisionFilters: DecisionFilterState = { ...EMPTY_DECISION_FILTERS }

function notifyDecisionFilters(next: DecisionFilterState): void {
  sharedDecisionFilters = next
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(DECISION_FILTERS_EVENT))
  }
}

export function useHomeDecisionFilters() {
  const [filters, setFilters] = useState<DecisionFilterState>(EMPTY_DECISION_FILTERS)

  useEffect(() => {
    setFilters(sharedDecisionFilters)
    const sync = () => setFilters({ ...sharedDecisionFilters })
    window.addEventListener(DECISION_FILTERS_EVENT, sync)
    return () => window.removeEventListener(DECISION_FILTERS_EVENT, sync)
  }, [])

  const toggleFilter = useCallback((key: DecisionFilterKey) => {
    notifyDecisionFilters({ ...sharedDecisionFilters, [key]: !sharedDecisionFilters[key] })
  }, [])

  const resetFilters = useCallback(() => {
    notifyDecisionFilters({ ...EMPTY_DECISION_FILTERS })
  }, [])

  const activeCount =
    (filters.freeOrOpen ? 1 : 0) +
    (filters.noLogin ? 1 : 0) +
    (filters.zhNative ? 1 : 0)

  return { filters, toggleFilter, resetFilters, activeCount }
}
