'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowRight, Flame, X } from 'lucide-react'
import { hubGet } from '@/lib/navhub-api/core'
import { isBriefFresh, sanitizeUserCopy } from '@/lib/homepage-slim'
import { humanizeBriefOpening } from '@/lib/brief-copy'
import { readRaw, writeRaw } from '@/lib/browser-storage'
import type { HubBrief } from '@/lib/server/brief'

const DISMISS_KEY = 'navhub:brief-capsule-dismissed'

/**
 * 简报胶囊（方案 C 收缩，2026-12-12；William 22:26 令再收紧）：
 * 快讯内容不在首页出现——首页正文已移除本胶囊挂载，完整版在
 * 「今日简报」二级页 /brief（顶栏「更多」→今日简报/快讯可达）；
 * 本组件仅保留在用户主动打开的今日中心小窗简报页签内，单行可关闭。
 * 48h 新鲜度熔断——简报超 48h 未更新自动隐藏，绝不挂「过期内容」
 * 类提示。取不到/全空同样不渲染，不编假简报。
 */
export function HomeBriefStrip() {
  const [brief, setBrief] = useState<HubBrief | null>(null)
  const [dismissed, setDismissed] = useState(false)

  useEffect(() => {
    let cancelled = false
    hubGet<HubBrief>('/api/brief/today')
      .then((data) => {
        if (cancelled || !data) return
        if (!isBriefFresh(data.date)) return
        // 存储不可用时 readRaw 回 null，照常显示，关闭仅本页生效
        if (readRaw(DISMISS_KEY) === data.date) return
        setBrief(data)
      })
      .catch(() => {
        /* 取不到简报时整条不渲染，不编假简报 */
      })
    return () => {
      cancelled = true
    }
  }, [])

  if (!brief || dismissed) return null
  const headline = sanitizeUserCopy(humanizeBriefOpening(brief.opening || brief.hotPicks[0]?.title || ''))
  if (!headline && brief.newSites.length === 0) return null

  const dismiss = () => {
    setDismissed(true)
    writeRaw(DISMISS_KEY, brief.date) // 存储不可用时仅本页关闭
  }

  return (
    <div className="mx-auto w-full max-w-[1600px] px-3 pt-2 sm:px-5">
      <div className="flex min-h-9 items-center gap-2 rounded-full border border-border/60 bg-card/80 py-1 pl-3 pr-1.5 text-xs">
        <span className="inline-flex shrink-0 items-center gap-1 font-semibold text-foreground">
          <Flame className="h-3.5 w-3.5 text-orange-500" aria-hidden />
          今日简报
        </span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{headline}</span>
        <Link
          href="/brief"
          className="inline-flex min-h-11 shrink-0 items-center gap-0.5 px-1 font-medium text-primary hover:underline"
        >
          看简报 <ArrowRight className="h-3.5 w-3.5" aria-hidden />
        </Link>
        <button
          type="button"
          onClick={dismiss}
          aria-label="关闭今日简报"
          className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground cursor-pointer"
        >
          <X className="h-3.5 w-3.5" aria-hidden />
        </button>
      </div>
    </div>
  )
}
