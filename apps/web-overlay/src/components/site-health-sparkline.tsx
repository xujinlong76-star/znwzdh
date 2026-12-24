'use client'

import type { HealthCheckPoint } from '@/lib/navhub-api/collections'

/**
 * 健康历史 sparkline：把最近 N 次巡检画成一条折线。
 * ok=true 的点画在顶部（绿），false 画在底部（琥珀）。
 * 少于 2 个点不渲染（单点画不出趋势，反而会让人误以为有数据）。
 */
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
