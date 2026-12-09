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
 *   `behavior: 'instant'` 的 scrollBy（'auto' 会跟随 CSS，实测是平滑
 *   动画；见 restore 注释）。
 * - stickyOffset 实测值 101（I7，2026-11-30 电脑 Chrome 实测，见下）。
 *   首页吸顶栈只有顶栏一层：分类快捷跳转栏（CategoryQuickJumpBar，
 *   `static lg:sticky top-14`）在首页以 `md:hidden` 挂载
 *   （navigation-content.tsx:1999），≥768px 时 display:none 从不吸顶；
 *   <768px 时它是 static、随页面滚走（实测高 61px），也不遮挡。
 *   顶栏（HEADER.sticky top-0，min-h-14 + 1px 底边）实测：
 *   1440×900 滚动后高 57px；390×844 换行成两行，高 101px。
 *   单一常量取两者最大值 101——桌面端略保守（57~101px 间的可见卡不
 *   被抓为锚点，改抓下一张），移动端恰好盖住换行后的顶栏；取 57 则
 *   移动端会把顶栏下的卡误抓为锚点。
 */
export interface ScrollAnchor {
  /** 锚点卡片的 data-site-id（注意：不要动 [data-site-id]，只读它）。 */
  siteId: string
  /** 抓取时锚点顶部相对视口的位置（px）。 */
  viewportTop: number
}

export function useScrollAnchor(options?: { stickyOffset?: number }) {
  // I7 已实测（2026-11-30）：101 = max(桌面顶栏 57, 移动顶栏 101)，
  // 桌面 QJB 不吸顶（md:hidden）、移动 QJB 是 static，均不计入。
  const stickyOffset = options?.stickyOffset ?? 101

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

  /**
   * 把锚点卡片推回抓取时的视口位置（瞬时滚动）。
   * 返回回正后的残留 |delta|（px）；锚点/元素不存在时返回 null。
   * 调用方（DisplayModeController 的自适应沉降补刀）据此判断锚点是否
   * 已稳定：残留 <1px 才算稳，否则继续补刀——固定时延的补刀覆盖不了
   * 落在窗口之后的 .cv-auto-section 沉降台阶（Phase D 复现残留 25.75px）。
   */
  const restore = useCallback((anchor: ScrollAnchor | null): number | null => {
    if (!anchor || typeof window === 'undefined' || typeof document === 'undefined') return null
    const escaped =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(anchor.siteId)
        : anchor.siteId.replace(/["\\]/g, '\\$&')
    const el = document.querySelector(`[data-site-id="${escaped}"]`)
    if (!el) return null
    const delta = el.getBoundingClientRect().top - anchor.viewportTop
    if (Math.abs(delta) < 1) return Math.abs(delta)
    // 瞬时回正：behavior 必须用 'instant'——'auto' 会跟随 CSS
    // scroll-behavior（<html data-scroll-behavior="smooth"> 下就是 smooth，
    // 2026-11-30 电脑实测：332px 回正滚动在 52ms 时还在半途 scrollY=593、
    // 122ms 才到 568，动画会跟沉降补刀打架）；不用 scrollIntoView。
    window.scrollBy({ top: delta, behavior: 'instant' })
    // 回正后立刻重读残留：getBoundingClientRect 是同步布局读值，
    // instant 滚动后的位置已反映在本次读值里。
    return Math.abs(el.getBoundingClientRect().top - anchor.viewportTop)
  }, [])

  return { capture, restore }
}
