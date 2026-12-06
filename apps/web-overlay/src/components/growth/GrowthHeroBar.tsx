'use client'

/**
 * 成长总览 Hero 栏（B 线，/me/growth）。
 *
 * 口径（最终裁决，已定）：
 * - 进度为累计口径：progressPct = currentXp / nextLevel.requiredXp（成长页现为段内口径，
 *   此处改动仅展示层，growth.ts 结算不动）。
 * - 任务奖励固定、不吃倍率；倍率只放大使用类经验与专注浏览（裁决 1）——本组件不展示
 *   任何“任务实得 = 基础 × 倍率”的数字；专注达成态的 +{focusRewardXp} XP 由组装线按
 *   真实倍率计算传入，不得写死。
 * - 精简态为 56px 单行条（h-14；64px 为上限、56px 为目标形态）。
 * - 等级阶梯保留 main 16 级，Lv.16 为满级（nextLevel 为 null 时 MAX 态）。
 * - 权益文案唯一来源：levelConfigs.json + formatLevelPerks()，本文件不手写权益文案。
 *
 * E 线压缩（2026-11-30，ISSUES-1：实测 216.5px > 196px 上限）：只收紧留白与
 * 字号，不删任何内容——外层 p-4/lg:p-5 → p-3/lg:py-3、头像 56→48px、
 * KPI 卡 py-2→py-1.5、7 天行 py-1.5→py-1、列间距 gap-3→gap-2；四项 KPI、
 * 进度条与「还差 X XP」行、近 7 天行、临门 CTA、56px 精简态全部保留。
 * 第二轮收紧（同日，首轮压后实测 182.5px 仍高于 148–164px 目标）：
 * 外层 lg:py-3→lg:py-2.5、KPI 卡 py-1.5→py-1、网格 gap-1.5→gap-1、
 * 右列 gap-2→gap-1.5、7 天行 py-1→py-0.5；内容一行未删。
 *
 * 色彩（no-raw-palette 门禁）：派单骨架的 orange/emerald 调色板类按仓库语义 Token
 * 1:1 映射——orange 系 → pinned 系（--pinned 即 amber-500，成长页既有强调色，见
 * growth-panel.tsx 的 amber 用法；用法见 navigation-card.tsx 的 bg-pinned/10 +
 * text-pinned-foreground），emerald 系 → success 系；slate 灰阶与 bg-white 不在
 * 该守卫范围内，保持原样。视觉意图与骨架一致，未改布局与文案。
 */
import { useState } from 'react'
import type { GrowthMetrics, LevelConfig, TaskItem } from '../../lib/growth.types'
import { safeHref } from '../../lib/safe-url'
import { formatLevelPerks, formatQuickUpgradeCta } from '../../lib/growthCopy'

interface GrowthHeroBarProps {
  compact?: boolean
  currentLevel: LevelConfig
  nextLevel: LevelConfig | null
  currentXp: number
  metrics: GrowthMetrics
  quickLevelUpTask?: TaskItem
  onExpandHeatmap?: () => void
}

export function GrowthHeroBar({
  compact = false,
  currentLevel,
  nextLevel,
  currentXp,
  metrics,
  quickLevelUpTask,
  onExpandHeatmap,
}: GrowthHeroBarProps) {
  const [showPerks, setShowPerks] = useState(false)

  const remainingXp = nextLevel ? Math.max(0, nextLevel.requiredXp - currentXp) : 0
  const progressPct = nextLevel
    ? Math.min(100, Math.round((currentXp / nextLevel.requiredXp) * 100))
    : 100
  const isFocusDone = metrics.focusMinutes >= metrics.focusGoalMinutes
  const shouldShowQuickCta =
    nextLevel !== null && remainingXp > 0 && remainingXp <= 30 && Boolean(quickLevelUpTask)

  if (compact) {
    return (
      <section
        data-testid="growth-hero-compact"
        className="flex h-14 items-center justify-between rounded-2xl border border-slate-200 bg-white px-4 shadow-xs"
      >
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-full bg-pinned/15 text-sm">🐱</div>
          <span className="text-sm font-semibold text-slate-900">
            Lv.{currentLevel.level} {currentLevel.title}
          </span>
          <div className="hidden w-36 items-center gap-2 sm:flex">
            <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100">
              <div className="h-full rounded-full bg-pinned transition-all" style={{ width: `${progressPct}%` }} />
            </div>
            <span className="text-xs text-slate-500">
              {nextLevel ? `${currentXp}/${nextLevel.requiredXp} XP` : `MAX · ${currentXp} XP`}
            </span>
          </div>
        </div>
        {nextLevel ? (
          <span className="text-xs text-slate-500">
            距 Lv.{nextLevel.level} 还差 <strong className="text-pinned-foreground">{remainingXp} XP</strong>
          </span>
        ) : (
          <span className="text-xs font-medium text-pinned-foreground">已满级 · Lv.16</span>
        )}
      </section>
    )
  }

  return (
    <section
      data-testid="growth-hero-bar"
      className="rounded-2xl border border-slate-200 bg-white p-3 shadow-xs lg:px-4 lg:py-2.5"
    >
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:items-center lg:gap-6">
        <div className="flex flex-col gap-2 lg:col-span-7">
          <div className="flex items-start gap-3.5">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-pinned/10 text-xl ring-1 ring-pinned/30">🐱</div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="rounded-md bg-pinned px-2 py-0.5 text-xs font-bold text-white">Lv.{currentLevel.level}</span>
                  <h1 className="text-base font-bold text-slate-900">{currentLevel.title}</h1>
                </div>
                <span className="text-xs font-medium text-slate-500">
                  {nextLevel ? `${currentXp} / ${nextLevel.requiredXp} XP` : `MAX · ${currentXp} XP`}
                </span>
              </div>
              <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-100">
                <div className="h-full rounded-full bg-gradient-to-r from-pinned/80 to-pinned transition-all" style={{ width: `${progressPct}%` }} />
              </div>
              {nextLevel && (
                <div className="relative mt-1.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <p className="text-slate-600">
                    还差 <strong className="text-pinned-foreground">{remainingXp} XP</strong> 升至 Lv.{nextLevel.level}「{nextLevel.title}」
                  </p>
                  <button
                    type="button"
                    aria-expanded={showPerks}
                    onClick={() => setShowPerks((v) => !v)}
                    className="font-medium text-slate-500 underline-offset-2 hover:text-slate-900 hover:underline"
                  >
                    Lv.{nextLevel.level} 权益预览 {showPerks ? '▴' : '▾'}
                  </button>
                  {showPerks && (
                    <div role="dialog" className="absolute right-0 top-6 z-20 w-72 rounded-xl border border-slate-200 bg-white p-3 text-xs shadow-lg">
                      <p className="font-semibold text-slate-900">Lv.{nextLevel.level}「{nextLevel.title}」解锁权益</p>
                      <ul className="mt-1.5 space-y-1 text-slate-600">
                        {formatLevelPerks(nextLevel).map((perk) => (
                          <li key={perk}>• {perk}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
          {shouldShowQuickCta && quickLevelUpTask && nextLevel && (
            <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-center sm:justify-between rounded-xl bg-pinned/10 px-3 py-1.5 ring-1 ring-pinned/30">
              <span className="text-xs text-pinned-foreground">做完 <strong>{quickLevelUpTask.title}</strong> 即可加速升级</span>
              <a href={safeHref(quickLevelUpTask.href)} className="inline-flex items-center justify-center rounded-lg bg-pinned px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-pinned/90">
                {formatQuickUpgradeCta(remainingXp, quickLevelUpTask.ctaLabel.replace(/ →$/, ''))}
              </a>
            </div>
          )}
        </div>
        <div className="flex flex-col gap-1.5 border-t border-slate-100 pt-3 lg:col-span-5 lg:border-l lg:border-t-0 lg:pl-6 lg:pt-0">
          <div className="grid grid-cols-2 gap-1">
            <div className="rounded-xl bg-slate-50 px-3 py-1">
              <div className="text-[11px] text-slate-500">今日获得</div>
              <div className="mt-0.5 text-sm font-bold text-slate-900">
                +{metrics.todayXp}
                <span className="text-xs font-normal text-slate-400"> / {metrics.dailyXpCap} XP</span>
              </div>
              <div className="mt-0.5 truncate text-[10px] text-slate-400">
                {metrics.todayXp >= metrics.dailyXpCap ? '今日已满格 ✓' : `差 ${metrics.dailyXpCap - metrics.todayXp} XP 达成「满格一天」`}
              </div>
            </div>
            <div className={`rounded-xl px-3 py-1 ${isFocusDone ? 'bg-success/10 ring-1 ring-success/30' : 'bg-slate-50'}`}>
              <div className="flex items-center justify-between text-[11px]">
                <span className={isFocusDone ? 'text-success-foreground' : 'text-slate-500'}>专注浏览</span>
                {isFocusDone && <span className="font-medium text-success-foreground">+{metrics.focusRewardXp} XP ✓</span>}
              </div>
              <div className={`mt-0.5 text-sm font-bold ${isFocusDone ? 'text-success-foreground' : 'text-slate-900'}`}>
                {metrics.focusMinutes}/{metrics.focusGoalMinutes} 分钟
              </div>
              {!isFocusDone && <div className="mt-0.5 truncate text-[10px] text-slate-400">满 {metrics.focusGoalMinutes} 分钟得 +{metrics.focusRewardXp} XP</div>}
            </div>
            <div className="rounded-xl bg-slate-50 px-3 py-1">
              <div className="text-[11px] text-slate-500">当前倍率</div>
              <div className="mt-0.5 flex items-baseline gap-1.5">
                <span className="text-sm font-bold text-slate-900">×{metrics.multiplier}</span>
                <span className="truncate text-[10px] text-slate-400">{metrics.nextMultiplierHint}</span>
              </div>
            </div>
            <div className="rounded-xl bg-slate-50 px-3 py-1">
              <div className="text-[11px] text-slate-500">冻结卡</div>
              <div className="mt-0.5 flex items-baseline gap-1.5">
                <span className="text-sm font-bold text-slate-900">{metrics.freezeCards} 张</span>
                <span className="truncate text-[10px] text-slate-400">{metrics.freezeCardHint}</span>
              </div>
            </div>
          </div>
          <div className="flex items-center justify-between rounded-xl bg-slate-50/70 px-3 py-0.5">
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-medium text-slate-500">近 7 天</span>
              <div className="flex items-center gap-1">
                {metrics.recent7Days.map((d) => (
                  <span key={d.dateLabel} title={`${d.dateLabel}: ${d.active ? '已活跃' : '未活跃'}`} className={`h-2.5 w-2.5 rounded-full ${d.active ? 'bg-pinned' : 'bg-slate-200'}`} />
                ))}
              </div>
            </div>
            {onExpandHeatmap && (
              <button type="button" onClick={onExpandHeatmap} className="text-[11px] font-medium text-slate-500 hover:text-slate-900">近 4 周日历 →</button>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}
