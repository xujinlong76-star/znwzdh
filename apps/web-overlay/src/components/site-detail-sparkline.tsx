'use client'

import { Box, DollarSign, Globe, Laptop, Sparkles, type LucideIcon } from 'lucide-react'
import type { HealthCheckPoint } from '@/lib/navhub-api/collections'

/** 分面图标与健康趋势折线（自 site-detail-view.tsx 拆分，行数棘轮治理）。 */
export const FACET_ICONS: Record<string, LucideIcon> = {
  pricing: DollarSign,
  platform: Laptop,
  form: Box,
  language: Globe,
  scene: Sparkles,
}

export function HealthSparkline({ checks }: { checks: HealthCheckPoint[] }) {
  if (checks.length < 2) return null
  const width = 120
  const height = 32
  const stepX = width / (checks.length - 1)
  const okY = 5
  const badY = height - 5
  const linePath =
    'M' + checks.map((c, i) => `${(i * stepX).toFixed(1)},${c.ok ? okY : badY}`).join(' L')
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="inline-block align-middle"
      role="img"
      aria-label={`最近 ${checks.length} 次巡检，${checks.filter((c) => c.ok).length} 次正常`}
    >
      <path d={linePath} fill="none" stroke="currentColor" strokeWidth={1.5} className="text-muted-foreground" />
      {checks.map((c, i) => (
        <circle key={i} cx={i * stepX} cy={c.ok ? okY : badY} r={2} fill={c.ok ? '#10b981' : '#f59e0b'} />
      ))}
    </svg>
  )
}
