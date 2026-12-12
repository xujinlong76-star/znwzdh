/**
 * /me 概览页（OverviewPage）数据适配器：MeOverview + 本机成长档案 + 工作台
 * 布局 + 安全端点 → OverviewPageData。
 *
 * 每个字段的来源（无来源的字段不编造，见 joinedDate 的 null 口径）：
 * - user.nickname/avatar：/api/me 的 user（username/avatar；无名时 '已登录用户'，
 *   与 AccountCard 同一兜底）
 * - user.emailMasked：同上 user.email 的本机掩码（xu***@example.com）；未绑定为 '未绑定邮箱'
 * - user.joinedDate：无来源——/api/me 的 user 只有 id/username/email/avatar/source，
 *   生成契约与 PATCH /api/me/profile 均无 createdAt；恒为 null，hero 只在非空时
 *   渲染「加入于」，绝不用成长档案创建时间冒充注册时间
 * - user.profileEditHref：'/me/account#profile'（类型注释的约定锚点）
 * - growth：本机成长档案（loadGrowthProfile；与 GrowthBanner 同源）——currentXp
 *   为 totalXp；今日任务为 dailyTaskStatus 的 slots（恒 3 格：shallow/core/settle）；
 *   streakDays 为 currentStreak
 * - favorites：counts.favorites / counts.folders（/api/me）
 * - plugins.enabledCount：counts.activePluginInstalls；workspaceWidgetsCount：当前
 *   激活看板上的模块数（纯读 localStorage，不挂 useModularLayout——挂 hook 会在
 *   首访 /me 时把默认模板持久化，读侧不该写状态；无存储时按 hook 的默认模板计，
 *   即 PRESET_TEMPLATES[0].widgets.length）
 * - preferences.themeLabel：有效偏好（云端 settings 与本机 settings 按
 *   shouldUploadLocalSettingsFirst 取胜者，与 MeView 同口径）的 themePreference
 * - preferences.aiSearchEnabled：搜索框 AI 模式的本机记忆（readSearchAiMode，
 *   navhub.search.aiMode.v1）
 * - security.activeDevices：GET /api/me/sessions 的 devices 长度（与
 *   session-devices-panel 同一端点）；security.lastBackupAt：GET /api/me/safety
 *   的 lastExport.at，按 Asia/Shanghai 格式化为 YYYY-MM-DD HH:mm；取不到为 null，
 *   卡片渲染「尚未备份」
 */
import { PRESET_TEMPLATES } from '@/lib/modular/registry'
import { STORAGE_KEY } from '@/lib/modular/layout-storage'
import { currentStreak, dailyTaskStatus, loadGrowthProfile, type GrowthProfile } from '@/lib/growth'
import type { MeOverview } from '@/lib/me-types'
import type { ThemePreference } from '@/lib/user-settings'
import type { OverviewPageData } from './overview.types'
import { getBrowserStorage, readRaw } from '@/lib/browser-storage'


/** use-modular-layout.ts:16 的 v1 键（该文件内私有，此处按字面复述，仅读）。 */
const LEGACY_STORAGE_KEY = 'navhub_modular_layout_v1'

/** 每日任务固定 3 格（dailyTaskStatus 的 slots：shallow/core/settle）。 */
const DAILY_TASK_TOTAL_FALLBACK = 3

export function maskEmail(email: string | null | undefined): string {
  if (!email) return '未绑定邮箱'
  const at = email.indexOf('@')
  if (at <= 0) return email
  const local = email.slice(0, at)
  const domain = email.slice(at + 1)
  return `${local.slice(0, 2)}***@${domain}`
}

export function themeLabelOf(themePreference: ThemePreference): string {
  if (themePreference === 'light') return '浅色'
  if (themePreference === 'dark') return '深色'
  return '跟随系统'
}

/** ms 时间戳 → Asia/Shanghai 的 YYYY-MM-DD HH:mm；非法值返回 null。 */
export function formatShanghaiMinute(ms: number | null | undefined): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return null
  try {
    const parts = new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date(ms))
    const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? ''
    return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`
  } catch {
    return null
  }
}

/**
 * 当前激活看板上的模块数（纯读，不写 localStorage）。
 * v2 存储 → 激活看板 widgets；v1 遗留 → widgets；均无 → 默认模板首看板 widgets。
 */
export function readWorkspaceWidgetCount(): number {
  try {
    if (typeof window === 'undefined' || !getBrowserStorage()) return PRESET_TEMPLATES[0]?.widgets.length ?? 0
    const rawV2 = readRaw(STORAGE_KEY)
    if (rawV2) {
      const parsed = JSON.parse(rawV2) as { activeBoardId?: unknown; boards?: unknown }
      if (Array.isArray(parsed.boards)) {
        const active =
          parsed.boards.find((b) => (b as { id?: unknown }).id === parsed.activeBoardId) ??
          parsed.boards[0]
        const widgets = (active as { widgets?: unknown } | undefined)?.widgets
        if (Array.isArray(widgets)) return widgets.length
      }
    }
    const rawV1 = readRaw(LEGACY_STORAGE_KEY)
    if (rawV1) {
      const parsed = JSON.parse(rawV1) as { widgets?: unknown }
      if (Array.isArray(parsed.widgets)) return parsed.widgets.length
    }
    return PRESET_TEMPLATES[0]?.widgets.length ?? 0
  } catch {
    return 0
  }
}

export interface OverviewAdapterInputs {
  overview: MeOverview
  growth: GrowthProfile | null
  workspaceWidgetsCount: number
  aiSearchEnabled: boolean
  themePreference: ThemePreference
  activeDevices: number
  lastBackupAt: string | null
}

export function buildOverviewPageData(inputs: OverviewAdapterInputs): OverviewPageData | null {
  const { overview } = inputs
  const user = overview.user
  if (!user) return null
  const growth = inputs.growth
  const now = new Date()
  const status = growth ? dailyTaskStatus(growth, now) : null
  const doneCount = status ? status.slots.filter((s) => s.done).length : 0
  const totalCount = status ? status.slots.length : DAILY_TASK_TOTAL_FALLBACK
  return {
    user: {
      nickname: user.username?.trim() || '已登录用户',
      avatarUrl: user.avatar ?? undefined,
      emailMasked: maskEmail(user.email),
      joinedDate: null,
      profileEditHref: '/me/account#profile',
    },
    growth: {
      currentXp: growth?.totalXp ?? 0,
      dailyTasksDone: doneCount,
      dailyTasksTotal: totalCount,
      streakDays: growth ? currentStreak(growth, now) : 0,
    },
    favorites: {
      totalSites: overview.counts.favorites,
      groupCount: overview.counts.folders,
    },
    plugins: {
      enabledCount: overview.counts.activePluginInstalls,
      workspaceWidgetsCount: inputs.workspaceWidgetsCount,
    },
    preferences: {
      themeLabel: themeLabelOf(inputs.themePreference),
      aiSearchEnabled: inputs.aiSearchEnabled,
    },
    security: {
      activeDevices: inputs.activeDevices,
      lastBackupAt: inputs.lastBackupAt,
    },
  }
}

/** 本机成长档案读取（与 GrowthBanner 同一范式；读失败返回 null）。 */
export function readGrowthProfileSafe(): GrowthProfile | null {
  try {
    return loadGrowthProfile()
  } catch {
    return null
  }
}
