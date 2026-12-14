import { FEATURE_KEYS, type FeatureKey } from './site-settings'
import { readRaw, writeRaw } from './browser-storage'


/**
 * 个人级「首页模块隐藏」的本机落点。
 *
 * 数据流（账号级同步，服务端为事实源）：
 * - 服务端真值在中枢 `/api/me/settings` 的 `hiddenHomeModules` 字段；
 * - 登录后 `UserPrefsSync` 把服务端值写进本机这个 key，首页据此叠加隐藏；
 * - 用户在 /me/settings 改动时先写本机（即时生效）再 PATCH 服务端（跨设备）。
 *
 * 与全站 features 的关系：全站关了（features[key]=false）前端根本不渲染；
 * 个人隐藏只在全站开启的前提下再减一层——个人设置优先级高于全站默认。
 * 与既有 nav_pruned_ids（DIY 移除模块）是两套机制：那边管 hero/展板等
 * 结构模块，这边管可编排板块与挂件，键名不重叠，互不干扰。
 */
export const PERSONAL_HIDDEN_MODULES_KEY = 'navhub_hidden_home_modules'
/** 本机隐藏列表被写入（云端同步/设置页）时派发，首页监听后重读。 */
export const PERSONAL_HIDDEN_MODULES_EVENT = 'navhub_hidden_home_modules_changed'

// 解析隐藏的首页模块：只留已知功能键并去重，非数组返回空列表
export function parseHiddenHomeModules(raw: unknown): FeatureKey[] {
  if (!Array.isArray(raw)) return []
  const out: FeatureKey[] = []
  for (const item of raw) {
    if ((FEATURE_KEYS as readonly string[]).includes(item as string) && !out.includes(item as FeatureKey)) {
      out.push(item as FeatureKey)
    }
  }
  return out
}

// 读本机隐藏的首页模块：服务端渲染或解析失败返回空列表
export function readLocalHiddenHomeModules(): FeatureKey[] {
  if (typeof window === 'undefined') return []
  try {
    return parseHiddenHomeModules(JSON.parse(readRaw(PERSONAL_HIDDEN_MODULES_KEY) ?? 'null'))
  } catch {
    return []
  }
}

// 写本机隐藏的首页模块：写失败静默，服务端真值下次登录再同步
export function writeLocalHiddenHomeModules(modules: FeatureKey[]): void {
  if (typeof window === 'undefined') return
  try {
    writeRaw(PERSONAL_HIDDEN_MODULES_KEY, JSON.stringify(modules))
    // 通知已挂载的首页重读：云端同步是异步晚到的，只写 localStorage
    // 不派事件的话新设备首访隐藏不生效，必须刷新才行。
    window.dispatchEvent(new CustomEvent(PERSONAL_HIDDEN_MODULES_EVENT))
  } catch {
    // 隐私模式等写不进本机时静默：服务端真值还在，下次登录会再同步
  }
}

/** 订阅本机隐藏列表变更（云端同步晚到时首页重读），返回退订函数。 */
export function subscribeLocalHiddenHomeModules(
  onChange: () => void,
  target: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> = window,
): () => void {
  target.addEventListener(PERSONAL_HIDDEN_MODULES_EVENT, onChange)
  return () => target.removeEventListener(PERSONAL_HIDDEN_MODULES_EVENT, onChange)
}
