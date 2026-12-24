/**
 * 概览页（/me）数据契约。
 *
 * 成长系统已于 2026-12-11 删除（William 已批准）：等级/XP/每日任务/连续访问
 * 不再进入概览数据，概览只保留账号、收藏、扩展、偏好与安全五类真实数据。
 */

export interface OverviewPageData {
  user: {
    nickname: string
    avatarUrl?: string
    /** 如：xu***@example.com */
    emailMasked: string
    /**
     * 如：2026-10-12；无来源时为 null（/api/me 的 user 只有
     * id/username/email/avatar/source，生成契约与 PATCH /api/me/profile 均无
     * createdAt；绝不用本机档案创建时间冒充注册时间）。hero 只在非空时渲染
     * 「加入于」，为空时只显示邮箱。
     */
    joinedDate: string | null
    /** 如：/me/account#profile */
    profileEditHref: string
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
