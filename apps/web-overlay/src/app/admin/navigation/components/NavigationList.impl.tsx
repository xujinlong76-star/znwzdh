'use client'

import { AdminSortableList } from './AdminSortableList'
import { NavigationCard } from './NavigationCard'
import type { NavigationItem } from '@/types/navigation'

export interface NavigationListProps {
  items: NavigationItem[]
  /** 拖拽松手：源索引、目标索引（移动后最终槽位）、被拖项 id */
  onReorder: (sourceIndex: number, destinationIndex: number, itemId: string) => void
  onUpdate: () => void
  onMoveToTop: (id: string) => void
  onMoveToBottom: (id: string) => void
}

/**
 * 拖拽列表实现（§4.2：@dnd-kit 单栈，AdminSortableList 承接排序）。
 * 页面只静态引用同目录的 `NavigationList` 包装器，这个文件（以及
 * `@dnd-kit/*`、`NavigationCard` 的整套对话框依赖）会进入异步
 * chunk，列表数据渲染后才加载。
 */
export function NavigationList({
  items,
  onReorder,
  onUpdate,
  onMoveToTop,
  onMoveToBottom,
}: NavigationListProps) {
  return (
    <AdminSortableList
      items={items}
      getId={(item) => item.id}
      onReorder={onReorder}
      className="space-y-4"
      itemLabel="导航项"
      renderItem={(item, index, state) => (
        <NavigationCard
          item={item}
          isDragging={state.isDragging}
          onUpdate={onUpdate}
          showMoveToTop={index > 0}
          showMoveToBottom={index < items.length - 1}
          onMoveToTop={() => onMoveToTop(item.id)}
          onMoveToBottom={() => onMoveToBottom(item.id)}
        />
      )}
    />
  )
}
