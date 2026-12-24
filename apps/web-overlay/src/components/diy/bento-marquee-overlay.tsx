'use client'

import { useEffect, useRef, useState } from 'react'
import type { ActiveDragLayer, SelectedDiyItem } from '@/lib/modular/workspace-layout-v2'

interface CachedCardRect {
  blockId: string
  itemId: string
  left: number
  top: number
  right: number
  bottom: number
}

interface MarqueeBoxState {
  left: number
  top: number
  width: number
  height: number
}

interface BentoMarqueeOverlayProps {
  containerRef: React.RefObject<HTMLElement | null>
  enabled: boolean
  activeDragLayer: ActiveDragLayer
  onActiveDragLayerChange: (layer: ActiveDragLayer) => void
  onSelectionChange: (items: SelectedDiyItem[]) => void
  onClearSelection: () => void
}

const INTERACTIVE_SELECTOR = [
  '[data-testid="site-card"]',
  '[data-testid="site-folder"]',
  '[data-testid="folder-card"]',
  '[data-dnd-card]',
  '[data-dnd-folder]',
  '.js-block-drag-handle',
  '.react-resizable-handle',
  '[data-diy-card-capsule="true"]',
  '[data-diy-hud="true"]',
  '[data-diy-batch-bar="true"]',
  '[data-testid="diy-block-inspector"]',
  '[data-testid="bento-block-inspector"]',
  '[role="dialog"]',
  '[role="menu"]',
  'button',
  'a',
  'input',
  'textarea',
  'select',
].join(', ')

const MARQUEE_THRESHOLD_PX = 6

/**
 * Phase 3 模块 C：画布空白区框选（Marquee Selection）引擎。
 *
 * 性能护栏（针对 4,500+ 站点零卡顿）：
 * - 仅在框选启动瞬间对**当前视口可见区域内**已挂载的 `[data-testid="site-card"]`
 *   采集一次 `getBoundingClientRect()` 缓存（换算为文档坐标），pointerMove 期间在
 *   `requestAnimationFrame` 中做纯内存 AABB 矩形相交计算，零 DOM 测量、零布局抖动。
 */
export function BentoMarqueeOverlay({
  containerRef,
  enabled,
  activeDragLayer,
  onActiveDragLayerChange,
  onSelectionChange,
  onClearSelection,
}: BentoMarqueeOverlayProps) {
  const [box, setBox] = useState<MarqueeBoxState | null>(null)
  const layerRef = useRef(activeDragLayer)
  layerRef.current = activeDragLayer
  const onLayerRef = useRef(onActiveDragLayerChange)
  onLayerRef.current = onActiveDragLayerChange
  const onSelectRef = useRef(onSelectionChange)
  onSelectRef.current = onSelectionChange
  const onClearRef = useRef(onClearSelection)
  onClearRef.current = onClearSelection

  useEffect(() => {
    if (!enabled) {
      setBox(null)
      return
    }
    const root = containerRef.current
    if (!root) return

    let tracking = false
    let active = false
    let startClientX = 0
    let startClientY = 0
    let startDocX = 0
    let startDocY = 0
    let latestClientX = 0
    let latestClientY = 0
    let rafId: number | null = null
    let cachedRects: CachedCardRect[] = []

    const captureViewportCards = (): CachedCardRect[] => {
      const vw = window.innerWidth
      const vh = window.innerHeight
      const sx = window.scrollX
      const sy = window.scrollY
      const nodes = root.querySelectorAll<HTMLElement>('[data-testid="site-card"][data-site-id]')
      const list: CachedCardRect[] = []
      for (let i = 0; i < nodes.length; i += 1) {
        const el = nodes[i]
        const rect = el.getBoundingClientRect()
        if (rect.width === 0 || rect.height === 0) continue
        // 仅采样视口附近可见卡片，避免全页 4,500+ 卡片无谓计算
        if (rect.bottom < -120 || rect.top > vh + 120 || rect.right < -60 || rect.left > vw + 60) {
          continue
        }
        const itemId = el.getAttribute('data-site-id') || ''
        const containerEl = el.closest<HTMLElement>('[data-diy-container], [data-block-id]')
        const blockId =
          containerEl?.getAttribute('data-diy-container') ||
          containerEl?.getAttribute('data-block-id') ||
          ''
        if (!itemId || !blockId) continue
        list.push({
          blockId,
          itemId,
          left: rect.left + sx,
          top: rect.top + sy,
          right: rect.right + sx,
          bottom: rect.bottom + sy,
        })
      }
      return list
    }

    // 框选动画帧：更新选框位置并用纯内存矩形相交算出框中条目
    const flushFrame = () => {
      rafId = null
      if (!active) return
      const sx = window.scrollX
      const sy = window.scrollY
      const curDocX = latestClientX + sx
      const curDocY = latestClientY + sy

      const minDocX = Math.min(startDocX, curDocX)
      const maxDocX = Math.max(startDocX, curDocX)
      const minDocY = Math.min(startDocY, curDocY)
      const maxDocY = Math.max(startDocY, curDocY)

      setBox({
        left: minDocX - sx,
        top: minDocY - sy,
        width: maxDocX - minDocX,
        height: maxDocY - minDocY,
      })

      // 纯内存 AABB 矩形相交判定
      const matched: SelectedDiyItem[] = []
      for (let i = 0; i < cachedRects.length; i += 1) {
        const c = cachedRects[i]
        if (c.left <= maxDocX && c.right >= minDocX && c.top <= maxDocY && c.bottom >= minDocY) {
          matched.push({ blockId: c.blockId, itemId: c.itemId })
        }
      }
      onSelectRef.current(matched)
    }

    // 框选起手：左键且在画布空白区（或按住 Alt）才开始追踪
    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return
      if (layerRef.current !== 'none') return
      const target = e.target
      if (!(target instanceof Element)) return
      if (!root.contains(target)) return
      // 支持在画布空白处直接拉框，或按住 Alt 键在画布任意位置起手拉框（解决满屏卡片间隙过窄难起手痛点）
      if (!e.altKey && target.closest(INTERACTIVE_SELECTOR)) return

      // Alt 起手点常落在卡片链接/图标上：不 preventDefault 时浏览器会启动
      // 原生链接拖拽并派发 pointercancel，框选跟踪被取消、选框永不出现
      // （探针实测：altKey 正常、空白区框选正常、Alt 在卡片上恒失败）。
      // 决定跟踪后抑制原生拖拽与文本选择起手，框选意图优先。
      e.preventDefault()

      tracking = true
      active = false
      startClientX = e.clientX
      startClientY = e.clientY
      latestClientX = e.clientX
      latestClientY = e.clientY
      startDocX = e.clientX + window.scrollX
      startDocY = e.clientY + window.scrollY
      cachedRects = []
    }

    // 框选拖动：移动超 6px 才激活并缓存视口内卡片矩形，动画帧节流刷新
    const onPointerMove = (e: PointerEvent) => {
      if (!tracking) return
      latestClientX = e.clientX
      latestClientY = e.clientY

      if (!active) {
        const dx = latestClientX - startClientX
        const dy = latestClientY - startClientY
        if (Math.hypot(dx, dy) < MARQUEE_THRESHOLD_PX) return
        active = true
        cachedRects = captureViewportCards()
        onLayerRef.current('marquee')
        document.body.style.userSelect = 'none'
      }

      if (rafId === null) {
        rafId = window.requestAnimationFrame(flushFrame)
      }
    }

    // 框选结束：有框选时清选框复位，单击空白区则清空选区
    const endMarquee = () => {
      if (!tracking) return
      const wasActive = active
      tracking = false
      active = false
      cachedRects = []
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId)
        rafId = null
      }
      if (wasActive) {
        document.body.style.userSelect = ''
        setBox(null)
        onLayerRef.current('none')
      } else {
        // 单击空白区自动清空选区
        onClearRef.current()
      }
    }

    root.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('pointermove', onPointerMove, { passive: true })
    window.addEventListener('pointerup', endMarquee)
    window.addEventListener('pointercancel', endMarquee)

    return () => {
      root.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', endMarquee)
      window.removeEventListener('pointercancel', endMarquee)
      if (rafId !== null) window.cancelAnimationFrame(rafId)
      if (active) {
        document.body.style.userSelect = ''
        onLayerRef.current('none')
      }
    }
  }, [containerRef, enabled])

  if (!box || box.width < 2 || box.height < 2) return null

  return (
    <div
      data-testid="marquee-box"
      aria-hidden="true"
      className="pointer-events-none fixed z-[65] rounded-lg border-2 border-info bg-info/15 shadow-sm"
      style={{
        left: `${box.left}px`,
        top: `${box.top}px`,
        width: `${box.width}px`,
        height: `${box.height}px`,
      }}
    />
  )
}
