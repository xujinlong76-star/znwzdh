/**
 * 用户中心一级导航：单一数据源。
 *
 * 导航项与路径归一化逻辑独立抽离于此，后续 Playwright 巡检脚本也可直接
 * 复用这份路由表（不要在组件里再手写一份 href/激活判断）。
 *
 * 匹配语义（与 UserCenterShell 共用）：
 * - 概览 /me 仅精确匹配，避免子路由误亮；
 * - 其余 5 项前缀匹配：自身 + 任意嵌套子路径；
 * - 相似前缀不误匹配：/favorites-archive 不是 /favorites，
 *   /me/growth2 不是 /me/growth（以后缀 `/` 分隔判断）。
 */
export type PrimaryNavKey = 'overview' | 'growth' | 'favorites' | 'plugins' | 'preferences' | 'account'

export interface PrimaryNavItem {
  key: PrimaryNavKey
  label: string
  href: string
  /** 仅概览为 true：精确匹配。 */
  exact?: boolean
}

export interface SubTabItem {
  key: string
  label: string
  badge?: string | number
  /** 传入 href 时渲染为链接，不传则走按钮点击回调。 */
  href?: string
}

export const USER_CENTER_NAV_ITEMS: readonly PrimaryNavItem[] = [
  { key: 'overview', label: '概览', href: '/me', exact: true },
  { key: 'growth', label: '成长与任务', href: '/me/growth' },
  { key: 'favorites', label: '内容与收藏', href: '/favorites' },
  { key: 'plugins', label: '扩展与工作台', href: '/me/plugins' },
  // 2026-12-11 双设置面合并：偏好与 AI 落在 /me/settings（画像/AI 分区在页内），
  // /preferences 已删除并由 next.config 配置层永久重定向过来；key 沿用 preferences，
  // 避免 PrimaryNavKey 的消费方（壳层/巡检脚本）跟着改名。
  { key: 'preferences', label: '偏好与 AI', href: '/me/settings' },
  { key: 'account', label: '安全与数据', href: '/me/account' },
]

/**
 * 路径归一化：剥离 query/hash，并统一去除尾部斜杠。
 * - '/me/growth?tab=season#top' → '/me/growth'
 * - '/me/growth///' → '/me/growth'
 * - '' / '?from=home' → '/'
 */
export function normalizePathname(rawPath: string): string {
  const clean = rawPath.split(/[?#]/)[0] || '/'
  if (clean.length <= 1) return '/'
  return clean.replace(/\/+$/, '') || '/'
}

/** 单项激活判断：exact 时仅精确匹配，否则自身 + 子路径。 */
export function isPrimaryNavActive(item: PrimaryNavItem, rawPathname: string): boolean {
  const current = normalizePathname(rawPathname)
  const target = normalizePathname(item.href)
  if (item.exact) return current === target
  return current === target || current.startsWith(`${target}/`)
}

/**
 * 解析当前路径对应的一级导航 key，未命中返回 null。
 * 注意：未知 /me 子路由（如 /me/unknown-subpage）不得误判为 overview——
 * 概览是 exact 语义，只有精确 /me 才命中。
 */
export function resolveActiveNavKey(rawPathname: string): PrimaryNavKey | null {
  const hit = USER_CENTER_NAV_ITEMS.find((item) => isPrimaryNavActive(item, rawPathname))
  return hit?.key ?? null
}
