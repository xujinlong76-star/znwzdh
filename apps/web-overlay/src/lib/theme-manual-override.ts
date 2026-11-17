/**
 * 本机手动明暗覆盖（C1：主题/皮肤三处控制统一优先级）。
 *
 * 优先级（自上而下，只有一条真相）：
 *   1. 本机手动选择（工具栏月亮）：用户亲手点的那一下。点过之后一直生效，
 *      跨标签页、跨会话都生效，直到用户在设置页重新选择账号偏好。
 *   2. 账号级偏好（设置页「主题（账号级，跨设备）」）：登录后每个浏览器会话
 *      的默认值；没有手动选择时按它显示。
 *   3. 全站默认（跟随系统）：账号偏好未设置时 next-themes 的默认行为。
 *
 * 标记只存本机 localStorage，不上云、不进账号：换设备要重新点月亮。
 * 设置页改偏好时由 use-me-settings 的 patch 在写盘之前清除本标记——
 * 必须在写盘之前：writeLocalUserSettings 会同步派发 navhub_settings_changed，
 * 晚了监听者（user-prefs-sync）会先读到旧标记、把刚存的新偏好又压回去。
 *
 * 纯函数 + 可注入存储：resolveSessionTheme 不碰 window，直接单测；
 * 存取函数接受与 lib/user-settings.ts 同款的 ByteStore 替身。
 */
import type { ByteStore } from './user-settings'

export type { ByteStore } from './user-settings'

export const MANUAL_THEME_OVERRIDE_KEY = 'navhub_theme_manual_override'

export type ManualThemeOverride = 'light' | 'dark'

function resolveStore(store?: ByteStore): ByteStore | null {
  if (store) return store
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage
  } catch {
    return null
  }
}

/** 读本机手动覆盖：非法值当没有（旧版本或外力写坏不致命）。 */
export function getManualThemeOverride(store?: ByteStore): ManualThemeOverride | null {
  const kv = resolveStore(store)
  if (!kv) return null
  try {
    const raw = kv.getItem(MANUAL_THEME_OVERRIDE_KEY)
    return raw === 'light' || raw === 'dark' ? raw : null
  } catch {
    return null
  }
}

export function setManualThemeOverride(theme: ManualThemeOverride, store?: ByteStore): void {
  const kv = resolveStore(store)
  if (!kv) return
  try {
    kv.setItem(MANUAL_THEME_OVERRIDE_KEY, theme)
  } catch {
    // 存储受限时静默失败：手动选择本次仍生效（next-themes 自己也写盘），
    // 只是下次会话不再优先——不阻断切换本身。
  }
}

export function clearManualThemeOverride(store?: ByteStore): void {
  const kv = resolveStore(store)
  if (!kv) return
  try {
    kv.removeItem(MANUAL_THEME_OVERRIDE_KEY)
  } catch {
    // 同上：清不掉也不阻断保存，标记残留只影响下次会话的优先级。
  }
}

/**
 * 会话启动时该用哪个明暗：手动覆盖 > 账号偏好 > 未设置（null，交给默认行为）。
 * user-prefs-sync 的两处应用点（会话启动拉云端、设置变更即时应用）都走这里，
 * 不许各自再发明一套顺序。
 *
 * 账号值按 string | null 接：/api/me 的回包类型是内联的 string | null，
 * 脏值（非 light/dark/system）在这里收窄成 null，与 normalizeUserSettings
 * 同口径——不把脏数据当成一次偏好。
 */
export function resolveSessionTheme(
  accountPreference: string | null,
  manualOverride: ManualThemeOverride | null,
): 'light' | 'dark' | 'system' | null {
  if (manualOverride) return manualOverride
  return accountPreference === 'light' ||
    accountPreference === 'dark' ||
    accountPreference === 'system'
    ? accountPreference
    : null
}
