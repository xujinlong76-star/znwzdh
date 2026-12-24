/**
 * 分类区块 props 与子分类默认展开判定
 * （从 navigation-category-section.tsx 拆出，文件行数棘轮真实拆分；逻辑原样移动）。
 */
import type { CategoryNode } from '@/lib/modular/category-combine'
import type { NavigationItem, NavigationSubItem } from '@/types/navigation'
import type { SiteConfig } from '@/types/site'
import type { CardDisplayMode } from '@/lib/modular/use-home-diy'
import type { LayoutBlock, WorkspaceBreakpointKey } from '@/lib/modular/workspace-layout-v2'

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
  /** 卡片键盘操作说明的 DOM id（页面级只渲染一份） */
  keyboardHintId?: string
  toggleSelectOne: (siteId: string) => void
  /**
   * 每组（直属站点 / 每个二级分类）首屏渲染的卡片数，超出部分渐进披露。
   * <=0 或未传 = 不限制（恢复全量 SSR 的旧行为）。
   */
  cardsPerGroup?: number
  /**
   * 数字直达映射（站点 id → 数字键 1~9），由 navigation-content 的
   * buildDialMap 算出并透传：卡片角标只读它，不自己重算顺序。
   * 挂载前为 undefined（SSR 与首帧不渲染角标，避免水合分叉）。
   */
  dialDigitById?: ReadonlyMap<string, number>
  /** 全站标题索引（id → 标题）：卡片 ⋯ 菜单绑定快拨位时，报出被顶掉站点的站名 */
  siteTitleById?: ReadonlyMap<string, string>
  /** 点击左侧分类进入直达聚焦视图时，直接完整展示该分类全部子分类与全部站点（不截断折叠） */
  showCompleteContent?: boolean
  /** 点击左侧二级分类直达时，默认选中并完整展示对应子分类 */
  initialSelectedSubCatId?: string | null
  /** 子分类标签切换回调（用于同步顶部聚焦面包屑与左侧栏激活态） */
  onSubCategoryChange?: (subCatId: string | null) => void
  /** Phase 2：是否挂载在 12 列 Bento 自由画布内 */
  embeddedInBento?: boolean
  /** Phase 2：当前区块在当前断点下的 LayoutBlock 元数据 */
  bentoBlock?: LayoutBlock
  /** Phase 2：当前断点 key（lg / md / sm），防止跨断点切换宽高误写到 lg */
  bentoBreakpoint?: WorkspaceBreakpointKey
  /** Phase 2：当前断点总列数（12 / 8 / 4） */
  bentoTotalCols?: number
  /** Phase 2：是否在区块属性检查器中被选中 */
  isBlockSelected?: boolean
  /** Phase 2：选中区块回调 */
  onSelectBlock?: (blockId: string) => void
  /** Phase 2：一键快捷切换并排/全宽列宽 */
  onQuickToggleWidth?: (blockId: string, nextW: number, breakpoint?: WorkspaceBreakpointKey) => void
  /** Phase 2：直接隐藏该一级分类区块至回收站 */
  onTrashBlock?: (blockId: string, title: string) => void
  /** Phase 2：紧凑大纲态（手动全景模式或拖动高区块时的视觉紧凑态） */
  isCompactOutline?: boolean
  /** 预览裁剪 partial 分类需要全量时回调（展开/筛选/切子分类触发，
   * 父级按需取数整类替换）；全量分类传了也不会被误触发取数。 */
  onNeedFullCategory?: () => void
}

/**
 * 子分类较多的分类默认只展开第一个子类（2026-11-25 首屏优化，用户拍板「默认折叠子类」）。
 *
 * 背景：「AI 工具」有 17 个子分类 96 张卡，在「全部」视图下 17 组全部平铺，单个分类区块
 * 高 4,645px（整页 42 屏）。子分类切换条（role=tablist）本来就存在，选中某个 tab 即
 * 全量展开该组——所以「默认选中第一个子类」就能把 96 卡收成一组，其余 16 组收在切换条里，
 * 不新增任何 UI，也不改数据。
 *
 * 水合安全：判定只依赖 props（category.subCategories），服务端与客户端首帧结论一致，
 * 不读 mount / 视口 / localStorage。阈值取 8：≤8 个子类的分类保持「全部」视图不变。
 * 筛选态、聚焦直达（initialSelectedSubCatId）、编辑态都不受影响——它们各自显式传值。
 *
 * 2026-11-26 孤儿行规则豁免（主聊裁决）：选中子分类后该组是全量展开的完整列表，
 * 末行不满是自然收尾，不是布局缺陷——孤儿行断言（e2e/category-block-a11y.spec.ts）
 * 只约束收起/限量 teaser 网格。组件侧用 data-grid-expanded 显式标记完整列表
 * （与 data-grid-folded 互斥）；不要为凑整倍数向下切卡片，那会藏掉真实站点。
 */
export const MANY_SUBCATEGORIES_THRESHOLD = 8

/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 容器 id 为原型名时顺序/覆盖会静默丢失；defineProperty 恒建 own 属性。 */
export function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

export function defaultSubCatIdFor(category: { subCategories?: Array<{ id: string; enabled?: boolean; items?: unknown[] }> | null }): string | null {
  const subs = category.subCategories
  if (!subs || subs.length <= MANY_SUBCATEGORIES_THRESHOLD) return null
  const first = subs.find((sub) => (sub.items?.length ?? 0) > 0 && sub.enabled !== false)
  return first ? first.id : null
}
