'use client'

/**
 * `?elder=` 深链落库（Phase B，与 prepaint 脚本 Phase A 同批落地，缺一不可）：
 * 水合后运行一次，读到合法 `?elder=1` / `?elder=0` 即调现成 setElderMode
 * 持久化到 localStorage 并发事件；非法值忽略。首屏视觉由 Phase A 在解析期
 * 已落好，这里只做持久化与事件同步，不碰视觉。
 * 内部用 window.location.search 直读，不用 useSearchParams（后者有 Suspense
 * 与动态化包袱，重蹈 /hot 覆辙）；不读 cookies()/headers()，首页保持 ISR。
 */

import { useEffect } from 'react'
import { parseElderDeepLink, setElderMode } from '@/lib/elder-mode'

export function ElderModeDeepLink() {
  useEffect(() => {
    try {
      const target = parseElderDeepLink(window.location.search)
      if (target !== null) setElderMode(target)
    } catch {
      /* 读参失败时沿用 localStorage，不炸水合 */
    }
  }, [])

  return null
}
