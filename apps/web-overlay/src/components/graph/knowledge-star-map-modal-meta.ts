// 自 knowledge-star-map-modal.tsx 抽出（file-line-ratchet 巨型文件止增殖）：纯常量/类型/纯函数，行为不变。
/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
export function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

export interface KnowledgeStarMapModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export type ActiveTab = 'star-map' | 'path-finder' | 'dedup-audit'
