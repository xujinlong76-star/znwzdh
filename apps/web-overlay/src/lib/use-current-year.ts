'use client'

import { useEffect, useState } from 'react'

/**
 * 版权年份：SSR 用服务端站点视图年份占位，挂载后校正为访客本机年份。
 * 服务端 'use cache' 年份在跨年或旧构建缓存下会滞留旧年（58q8 巡检
 * 实测页脚 ©2025），本机年份是唯一不会过期的口径。
 */
export function useCurrentYear(serverYear?: number): number | undefined {
  const [year, setYear] = useState(serverYear)
  useEffect(() => {
    setYear(new Date().getFullYear())
  }, [])
  return year
}
