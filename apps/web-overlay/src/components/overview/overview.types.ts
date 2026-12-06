/**
 * 概览页（/me）数据契约与等级解析工具。
 *
 * 唯一数据源：`@/lib/growth` 的 LEVELS（apps/web-overlay/src/lib/growth.ts:190-206，
 * 16 级；Lv.2=60、Lv.3=180，满级 Lv.16=16000）。审计线核查表附录 A 以代码实查
 * 确立：levelConfigs.json 在 main（d8bf8eaf）中不存在，真实单一数据源是 LEVELS
 *（~/workspace/verify-logs/me-consistency-1130/audit-checklist.md）。
 *
 * 与第五份规格的冲突（按紧急纠正裁决执行）：第五份规格的单测断言基于 10 级
 * 新阶梯（Lv.2=30、Lv.3=100、满级 Lv.10=4800，头衔 萌新小猫 / 极光小猫 /
 * 星河小猫），与 LEVELS 的真实阈值矛盾；不采用 10 级数字、不落盘编造的
 * levelConfigs.json，单测按 LEVELS 真实阈值编写（Lv.2 临界 60、Lv.3 临界 180、
 * 满级 Lv.16=16000）。“2026-11-30 William 已定 16 级”的说法协调者尚未独立
 * 核实（已报请主聊确认），本文件只按代码事实（LEVELS）执行，不以该说法为依据。
 *
 * levelProgress（growth.ts:838）不直接复用：它的 progress 是段内口径
 *（(xp - floor) / span），而规格要求累计口径 currentXp / next.requiredXp；
 * 本模块只取 LEVELS 作阈值与头衔来源，current/next/remaining/progressPct
 * 按规格累计公式自行计算。
 *
 * 派生字段（非 LEVELS 原生，机械派生、非数据主张）：
 * - requiredXp = LEVELS 的 xp（本级门槛）；
 * - rewards.badge = `${title}徽章`（规格要求进度行展示徽章文案）；
 * - themeAccent = levelTier(level).kind → 颜色（paw #ea580c / bell #d97706 /
 *   fish #0284c7 / crown #7c3aed；阶数划分取 growth.ts:174-188 的 levelTier，
 *   猫爪 1–4 → 铃铛 5–8 → 鱼干 9–12 → 猫冠 13–16）。
 *
 * 本模块只做「读配置 + 解析等级」，不碰任何 XP 结算、宝箱、冻结卡逻辑；
 * 概览页任何位置不写 +12 XP（任务行固定 +10 XP 是现状，倍率展示属成长线范围）。
 */
import { LEVELS, levelTier, type LevelTierKind } from '@/lib/growth'

export interface LevelConfigItem {
  level: number
  title: string
  /** 本级门槛经验（= LEVELS 的 xp） */
  requiredXp: number
  rewards: { badge: string }
  themeAccent: string
}

/** 等级阶→徽章色（展示层映射；阶数划分以 lib/growth.ts 的 levelTier 为准）。 */
const TIER_ACCENT: Record<LevelTierKind, string> = {
  paw: '#ea580c',
  bell: '#d97706',
  fish: '#0284c7',
  crown: '#7c3aed',
}

/** 由 LEVELS 派生的等级配置表（与成长页同源：同一 LEVELS 数组）。 */
const levelConfigs: LevelConfigItem[] = LEVELS.map((cfg) => ({
  level: cfg.level,
  title: cfg.title,
  requiredXp: cfg.xp,
  rewards: { badge: `${cfg.title}徽章` },
  themeAccent: TIER_ACCENT[levelTier(cfg.level).kind],
}))

export interface OverviewPageData {
  user: {
    nickname: string
    avatarUrl?: string
    /** 如：xu***@example.com */
    emailMasked: string
    /**
     * 如：2026-10-12；无来源时为 null（/api/me 的 user 只有
     * id/username/email/avatar/source，生成契约与 PATCH /api/me/profile 均无
     * createdAt；绝不用成长档案创建时间冒充注册时间）。hero 只在非空时渲染
     * 「加入于」，为空时只显示邮箱。
     */
    joinedDate: string | null
    /** 如：/me/account#profile */
    profileEditHref: string
  }
  growth: {
    currentXp: number
    dailyTasksDone: number
    /** 如 3 */
    dailyTasksTotal: number
    streakDays: number
  }
  favorites: {
    totalSites: number
    groupCount: number
  }
  plugins: {
    enabledCount: number
    workspaceWidgetsCount: number
  }
  preferences: {
    /** 如：浅色 · 暖橙主题 */
    themeLabel: string
    aiSearchEnabled: boolean
  }
  security: {
    activeDevices: number
    /** 完整日期锚点，如 "2026-11-30 02:40"；尚未备份为 null */
    lastBackupAt: string | null
  }
}

export interface ResolvedLevel {
  currentLevel: LevelConfigItem
  nextLevel: LevelConfigItem | null
  remainingXp: number
  progressPct: number
}

/**
 * 由当前 XP 解析等级。
 *
 * 遍历 levelConfigs，取满足 currentXp >= cfg.requiredXp 的最大一级为 current；
 * next 为 level = current.level + 1 的一级；满级时 nextLevel 为 null、
 * remainingXp 为 0、progressPct 为 100。
 * 防御性兜底：异常负值 XP 按 0 处理（Lv.1 / 0%）。
 */
export function resolveLevelFromXp(currentXp: number): ResolvedLevel {
  const safeXp = Math.max(0, currentXp)
  let current: LevelConfigItem = levelConfigs[0]!
  for (const cfg of levelConfigs) {
    if (safeXp >= cfg.requiredXp) {
      current = cfg
    }
  }
  const next = levelConfigs.find((c) => c.level === current.level + 1) ?? null
  if (!next) {
    return { currentLevel: current, nextLevel: null, remainingXp: 0, progressPct: 100 }
  }
  return {
    currentLevel: current,
    nextLevel: next,
    remainingXp: Math.max(0, next.requiredXp - safeXp),
    progressPct: Math.min(100, Math.round((safeXp / next.requiredXp) * 100)),
  }
}
