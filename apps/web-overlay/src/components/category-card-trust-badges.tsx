'use client'

/**
 * 分类页批量信任徽标 Provider 与卡片徽标（双风格一致 · 0px 直角 · 无证据不渲染）。
 *
 * 一次 POST /api/sites/decision-batch 回填当前页最多 60 张卡的真实证据信号
 * （T1 稳定可达且未过期、T3 T1..T5 多源公开排名且未过期、3 仓异常拦截），
 * 并向筛选条暴露 loading / ready / error 状态与 retry，杜绝信号未到时误判空列表。
 */
import { createContext, useContext, type ReactNode } from 'react'
import {
  useSiteSignalsWithStatus,
  type SiteCardSignal,
  type SiteSignalsStatus,
} from '@/lib/site-signals'
import { buildCardTrustBadgeInput } from '@/components/site-signal-meta'
import { TrustBadges } from '@/components/trust-badge'

export interface CategorySignalsContextValue {
  signals: Map<string, SiteCardSignal>
  status: SiteSignalsStatus
  retry: () => void
}

const DEFAULT_VALUE: CategorySignalsContextValue = {
  signals: new Map(),
  status: 'idle',
  retry: () => {},
}

const CategorySignalsContext = createContext<CategorySignalsContextValue>(DEFAULT_VALUE)

export function useCategorySignalsState(): CategorySignalsContextValue {
  return useContext(CategorySignalsContext)
}

export function CategorySignalsProvider({
  siteIds,
  children,
}: {
  siteIds: string[]
  children: ReactNode
}) {
  const state = useSiteSignalsWithStatus(siteIds, { enabled: siteIds.length > 0 })
  return (
    <CategorySignalsContext.Provider value={state}>
      {children}
    </CategorySignalsContext.Provider>
  )
}

export function CategoryCardTrustBadge({
  siteId,
  url,
}: {
  siteId: string
  url: string
}) {
  const { signals } = useContext(CategorySignalsContext)
  const signal = signals.get(siteId)
  if (!signal) return null
  return (
    <TrustBadges
      size="card"
      input={buildCardTrustBadgeInput(signal, url)}
      className="shrink-0"
    />
  )
}
