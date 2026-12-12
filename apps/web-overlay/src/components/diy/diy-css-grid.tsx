/**
 * 模块化画布 CSS 网格（§4.2：RGL 外层网格退役，拖拽收敛 @dnd-kit 单栈）。
 *
 * 数据模型不变：只存小组件顺序 + colSpan/rowSpan，坐标读时派生。
 * 旧 RGL 路径是 widgetsToGrid 流式派生 (x,y) → RGL 垂直压实渲染 →
 * 松手按 (y,x) 折回顺序；这里用 CSS grid 流式放置（grid-auto-flow:
 * row，行主序、超宽换行、行高 175px 与旧口径一致）直接按顺序渲染，
 * 拖拽走内层 DiySortableWidget 的 sortable（指针/触屏/键盘同一通道），
 * 松手按索引移动提交顺序——落盘顺序与旧路径同口径（金标见
 * test/modular-grid-drag-golden.test.ts）。
 *
 * 列数响应式与旧口径一致（colsForWidth：≥1024px 12 列，窄屏逐档
 * 收窄到 2 列）；超宽项钳到当前列数，colSpan/rowSpan 本身不丢。
 * 缩放仍由 ModularItem 的 ModuleResizeHandles 权威处理（旧 RGL
 * 缩放本就关闭），本文件只管定位与列数。
 */
'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  GRID_MARGIN_PX,
  GRID_ROW_HEIGHT_PX,
  clampWidgetSize,
  colsForWidth,
  type WidgetGridInput,
} from '@/lib/modular/grid-layout'

interface DiyCssGridProps<T extends WidgetGridInput> {
  widgets: T[]
  renderItem: (widget: T, index: number) => ReactNode
  className?: string
}

export function DiyCssGrid<T extends WidgetGridInput>({
  widgets,
  renderItem,
  className,
}: DiyCssGridProps<T>) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(0)

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const update = () => setWidth(el.clientWidth)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const cols = colsForWidth(width)

  return (
    <div ref={containerRef} className={className}>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
          gridAutoRows: `${GRID_ROW_HEIGHT_PX}px`,
          gridAutoFlow: 'row',
          gap: `${GRID_MARGIN_PX}px`,
        }}
      >
        {widgets.map((widget, index) => {
          const { w, h } = clampWidgetSize(widget.colSpan, widget.rowSpan, cols)
          return (
            <div
              key={widget.id}
              className="h-full min-w-0"
              style={{ gridColumn: `span ${w}`, gridRow: `span ${h}` }}
            >
              {renderItem(widget, index)}
            </div>
          )
        })}
      </div>
    </div>
  )
}
