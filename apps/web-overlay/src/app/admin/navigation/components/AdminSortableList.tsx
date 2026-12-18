'use client'

import { useCallback, useMemo, type ReactNode } from 'react'
import {
  DragDropProvider,
  KeyboardSensor,
  PointerSensor,
  type DragEndEvent,
} from '@dnd-kit/react'
import { useSortable } from '@dnd-kit/react/sortable'
import { cn } from '@/lib/utils'
// dnd-kit 0.5.3 的 DragDropProvider Props 用 React 18 PropsWithChildren，
// 与本项目 React 19 的 JSX children 校验冲突（children 属性被判不存在）；
// 仅此处的类型适配，运行时行为不变。
const DndProvider = DragDropProvider as unknown as React.ComponentType<
  React.ComponentProps<typeof DragDropProvider> & { children: ReactNode }
>

/**
 * 管理端单列排序列表（§4.2：pangea 迁移到 @dnd-kit 单栈）。
 *
 * 语义与 pangea 版逐字对齐：整行可拖（行内按钮/输入不触发拖拽，
 * 由 PointerSensor 默认 preventActivation 排除交互元素）、松手按
 * 「源索引 → 目标索引」做 splice 移动，目标索引是移动后的最终槽位——
 * 与 pangea DropResult.destination.index 同口径，页面既有的
 * splice + 落盘逻辑零改动。键盘：行可聚焦，空格开始、方向键移动、
 * 回车放下、Esc 取消（KeyboardSensor 默认键位，与 pangea 的
 * 键盘拖拽等价）。
 *
 * 落点读取走 sortable 投影（initialIndex → index）：OptimisticSortingPlugin
 * 在 dragOver 阶段已把被拖行移到新槽位，dragEnd 的 target 往往指向
 * 自身，投影索引才是最终落位（与 diy-drag-kit 同一读法）。
 */

export interface AdminSortableRowState {
  isDragging: boolean
  isDropTarget: boolean
}

export interface AdminSortableListProps<T> {
  items: T[]
  getId: (item: T) => string
  /** 松手回调：源索引、目标索引（最终槽位）、被拖项 id；同位松手不回调 */
  onReorder: (sourceIndex: number, destinationIndex: number, itemId: string) => void
  renderItem: (item: T, index: number, state: AdminSortableRowState) => ReactNode
  /** 行外层类名（布局间距等） */
  className?: string
  /** 行类名（卡片外观）；拖拽中自动叠加半透明与描边 */
  rowClassName?: string
  /** 读屏拖拽说明的项名（如「导航项」） */
  itemLabel?: string
}

/** splice 移动：把 from 处元素移到 to 槽位（to 为移动后的最终索引） */
export function applyIndexMove<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items]
  if (from < 0 || from >= next.length) return next
  const clampedTo = Math.max(0, Math.min(to, next.length - 1))
  const [moved] = next.splice(from, 1)
  next.splice(clampedTo, 0, moved)
  return next
}

interface SortableProjection {
  index: number
  initialIndex: number
}

function readSortableProjection(raw: unknown): SortableProjection | null {
  if (!raw || typeof raw !== 'object') return null
  const rec = raw as Record<string, unknown>
  if (typeof rec.index !== 'number' || typeof rec.initialIndex !== 'number') return null
  return { index: rec.index, initialIndex: rec.initialIndex }
}

function AdminSortableRow<T>({
  item,
  index,
  getId,
  renderItem,
  rowClassName,
  itemLabel,
}: {
  item: T
  index: number
  getId: (item: T) => string
  renderItem: (item: T, index: number, state: AdminSortableRowState) => ReactNode
  rowClassName?: string
  itemLabel: string
}) {
  const id = getId(item)
  const { ref, isDragging, isDropTarget } = useSortable({
    id,
    index,
    group: 'admin-sortable-list',
    data: { index },
  })
  return (
    <div
      ref={ref}
      tabIndex={0}
      role="button"
      aria-roledescription="可拖拽排序项"
      aria-label={`${itemLabel}第 ${index + 1} 项：按空格开始拖拽，方向键移动，回车放下，Esc 取消`}
      style={{ touchAction: 'manipulation' }}
      className={cn(
        'cursor-grab active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60',
        isDragging && 'opacity-60 ring-2 ring-primary/50',
        !isDragging && isDropTarget && 'ring-2 ring-primary/40',
        rowClassName,
      )}
    >
      {renderItem(item, index, { isDragging, isDropTarget })}
    </div>
  )
}

export function AdminSortableList<T>({
  items,
  getId,
  onReorder,
  renderItem,
  className,
  rowClassName,
  itemLabel = '列表项',
}: AdminSortableListProps<T>) {
  const sensors = useMemo(() => [PointerSensor.configure({}), KeyboardSensor.configure({})], [])

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      if (event.canceled) return
      const source = event.operation.source
      if (!source) return
      const projection = readSortableProjection(source)
      const from = projection?.initialIndex ?? (source.data as { index?: number } | undefined)?.index
      if (typeof from !== 'number') return
      let to = projection?.index
      if (typeof to !== 'number') {
        const target = event.operation.target
        const targetIndex = (target?.data as { index?: number } | undefined)?.index
        if (typeof targetIndex !== 'number') return
        to = targetIndex
      }
      const clampedTo = Math.max(0, Math.min(to, items.length - 1))
      if (from === clampedTo) return
      onReorder(from, clampedTo, String(source.id))
    },
    [items.length, onReorder],
  )

  return (
    <DndProvider sensors={sensors} onDragEnd={handleDragEnd}>
      <div className={className}>
        {items.map((item, index) => (
          <AdminSortableRow
            key={getId(item)}
            item={item}
            index={index}
            getId={getId}
            renderItem={renderItem}
            rowClassName={rowClassName}
            itemLabel={itemLabel}
          />
        ))}
      </div>
    </DndProvider>
  )
}
