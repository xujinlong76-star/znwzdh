'use client'

import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'

export function formatDurationMs(value: unknown) { return String(value) + ' ms' }

export default function DurationChart({ runs }: { runs: { run: string; ms: number }[] }) {
  return (
    <div className="h-64 min-w-0" aria-hidden="true">
      <ResponsiveContainer width="100%" height="100%" minWidth={0}>
        <BarChart data={runs} margin={{ top: 8, right: 12, bottom: 4, left: 4 }}>
          <XAxis dataKey="run" tick={false} />
          <YAxis width={54} unit="ms" tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }} />
          <Tooltip formatter={formatDurationMs} />
          <Bar dataKey="ms" name="执行耗时" fill="var(--primary)" maxBarSize={38} isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
}
