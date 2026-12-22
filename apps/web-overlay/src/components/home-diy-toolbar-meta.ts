// 自 home-diy-toolbar.tsx 抽出（file-line-ratchet 巨型文件止增殖）：纯常量/类型/纯函数，行为不变。
import type { AccentColor } from '@/lib/modular/use-home-diy'
import type { UserSceneWorkspaceFilter } from '@/lib/modular/user-scenes'
import type { CategoryNode } from '@/lib/modular/category-combine'

/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
export function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

export interface HomeDIYToolbarProps {
  allCategoryIds: string[]
  categoryTitleMap: Record<string, string>
  categories?: CategoryNode[]
  raised?: boolean
  /** 当前首页工作区筛选（navigation-content 的 activeWorkspace 原样透传） */
  activeWorkspace?: UserSceneWorkspaceFilter
}

export const ACCENT_COLORS: { id: AccentColor; name: string; class: string }[] = [
  { id: 'default', name: '经典极客', class: 'bg-zinc-800 dark:bg-zinc-200' },
  { id: 'violet', name: '赛博紫', class: 'bg-violet-500' },
  { id: 'emerald', name: '翡翠绿', class: 'bg-emerald-500' },
  { id: 'amber', name: '琥珀金', class: 'bg-amber-500' },
  { id: 'rose', name: '玫瑰红', class: 'bg-rose-500' },
]
