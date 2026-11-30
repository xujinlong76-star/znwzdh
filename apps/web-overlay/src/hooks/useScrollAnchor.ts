'use client'

import { useCallback } from 'react'

/**
 * 滚动锚点（展示视图分层 Phase 2，新建）。
 *
 * 用途：切换展示骨架/质感/密度时网格重排，滚动位置会跳变；提交前抓一个
 * 视口内锚点、提交后把它推回原视口位置，用户感觉不到页面跳动。
 *
 * - 锚点只取视口内首卡：`content-visibility: auto`（`.cv-auto-section`）
 *   会让视口外卡片跳过布局，`getBoundingClientRect` 在它们身上不可靠，
 *   所以只取第一个「底部在吸顶栏下方、顶部在视口内」的卡片（DOM 序 =
 *   网格视觉序，首个即顶部可见卡）。
 * - 回正必须规避 `scroll-behavior: smooth`：`<html
 *   data-scroll-behavior="smooth">`（app/layout.tsx:159）会让
 *   scrollIntoView/scrollTo 平滑滚动，锚点回正要瞬时完成——用
 *   `behavior: 'auto'` 的 scrollBy，不用 smooth。
 * - stickyOffset 暂取 64 为常量：吸顶栈总高度（顶栏 + 分类快捷跳转栏
 *   `sticky top-14`=56px 叠加）未经实测，待 Phase C 实测 I7 后再校准。
 */
export interface ScrollAnchor {
  /** 锚点卡片的 data-site-id（注意：不要动 [data-site-id]，只读它）。 */
  siteId: string
  /** 抓取时锚点顶部相对视口的位置（px）。 */
  viewportTop: number
}

export function useScrollAnchor(options?: { stickyOffset?: number }) {
  // I7：吸顶栈总高度待 Phase C 实测，当前常量 64 只是占位。
  const stickyOffset = options?.stickyOffset ?? 64

  const capture = useCallback((): ScrollAnchor | null => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return null
    const cards = document.querySelectorAll('[data-site-id]')
    for (const el of cards) {
      const rect = el.getBoundingClientRect()
      // 视口外卡片在 content-visibility: auto 下跳过布局：rect 不可信，
      // 只认底部越过吸顶栏、顶部仍在视口内的首卡。
      if (rect.bottom > stickyOffset && rect.top < window.innerHeight) {
        const siteId = el.getAttribute('data-site-id')
        if (siteId) return { siteId, viewportTop: rect.top }
      }
    }
    return null
  }, [stickyOffset])

  const restore = useCallback((anchor: ScrollAnchor | null) => {
    if (!anchor || typeof window === 'undefined' || typeof document === 'undefined') return
    const escaped =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(anchor.siteId)
        : anchor.siteId.replace(/["\\]/g, '\\$&')
    const el = document.querySelector(`[data-site-id="${escaped}"]`)
    if (!el) return
    const delta = el.getBoundingClientRect().top - anchor.viewportTop
    if (Math.abs(delta) < 1) return
    // 瞬时回正：behavior 'auto' 规避 smooth 滚动；不用 scrollIntoView。
    window.scrollBy({ top: delta, behavior: 'auto' })
  }, [])

  return { capture, restore }
}
