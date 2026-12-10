'use client'

/**
 * 用户中心「我的成长」面板（2026-11-30 组装线重组）：
 *  1. 顶部改为 GrowthHeroBar（累计口径进度；切非默认 Tab 时 compact 56px 单行条）；
 *  2. 里程碑预告大卡已删，升级提示只剩 Hero 内一行 +「权益预览」浮层；
 *  3. 二级 Tab 改为下划线式；任务 Tab 挂载 TodayAndTasksView（真实数据接线）；
 *  4. 赛季 / 徽章 / 图鉴三页原样接回已有实现；全清宝箱开箱条保留在任务 Tab 内，
 *     接住 /me 与 growth-tracker 的 `?openChest=1` 回流。
 *  5. 口径（最终裁决）：任务奖励固定、不吃倍率；倍率只放大使用类经验与专注浏览；
 *     等级阶梯保留 main 16 级（levelConfigs.json 与 growth.ts LEVELS 同源）。
 */

import { useCallback, useEffect, useRef, useState, type ComponentType, type KeyboardEvent, type ReactNode } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import {
  Award,
  Bell,
  CheckCircle2,
  Circle,
  Compass,
  Crown,
  Fish,
  Gift,
  ListChecks,
  PawPrint,
  Sparkles,
  Trophy,
  X,
} from 'lucide-react'
import {
  CATEGORY_NEW_XP,
  CHEST_FIXED_XP,
  DAILY_FIRST_XP,
  DAILY_TASK_XP,
  DAILY_VISIT_XP,
  EARNBACK_MIN_STREAK,
  EARNBACK_WINDOW_MS,
  FEATURE_FIRST_EVER_XP,
  FEATURE_META,
  FREEZE_CAP_HIGH,
  FREEZE_CAP_HIGH_LEVEL,
  FREEZE_CAP_LOW,
  GROWTH_UPDATED_EVENT,
  HOMEPAGE_CLAIM_XP,
  IDENTITY_TIER,
  IDLE_DAILY_CAP_MINUTES,
  IDLE_DEEP_CAP_MINUTES,
  IDLE_XP_PER_MINUTE,
  MULTIPLIER_CAP,
  PWA_CLAIM_XP,
  REPEAT_LIMIT,
  REPEAT_XP,
  STREAK_BONUS_CAP,
  STREAK_BONUS_STEP,
  STREAK_BONUS_STEP_DAYS,
  USAGE_DAILY_CAP,
  availableIdleBoxes,
  currentMultiplier,
  currentStreak,
  dailyTaskStatus,
  deriveBadges,
  dismissNoticeAction,
  heatmapCells,
  loadGrowthProfile,
  markRookiePanelSeenAction,
  openDailyChestAction,
  recordSeasonZoneVisitAction,
  rookieStatus,
  streakBonus,
  todayIdleMinutes,
  todayXp,
  weeklyTaskStatus,
  type GrowthFeature,
  type GrowthProfile,
} from '@/lib/growth'
import { trackGrowthEvent } from '@/lib/growth-analytics'
import { IDLE_PLAYABLE_PERKS, getIdlePerkStatuses, getIdleStage } from '@/lib/idle-perks'
import { BadgeIcon } from '@/components/user-center/badge-icon'
import { HomepageGuideCard } from '@/components/growth/homepage-guide'
import { GrowthHeroBar } from '@/components/growth/GrowthHeroBar'
import { GrowthSeasonPanel } from '@/components/growth/growth-season-panel'
import { TodayAndTasksView } from '@/components/growth/TodayAndTasksView'
import { taskAction } from '@/components/growth/task-actions'
import levelConfigs from '@/config/levelConfigs.json'
import type { GrowthMetrics, HeatmapCell, LevelConfig, OnboardingDayNode, TaskItem } from '@/lib/growth.types'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

/**
 * 挂机乐园组件由 growth-panel-lazy 以同级 dynamic 注入，不在本文件内再套一层
 * next/dynamic：嵌套 dynamic（dynamic 载入的模块里再 dynamic）在 Turbopack dev
 * 下会让 react-loadable-manifest 记录的 chunk 哈希与实际产物不一致（实测
 * manifest 指 10ym32jjh-1to、产物是 1forxccb3zqwr），浏览器请求旧哈希恒 404，
 * responsive-matrix 的「无静态资源 404」守卫因此判红。注入后两条 dynamic
 * 同级、各自独立成 chunk，懒加载语义不变。
 */
export type IdlePlaygroundComponent = ComponentType<{
  profile: GrowthProfile
  onProfileChange: (next: GrowthProfile) => void
}>

const TIER_ICONS = { paw: PawPrint, bell: Bell, fish: Fish, crown: Crown } as const

// 「今日与任务」Tab 的 id 是 tasks（内容区与 compact 判定同用）：曾误用 today
// 作默认态而 Tab 列表里是 tasks，点回该 Tab 后内容区空白、Hero 不恢复（round9 实证）
type GrowthTabId = 'tasks' | 'idle' | 'season' | 'badges' | 'guide'
type BadgeFilter = 'all' | 'earned' | 'locked'

/** 按累计 XP 从 levelConfigs.json 解析当前/下一级（唯一等级数据源，不另抄阈值与头衔）。 */
function resolveLevel(totalXp: number): { currentLevel: LevelConfig; nextLevel: LevelConfig | null } {
  const sorted = [...levelConfigs].sort((a, b) => a.requiredXp - b.requiredXp)
  let currentLevel = sorted[0] as LevelConfig
  let nextLevel: LevelConfig | null = null
  for (const cfg of sorted) {
    if (totalXp >= cfg.requiredXp) currentLevel = cfg
    else {
      nextLevel = cfg
      break
    }
  }
  return { currentLevel, nextLevel }
}

/** 任务联动轨道（C 线映射表；优先级新手一周 > 本周任务 > 赛季/成就，数组顺序即主轨顺序）。 */
const TASK_TRACKS: Record<string, string[]> = {
  'sh-brief': ['新手第1天', '本周任务'],
  'sh-sites': ['新手第1天'],
  'sh-hot': [],
  'core-ai-find': ['新手第2天'],
  'core-search': [],
  'core-drama-progress': ['新手第5天', '本周任务'],
  'core-drama-new': ['新手第4天'],
  'st-fav': ['新手第1天', '新手第5天', '本周任务'],
  'st-cat': ['新手第4天', '本周任务'],
  'st-custom': [],
  w1: ['新手第7天'],
  w2: ['新手第4天', '新手第7天'],
  w3: ['新手第1天', '新手第5天', '新手第7天'],
  w4: ['新手第7天'],
  w5: ['新手第7天'],
}

/**
 * 新手链中 task-actions.ts 无直达目标的三天：
 * d3 设为首页是面板内动作（经 ?tab=guide 切到图鉴 Tab 看设置向导）；
 * d6 看档案就是本页本身；d7 的宝箱入口在今日任务卡（页内锚点）。
 */
const ONBOARDING_FALLBACK: Record<string, { href: string; cta: string }> = {
  d3: { href: '/me/growth?tab=guide', cta: '查看设置向导 →' },
  d6: { href: '/me/growth', cta: '正在查看 →' },
  d7: { href: '#daily-tasks', cta: '去做今日任务 →' },
}

/** 近 4 周热力格：强度档沿用 GrowthHeatmap 的 XP 分段（<40 / <90），有点亮态即不落灰。 */
function toViewHeatmapCells(
  raw: Array<{ key: string; xp: number; state: string | null }>,
): HeatmapCell[] {
  return raw.map((c) => {
    const month = Number(c.key.slice(5, 7))
    const day = Number(c.key.slice(8, 10))
    const active = c.xp > 0 || c.state === 'lit' || c.state === 'frozen' || c.state === 'rescued'
    const level: HeatmapCell['level'] = !active ? 0 : c.xp < 40 ? 1 : c.xp < 90 ? 2 : 3
    return {
      isoDate: c.key,
      dayOfMonth: day,
      ...(day === 1 ? { monthLabel: `${month}/${day}` } : {}),
      level,
    }
  })
}

/** 热力月份锚点：由真实日期算出，跨月时写成起止区间。 */
function heatmapMonthRangeOf(raw: Array<{ key: string }>): string {
  const first = raw[0]?.key
  const last = raw[raw.length - 1]?.key
  if (!first || !last) return ''
  const fy = Number(first.slice(0, 4))
  const fm = Number(first.slice(5, 7))
  const ly = Number(last.slice(0, 4))
  const lm = Number(last.slice(5, 7))
  if (fy === ly && fm === lm) return `${ly}年${lm}月`
  if (fy === ly) return `${fy}年${fm}–${lm}月`
  return `${fy}年${fm}月–${ly}年${lm}月`
}

/** 无障碍指标说明触发器：同时支持鼠标 Hover 与键盘 Focus/Enter，不依赖纯悬停 */
function MetricHelpTip({
  label,
  content,
}: {
  label: string
  content: ReactNode
}) {
  return (
    <Tooltip delayDuration={150}>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-border/80 bg-background/80 text-[10px] font-semibold leading-none text-muted-foreground transition-colors hover:border-amber-500/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          ?
        </button>
      </TooltipTrigger>
      <TooltipContent
        side="top"
        align="center"
        className="max-w-[260px] rounded-xl border border-border/80 bg-popover px-3 py-2 text-[11px] leading-relaxed text-popover-foreground shadow-md"
      >
        {content}
      </TooltipContent>
    </Tooltip>
  )
}

/**
 * 成长面板：任务、挂机、赛季、徽章与引导五页签。
 * @returns 成长面板
 */
export function GrowthPanel({ IdlePlayground }: { IdlePlayground: IdlePlaygroundComponent }) {
  const searchParams = useSearchParams()
  const [profile, setProfile] = useState<GrowthProfile | null>(null)
  const [activeTab, setActiveTab] = useState<GrowthTabId>('tasks')
  const [badgeFilter, setBadgeFilter] = useState<BadgeFilter>('all')
  const [autoOpenChestToken, setAutoOpenChestToken] = useState<number>(0)
  const [chestMsg, setChestMsg] = useState<string | null>(null)
  const heatmapRef = useRef<HTMLDivElement | null>(null)

  const refresh = useCallback(() => setProfile(loadGrowthProfile()), [])

  useEffect(() => {
    void Promise.resolve().then(() => {
      refresh()
      // 赛季任务 S1 的信号：打开成长页 = 到访赛季专区；新手链 D6：看过自己的档案
      recordSeasonZoneVisitAction()
      markRookiePanelSeenAction()
      trackGrowthEvent('growth_card_view')
    })
    window.addEventListener(GROWTH_UPDATED_EVENT, refresh)
    return () => window.removeEventListener(GROWTH_UPDATED_EVENT, refresh)
  }, [refresh])

  // 跨页全清宝箱 / 挂机解锁回流闭环：识别 ?openChest=1 或 ?tab=idle 后切至对应页签
  useEffect(() => {
    const openChest = searchParams?.get('openChest') === '1'
    const tabParam = searchParams?.get('tab')
    if (!openChest && tabParam !== 'idle') return
    if (openChest) {
      setActiveTab('tasks')
      setAutoOpenChestToken((t) => t + 1)
    } else if (tabParam === 'idle') {
      setActiveTab('idle')
    }
    try {
      const url = new URL(window.location.href)
      url.searchParams.delete('openChest')
      url.searchParams.delete('tab')
      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash)
    } catch {
      // 忽略 history 限制
    }
  }, [searchParams])

  // 成长面板页签键盘漫游：左右切换、Home/End 跳两端
  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const order: GrowthTabId[] = ['tasks', 'idle', 'season', 'badges', 'guide']
    const idx = order.indexOf(activeTab)
    let next = -1
    if (event.key === 'ArrowRight') next = (idx + 1) % order.length
    else if (event.key === 'ArrowLeft') next = (idx - 1 + order.length) % order.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = order.length - 1
    else return
    event.preventDefault()
    const nextTab = order[next]
    setActiveTab(nextTab)
    const btn = event.currentTarget.querySelector<HTMLButtonElement>(`[data-growth-tab="${nextTab}"]`)
    btn?.focus()
  }

  // 全清宝箱开箱（文案与 growth-tasks.tsx 的开箱结果一致；开箱后档案变更经 GROWTH_UPDATED_EVENT 回流刷新）
  const openChest = useCallback(() => {
    const { result } = openDailyChestAction()
    if (!result.ok) {
      setChestMsg('宝箱还没攒满：把今天的 3 件事都做完就能开。')
      return
    }
    if (result.gotCard) setChestMsg(`开出来了：固定 +${result.fixedXp} 经验，还有一张冻结卡，已经放进你的口袋。`)
    else if (result.tier === 'card') setChestMsg(`开出来了：固定 +${result.fixedXp} 经验，冻结卡口袋满了，换成 +${result.bonusXp} 经验。`)
    else setChestMsg(`开出来了：固定 +${result.fixedXp} 经验，另加 +${result.bonusXp} 经验。`)
  }, [])

  // 跨页回流自动开箱（?openChest=1）
  const chestAvailableForAutoOpen = profile ? dailyTaskStatus(profile).chestAvailable : false
  useEffect(() => {
    if (autoOpenChestToken <= 0) return
    if (chestAvailableForAutoOpen) {
      openChest()
    }
  }, [autoOpenChestToken, chestAvailableForAutoOpen, openChest])

  // Hero 展开热力图：热力图只在 today Tab 渲染，先切 Tab、等一帧后再滚动定位
  const handleExpandHeatmap = useCallback(() => {
    setActiveTab('tasks')
    window.setTimeout(() => {
      heatmapRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    }, 60)
  }, [])

  if (!profile) {
    return (
      <section className="rounded-2xl border border-border/70 bg-card/75 p-4 shadow-xs sm:p-5" aria-label="我的成长">
        <p className="text-sm text-muted-foreground">正在加载本机成长档案…</p>
      </section>
    )
  }

  const { currentLevel, nextLevel } = resolveLevel(profile.totalXp)
  const badges = deriveBadges(profile)
  const earnedBadges = badges.filter((b) => b.earned).length
  const lockedBadges = badges.length - earnedBadges
  const sortedBadges = [...badges].sort((a, b) => Number(b.earned) - Number(a.earned))
  const visibleBadges =
    badgeFilter === 'earned'
      ? sortedBadges.filter((b) => b.earned)
      : badgeFilter === 'locked'
        ? sortedBadges.filter((b) => !b.earned)
        : sortedBadges

  const streak = currentStreak(profile)
  const mult = currentMultiplier(profile)
  const bonus = streakBonus(profile)
  const idleToday = todayIdleMinutes(profile)
  const idleStage = getIdleStage(idleToday)
  const idleBoxes = availableIdleBoxes(profile)
  const unlockedPerks = getIdlePerkStatuses(profile.idleTotalMinutes ?? 0).filter((p) => p.unlocked).length
  const featureIds = Object.keys(FEATURE_META) as GrowthFeature[]
  const usedFeaturesCount = featureIds.filter((id) => (profile.features[id]?.count ?? 0) > 0).length
  const freezeCap = currentLevel.level >= FREEZE_CAP_HIGH_LEVEL ? FREEZE_CAP_HIGH : FREEZE_CAP_LOW
  const earnbackHoursLeft = profile.earnBack
    ? Math.max(0, Math.round((new Date(profile.earnBack.deadline).getTime() - Date.now()) / 3600000))
    : 0

  // ---- 任务 Tab 的真实数据（daily / weekly / rookie 均取 growth.ts 状态派生）----
  const daily = dailyTaskStatus(profile)
  const dailyTasks: TaskItem[] = daily.slots.map((s) => {
    const action = taskAction(s.id)
    return {
      id: s.id,
      title: s.title,
      description: s.hint,
      current: s.done ? 1 : 0,
      target: 1,
      baseXp: DAILY_TASK_XP,
      completed: s.done,
      href: action?.href ?? '/',
      ctaLabel: action?.cta ?? '去看看 →',
      tracks: TASK_TRACKS[s.id] ?? [],
    }
  })
  const weekly = weeklyTaskStatus(profile)
  const weeklyTasks: TaskItem[] = weekly.map((t) => {
    const action = taskAction(t.id)
    return {
      id: t.id,
      title: t.title,
      current: t.current,
      target: t.target,
      baseXp: t.xp,
      completed: t.done,
      href: action?.href ?? '/',
      ctaLabel: action?.cta ?? '去看看 →',
      tracks: TASK_TRACKS[t.id] ?? [],
    }
  })
  const rookie = rookieStatus(profile)
  const onboardingNodes: OnboardingDayNode[] = rookie.tasks.map((t) => {
    const action = taskAction(t.id)
    const fallback = ONBOARDING_FALLBACK[t.id]
    return {
      day: t.day,
      title: t.title,
      completed: t.done,
      href: action?.href ?? fallback?.href ?? '/',
      ctaLabel: action?.cta ?? fallback?.cta ?? '去看看 →',
    }
  })

  // ---- Hero 指标（全部取真实值；dailyXpCap 与「满格一天」同口径，取 w5 本身的目标值）----
  const w1 = weekly.find((t) => t.id === 'w1')
  const w5 = weekly.find((t) => t.id === 'w5')
  const nextStepDay = (Math.floor(streak / STREAK_BONUS_STEP_DAYS) + 1) * STREAK_BONUS_STEP_DAYS
  const nextMult = Math.min(MULTIPLIER_CAP, Math.round((mult + STREAK_BONUS_STEP) * 10) / 10)
  const metrics: GrowthMetrics = {
    todayXp: todayXp(profile),
    dailyXpCap: w5?.target ?? 0,
    focusMinutes: idleToday,
    focusGoalMinutes: IDLE_DAILY_CAP_MINUTES,
    // 专注结算公式与 awardIdleMinute 一致：每分钟入账 floor(1 分钟 × 当前倍率)，
    // 满额奖励 = 每日专注上限分钟数 × 每分钟实得（倍率不足进位时不虚增）。
    focusRewardXp: IDLE_DAILY_CAP_MINUTES * Math.floor(IDLE_XP_PER_MINUTE * mult),
    multiplier: mult,
    // 连胜阶梯下一档真实可达时才给提示；已封顶则留空省略。
    nextMultiplierHint:
      bonus >= STREAK_BONUS_CAP || mult >= MULTIPLIER_CAP
        ? ''
        : `连访 ${nextStepDay} 天升 ×${nextMult.toFixed(1)}`,
    freezeCards: profile.freezeCards,
    // 冻结卡未满且「五日同行」未完成时，提示该真实获取途径；否则留空省略。
    freezeCardHint:
      profile.freezeCards >= freezeCap || (w1 && w1.done) ? '' : '完成「五日同行」送 1 张',
    recent7Days: heatmapCells(profile, new Date(), 1).map((c) => ({
      dateLabel: `${Number(c.key.slice(5, 7))}/${Number(c.key.slice(8, 10))}`,
      active: c.xp > 0 || c.state === 'lit' || c.state === 'frozen' || c.state === 'rescued',
    })),
  }

  const quickLevelUpTask = dailyTasks.find((t) => !t.completed)
  const rawHeatCells = heatmapCells(profile, new Date(), 4)
  const heatCells = toViewHeatmapCells(rawHeatCells)
  const heatMonthRange = heatmapMonthRangeOf(rawHeatCells)
  // E 线 16 周展开（ISSUES-2(a)）：真实 16 周格子与月份区间，与 4 周同一数据源
  // （heatmapCells(profile, now, weeks)），TodayAndTasksView 切换时复用，不编造格子。
  const rawHeatCells16 = heatmapCells(profile, new Date(), 16)
  const heatCells16 = toViewHeatmapCells(rawHeatCells16)
  const heatMonthRange16 = heatmapMonthRangeOf(rawHeatCells16)

  const tabs: Array<{ id: GrowthTabId; label: string; badge?: string; icon: typeof ListChecks }> = [
    { id: 'tasks', label: '今日与任务', icon: ListChecks },
    { id: 'idle', label: '挂机乐园', badge: idleBoxes > 0 ? `${idleBoxes}盒` : `${unlockedPerks}/${IDLE_PLAYABLE_PERKS.length}`, icon: Sparkles },
    { id: 'season', label: '赛季进度', badge: `S${profile.season.index + 1}`, icon: Trophy },
    { id: 'badges', label: '成就徽章', badge: `${earnedBadges}/${badges.length}`, icon: Award },
    { id: 'guide', label: '图鉴与指南', badge: `${usedFeaturesCount}/${featureIds.length}`, icon: Compass },
  ]

  return (
    // 首屏压缩（round9 E2E Case1 实证：新手卡 y=376.8 > 360 上限）：
    // 根间距 space-y-4→3、挂机注脚与 Tab 纵向留白各收 4px、Hero lg 纵向
    // 留白收 4px，合计上移约 24px；内容与字号一字不删
    <div className="space-y-3">
      <GrowthHeroBar
        compact={activeTab !== 'tasks'}
        currentLevel={currentLevel}
        nextLevel={nextLevel}
        currentXp={profile.totalXp}
        metrics={metrics}
        quickLevelUpTask={quickLevelUpTask}
        onExpandHeatmap={handleExpandHeatmap}
      />

            {/* 右侧无上限专注挂机微注脚 + 直达挂机乐园 + 无障碍 ? Tooltip */}
            <div className="flex items-center gap-1.5 rounded-xl border border-border/60 bg-background/70 px-2.5 py-1 text-[11px] text-muted-foreground">
              <button
                type="button"
                onClick={() => setActiveTab('idle')}
                className="inline-flex items-center gap-1.5 rounded text-left transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                title="点击进入挂机乐园，解锁白噪音、番茄钟、运势签等玩法"
              >
                <span>
                  专注浏览{' '}
                  <strong className="font-semibold text-foreground tabular-nums">
                    {idleToday}
                  </strong>{' '}
                  分钟
                </span>
                <span className="rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                  {idleStage.icon} {idleStage.label}
                </span>
              </button>
              <MetricHelpTip
                label="专注浏览经验换算规则"
                content={
                  <div className="space-y-1">
                    <p className="font-semibold text-foreground">专注浏览换算规则</p>
                    <p>
                      页面处于前台可见状态时自动无上限计时：前 {IDLE_DAILY_CAP_MINUTES} 分钟高效 +{IDLE_XP_PER_MINUTE} XP/分；{IDLE_DAILY_CAP_MINUTES + 1}–{IDLE_DEEP_CAP_MINUTES} 分钟每 2 分钟 +1 XP；{IDLE_DEEP_CAP_MINUTES + 1}+ 分钟无限陪伴每 5 分钟 +1 XP。累计每满 30 分钟掉落 1 枚陪伴盲盒，并自动解锁 16 大趣味玩法。
                    </p>
                  </div>
                }
              />
            </div>

      {profile.pendingNotices.length > 0 && (
        <ul className="space-y-2" aria-label="成长提醒">
          {profile.pendingNotices.map((n) => (
            <li key={n.id} className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs">
              <span className="min-w-0 flex-1 text-foreground">{n.text}</span>
              <button
                type="button"
                aria-label="知道了"
                onClick={() => setProfile(dismissNoticeAction(n.id))}
                className="shrink-0 rounded-md p-0.5 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}

      {/* 下划线式二级 Tab（与顶部胶囊一级导航拉开层级）。
          桌面档右侧留出挂件安全区：小猫猫固定 right:16px / 48px 宽，会压住撑满内容区的
          最右「图鉴与指南」Tab（1366×768 实测重叠 13×12px）；移动端挂件抬高到底部导航
          之上、与 Tab 行不同区，故只在 md+ 生效。 */}
      <div
        role="tablist"
        aria-label="成长档案分区"
        onKeyDown={handleTabKeyDown}
        className="flex items-end gap-1 overflow-x-auto border-b border-border/70 md:pr-14 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {tabs.map(({ id, label, badge, icon: Icon }) => {
          const selected = activeTab === id
          return (
            <button
              key={id}
              type="button"
              role="tab"
              data-growth-tab={id}
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              onClick={() => setActiveTab(id)}
              className={cn(
                'inline-flex flex-1 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-1.5 text-xs font-medium transition-colors',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                selected
                  ? 'border-slate-900 text-slate-900 dark:border-slate-100 dark:text-slate-100'
                  : 'border-transparent text-muted-foreground hover:border-border-strong hover:text-foreground',
              )}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <span>{label}</span>
              {badge && (
                <span
                  className={cn(
                    'rounded-md px-1.5 py-0.5 font-mono text-[10px] tabular-nums',
                    selected
                      ? 'bg-black/15 text-primary-foreground'
                      : 'bg-muted/80 text-muted-foreground',
                  )}
                >
                  {badge}
                </span>
              )}
            </button>
          )
        })}
      </div>

      {/* 标签内容区 */}
      {activeTab === 'tasks' && (
        <div className="space-y-4">
          <TodayAndTasksView
            currentOnboardingDay={rookie.chainDay}
            onboardingNodes={onboardingNodes}
            dailyTasks={dailyTasks}
            dailyBonusXp={CHEST_FIXED_XP}
            multiplier={mult}
            weeklyTasks={weeklyTasks}
            heatmapMonthRange={heatMonthRange}
            heatmapCells={heatCells}
            heatmapCells16={heatCells16}
            heatmapMonthRange16={heatMonthRange16}
            heatmapRef={heatmapRef}
          />

          {/* 全清宝箱开箱条（TodayAndTasksView 只展示宝箱状态，开箱动作留在此处；
              接住 growth-tracker 的 ?openChest=1 回流） */}
          <section
            data-chest-ready={daily.chestAvailable ? 'true' : 'false'}
            aria-label="全清宝箱"
            className={cn(
              'rounded-2xl border p-3 shadow-xs transition-colors sm:p-4',
              daily.chestAvailable
                ? 'border-amber-500/45 bg-amber-500/[0.07] dark:border-amber-400/35 dark:bg-amber-400/[0.08]'
                : 'border-border/60 bg-muted/40',
            )}
          >
            <div className="flex flex-wrap items-center gap-2.5">
              <span
                className={cn(
                  'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg',
                  daily.chestAvailable
                    ? 'bg-amber-500/20 text-amber-700 dark:bg-amber-400/20 dark:text-amber-300'
                    : 'bg-muted text-muted-foreground',
                )}
              >
                <Gift className="h-4 w-4" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-foreground">全清宝箱</p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  {daily.chestOpened
                    ? '今天的宝箱已经开过了，明天再来。'
                    : daily.allDone
                      ? '三件事都做完了，宝箱在等你亲手打开。'
                      : '做完上面三件事即可打开今天的宝箱。'}
                  {' '}固定 +{CHEST_FIXED_XP} 经验，外加一份随机奖励。
                </p>
              </div>
              <button
                type="button"
                onClick={openChest}
                disabled={daily.chestOpened || !daily.allDone}
                className={cn(
                  'inline-flex shrink-0 items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  daily.chestAvailable
                    ? 'bg-amber-500 text-amber-950 shadow-sm ring-2 ring-amber-500/30 hover:bg-amber-600 dark:bg-amber-400 dark:text-zinc-950 dark:hover:bg-amber-300'
                    : 'border border-border/70 bg-background/70 text-muted-foreground disabled:cursor-not-allowed disabled:opacity-55',
                )}
              >
                {daily.chestOpened ? '今日已领' : '打开宝箱'}
              </button>
            </div>
            {chestMsg && <p className="mt-2 text-xs font-medium text-amber-700 dark:text-amber-400">{chestMsg}</p>}
          </section>
        </div>
      )}

      {activeTab === 'idle' && <IdlePlayground profile={profile} onProfileChange={setProfile} />}

      {activeTab === 'season' && <GrowthSeasonPanel profile={profile} />}

      {activeTab === 'badges' && (
        <section className="rounded-2xl border border-border/70 bg-card/85 p-4 shadow-xs sm:p-5" aria-label="成就徽章">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              <span className="flex h-6 w-6 items-center justify-center rounded-md bg-amber-500/10 text-amber-700 dark:text-amber-400">
                <Award className="h-3.5 w-3.5" aria-hidden />
              </span>
              成就徽章（已点亮 {earnedBadges} / {badges.length}）
            </h3>
            <div role="group" aria-label="筛选徽章状态" className="inline-flex items-center gap-1 rounded-lg border border-border/60 bg-muted/40 p-0.5">
              {(
                [
                  ['all', `全部 ${badges.length}`],
                  ['earned', `已点亮 ${earnedBadges}`],
                  ['locked', `待解锁 ${lockedBadges}`],
                ] as const
              ).map(([key, text]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={badgeFilter === key}
                  onClick={() => setBadgeFilter(key)}
                  className={cn(
                    'rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    badgeFilter === key
                      ? 'bg-background text-foreground shadow-2xs'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {text}
                </button>
              ))}
            </div>
          </div>

          {/* 3 列网格：33 枚徽章正好 3 × 11 排满，彻底消灭第 33 枚孤儿卡 */}
          <ul className="mt-3.5 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            {visibleBadges.map((b) => (
              <li
                key={b.id}
                className={cn(
                  'relative flex flex-col justify-between rounded-xl border p-3 transition-colors',
                  b.earned
                    ? 'border-amber-500/40 bg-amber-500/[0.06] dark:bg-amber-400/[0.10]'
                    : 'border-border/60 bg-background/45 opacity-80',
                )}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <BadgeIcon icon={b.icon} tier={b.tier} rank={b.rank} rankMax={b.rankMax} earned={b.earned} />
                    <span
                      className={cn(
                        'rounded-full px-2 py-0.5 text-[10px] font-medium',
                        b.earned
                          ? 'bg-amber-500 text-amber-950 dark:bg-amber-400 dark:text-zinc-950'
                          : 'bg-muted text-muted-foreground',
                      )}
                    >
                      {b.earned ? '已点亮' : b.progressText}
                    </span>
                  </div>
                  <p className="mt-2 text-xs font-semibold text-foreground">{b.title}</p>
                  <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{b.desc}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {activeTab === 'guide' && (
        <div className="space-y-4">
          <section className="rounded-2xl border border-border/70 bg-card/85 p-4 shadow-xs sm:p-5" aria-label="功能图鉴">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-2 text-sm font-semibold">
                <span className="flex h-6 w-6 items-center justify-center rounded-md bg-violet-500/10 text-violet-700 dark:text-violet-300">
                  <Sparkles className="h-3.5 w-3.5" aria-hidden />
                </span>
                功能图鉴：把本站用全，经验涨得最快
              </h3>
              <span className="text-[11px] text-muted-foreground">
                已探索 {usedFeaturesCount} / {featureIds.length} 项
              </span>
            </div>

            <ul className="mt-3 grid gap-2 sm:grid-cols-2">
              {featureIds.map((id) => {
                const used = (profile.features[id]?.count ?? 0) > 0
                const meta = FEATURE_META[id]
                return (
                  <li
                    key={id}
                    className="flex items-center gap-2.5 rounded-xl border border-border/60 bg-background/60 px-3 py-2.5"
                  >
                    {used ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" aria-hidden />
                    ) : (
                      <Circle className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-semibold text-foreground">{meta.title}</p>
                      <p className="truncate text-[11px] text-muted-foreground">{meta.desc}</p>
                    </div>
                    {used ? (
                      <span className="shrink-0 rounded-md bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                        已用 {profile.features[id]?.count} 次
                      </span>
                    ) : (
                      <Link
                        href={meta.href}
                        className="shrink-0 rounded-lg border border-border-strong bg-background px-2.5 py-1 text-[11px] font-medium text-foreground transition-colors hover:border-amber-500/60 hover:text-amber-700 dark:hover:text-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        去体验
                      </Link>
                    )}
                  </li>
                )
              })}
            </ul>

            {/* 规则区默认折叠，不撑长面板首屏；数字一律引 growth.ts 常量，常量一改页面自动跟 */}
            <details className="mt-3.5 rounded-xl border border-border/60 bg-background/50 px-3 py-2.5" aria-label="成长规则">
              <summary className="cursor-pointer text-xs font-semibold text-foreground">成长规则：经验怎么来，倍率怎么算</summary>
              <div className="mt-2 space-y-2 text-xs leading-relaxed text-muted-foreground">
                <div>
                  <p className="font-medium text-foreground">经验来源</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-5">
                    <li>功能首次使用 +{FEATURE_FIRST_EVER_XP}；每日首次 +{DAILY_FIRST_XP}；同一功能重复 +{REPEAT_XP}（每天第 2 次起、最多到第 {REPEAT_LIMIT} 次）</li>
                    <li>逛到新分类 +{CATEGORY_NEW_XP}；每日到访 +{DAILY_VISIT_XP}</li>
                    <li>挂机陪伴（无上限）：前 {IDLE_DAILY_CAP_MINUTES} 分钟每分钟 +{IDLE_XP_PER_MINUTE}，31–{IDLE_DEEP_CAP_MINUTES} 分钟每 2 分钟 +1，之后每 5 分钟 +1，且每 30 分钟掉 1 枚陪伴盲盒并解锁趣味玩法</li>
                    <li>设为首页 +{HOMEPAGE_CLAIM_XP}（一次性，不带倍率）；装为应用 +{PWA_CLAIM_XP}（一次性，并开启 ×{IDENTITY_TIER.homeOrPwa.toFixed(1)}）</li>
                  </ul>
                </div>
                <p>
                  倍率算法：身份档基础 ×{IDENTITY_TIER.base.toFixed(1)} / 登录 ×{IDENTITY_TIER.member.toFixed(1)} / 装为应用 ×{IDENTITY_TIER.homeOrPwa.toFixed(1)}（取高不叠）
                  + 连胜加成（每满 {STREAK_BONUS_STEP_DAYS} 天 +{STREAK_BONUS_STEP.toFixed(1)}，封顶 +{STREAK_BONUS_CAP.toFixed(1)}），
                  合计封顶 ×{MULTIPLIER_CAP.toFixed(1)}；倍率只放大使用类经验与专注浏览；任务奖励固定，不吃倍率。
                </p>
                <p>
                  过渡口径：2026-11-15 前已领取设首页奖励的用户，×{IDENTITY_TIER.homeOrPwa.toFixed(1)} 档位保留不变，不收回；
                  之后新领取的设首页奖励不再开启倍率（设首页是自述领取，网页无法核实）。
                </p>
                <p>
                  使用类经验每日上限 {USAGE_DAILY_CAP}（任务类不计入）；成长日每天凌晨 4 点结算。
                  连胜保护：冻结卡自动垫付、每周可设一个休息日、Earn Back {EARNBACK_WINDOW_MS / 3600000} 小时抢救
                  （断签时连胜 ≥{EARNBACK_MIN_STREAK} 天才开）。成长档案只存在这台设备的浏览器里，不回传服务器。
                </p>
              </div>
            </details>
          </section>

          <HomepageGuideCard />
        </div>
      )}
    </div>
  )
}

/**
 * 成长 Tab 内容组件（供「成长与任务」Tab 挂载，与 GrowthPanel 同体；
 * me-view 的 Tab wiring 由结构重构线负责，此处只提供别名导出）。
 */
export const GrowthHubTab = GrowthPanel
