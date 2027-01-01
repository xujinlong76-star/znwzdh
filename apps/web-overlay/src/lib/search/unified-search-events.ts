/**
 * 统一搜索弹窗事件总线（阶段 2 收口）。
 *
 * 所有唤起居中统一搜索工作台（SearchPalette / SpotlightModal / 原 AiFinderDialog）
 * 的入口都走 `openUnifiedSearch(...)`；同时派发兼容事件 `open-spotlight`，
 * 确保小猫猫 K5 暂隐（xiaomaomao-widget-k12345.test.ts）与旧监听者零回归。
 */

export type UnifiedSearchMode = 'all' | 'task' | 'ai' | 'similar' | 'command'

export interface UnifiedSearchEventDetail {
  mode?: UnifiedSearchMode
  query?: string
  sceneTrigger?: string | null
}

export const OPEN_UNIFIED_SEARCH_EVENT = 'open-unified-search'
export const OPEN_SPOTLIGHT_EVENT = 'open-spotlight'

export function openUnifiedSearch(detail: UnifiedSearchEventDetail = {}): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent<UnifiedSearchEventDetail>(OPEN_UNIFIED_SEARCH_EVENT, { detail }))
  // 兼容旧监听者（如小猫猫 K5 弹窗暂隐）与冷启动网守
  window.dispatchEvent(new CustomEvent<UnifiedSearchEventDetail>(OPEN_SPOTLIGHT_EVENT, { detail }))
}
