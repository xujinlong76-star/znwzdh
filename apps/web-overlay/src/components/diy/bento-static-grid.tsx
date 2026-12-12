'use client'

/**
 * 浏览态 12 列 Bento 静态 CSS Grid 渲染器（零 react-grid-layout 运行时开销、零首屏 CLS）。
 *
 * 特点：
 * 1. 非 DIY 编辑态下不加载 RGL JS/CSS，不挂任何拖拽/缩放监听；
 * 2. 通过 ResizeObserver 测量父容器真实宽度，自动切换 lg(12列) / md(8列) / sm(4列) 独立断点；
 * 3. 每个区块外壳自带 `container-type: inline-size`（@container），左右并排时内部卡片列数按区块自身宽度自适应；
 * 4. 完整还原 `heightMode === 'fixed-scroll'` 固定高度内部滚动与视口外 `content-visibility: auto`。
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  DEFAULT_WORKSPACE_GAP,
  DEFAULT_WORKSPACE_ROW_HEIGHT,
  colsForBreakpoint,
  reconcileBreakpointBlocks,
  resolveBreakpointForWidth,
  type AvailableWorkspaceBlock,
  type LayoutBlock,
  type WorkspaceBreakpointKey,
  type WorkspaceLayoutV2,
} from '@/lib/modular/workspace-layout-v2'

interface BentoStaticGridProps {
  layout: WorkspaceLayoutV2
  availableBlocks: readonly AvailableWorkspaceBlock[]
  renderBlock: (block: LayoutBlock, meta: { breakpoint: WorkspaceBreakpointKey; totalCols: number; index: number }) => ReactNode
}

/**
 * 静态 Bento 网格：按容器宽度定断点渲染区块，浏览态专用（无拖拽）。
 * 历史断点宽度错误（lg 下全是 8 列）时自动补齐全宽。
 * @param layout 工作台布局
 * @param availableBlocks 可用区块
 * @param renderBlock 区块渲染回调
 * @returns 静态网格
 */
export function BentoStaticGrid({
  layout,
  availableBlocks,
  renderBlock,
}: BentoStaticGridProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null)

  // 默认未分栏布局（全部块均为全宽单列）时，无需挂 ResizeObserver 触发首帧二次重渲染，
  // 消除普通浏览态挂载瞬间的无效整网格重排；仅当用户自定义了并排分栏时才按容器宽度切断点。
  const needsBreakpointMeasure = useMemo(() => {
    const bps: WorkspaceBreakpointKey[] = ['lg', 'md', 'sm']
    return bps.some((bp) => {
      const cols = colsForBreakpoint(bp)
      const bpBlocks = layout.breakpoints?.[bp]
      return Array.isArray(bpBlocks) && bpBlocks.some((b) => b.x > 0 || b.w < cols)
    })
  }, [layout.breakpoints])

  useEffect(() => {
    if (!needsBreakpointMeasure) return
    const el = containerRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    // 容器宽度变化时同步实测宽度
    const sync = () => {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0) setMeasuredWidth(rect.width)
    }
    sync()
    const observer = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width
      if (typeof w === 'number' && w > 0) setMeasuredWidth(w)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [needsBreakpointMeasure])

  // SSR 首帧默认 lg（12 列）；客户端挂载后按容器真实宽度切换 lg / md / sm
  const breakpoint: WorkspaceBreakpointKey =
    measuredWidth !== null ? resolveBreakpointForWidth(measuredWidth) : 'lg'
  const totalCols = colsForBreakpoint(breakpoint)
  const rowHeight = layout.gridConfig.rowHeight || DEFAULT_WORKSPACE_ROW_HEIGHT
  const [gapX, gapY] = layout.gridConfig.gap || DEFAULT_WORKSPACE_GAP

  const blocks = useMemo(() => {
    const raw = reconcileBreakpointBlocks(layout, breakpoint, availableBlocks)
    // 兜底自愈：若历史断点错把 md(8列) 宽度写入了 lg(12列) 导致全盘区块 x=0 且 w=8
    // （没有任何并排块、右侧白白空出 4/12 死区），浏览态自动补齐到全宽。
    if (
      breakpoint === 'lg' &&
      totalCols === 12 &&
      raw.length > 0 &&
      raw.every((b) => b.x === 0 && b.w === 8)
    ) {
      return raw.map((b) => ({ ...b, w: 12 }))
    }
    return raw
  }, [layout, breakpoint, availableBlocks, totalCols])

  return (
    <div
      ref={containerRef}
      data-bento-canvas="static"
      data-bento-bp={breakpoint}
      data-bento-cols={totalCols}
      className="grid w-full items-start grid-flow-dense"
      style={{
        gridTemplateColumns: `repeat(${totalCols}, minmax(0, 1fr))`,
        columnGap: `${gapX}px`,
        rowGap: `${gapY}px`,
      }}
    >
      {blocks.map((block, index) => {
        const fixedMaxHeightPx =
          block.heightMode === 'fixed-scroll'
            ? block.h * rowHeight + Math.max(0, block.h - 1) * gapY
            : undefined
        return (
          <div
            key={block.id}
            data-testid="layout-block"
            data-block-id={block.id}
            data-bento-block-id={block.id}
            data-bento-block-type={block.type}
            data-bento-bp={breakpoint}
            data-bento-x={block.x}
            data-bento-y={block.y}
            data-bento-w={block.w}
            data-bento-h={block.h}
            className="min-w-0 @container"
            style={{
              gridColumn: `${block.x + 1} / span ${block.w}`,
              containerType: 'inline-size',
              ...(fixedMaxHeightPx
                ? { maxHeight: `${fixedMaxHeightPx}px`, overflowY: 'auto' as const }
                : {}),
            }}
          >
            {renderBlock(block, { breakpoint, totalCols, index })}
          </div>
        )
      })}
    </div>
  )
}
