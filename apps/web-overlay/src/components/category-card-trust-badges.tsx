'use client'

/**
 * 分类页批量信任徽标 Provider 与卡片徽标（双风格一致 · 0px 直角 · 无证据不渲染）。
 *
 * 一次 POST /api/sites/decision-batch 回填当前页最多 60 张卡的真实证据信号
 * （T1 稳定可达且未过期、T3 T1..T5 多源公开排名且未过期、3 仓异常拦截），
 * 复用首页模块级缓存与去重逻辑，不增加 SSR HTML 体积。
 */
import { createContext, useContext, type ReactNode } from 'react'
import { useSiteSignals, type SiteCardSignal } from '@/lib/site-signals'
import { buildCardTrustBadgeInput } from '@/components/site-signal-meta'
import { TrustBadges } from '@/components/trust-badge'

const CategorySignalsContext = createContext<Map<string, SiteCardSignal>>(new Map())

export function CategorySignalsProvider({
  siteIds,
  children,
}: {
  siteIds: string[]
  children: ReactNode
}) {
  const signals = useSiteSignals(siteIds, { enabled: siteIds.length > 0 })
  return (
    <CategorySignalsContext.Provider value={signals}>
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
  const signals = useContext(CategorySignalsContext)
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
