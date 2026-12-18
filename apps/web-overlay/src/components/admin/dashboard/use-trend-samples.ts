'use client'

import { useEffect, useRef, useState } from 'react'

/**
 * 本次会话真实采样序列（D-01）：值变化时追加一个点，上限 48。
 * 中枢不提供这些 KPI 的历史序列，趋势线只能来自页面打开后的真实观测；
 * 不足 2 点时 Sparkline 显占位。
 * 从 AdminDashboardClient 拆出（行数棘轮巨石只降不升）。
 */
export function useTrendSamples(value: number | null | undefined): number[] {
  const samplesRef = useRef<number[]>([])
  const [, setTick] = useState(0)
  useEffect(() => {
    if (value === null || value === undefined || !Number.isFinite(value)) return
    const arr = samplesRef.current
    if (arr.length === 0 || arr[arr.length - 1] !== value) {
      arr.push(value)
      if (arr.length > 48) arr.shift()
      setTick((t) => t + 1)
    }
  }, [value])
  return samplesRef.current
}
