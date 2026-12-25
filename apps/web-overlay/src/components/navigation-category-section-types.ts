import type { CategoryNode } from '@/lib/modular/category-combine'
import type { CardDisplayMode } from '@/lib/modular/use-home-diy'
import type { LayoutBlock, WorkspaceBreakpointKey } from '@/lib/modular/workspace-layout-v2'
import type { NavigationItem, NavigationSubItem } from '@/types/navigation'
import type { SiteConfig } from '@/types/site'

/** navigation-category-section props 与默认子分组辅助（行数棘轮拆分）。 */
export interface NavigationCategorySectionProps {
  category: CategoryNode | (NavigationItem & { isCustom?: boolean })
  index: number
  totalCategories: number
  allCategoryIds: string[]
  gridColumnsClass: string
  cardDisplayMode: CardDisplayMode
  selectionMode: boolean
  selectedIds: string[]
  siteData: SiteConfig
  setAddSiteTargetCatId: (id: string | null) => void
  setPeekItem: (item: NavigationSubItem | null, categoryId?: string) => void
  keyboardHintId?: string
  toggleSelectOne: (siteId: string) => void
  cardsPerGroup?: number
  dialDigitById?: ReadonlyMap<string, number>
  siteTitleById?: ReadonlyMap<string, string>
  showCompleteContent?: boolean
  activeTotalCount?: number
  initialSelectedSubCatId?: string | null
  onSubCategoryChange?: (subCatId: string | null) => void
  embeddedInBento?: boolean
  bentoBlock?: LayoutBlock
  bentoBreakpoint?: WorkspaceBreakpointKey
  bentoTotalCols?: number
  isBlockSelected?: boolean
  onSelectBlock?: (blockId: string) => void
  onQuickToggleWidth?: (blockId: string, nextW: number, breakpoint?: WorkspaceBreakpointKey) => void
  onTrashBlock?: (blockId: string, title: string) => void
  isCompactOutline?: boolean
  onNeedFullCategory?: () => void
}

export const MANY_SUBCATEGORIES_THRESHOLD = 8

export function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

import { resolveRegionRankContext } from '@/lib/site-locale/site-locale-rank'

/** 首页中文试点默认地区上下文（SSR 与首帧一致，零水合分叉）。 */
export const DEFAULT_HOME_REGION_CTX = resolveRegionRankContext({ manual: 'CN', lang: 'zh' })

export function buildQuickDigitMap(slots: Record<string, string> | null | undefined): Map<string, string> {
  const map = new Map<string, string>()
  for (const [digit, siteId] of Object.entries(slots || {})) {
    if (typeof siteId === 'string' && siteId && !map.has(siteId)) map.set(siteId, digit)
  }
  return map
}

export function defaultSubCatIdFor(
  category: { subCategories?: Array<{ id: string; enabled?: boolean; items?: unknown[] }> | null },
): string | null {
  const subs = category.subCategories
  if (!subs || subs.length <= MANY_SUBCATEGORIES_THRESHOLD) return null
  const first = subs.find((sub) => (sub.items?.length ?? 0) > 0 && sub.enabled !== false)
  return first ? first.id : null
}
