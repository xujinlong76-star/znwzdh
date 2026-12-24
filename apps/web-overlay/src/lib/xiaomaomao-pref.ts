/**
 * 桌面小猫猫全局显隐开关（本机设置）。
 *
 * 与半屏下沉栏（lib/half-screen-dock.ts）、字号（lib/font-size.ts）同款纪律：
 * 只存本机 localStorage，不进服务端 UserSettingsModel，避免云端回读覆盖。
 *
 * 默认开：读不到 / 损坏时按开处理；
 * 用户在用户中心关闭后，全站彻底隐藏小猫猫本体与右侧正中 `<` 唤出箭头。
 */

import { getBrowserStorage, readRaw, writeRaw } from './browser-storage'

export const XIAOMAOMAO_ENABLED_STORAGE_KEY = 'navhub.xiaomaomao.enabled.v1'
export const XIAOMAOMAO_ENABLED_CHANGED_EVENT = 'navhub:xiaomaomao-enabled-changed'

interface XiaomaomaoEnabledRecord {
  on: boolean
}

// 解析小猫猫挂件开关记录：0/false 关、1/true 开，JSON 布尔或对象也认，解析失败默认开
function parseRecord(raw: string | null): XiaomaomaoEnabledRecord {
  if (!raw) return { on: true }
  if (raw === '0' || raw === 'false') return { on: false }
  if (raw === '1' || raw === 'true') return { on: true }
  try {
    const parsed = JSON.parse(raw) as Partial<XiaomaomaoEnabledRecord> | boolean
    if (typeof parsed === 'boolean') return { on: parsed }
    return { on: parsed?.on !== false }
  } catch {
    return { on: true }
  }
}

/**
 * 读小猫猫挂件开关：默认开启。
 * @param storage 存储实现，未传用浏览器存储
 * @returns 开启返回 true；无存储或读取失败默认 true
 */
export function loadXiaomaomaoEnabled(storage?: Storage | null): boolean {
  const store = storage === undefined ? getBrowserStorage() : storage
  if (!store) return true
  try {
    return parseRecord(readRaw(XIAOMAOMAO_ENABLED_STORAGE_KEY, store)).on
  } catch {
    return true
  }
}

/**
 * 设置小猫猫挂件开关：写 localStorage、同步挂件脚本并广播变更事件。
 * @param on 是否开启
 * @param storage 存储实现，未传用浏览器存储
 * @returns 传入的开关值
 */
export function setXiaomaomaoEnabled(on: boolean, storage?: Storage | null): boolean {
  const store = storage ?? getBrowserStorage()
  if (store) {
    try {
      writeRaw(XIAOMAOMAO_ENABLED_STORAGE_KEY, JSON.stringify({ on }), store)
    } catch {
      /* 写不进本机存储时本次会话内仍生效 */
    }
  }
  if (typeof window !== 'undefined') {
    try {
      const api = (window as unknown as { XIAOMAOMAO?: { setEnabled?: (enabled: boolean) => boolean } }).XIAOMAOMAO
      api?.setEnabled?.(on)
    } catch {
      /* 挂件脚本尚未挂载时由其初始化阶段读取 localStorage */
    }
    window.dispatchEvent(new CustomEvent(XIAOMAOMAO_ENABLED_CHANGED_EVENT, { detail: { on } }))
  }
  return on
}
