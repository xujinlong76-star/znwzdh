'use client'

/**
 * 成长迷你条（C 档）：概览只留这一条——当前等级、总经验、今日所得、连胜，
 * 点进去是独立的成长页 /me/growth。只读本机成长档案，不触发任何成长动作
 * （赛季到访、新手链等信号只在成长页挂载时记）。
 */
import Link from 'next/link'
import { Cat, Flame, Snowflake } from 'lucide-react'
import { currentStreak, levelProgress, todayXp, type GrowthProfile } from '@/lib/growth'

export function GrowthMiniStrip({ profile }: { profile: GrowthProfile | null }) {
  if (!profile) {
    return (
      <section aria-label="我的成长" className="rounded-2xl border border-border/70 bg-card/60 p-4">
        <p className="text-sm text-muted-foreground">正在加载本机成长档案…</p>
      </section>
    )
  }

  const lp = levelProgress(profile.totalXp)
  const streak = currentStreak(profile)

  return (
    <section aria-label="我的成长" className="rounded-2xl border border-border/70 bg-card/60 p-4">
      <Link
        href="/me/growth"
        className="group flex items-center gap-3 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
      >
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-primary/10">
          <Cat className="h-5 w-5 text-primary" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold">
            Lv.{lp.level} · {lp.title}
          </span>
          <span className="mt-0.5 block text-xs text-muted-foreground">
            总经验 {profile.totalXp} · 今日 +{todayXp(profile)}
          </span>
          <span
            className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-valuenow={Math.round(lp.progress * 100)}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="升级进度"
          >
            <span
              className="block h-full rounded-full bg-primary transition-all"
              style={{ width: `${Math.round(lp.progress * 100)}%` }}
            />
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
          <Flame className="h-3.5 w-3.5 text-orange-500" aria-hidden />
          {streak} 天
          <Snowflake className="h-3.5 w-3.5 text-sky-500" aria-hidden />
          {profile.freezeCards}
        </span>
        <span className="shrink-0 text-xs font-medium text-primary">查看成长</span>
      </Link>
    </section>
  )
}
