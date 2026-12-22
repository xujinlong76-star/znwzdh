// 自 diy-drag-kit.tsx 抽出（file-line-ratchet 止增殖）：排序投影的纯读取函数，行为不变。

/**
 * 读取 @dnd-kit/react/sortable 乐观排序后挂在 operation.source 上的投影索引与分组。
 * 当 OptimisticSortingPlugin 在 dragOver 阶段把被拖卡片移到新位置后，
 * dragEnd 时的 event.operation.target 往往指向 source 自身；此时通过
 * initialIndex / index / initialGroup / group 可精准还原最终落位。
 */
export interface SortableProjection {
  index: number
  initialIndex: number
  group?: string
  initialGroup?: string
}

// 从未知原始数据读排序投影：字段类型不对返回 null
export function readSortableProjection(raw: unknown): SortableProjection | null {
  if (!raw || typeof raw !== 'object') return null
  const rec = raw as Record<string, unknown>
  if (typeof rec.index !== 'number' || typeof rec.initialIndex !== 'number') return null
  return {
    index: rec.index,
    initialIndex: rec.initialIndex,
    group: rec.group != null ? String(rec.group) : undefined,
    initialGroup: rec.initialGroup != null ? String(rec.initialGroup) : undefined,
  }
}

