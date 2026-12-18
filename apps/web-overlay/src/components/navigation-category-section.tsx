'use client'

/**
 * 首页单个分类区块（从 navigation-content.tsx 拆出，2026-10-19 P1-2）。
 *
 * 负责分类标题、折叠/置顶/排序控件、一级与二级站点的拖拽/收录/多选。
 * 共享状态直接走 useHomeDIY()，拖拽目标等跨区块 UI 状态由父组件注入。
 */
import { useMemo, useState, useCallback, useEffect, useRef, memo, startTransition } from 'react'
import Link from 'next/link'
import dynamic from 'next/dynamic'
import { NavigationCard } from '@/components/navigation-card'
import { FolderCardWithMergeHighlight } from '@/components/folder-card-with-merge-highlight'
import { useSiteSignals } from '@/lib/site-signals'
import { CategoryInSituControls } from '@/components/category-in-situ-controls'
import { HorizontalScrollFade } from '@/components/horizontal-scroll-fade'
/**
 * 模块缩放手柄（Bundle 瘦身第三刀 a）：手柄本体约 20KB 代码，只在排版编辑态
 * 才渲染（非编辑态返回 null），平时不进 `/` 初始 chunk。`next/dynamic`
 * + `isEditingLayout &&` 门保证首屏既不渲染也不拉 chunk；进入编辑态
 * 才首次加载（约 12KB，本机 <100ms，慢速 4G 约 300–600ms）。
 * module-resize-store.ts 零改动：尺寸状态仍由父组件静态 import 使用。
 */
const ModuleResizeHandles = dynamic(
  () =>
    import('@/components/modular/module-resize-handles').then((m) => m.ModuleResizeHandles),
  { ssr: false, loading: () => null },
)
import { useModuleWindowSize } from '@/lib/modular/module-resize-store'
import { useDisplayMode } from '@/lib/modular/use-display-mode'
import { ChevronDown, GripVertical, Lock, Pin, Plus, SlidersHorizontal, Sparkles, Search, X, Link2, Network, Eye, EyeOff, RotateCcw, Check } from 'lucide-react'
import { Button } from '@/registry/new-york/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/registry/new-york/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import {
  computeAdaptiveSiteRanking,
  sortCategoryItemsWithOrder,
  sortCategoryItemsWithPinned,
} from '@/lib/modular/diy-presets'
import { useHomeDIY } from '@/lib/modular/use-home-diy'
import type { CategoryRankingMode } from '@/lib/modular/home-diy-storage'
import {
  collectTrashedFolderSiteIds,
  expandInlineSiteIds,
  resolveBlockItemNodes,
  type BlockItemNode,
  type FolderItemNode,
  type LayoutBlock,
  type SiteCardSpan,
  type WorkspaceBreakpointKey,
} from '@/lib/modular/workspace-layout-v2'
import { useSharedDiyDragKit } from '@/components/diy/diy-drag-context'
import { sortItemsByVisitFrequency, type VisitStats } from '@/lib/offline-recent'
import { useHomeDiyGrid } from '@/lib/modular/use-home-diy-grid'
import type { CardMoveDirection, DiyCardDragData } from '@/lib/modular/diy-drag'
import { useFeatureMask } from '@/lib/modular/feature-mask-store'
import { countCategorySites } from '@/lib/modular/category-counts'
import { countCountableItems } from '@/lib/site-counts'
import { observeGridColumns, resyncAllObservedGrids } from '@/lib/grid-column-observer'
import { useGridColumns } from '@/hooks/usePreviewCount'
import { CARD_GRID } from '@/lib/responsive-grid'
import {
  computePreviewCountForMode,
  getCardDisplayModeMeta,
  getGridClassForCardMode,
  normalizeCardDisplayMode,
  resolveEffectiveViewMode,
} from '@/lib/modular/card-display-modes'
import { useIsMobileViewport } from '@/components/initial-view-mode-context'
import { categoryHref } from '@/lib/seo/category-url'
import { MIN_SITES_FOR_CATEGORY_INDEX } from '@/lib/seo/thresholds'
import { buildCategoryNameIndex, sanitizeSiteTags, isPollutedTag } from '@/lib/tag-hygiene'
import type { CardDisplayMode } from '@/lib/modular/use-home-diy'
import { toast } from '@/components/ui/use-toast'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { copyText } from '@/lib/clipboard'
import type { CategoryNode } from '@/lib/modular/category-combine'
import type { NavigationItem, NavigationCategory, NavigationSubItem } from '@/types/navigation'
import type { SiteConfig } from '@/types/site'
import { useExternalLinkTarget } from '@/lib/user-preferences'
import { useSiteViewModel } from '@/components/site-view-context'
import { externalLinkRelAttr } from '@/lib/site-settings'
import { initialRevealCount, nextRevealCount } from '@/lib/progressive-reveal'
import { prefersReducedMotion } from '@/lib/motion'
import {
  hasActiveDecisionFilter,
  matchesDecisionFilters,
  type DecisionFilterState,
} from '@/lib/site-decision-badges'
import { isProxyRequiredSite, useNetworkMode } from '@/lib/network-mode'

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
  /** 二级分片：该分类处于首屏局部预览态（partial: true）时，展开/切子类/筛选时按需升级为全量 */
  onRequestFullCategory?: () => void
  /** 二级分片：该分类正在后台补全全量站点 */
  isLoadingFullCategory?: boolean
  /** P0-B：首页全局 4 维避坑决策快筛（国内直连 / 开源免费 / 免登录 / 原生中文） */
  decisionFilters?: DecisionFilterState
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
const MANY_SUBCATEGORIES_THRESHOLD = 8


/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 容器 id 为原型名时顺序/覆盖会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

function defaultSubCatIdFor(category: { subCategories?: Array<{ id: string; enabled?: boolean; items?: unknown[] }> | null }): string | null {
  const subs = category.subCategories
  if (!subs || subs.length <= MANY_SUBCATEGORIES_THRESHOLD) return null
  const first = subs.find((sub) => (sub.items?.length ?? 0) > 0 && sub.enabled !== false)
  return first ? first.id : null
}


/**
 * 分类内排序方式切换（P0-B，2026-11-26）：三种模式全是已有排序，不编造：
 *   - adaptive 自适应热度：computeAdaptiveSiteRanking（既有）；
 *   - default 站内综合：sortCategoryItemsWithPinned（既有，置顶优先 + 收录次序）；
 *   - frequent 我的常用：sortItemsByVisitFrequency（本机点击次数，既有数据）。
 * 「最新收录」不在此列：首页 navigation.json 子项无收录日期字段、首页不取
 * 中枢数据，该模式没有可排的数据，硬上就是假功能（见 diy-presets 注释）。
 */
export const RANKING_MODE_OPTIONS: ReadonlyArray<{
  id: CategoryRankingMode
  label: string
  hint: string
}> = [
  { id: 'adaptive', label: '自适应热度', hint: '按热度与趋势加权' },
  { id: 'default', label: '站内综合', hint: '置顶优先，其余按收录次序' },
  { id: 'frequent', label: '我的常用', hint: '按本机点击次数排序' },
]

export function sortCategoryItemsByMode<T extends { id: string }>(
  items: T[],
  pinnedItemIds: string[],
  mode: CategoryRankingMode,
  visitStats: Readonly<Record<string, VisitStats>> = {},
  nowMs = 0,
): T[] {
  // P0-B + P0-D 合并：自适应分支须把 visitStats 透传给 computeAdaptiveSiteRanking，
  // 否则频次项恒为 {}、P0-D 接通的个人频次在自适应模式下静默失效。
  // nowMs 由调用方挂载后注入真实时刻（预渲染/首帧为 0，此时 visitStats
  // 亦为空、衰减不参与计算），避免预渲染期读 Date.now()。
  if (mode === 'adaptive') return computeAdaptiveSiteRanking(items, { pinnedItemIds, visitStats, now: nowMs })
  if (mode === 'frequent') return sortItemsByVisitFrequency(items, visitStats, pinnedItemIds)
  return sortCategoryItemsWithPinned(items, pinnedItemIds)
}


export const NavigationCategorySection = memo(function NavigationCategorySection({
  category,
  index,
  totalCategories,
  allCategoryIds,
  gridColumnsClass: _gridColumnsClass,
  cardDisplayMode,
  selectionMode,
  selectedIds,
  siteData,
  setAddSiteTargetCatId,
  setPeekItem,
  keyboardHintId,
  toggleSelectOne,
  cardsPerGroup = 0,
  dialDigitById,
  siteTitleById,
  showCompleteContent = false,
  initialSelectedSubCatId = null,
  onSubCategoryChange,
  embeddedInBento = false,
  bentoBlock,
  bentoBreakpoint,
  bentoTotalCols = 12,
  isBlockSelected = false,
  onSelectBlock,
  onQuickToggleWidth,
  onTrashBlock,
  isCompactOutline = false,
  onRequestFullCategory,
  isLoadingFullCategory = false,
  decisionFilters,
}: NavigationCategorySectionProps) {
  "use memo"
  const {
    mounted,
    isEditingLayout,
    rankingMode,
    setRankingMode,
    // P0 D：个人访问频次（navhub_visit_counts_v1），调用点传给自适应排序；
    // 无数据时为 {}，分数全 0、稳定排序保住冷启动文件顺序。
    // （P0-B + P0-D 合并：取 useHomeDIY 的 visitStats——与组件本地
    // readVisitCounts() 同键同形，且挂载 + 同页事件 + 跨标签事件即时刷新，
    // 比仅 focus 时重读更新；本地 state 已删，见下。）
    visitStats,
    categoryOrder,
    pinnedCategoryIds,
    hiddenCategoryIds,
    unhideCategory,
    categoryDensityOverrides,
    collapsedCategoryIds,
    pinnedSiteIdsByCategory,
    siteOrderByCategory,
    workspaceLayoutV2,
    toggleSelectedItem,
    selectRangeInContainer,
    setSiteCardSpan,
    renameFolder,
    extractSiteFromFolder,
    trashFolder,
    togglePinSiteInCategory,
    toggleCollapseCategory,
    speedDialPinnedIds,
    pinToSpeedDial,
    unpinFromSpeedDial,
    quickDialSlots,
  } = useHomeDIY()

  // （P0-B + P0-D 合并：本机点击次数改取 useHomeDIY 的 visitStats——与下
  // 面原本地 readVisitCounts() 同键（navhub_visit_counts_v1）同形，且挂载 +
  // 同页事件 + 跨标签 storage 事件即时刷新；本地 state 与 focus 重读已删，
  // 避免与解构出的 visitStats 重名。首帧与 SSR 一致（空表 = 置顶优先原序）。）

  /** 自定义快拨位反查（站点 id → Ctrl+Shift+数字）：卡片 aria-keyshortcuts 用 */
  const quickDigitBySiteId = useMemo(() => {
    const map = new Map<string, string>()
    for (const [digit, siteId] of Object.entries(quickDialSlots || {})) {
      if (typeof siteId === 'string' && siteId && !map.has(siteId)) map.set(siteId, digit)
    }
    return map
  }, [quickDialSlots])

  /**
   * 网格 hook：卡片 ⋯ 菜单的移动走这里（置顶列表重排，不改其它文件）。
   * 分类网格坐标本身目前只作读时派生（gridLayout 未直接渲染）——
   * 分类区块是通栏 section，RGL 的二维坐标对它没有增益；
   * 网格模型真正落地在模块化画布（DiyCssGrid）。
   */
  const { moveCard } = useHomeDiyGrid(allCategoryIds)

  /**
   * 共享 dnd-kit 重型层：由顶层 NavigationContent 加载一次并经 DiyDragKitContext 下发，
   * 彻底消除 18+ 分区重复 import() 与二次全量 setDragKit 级联重渲染。
   */
  const dragKit = useSharedDiyDragKit()

  /** dnd-kit 落点高亮（本区块正被卡片悬停）：复用旧的高亮条样式 */
  const [isCategoryDropTarget, setIsCategoryDropTarget] = useState(false)
  const {
    isCategoryHidden,
    isSubcategoryHidden,
    isSiteHidden,
    bypassMaskTemporarily,
    restoreFeature,
  } = useFeatureMask()

  const linkTarget = useExternalLinkTarget(siteData?.navigation?.linkTarget)
  const siteViewModel = useSiteViewModel()
  const externalRel = externalLinkRelAttr(siteViewModel?.externalLinkRel)

  const speedDialPinnedSet = useMemo(
    () => new Set(speedDialPinnedIds || []),
    [speedDialPinnedIds]
  )

  const handleToggleSpeedDialPin = useCallback(
    (siteId: string) => {
      if (speedDialPinnedSet.has(siteId)) {
        unpinFromSpeedDial(siteId)
      } else {
        pinToSpeedDial(siteId)
      }
    },
    [speedDialPinnedSet, pinToSpeedDial, unpinFromSpeedDial]
  )

  const sectionRef = useRef<HTMLElement | null>(null)
  const isResizingModuleRef = useRef(false)
  const [isResizingSelf, setIsResizingSelf] = useState(false)
  const {
    colSpan: moduleColSpan,
    heightPx: moduleHeightPx,
    isCustomSized: isModuleCustomSized,
    setSize: setModuleSize,
    resetSize: resetModuleSize,
  } = useModuleWindowSize(`cat:${category.id}`, { colSpan: 12 })

  const sectionColSpanClass = {
    4: 'col-span-12 lg:col-span-4',
    5: 'col-span-12 lg:col-span-5',
    6: 'col-span-12 lg:col-span-6',
    7: 'col-span-12 lg:col-span-7',
    8: 'col-span-12 lg:col-span-8',
    9: 'col-span-12 lg:col-span-9',
    10: 'col-span-12 lg:col-span-10',
    11: 'col-span-12 lg:col-span-11',
    12: 'col-span-12',
  }[moduleColSpan] || 'col-span-12'

  /** 网格 DOM 引用（供 useGridColumns 读 data-grid-cols；见 previewLimit）。 */
  const [gridEl, setGridEl] = useState<HTMLDivElement | null>(null)

  const isMobileViewport = useIsMobileViewport()
  const isPinned = pinnedCategoryIds.includes(category.id)
  const isCustom = Boolean(category.isCustom)
  const isCollapsed = Boolean(bentoBlock?.style?.collapsed) || collapsedCategoryIds.includes(category.id)
  const bentoVariantMode: CardDisplayMode | undefined =
    bentoBlock?.style?.cardVariant === 'capsule'
      ? 'minimal'
      : bentoBlock?.style?.cardVariant === 'compact'
        ? 'compact'
        : bentoBlock?.style?.cardVariant === 'icon-only'
          ? 'icon-wall'
          : undefined
  const rawCategoryCardMode = bentoVariantMode || (categoryDensityOverrides && Object.hasOwn(categoryDensityOverrides, category.id) ? categoryDensityOverrides[category.id] : undefined) || cardDisplayMode
  const normalizedCardMode = mounted
    ? resolveEffectiveViewMode(rawCategoryCardMode, isMobileViewport)
    : normalizeCardDisplayMode(rawCategoryCardMode)
  const effectiveCardMode = normalizedCardMode
  const effectiveCardModeMeta = getCardDisplayModeMeta(effectiveCardMode)
  // 展示分层视图（Phase 2）：V2 解析值（global+分类覆盖+预览补丁）落到网格
  // data-* 与 .nav-site-grid；列数仍归 effectiveGridClass/Bento，两层不互覆。
  // 曾被 #320 误改 viewForLegacyMode 致 V2 水合不落网格（门槛①复现），勿回退。
  const { resolved: displayResolved } = useDisplayMode(category.id)
  // 把网格真实列数写成 data-grid-cols 供 previewLimit 整行切片；仅未绑定
  // 或旧节点已卸载时更新 gridEl，锚定首个可见网格，防末尾子分组覆盖。
  // 回调 ref 必须恒定身份：React 19 在回调身份变化时每轮都先调旧回调(null)再调新回调(el)，
  // 每次调用都会 dispatch setGridEl；渐进露出期间 transition 未落盘时 eager bailout 被跳过，
  // 每次 dispatch 都变成同步更新，触发渲染循环直至 React #185（2026-12-07 实测）。
  // 这里曾被改成裸函数并指望 React Compiler memo 化，但实测编译产物无 compiler-runtime、
  // 回调每渲染新建（本地复现 88 次调用），故恢复手写 useCallback([])。
  // 只闭包 setGridEl（稳定）与模块级 observeGridColumns，空依赖安全。
  const gridColumnRef = useCallback((el: HTMLDivElement | null) => {
    if (!el) return
    setGridEl((prev) => (prev && prev.isConnected ? prev : el))
    return observeGridColumns(el)
  }, [])

  /**
   * 折叠态预览张数（统一 19 大类同口径）：由真实列数 + 当前展示模式配置统一算出，
   * 始终是列数的精确整倍数（0 孤儿行），并受模式上限约束防止宽屏无谓 DOM 膨胀。
   */
  const gridCols = useGridColumns(gridEl)
  const previewLimit = gridCols > 0 ? computePreviewCountForMode(effectiveCardMode, gridCols) : cardsPerGroup

  /**
   * 卡片网格列数（2026-11-21 P0 重写）。
   *
   * 上一版用的是 `grid-cols-[repeat(auto-fill,minmax(240px,1fr))]`，实测**全线失效**：
   * 1024/1280/1440/1920 四档 computed gridTemplateColumns 都是单列（卡片宽度
   * 等于容器整宽 704–1600px）。原因是 Tailwind 任意值语法里裸逗号不合法——
   * 类名没被生成，grid 退回默认单列。这就是「桌面端单列巨卡」的根因。
   *
   * 改用 Tailwind v4 原生容器查询（外层 <main> 已加 @container / container-type:
   * inline-size）。用容器而不是视口断点，是因为左侧栏可拖拽：同一 1280px 视口下
   * 侧栏 210px 与 320px 的主区差 110px，按视口断点只能给同一个列数。
   *
   * 阈值按主区真实宽度标定（gap 16px）：
   *   <560px  → 1 列
   *   ≥560px  → 2 列   （@2xl = 42rem = 672px 是最近的安全档，见下）
   *   ≥960px  → 3 列   （@5xl = 64rem = 1024px）
   *   ≥1280px → 4 列   （@7xl = 80rem = 1280px）
   * 三档衔接后，1024 视口（主区 ~800px）落 2 列、1280 视口（~960px）落 3 列、
   * 1440 视口（~1120px）3 列、1920 视口（~1600px）4 列——与验收要求一致。
   *
   * 窄模块（DIY 里被拖窄到 moduleColSpan ≤ 9）仍强制减列防挤压，但同样走容器查询。
   */
  const effectiveBentoColSpan = embeddedInBento && bentoBlock ? bentoBlock.w : moduleColSpan
  const bentoInnerCols = bentoBlock?.style?.innerCols

  const effectiveGridClass = useMemo(() => {
    if (typeof bentoInnerCols === 'number') {
      const explicitCols: Record<number, string> = {
        1: 'grid grid-cols-1 gap-3',
        2: 'grid grid-cols-1 @[300px]:grid-cols-2 gap-3',
        3: 'grid grid-cols-1 @[320px]:grid-cols-2 @[520px]:grid-cols-3 gap-3',
        4: 'grid grid-cols-1 @[320px]:grid-cols-2 @[520px]:grid-cols-3 @[720px]:grid-cols-4 gap-3',
        5: 'grid grid-cols-2 @[520px]:grid-cols-3 @[720px]:grid-cols-5 gap-3',
        6: 'grid grid-cols-2 @[520px]:grid-cols-4 @[720px]:grid-cols-6 gap-2.5',
      }
      return explicitCols[bentoInnerCols] || explicitCols[3]
    }
    if (embeddedInBento && normalizedCardMode === 'standard') {
      // Phase 2 & 3 模块 A：按当前 Bento 区块容器真实宽度自适应（<420px 1列、420–680px 2列、>680px 3–4列）+ grid-flow-dense 紧凑填缝
      return 'grid grid-flow-dense grid-cols-1 @[420px]:grid-cols-2 @[680px]:grid-cols-3 @[960px]:grid-cols-4 gap-3'
    }
    if (normalizedCardMode === 'standard' && effectiveBentoColSpan > 9) {
      return `${CARD_GRID} grid-flow-dense`
    }
    return `${getGridClassForCardMode(normalizedCardMode, effectiveBentoColSpan)} grid-flow-dense`
  }, [bentoInnerCols, embeddedInBento, normalizedCardMode, effectiveBentoColSpan])

  // 切换网址展示模式或模块列宽时容器物理宽度未变，ResizeObserver 不会触发；
  // 主动重算一次 data-grid-cols，保证预览张数立即按新列数切满整行。
  useEffect(() => {
    resyncAllObservedGrids()
    const rafId = window.requestAnimationFrame(() => resyncAllObservedGrids())
    return () => window.cancelAnimationFrame(rafId)
  }, [effectiveGridClass])
  const directItems = useMemo(
    () =>
      ((category.items || []) as NavigationSubItem[]).filter(
        (item) => bypassMaskTemporarily || !isSiteHidden(item.id)
      ),
    [category.items, bypassMaskTemporarily, isSiteHidden]
  )
  const subCats = useMemo(
    () => {
      const list = ((category.subCategories || []) as Array<NavigationCategory & { items?: NavigationSubItem[] }>).filter(
        (sub) => bypassMaskTemporarily || !isSubcategoryHidden(sub.id)
      )
      // 子分类顺序读 flat categoryOrder（与顶级分类同一份列表）：只比同级
      // 之间的相对位置，列表里没有的保持上游原序（stable sort + 0 兜底，
      // 与 category-combine 顶级排序同一口径）。写侧是 ↑/↓ 与拖拽
      //（moveCategory / reorderCategory），本来就往这份 flat 列表里写。
      if (categoryOrder.length === 0) return list
      return [...list].sort((a, b) => {
        const aIdx = categoryOrder.indexOf(a.id)
        const bIdx = categoryOrder.indexOf(b.id)
        if (aIdx !== -1 && bIdx !== -1) return aIdx - bIdx
        if (aIdx !== -1) return -1
        if (bIdx !== -1) return 1
        return 0
      })
    },
    [category.subCategories, bypassMaskTemporarily, isSubcategoryHidden, categoryOrder]
  )
  /**
   * 卡片标签清洗用的分类名集合（运行时从当前分类树派生，不硬编码分类名）。
   * 数据里存在大量「把一级/二级分类名又写进 tags」的复读项，
   * 以及跨站点误打的泛化标签，会挤掉每张卡仅有的 2~3 个检索位。
   */
  const categoryNameIndex = useMemo(
    () => buildCategoryNameIndex(category.title, subCats.map((s) => s.title)),
    [category.title, subCats]
  )
  // 自适应排序的衰减基准时刻：挂载后注入真实时刻（预渲染/首帧为 0，
  // 此时 visitStats 亦为空、衰减不参与计算，与服务端首帧顺序一致）。
  const [rankingNowMs, setRankingNowMs] = useState(0)
  useEffect(() => {
    setRankingNowMs(Date.now())
  }, [])
  const totalCount = countCategorySites(category)
  /**
   * 标题是否链到分类页（升级第 3 条）：
   * - 自建分类只活在本机，中枢没有它的分类页，链过去必 404；
   * - 聚合 < MIN_SITES_FOR_CATEGORY_INDEX 站的分类页本身 404（`[slug]/page.tsx`），
   *   链过去也是死链。两种情况标题保持纯文本，只在标题旁留折叠按钮。
   * 其余内置分类用 categoryHref：有 slug 走 slug，没有退回 id，分类页按
   * `id ∪ slug` 匹配，都能接住。
   */
  const categoryContentId = `${category.id}-content`
  const canVisitCategoryPage = !isCustom && totalCount >= MIN_SITES_FOR_CATEGORY_INDEX
  const categoryPinnedItemIds = Array.isArray(pinnedSiteIdsByCategory[category.id]) ? pinnedSiteIdsByCategory[category.id] : []
  /**
   * 排序结果必须缓存：拖拽过程中落点高亮（isCategoryDropTarget）每次
   * 悬停变化都会让本区块重渲染，这里若每帧重排整个分类（几十~上百条），
   * 主线程会被排序吃满，拖拽明显掉帧。
   */
  const directCustomOrder = Array.isArray(siteOrderByCategory?.[category.id]) ? siteOrderByCategory[category.id] : undefined
  const sortedDirectItems = useMemo(() => {
    const base = sortCategoryItemsByMode(directItems, categoryPinnedItemIds, rankingMode, visitStats, rankingNowMs)
    return directCustomOrder && directCustomOrder.length > 0
      ? sortCategoryItemsWithOrder(base, directCustomOrder, categoryPinnedItemIds)
      : base
  }, [directItems, directCustomOrder, categoryPinnedItemIds, rankingMode, visitStats, rankingNowMs])

  /**
   * 选中态查找用 Set：`.includes()` 是 O(n)，而它对**每张卡片**都要跑一次，
   * 整体退化成 O(卡片数 × 选中数)。全选上千条时这一项就能占掉整帧预算。
   */
  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds])

  /** 二级分类的排序同样缓存（原来写在 render 的 map 回调里，每帧重算） */
  const sortedSubCategories = useMemo(
    () =>
      subCats.map((subCategory) => {
        const subPinnedItemIds = Array.isArray(pinnedSiteIdsByCategory[subCategory.id]) ? pinnedSiteIdsByCategory[subCategory.id] : []
        const subCustomOrder = Array.isArray(siteOrderByCategory?.[subCategory.id]) ? siteOrderByCategory[subCategory.id] : undefined
        const subItems = ((subCategory.items || []) as NavigationSubItem[]).filter(
          (item) => bypassMaskTemporarily || !isSiteHidden(item.id)
        )
        const base = sortCategoryItemsByMode(subItems, subPinnedItemIds, rankingMode, visitStats, rankingNowMs)
        return {
          subCategory,
          subPinnedItemIds,
          sortedSubItems:
            subCustomOrder && subCustomOrder.length > 0
              ? sortCategoryItemsWithOrder(base, subCustomOrder, subPinnedItemIds)
              : base,
        }
      }),
    [subCats, pinnedSiteIdsByCategory, siteOrderByCategory, rankingMode, visitStats, rankingNowMs, bypassMaskTemporarily, isSiteHidden]
  )

  /**
   * 渐进披露（首页 HTML 预算，2026-10-26）。
   *
   * 背景：首页把全部站点卡片一次性 SSR 进 HTML，实测 1008 张卡、未压缩 6.9MB，
   * 而项目哨兵 scripts/html-budget.mjs 的预算是 4096KB。单卡约 6.2KB，其中 class
   * 属性 3.0KB、内联 SVG 1.9KB —— 靠「精简卡片」省不出预算，只能减少首屏卡数。
   *
   * 折中：每组只 SSR 前 N 张，其余点「展开全部」在**客户端即时**揭示。
   * 数据本来就在 props 里（RSC 序列化只占 0.4MB），展开不发请求、没有加载态；
   * 初始态服务端与客户端一致（都收起），不产生 hydration 分叉。
   */
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({})
  /* 2026-11-21：limit 改由「真实列数 × 2」决定（见 previewLimit）。
     未挂载/列数未知时退回服务端注入的 cardsPerGroup，保证 SSR 与水合首帧一致。 */
  const limit = previewLimit > 0 ? previewLimit : Number.POSITIVE_INFINITY
  /**
   * 展开态渐进渲染（深度研究前端 P1-3，2026-12-04）。
   *
   * 旧行为：点「展开全部」整组卡片同一帧挂载——240 站大组实测单帧 +232 卡、
   * DOM +5,800 节点、长任务 1,382ms（dev 构建 1.5 核 VM 口径，相对值可比）。
   * 现在展开只翻 expandedGroups 开关，露出张数由 revealCounts 按帧推进：
   * 首帧 max(预览, 一片)，之后每帧加一片（整行倍数，不产生孤儿行），
   * 终点恒等于组内总数——站数/顺序/筛选语义与一次全量展开逐字一致。
   * 收起即删该组计数（下次展开重新渐进）；展开中点收起可中断。
   * 减弱动态效果偏好下不做分帧、直达全量（分帧出现也是一种动效）。
   */
  const [revealCounts, setRevealCounts] = useState<Record<string, number>>({})
  const [reducedMotion, setReducedMotion] = useState(false)
  useEffect(() => {
    setReducedMotion(prefersReducedMotion())
  }, [])
  /** 某组当前应露出的卡片数：未展开=预览截断；展开中=渐进计数（缺省为首帧量） */
  const revealCountFor = useCallback(
    (key: string, total: number, active: boolean): number => {
      if (!Number.isFinite(limit) || total <= limit) return total
      if (!active) return limit
      if (reducedMotion) return total
      return Math.min(total, typeof revealCounts[key] === 'number' ? revealCounts[key] : initialRevealCount(total, limit, gridCols))
    },
    [limit, reducedMotion, revealCounts, gridCols],
  )
  /**
   * 是否解除「每组只渲染前 N 张」的截断。
   *
   * 2026-11-08 修正：原为 `isEditingLayout || selectionMode`。实测发现编辑态下
   * 一旦解除截断，两个已挂载分类就会展开成 634 张卡片 / 33,241 个 DOM 节点，
   * 进入 DIY 面板要等 3 秒以上（叠加分类级懒挂载后仍然重）。
   *
   * 现在编辑态**保留截断**：被折叠的卡由每组自带的「展开全部 N 个」按钮揭示——
   * 那个按钮本来就在编辑态可用，功能没有丢，只是不再默认一次性铺开。
   * 多选态仍然解除：批量操作的前提是「看得见才能选」。
   */
  const forceFull = selectionMode || Boolean(showCompleteContent)

  // 类目内秒级精准筛选状态
  const [filterKeyword, setFilterKeyword] = useState('')
  const [selectedTag, setSelectedTag] = useState<string | null>(null)
  const defaultSubCatId = defaultSubCatIdFor(category)
  const [selectedSubCatId, setSelectedSubCatId] = useState<string | null>(
    initialSelectedSubCatId ?? defaultSubCatId,
  )
  const [isFilterOpen, setIsFilterOpen] = useState(false)

  const prevCatIdRef = useRef(category.id)
  const prevInitialSubRef = useRef(initialSelectedSubCatId)
  useEffect(() => {
    if (prevCatIdRef.current !== category.id || prevInitialSubRef.current !== initialSelectedSubCatId) {
      prevCatIdRef.current = category.id
      prevInitialSubRef.current = initialSelectedSubCatId
      setSelectedSubCatId(initialSelectedSubCatId ?? defaultSubCatId)
    }
  }, [category.id, initialSelectedSubCatId, defaultSubCatId])

  const isPartialCategory = Boolean((category as { partial?: boolean }).partial)
  const handleSelectSubCat = useCallback(
    (nextSubCatId: string | null) => {
      if (isPartialCategory) onRequestFullCategory?.()
      startTransition(() => {
        setSelectedSubCatId(nextSubCatId)
        onSubCategoryChange?.(nextSubCatId)
      })
    },
    [onSubCategoryChange, isPartialCategory, onRequestFullCategory],
  )
  /**
   * 热门标签工具的 roving tabindex 游标（2026-11-09 首页 Tab 停留点收敛）。
   *
   * 每个分类 5 个标签按钮如果都可 Tab，两个已挂载分类就是 10 个停留点，
   * 而它们只是同一组互斥筛选。改成 WAI-ARIA `toolbar` + roving：
   * 整组只保留 1 个 Tab 停留点，组内用 ←/→/Home/End 移动。
   */
  const [tagFocusIndex, setTagFocusIndex] = useState(0)

  // 提取类目内的常见热门标签
  const categoryTopTags = useMemo(() => {
    const tagCounts = new Map<string, number>()
    const collectTags = (items?: any[]) => {
      if (!Array.isArray(items)) return
      for (const item of items) {
        if (Array.isArray(item.tags)) {
          for (const t of item.tags) {
            if (typeof t === 'string' && t.trim()) {
              const tag = t.trim()
              tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1)
            }
          }
        }
      }
    }
    collectTags(category.items)
    if (Array.isArray(category.subCategories)) {
      for (const sub of category.subCategories) {
        collectTags(sub.items)
      }
    }
    return Array.from(tagCounts.entries())
      // 分类头的热门标签条是筛选入口，但展示分类名复读（#ai-工具 / #前端开发）
      // 和泛化误打标签（#ai赋能）没有筛选价值，与卡片标签共用同一套清洗规则。
      .filter(([tag, count]) => count >= 2 && !isPollutedTag(tag, categoryNameIndex))
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([tag]) => tag)
  }, [category.items, category.subCategories, categoryNameIndex])

  const { isCnDirectOnly, userBlockedIds, setMode: setNetworkMode } = useNetworkMode()
  const hasDecisionFilter = Boolean(decisionFilters && hasActiveDecisionFilter(decisionFilters))

  const matchesFilter = useCallback((item: any) => {
    if (isCnDirectOnly && isProxyRequiredSite(item, userBlockedIds)) {
      return false
    }
    if (decisionFilters && !matchesDecisionFilters(item, decisionFilters)) {
      return false
    }
    if (selectedTag) {
      if (!Array.isArray(item.tags) || !item.tags.includes(selectedTag)) {
        return false
      }
    }
    const kw = filterKeyword.trim().toLowerCase()
    if (!kw) return true
    const titleMatch = typeof item.title === 'string' && item.title.toLowerCase().includes(kw)
    const descMatch = typeof item.description === 'string' && item.description.toLowerCase().includes(kw)
    const hrefMatch = typeof item.href === 'string' && item.href.toLowerCase().includes(kw)
    const tagMatch = Array.isArray(item.tags) && item.tags.some((t: string) => typeof t === 'string' && t.toLowerCase().includes(kw))
    return titleMatch || descMatch || hrefMatch || tagMatch
  }, [filterKeyword, selectedTag, decisionFilters, isCnDirectOnly, userBlockedIds])

  const isFilterActive = Boolean(filterKeyword.trim() || selectedTag || hasDecisionFilter || isCnDirectOnly)

  const hiddenProxyCount = useMemo(() => {
    if (!isCnDirectOnly) return 0
    let count = 0
    for (const item of sortedDirectItems) {
      if (isProxyRequiredSite(item, userBlockedIds)) count++
    }
    for (const entry of sortedSubCategories) {
      for (const item of entry.sortedSubItems) {
        if (isProxyRequiredSite(item, userBlockedIds)) count++
      }
    }
    return count
  }, [isCnDirectOnly, sortedDirectItems, sortedSubCategories, userBlockedIds])

  const filteredDirectItems = useMemo(() => {
    if (!isFilterActive) return sortedDirectItems
    return sortedDirectItems.filter(matchesFilter)
  }, [sortedDirectItems, isFilterActive, matchesFilter])

  const filteredSubCategories = useMemo(() => {
    return sortedSubCategories.map((entry) => {
      const filtered = isFilterActive
        ? entry.sortedSubItems.filter(matchesFilter)
        : entry.sortedSubItems
      return {
        ...entry,
        filteredSubItems: filtered,
      }
    }).filter((entry) => isEditingLayout || entry.filteredSubItems.length > 0)
  }, [sortedSubCategories, isFilterActive, matchesFilter, isEditingLayout])

  const showDirectGroup =
    selectedSubCatId === null ||
    selectedSubCatId === '__direct__' ||
    (isEditingLayout && sortedDirectItems.length > 0)

  const directActive = forceFull || isFilterActive || Boolean(expandedGroups.__direct__)
  const directGroup = useMemo(() => {
    const all = filteredDirectItems
    const count = revealCountFor('__direct__', all.length, directActive)
    return {
      items: count >= all.length ? all : all.slice(0, count),
      revealCount: count,
      revealTotal: all.length,
      revealing: directActive && count < all.length,
    }
  }, [filteredDirectItems, directActive, revealCountFor])

  /** 直属组当前显示的卡片 id（⋯ 菜单移动的基准列表） */
  const directDisplayedIds = useMemo(
    () => directGroup.items.map((item) => item.id),
    [directGroup.items],
  )

  const subGroups = useMemo(
    () => {
      const activeList = selectedSubCatId === '__direct__'
        ? []
        : selectedSubCatId
          ? filteredSubCategories.filter((entry) => entry.subCategory.id === selectedSubCatId)
          : filteredSubCategories

      return activeList.map((entry) => {
        const all = entry.filteredSubItems
        /**
         * 2026-11-09：选中某个子分类 tab 时展开到全量。
         *
         * 这就是「区块级跳转」的键盘出口——子分类 tab 是 roving 的 1 个停留点，
         * 用 ←/→ 选中即看到该子分类的全部站点，不必再 Tab 到每个分组的
         * 「展开全部 N 个」。只有「全部」视图仍保留逐组截断。
         * 2026-12-04 起全量经渐进分帧到达（终点不变，见 revealCountFor）。
         */
        const expanded = forceFull || isFilterActive || selectedSubCatId !== null || (Object.hasOwn(expandedGroups, entry.subCategory.id) && expandedGroups[entry.subCategory.id])
        const revealCount = revealCountFor(entry.subCategory.id, all.length, expanded)
        const items = revealCount >= all.length ? all : all.slice(0, revealCount)
        /** 该子分类组当前显示的卡片 id（⋯ 菜单移动的基准列表） */
        const displayedIds = items.map((item) => item.id)
        return {
          ...entry,
          items,
          revealCount,
          revealTotal: all.length,
          revealing: expanded && revealCount < all.length,
          displayedIds,
          /**
           * P0-2：每组三个稳定回调——与直属组的 handle*Direct 对等。
           * 原先调用点用内联闭包（(siteId) => togglePinSiteInCategory(subId, siteId)），
           * 每轮新建身份击穿 memo 卡片。放进 memo 后，回调身份只随组数据变而变；
           * moveCard / togglePinSiteInCategory / setPeekItem 均为稳定引用（见依赖）。
           */
          onTogglePin: (siteId: string) => togglePinSiteInCategory(entry.subCategory.id, siteId),
          onPeek: (peekItem: NavigationSubItem) => setPeekItem(peekItem, entry.subCategory.id),
          onMoveCard: (cardId: string, direction: CardMoveDirection) =>
            moveCard(entry.subCategory.id, displayedIds, cardId, direction),
        }
      })
    },
    [filteredSubCategories, selectedSubCatId, forceFull, isFilterActive, expandedGroups, revealCountFor, moveCard, togglePinSiteInCategory, setPeekItem]
  )

  /**
   * 卡片信号回填：按当前显示卡片的中枢 id 批量取价格/名次信号。
   * 视口门控：分类区进入视口（提前 400px）才取数，屏外分类不发请求；
   * 展开/筛选改变显示集合时按新集合补取（模块缓存去重）。
   */
  const [signalsVisible, setSignalsVisible] = useState(false)
  useEffect(() => {
    const el = sectionRef.current
    if (!el || signalsVisible) return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setSignalsVisible(true)
      },
      { rootMargin: '400px 0px' },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [signalsVisible])
  const signalIds = useMemo(() => {
    const ids = new Set<string>()
    for (const item of directGroup.items) ids.add(item.hubId ?? item.id)
    for (const sub of subGroups) {
      for (const item of sub.items) ids.add(item.hubId ?? item.id)
    }
    return [...ids]
  }, [directGroup.items, subGroups])
  const cardSignals = useSiteSignals(signalIds, { enabled: signalsVisible })

  /**
   * 渐进帧推进：任一组还在露出中途，就排下一帧给所有未露完的组各加一片。
   * 用 rAF 对齐浏览器帧、用 startTransition 让这次渲染可被输入打断——
   * 展开中滚动/点击收起都不会被分帧渲染堵住。收起或切组后目标集变空，
   * 本帧自然停（清理函数取消已排的 rAF）。
   */
  useEffect(() => {
    if (reducedMotion) return
    const targets: Array<[string, number]> = []
    if (directGroup.revealing) targets.push(['__direct__', directGroup.revealTotal])
    for (const group of subGroups) {
      if (group.revealing) targets.push([group.subCategory.id, group.revealTotal])
    }
    if (targets.length === 0) return
    let cancelled = false
    const raf = window.requestAnimationFrame(() => {
      if (cancelled) return
      startTransition(() => {
        setRevealCounts((prev) => {
          // 无进展时返回同一引用，让 React bail out：陈旧 targets 闭包（计数已到终点）
          // 否则每帧都产新对象，effect 依赖随之翻动，rAF 永远停不下来。
          let changed = false
          const next = { ...prev }
          for (const [key, total] of targets) {
            const current = typeof next[key] === 'number' ? next[key] : initialRevealCount(total, limit, gridCols)
            const nextCount = nextRevealCount(current, total, gridCols)
            if (nextCount !== current) {
              setOwnRecordValue(next, key, nextCount)
              changed = true
            }
          }
          return changed ? next : prev
        })
      })
    })
    return () => {
      cancelled = true
      window.cancelAnimationFrame(raf)
    }
  }, [directGroup, subGroups, reducedMotion, limit, gridCols])

  // 筛选条件或子分类切换后结果集换了：露出计数清零，新结果重新渐进
  // （首帧由 revealCountFor 的缺省值给出，不等本 effect）。
  useEffect(() => {
    setRevealCounts((prev) => (Object.keys(prev).length === 0 ? prev : {}))
  }, [filterKeyword, selectedTag, selectedSubCatId])

  /** 展开开关：收起时删掉该组露出计数，下次展开从首帧量重新渐进；局部预览分类同步按需拉全量 */
  const toggleGroupExpanded = useCallback((key: string) => {
    if (isPartialCategory) onRequestFullCategory?.()
    setExpandedGroups((prev) => ({ ...prev, [key]: !(Object.hasOwn(prev, key) && prev[key]) }))
    setRevealCounts((prev) => {
      if (!Object.hasOwn(prev, key)) return prev
      const next = { ...prev }
      delete next[key]
      return next
    })
  }, [isPartialCategory, onRequestFullCategory])

  // 二级分片自动升级：在类目内开启筛选、进入多选/完整聚焦或**用户切换**排序时，自动补全该分类全量站点。
  // 2026-12-13：原条件含 `rankingMode !== 'default'`，而首页默认排序就是「自适应热度」（非 default），
  // 于是每次进首页两个分类都会在水合后自动补全——实测把 #reg-ai-tools 从 575px 撑到 6182px，
  // 整页 CLS 0.21（阻断这两个请求后降到 0.065），并多拉 ~200KB 分类 JSON。
  // 自适应热度对首屏这 12 条同样可排序（服务端下发的就是热度序），没必要为它拉全量；
  // 只有用户真的切换了排序（与首帧值不同）才升级。
  const initialRankingRef = useRef(rankingMode)
  useEffect(() => {
    if (!isPartialCategory || !onRequestFullCategory) return
    if (
      isFilterOpen ||
      isFilterActive ||
      forceFull ||
      isEditingLayout ||
      rankingMode !== initialRankingRef.current
    ) {
      onRequestFullCategory()
    }
  }, [isPartialCategory, onRequestFullCategory, isFilterOpen, isFilterActive, forceFull, isEditingLayout, rankingMode])

  const realSubCountOf = (sub: { items?: unknown[]; totalCount?: unknown }) => {
    const loaded = Array.isArray(sub.items) ? sub.items.length : 0
    if (isPartialCategory && typeof sub.totalCount === 'number' && sub.totalCount > loaded) {
      return sub.totalCount
    }
    return loaded
  }
  const directRealTotal = useMemo(() => {
    if (!isPartialCategory) return sortedDirectItems.length
    const subSum = subCats.reduce((acc, sub) => acc + realSubCountOf(sub), 0)
    return Math.max(sortedDirectItems.length, totalCount - subSum)
  }, [isPartialCategory, sortedDirectItems.length, subCats, totalCount])

  const totalMatchedCount = useMemo(() => {
    if (!isFilterActive && !selectedSubCatId) return totalCount
    if (!isFilterActive && isPartialCategory) {
      if (selectedSubCatId === '__direct__') return directRealTotal
      const targetSub = subCats.find((s) => s.id === selectedSubCatId)
      if (targetSub) return realSubCountOf(targetSub)
    }
    const directMatched = showDirectGroup ? filteredDirectItems.length : 0
    const subMatched = subGroups.reduce((acc, sub) => acc + sub.filteredSubItems.length, 0)
    return directMatched + subMatched
  }, [isFilterActive, selectedSubCatId, totalCount, isPartialCategory, directRealTotal, subCats, showDirectGroup, filteredDirectItems.length, subGroups])

  /**
   * 「展开全部 / 收起」开关。占满整行（col-span-full），避免在半行末尾留空。
   * 只在「确实被截断」的组出现；切到排版/多选模式时整组直接全量展示，开关隐藏。
   *
   * 2026-11-09：子分类 tab 轨在场的分类里，本开关移出 Tab 序列（`tabIndex=-1`），
   * 鼠标点击照旧；键盘用户走上面的 roving tab 轨选中子分类即可看到该组全部站点。
   * 这样每个分类最多留下 1 个「展开全部」停留点，而不是十几个分组各一个。
   * 没有 tab 轨（子分类 ≤1）的分类保持可聚焦，不为省停留点牺牲可用性。
   */
  const renderGroupToggle = (key: string, total: number, reveal?: { count: number; revealing: boolean }) => {
    if (forceFull || isFilterActive || selectedSubCatId !== null || !Number.isFinite(limit) || total <= limit) return null
    const expanded = Object.hasOwn(expandedGroups, key) && expandedGroups[key]
    const hasSubCatRail = !isEditingLayout && subCats.length > 1
    return (
      <button
        type="button"
        tabIndex={hasSubCatRail ? -1 : 0}
        onClick={() => toggleGroupExpanded(key)}
        aria-expanded={expanded}
        data-group-toggle={key}
        title={hasSubCatRail ? '键盘用户可用上方子分类切换查看该组全部站点' : undefined}
        className="col-span-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-border/60 bg-muted/20 hover:bg-primary/5 px-3 py-1.5 text-xs font-medium text-muted-foreground hover:text-primary hover:border-primary/30 transition-all cursor-pointer"
      >
        <ChevronDown className={cn('w-3.5 h-3.5 transition-transform duration-200', expanded && 'rotate-180')} />
        <span>{expanded ? (reveal?.revealing ? `收起（已显示 ${reveal.count}/${total}）` : '收起') : `展开全部 ${total} 个`}</span>
      </button>
    )
  }

  // 当从外链携带 #category.id 锚点进入时，若当前分类处于折叠态则自动展开
  useEffect(() => {
    if (typeof window !== 'undefined' && window.location.hash === `#${category.id}` && isCollapsed) {
      toggleCollapseCategory(category.id)
    }
  }, [category.id, isCollapsed, toggleCollapseCategory])

  const handleCopyCategoryLink = async (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (typeof window === 'undefined') return
    const url = `${window.location.origin}${window.location.pathname}#${category.id}`
    const res = await copyText(url)
    if (res.ok) {
      window.history.replaceState(null, '', `#${category.id}`)
      toast({
        title: '已复制分类直达链接',
        description: `「${category.title}」锚点链接已复制到剪贴板`,
      })
    } else {
      toast({
        title: '复制链接失败',
        description: res.reason,
        variant: 'destructive',
      })
    }
  }

  // React Compiler 第二批：以下三处曾删除手写 useCallback、指望 Compiler 按相同依赖
  // 自动 memo 化，但实测编译产物无 compiler-runtime、回调每渲染新建（#506 同款实测），
  // 故恢复手写版。setPeekItem / togglePinSiteInCategory / moveCard 均为稳定引用
  // （见 :804 注释与 :813 依赖数组），category.id 与 memo 化的 directDisplayedIds
  // 按实际变化进依赖数组。
  const handlePeekDirect = useCallback(
    (item: NavigationSubItem) => setPeekItem(item, category.id),
    [setPeekItem, category.id],
  )
  const handleTogglePinDirect = useCallback(
    (siteId: string) => togglePinSiteInCategory(category.id, siteId),
    [togglePinSiteInCategory, category.id],
  )
  /**
   * P0-2：直属组的稳定移动回调——卡片把自己的 id 带上（onMoveCard(cardId, direction)），
   * 这里只依赖 memo 化的 directDisplayedIds 与稳定的 moveCard，不再每轮新建闭包。
   */
  const handleMoveCardDirect = useCallback(
    (cardId: string, direction: CardMoveDirection) =>
      moveCard(category.id, directDisplayedIds, cardId, direction),
    [moveCard, category.id, directDisplayedIds],
  )

  /** Phase 3：回收站文件夹站点排除集 */
  const trashedFolderSiteIds = useMemo(
    () => collectTrashedFolderSiteIds(workspaceLayoutV2),
    [workspaceLayoutV2],
  )

  /** Phase 3：按容器记录当前展示的站点 ID 列表，供稳定回调查询，避免为每张卡片新建闭包击穿 React.memo */
  const containerIdsRef = useRef<Map<string, string[]>>(new Map())

  /**
   * 兜底合成展开（纯函数）：布局包引用了 inlineCustomSites 且本分类未含该站点时，
   * 把站点补进 siteById 并追加到展示 ID 列表，安全兜底渲染不留空壳。
   * renderBlockItemsGrid 与下方容器 ID 快照共用同一实现，保证两处口径一致。
   */
  const expandInlineIds = (
    siteById: Map<string, NavigationSubItem>,
    displayedIds: string[],
    sourceCategoryId: string,
  ): string[] => {
    const { allIds, synthesized } = expandInlineSiteIds(
      new Set(siteById.keys()),
      displayedIds,
      workspaceLayoutV2?.blockOverrides && Object.hasOwn(workspaceLayoutV2.blockOverrides, sourceCategoryId) ? workspaceLayoutV2.blockOverrides[sourceCategoryId] : undefined,
      workspaceLayoutV2?.inlineCustomSites,
    )
    for (const site of synthesized) {
      siteById.set(site.id, { ...site, enabled: true })
    }
    return allIds
  }

  /**
   * 容器展示 ID 快照（纯派生）：渲染期不写 ref（React Compiler 第二批），
   * 由 effect 把快照同步进 containerIdsRef——事件回调读 ref 时 effect 已 flush，
   * 与原渲染期 ref.set 的可见时序等价（离散事件处理前 React 先 flush passive effect）。
   */
  const containerIdsSnapshot = useMemo(() => {
    const snapshot = new Map<string, string[]>()
    const collect = (items: NavigationSubItem[], displayedIds: string[], sourceCategoryId: string) => {
      const siteById = new Map<string, NavigationSubItem>()
      for (const s of items) siteById.set(s.id, s)
      snapshot.set(sourceCategoryId, expandInlineIds(siteById, displayedIds, sourceCategoryId))
    }
    collect(directGroup.items, directDisplayedIds, category.id)
    for (const g of subGroups) collect(g.items, g.displayedIds, g.subCategory.id)
    return snapshot
  }, [directGroup.items, directDisplayedIds, subGroups, category.id, workspaceLayoutV2])
  useEffect(() => {
    containerIdsRef.current = containerIdsSnapshot
  }, [containerIdsSnapshot])

  const handleCardBentoSpanChange = (
    nextSpan: SiteCardSpan,
    siteId?: string,
    containerId?: string,
    title?: string,
  ) => {
    if (!siteId || !containerId) return
    const allIds = containerIdsRef.current.get(containerId) ?? [siteId]
    if (setSiteCardSpan(containerId, siteId, nextSpan, allIds)) {
      toast({
        title: `✨ 「${title || siteId}」已切换为 ${nextSpan.replace('x', '×')} 形态`,
        description: '按 Ctrl+Z 可一键撤回',
      })
    }
  }

  const handleCardDiySelectClick = (e: React.MouseEvent, siteId?: string, containerId?: string) => {
    if (!siteId || !containerId) return
    const allIds = containerIdsRef.current.get(containerId) ?? [siteId]
    if (e.shiftKey) {
      selectRangeInContainer(containerId, siteId, allIds)
    } else {
      toggleSelectedItem({ blockId: containerId, itemId: siteId })
    }
  }

  /** Phase 3：统一渲染组内 BlockItemNode[]（同时承载异形卡 1×1/2×1/2×2 与微型文件夹） */
  const renderBlockItemsGrid = (
    rawItems: NavigationSubItem[],
    opts: {
      sourceCategoryId: string
      pinnedIds: string[]
      onTogglePin: (siteId: string) => void
      onPeek: (item: NavigationSubItem) => void
      displayedIds: string[]
      onMoveCard: (cardId: string, direction: CardMoveDirection) => void
    },
  ) => {
    const siteById = new Map<string, NavigationSubItem>()
    for (const s of rawItems) siteById.set(s.id, s)

    const override = workspaceLayoutV2?.blockOverrides && Object.hasOwn(workspaceLayoutV2.blockOverrides, opts.sourceCategoryId) ? workspaceLayoutV2.blockOverrides[opts.sourceCategoryId] : undefined
    const allIds = expandInlineIds(siteById, opts.displayedIds, opts.sourceCategoryId)

    const nodes: BlockItemNode[] = resolveBlockItemNodes(override, allIds, trashedFolderSiteIds)
    const nodeIds = nodes.map((n) => n.id)

    return nodes.map((node, nodeIndex) => {
      if (node.kind === 'folder') {
        const folderSites = node.siteIds
          .map((sid) => siteById.get(sid))
          .filter((s): s is NavigationSubItem => Boolean(s))
        if (folderSites.length === 0) return null
        const folderEl = (
          <FolderCardWithMergeHighlight
            key={node.id}
            folder={node}
            containerId={opts.sourceCategoryId}
            sites={folderSites}
            isEditingLayout={isEditingLayout}
            onRename={(fid, nextTitle) => {
              if (renameFolder(opts.sourceCategoryId, fid, nextTitle)) {
                toast({ title: `✏️ 已重命名文件夹为「${nextTitle}」` })
              }
            }}
            onExtractSite={(fid, sid) => {
              const res = extractSiteFromFolder(opts.sourceCategoryId, fid, sid)
              if (res) {
                toast({
                  title: res.dissolved ? '📂 文件夹已自动解散' : '📤 已移出站点到外层',
                  description: res.dissolved
                    ? '文件夹内剩余站点 ≤1，已自动还原为普通卡片（按 Ctrl+Z 可撤销）'
                    : '按 Ctrl+Z 可撤销本次操作',
                })
              }
            }}
            onTrashFolder={(fid) => {
              if (trashFolder(opts.sourceCategoryId, fid)) {
                toast({
                  title: `🗑️ 已隐藏文件夹「${node.title}」`,
                  description: '已完整保存内部站点顺序至回收站，可一键还原或按 Ctrl+Z 撤销。',
                })
              }
            }}
            linkTarget={linkTarget}
            externalRel={externalRel}
          />
        )
        if (!isEditingLayout || !dragKit) return folderEl
        const { DiyDraggableCard } = dragKit
        const folderDragData: DiyCardDragData = {
          kind: 'card',
          nodeKind: 'folder',
          nodeId: node.id,
          siteId: node.id,
          span: node.span ?? '1x1',
          title: node.title,
          href: '',
          sourceCategoryId: category.id,
          containerId: opts.sourceCategoryId,
          index: nodeIndex,
          displayedIds: nodeIds,
          displayedSiteIds: allIds,
          isCustomContainer: isCustom,
        }
        return (
          <DiyDraggableCard key={node.id} data={folderDragData}>
            {folderEl}
          </DiyDraggableCard>
        )
      }

      const item = siteById.get(node.siteId)
      if (!item) return null
      const span: SiteCardSpan = node.span ?? '1x1'
      const cardNode = (
        <NavigationCard
          key={item.id}
          item={sanitizeSiteTags(item, categoryNameIndex)}
          siteConfig={siteData}
          onPeek={opts.onPeek}
          keyboardHintId={keyboardHintId}
          cardDisplayMode={effectiveCardMode}
          isPinnedInCategory={opts.pinnedIds.includes(item.id)}
          onTogglePinInCategory={opts.onTogglePin}
          isDraggable={isEditingLayout}
          sourceCategoryId={opts.sourceCategoryId}
          selectable={selectionMode}
          selected={selectedIdSet.has(item.id)}
          onToggleSelect={toggleSelectOne}
          isEditingLayout={isEditingLayout}
          isSpeedDialPinned={speedDialPinnedSet.has(item.id)}
          onToggleSpeedDialPin={handleToggleSpeedDialPin}
          linkTarget={linkTarget}
          externalRel={externalRel}
          onMoveCard={opts.onMoveCard}
          cardIndex={nodeIndex}
          cardTotal={nodes.length}
          dialDigit={dialDigitById?.get(item.id)}
          quickDialDigit={quickDigitBySiteId.get(item.id)}
          siteTitleById={siteTitleById}
          bentoSpan={span}
          signal={cardSignals.get(item.hubId ?? item.id) ?? null}
          customQuickLinks={node.customQuickLinks}
          onChangeBentoSpan={isEditingLayout ? handleCardBentoSpanChange : undefined}
          onDiySelectClick={isEditingLayout ? handleCardDiySelectClick : undefined}
        />
      )
      if (!isEditingLayout || !dragKit) return cardNode
      const { DiyDraggableCard } = dragKit
      const dragData: DiyCardDragData = {
        kind: 'card',
        nodeKind: 'site',
        nodeId: node.id,
        siteId: item.id,
        span,
        title: item.title,
        href: item.href,
        description: item.description,
        icon: item.icon,
        tags: item.tags,
        sourceCategoryId: category.id,
        containerId: opts.sourceCategoryId,
        index: nodeIndex,
        displayedIds: nodeIds,
        displayedSiteIds: allIds,
        isCustomContainer: isCustom,
      }
      return (
        <DiyDraggableCard key={item.id} data={dragData}>
          {cardNode}
        </DiyDraggableCard>
      )
    })
  }

  const isHidden =
    !bypassMaskTemporarily &&
    (hiddenCategoryIds?.includes(category.id) || isCategoryHidden(category.id))
  if (isHidden) {
    if (!isEditingLayout) return null
    return (
      // 已隐藏分类的编辑态占位行：不做半透明处理——行里有「恢复显示」活按钮，
      // 半透明 + 活按钮是 WCAG 1.4.3（对比度）与 2.4.7 的双重问题；隐藏状态
      // 已由虚线边框 + 柔和底色 +「(已隐藏)」标签 + EyeOff 图标表达够了。
      <div
        key={category.id}
        id={category.id}
        className="col-span-12 my-1 flex items-center justify-between rounded-xl border border-dashed border-border/70 bg-muted/30 px-4 py-2.5 backdrop-blur-xs transition-all"
      >
        <div className="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
          <EyeOff className="w-4 h-4 text-amber-500" />
          <span>{category.title}</span>
          <span className="text-[10px] text-amber-700 dark:text-amber-400 font-mono">(已隐藏)</span>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              unhideCategory(category.id)
              restoreFeature(`cat:${category.id}`)
              toast({ title: `已恢复显示分类: ${category.title}` })
            }}
            className="min-h-11 px-2.5 text-xs rounded-lg gap-1 border-primary/40 text-primary hover:bg-primary/10"
          >
            <Eye className="w-3.5 h-3.5" />
            <span>恢复显示</span>
          </Button>
        </div>
      </div>
    )
  }

  // Phase 2 模块 D：紧凑大纲态（手动全景模式或拖动超过 260px 高区块时的无跳变紧凑胶囊呈现）
  if (isCompactOutline && isEditingLayout) {
    return (
      <section
        ref={sectionRef}
        id={category.id}
        data-bento-outline-card={category.id}
        className={cn(
          'js-block-drag-handle flex h-full min-h-[68px] items-center justify-between gap-2 rounded-xl border-2 px-3 py-2 cursor-grab active:cursor-grabbing transition-colors select-none',
          isBlockSelected
            ? 'border-primary bg-primary/10 ring-2 ring-primary/30 shadow-md'
            : 'border-dashed border-primary/40 bg-card/90 hover:border-primary/70',
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span
            data-testid="block-drag-handle"
            data-bento-drag-handle={category.id}
            className="inline-flex items-center justify-center shrink-0"
          >
            <GripVertical className="h-4 w-4 text-muted-foreground" />
          </span>
          <span
            className={cn(
              'h-4 w-1.5 shrink-0 rounded-full',
              isCustom ? 'bg-emerald-500' : isPinned ? 'bg-amber-500' : 'bg-primary',
            )}
          />
          <span className="truncate text-sm font-bold text-foreground">{category.title}</span>
          <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
            {totalCount} 站
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {bentoBlock?.locked && (
            <Lock className="h-3.5 w-3.5 text-amber-700 dark:text-amber-300" aria-label="已锁定位置" />
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onSelectBlock?.(category.id)
            }}
            className="rounded-md bg-primary/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-primary hover:bg-primary/20 cursor-pointer"
            title={`配置「${category.title}」属性`}
          >
            {bentoBlock?.w ?? 12}/{bentoTotalCols}
          </button>
        </div>
      </section>
    )
  }

  const sectionClassName = cn(
    // 2026-12-13：首屏前两个分区（EAGER_CATEGORY_COUNT=2，SSR 直挂）不挂 content-visibility: auto。
    // 实测那一层 cv-auto 让首屏卡片的首次绘制从 0.96s 拖到 3.9s（Playwright 注入 CSS 对照），
    // LCP 直接被顶到 4s+；视口外的后续分区继续享受 cv-auto 的跳过绘制收益。
    index < 2 ? null : "cv-auto-section",
    "group relative scroll-m-16",
    isResizingSelf ? "transition-none! select-none!" : "transition-[border-color,box-shadow] duration-200",
    !embeddedInBento && sectionColSpanClass,
    embeddedInBento && bentoBlock?.heightMode === 'fixed-scroll' && "h-full",
    isModuleCustomSized && !isPinned && !isEditingLayout && !embeddedInBento && "p-3 sm:p-4 rounded-2xl border border-border/70 bg-card/55 shadow-2xs",
    embeddedInBento && !isEditingLayout && !isPinned && "p-3 sm:p-4 rounded-2xl border border-border/55 bg-card/55",
    isPinned && "p-3 sm:p-4 rounded-2xl bg-primary/3 border border-primary/20 depth-surface",
    isEditingLayout &&
      !embeddedInBento &&
      (isBlockSelected
        ? "p-3 sm:p-4 rounded-2xl border-2 border-primary bg-primary/[0.04] ring-2 ring-primary/25 shadow-md"
        : "p-3 sm:p-4 rounded-2xl border-2 border-dashed border-primary/35 bg-muted/20"),
    isEditingLayout && embeddedInBento && "p-3 sm:p-4",
    isCategoryDropTarget && "ring-2 ring-emerald-500 bg-emerald-500/10 rounded-2xl border-emerald-500/60"
  )

  /**
   * HTML5 DnD 已移除（DRAG-2）：section 上的原生拖拽处理在触屏上
   * 根本不触发，也没有键盘路径，解析失败还静默吞错。
   * 卡片跨分类拖拽改走 dnd-kit（DiyDragProvider 由 coordinator 接在
   * navigation-content，落点处理在 diy-drag-kit）；本区块在编辑态
   * 通过 DiyCategoryDropTarget 把 section 本身注册为落点。
   * 分类拖拽源同样已是 dnd-kit：category-in-situ-controls 里的手柄
   * 是 DiyCategoryDragGrip（useDraggable，dnd-kit chunk 加载后传入），
   * 落下后 navigation-content 的 handleCategoryDragEnd 调
   * moveCategoryToIndex 重排。子分类的手柄也是它（只在同一父分类内
   * 重排，落点是父级 section，见下面二级分类处与 handleCategoryDragEnd
   * 的子分类分支）。
   */
  const sectionInner = (
    <>
                      {/* 四向边框与双下角自由拖拉调整模块窗口大小手柄（在 Phase 2 Bento 画布外才挂载） */}
                      {isEditingLayout && !embeddedInBento && (
                        <ModuleResizeHandles
                          moduleRef={sectionRef}
                          colSpan={moduleColSpan}
                          minColSpan={4}
                          maxColSpan={12}
                          heightPx={moduleHeightPx}
                          minHeightPx={220}
                          maxHeightPx={1200}
                          isEditing={isEditingLayout}
                          onResizingStateChange={(resizing) => {
                            isResizingModuleRef.current = resizing
                            setIsResizingSelf(resizing)
                          }}
                          onResizeChange={(next, isCommit) => {
                            setModuleSize(next, isCommit ?? false)
                          }}
                          onReset={() => {
                            resetModuleSize()
                            toast({
                              title: `🔄 已重置「${category.title}」窗口大小`,
                              description: '模块已恢复默认全宽（12 列）与自适应高度。',
                            })
                          }}
                        />
                      )}

                      {/* 卡片拖拽落点引导条：文案按目标类型区分——自定义分类是收录，
                          内置分类是重归类（编辑态），别把重归类说成「收录至专属分类」。
                          卡片拖拽不排位置（见 diy-drag.ts resolveCardDrop），这里只说
                          收录/重归类，不说放第几个。 */}
                      {isCategoryDropTarget && (
                        <div className="mb-3 flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-emerald-500/15 border-2 border-dashed border-emerald-500 text-emerald-700 dark:text-emerald-400 font-semibold text-xs animate-in zoom-in-95 duration-150">
                          <Sparkles className="w-4 h-4 animate-bounce" />
                          <span>
                            {isCustom
                              ? `松开鼠标，直接收录卡片至「${category.title}」专属分类`
                              : `松开鼠标，将卡片重归类至「${category.title}」分类`}
                          </span>
                        </div>
                      )}

                      {/* 2026-11-21 首屏压缩：块内 spacing 4→2、标题行 pb-3 → pb-1.5、
                          标题字号 xl → lg、折叠按钮 44 → 28px（触摸热区靠 ::before 保住）。 */}
                      <div className="space-y-1.5 sm:space-y-2">
                        {/* 一级分类标题头（Phase 1：flex-wrap 防 #tag 折字；Phase 2：js-block-drag-handle 严格隔离外层区块拖拽） */}
                        <div
                          className={cn(
                            'flex flex-wrap items-center justify-between gap-x-2 gap-y-1 pb-1 sm:gap-y-1.5 sm:pb-1.5 border-b border-border/50',
                            isEditingLayout && embeddedInBento && !bentoBlock?.locked && 'js-block-drag-handle cursor-grab active:cursor-grabbing select-none',
                          )}
                        >
                          <div className="flex min-w-0 max-w-full items-center gap-2 flex-wrap">
                            {isEditingLayout && embeddedInBento && (
                              <span
                                data-testid="block-drag-handle"
                                data-bento-drag-handle={category.id}
                                title={bentoBlock?.locked ? '该区块已锁定，请在属性面板解锁后拖动' : `按住拖动调整「${category.title}」在 12 列画布中的位置`}
                                className={cn(
                                  'js-block-drag-handle inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-border/60 bg-background/80 text-muted-foreground',
                                  bentoBlock?.locked ? 'opacity-50 cursor-not-allowed' : 'cursor-grab active:cursor-grabbing hover:border-primary/50 hover:text-primary',
                                )}
                              >
                                {bentoBlock?.locked ? (
                                  <Lock className="h-3.5 w-3.5 text-amber-700 dark:text-amber-300" />
                                ) : (
                                  <GripVertical className="h-3.5 w-3.5" />
                                )}
                              </span>
                            )}
                            {/* 手风琴折叠展开按钮（单分类直达聚焦完整展示态不显示无意义的折叠按钮） */}
                            {!showCompleteContent && (
                              <button
                                type="button"
                                onClick={() => toggleCollapseCategory(category.id)}
                                /* 视觉 28px，::before 扩 44px 触摸热区——视觉变小不拿可用性换。 */
                                className="relative -ml-1 flex h-7 w-7 items-center justify-center rounded-md p-0 text-muted-foreground transition-all before:absolute before:-inset-2 before:content-[''] hover:bg-muted/80 hover:text-foreground cursor-pointer"
                                title={isCollapsed ? `展开「${category.title}」` : `收起「${category.title}」`}
                                aria-label={isCollapsed ? `展开「${category.title}」` : `收起「${category.title}」`}
                                aria-expanded={!isCollapsed}
                                aria-controls={categoryContentId}
                              >
                                <ChevronDown className={cn("w-4 h-4 transition-transform duration-200", isCollapsed && "-rotate-90")} />
                              </button>
                            )}

                            <span className={cn(
                              "w-1.5 h-5 rounded-full",
                              isCustom ? "bg-emerald-500" : isPinned ? "bg-amber-500" : "bg-primary"
                            )} />
                            <h2
                              className="text-base sm:text-lg font-bold tracking-tight text-foreground flex flex-wrap items-center gap-1.5 select-none"
                            >
                              {canVisitCategoryPage ? (
                                <Link
                                  href={categoryHref(category)}
                                  prefetch={false}
                                  className="hover:text-primary hover:underline underline-offset-4 decoration-primary/40 transition-colors"
                                  title={`查看「${category.title}」分类全部站点`}
                                >
                                  {category.title}
                                </Link>
                              ) : (
                                <span>{category.title}</span>
                              )}
                              {isPinned && (
                                <span className="inline-flex items-center gap-1 text-[11px] font-mono px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20 font-medium">
                                  <Pin className="w-2.5 h-2.5 fill-amber-500" />
                                  <span>已置顶</span>
                                </span>
                              )}
                              {isCustom && (
                                <span className="inline-flex items-center gap-1 whitespace-nowrap shrink-0 text-[11px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300 border border-emerald-500/25 dark:border-emerald-400/35 font-medium">
                                  <Sparkles className="w-2.5 h-2.5" />
                                  <span>专属私人</span>
                                </span>
                              )}
                            </h2>
                            {/* P0-B（2026-11-26）：排序方式胶囊下拉——深色模式提亮至 dark:text-emerald-200 + dark:bg-emerald-500/20，确保 WCAG AA ≥ 4.5:1 且不折行 */}
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <button
                                  type="button"
                                  aria-label={`分类内排序方式：${RANKING_MODE_OPTIONS.find((o) => o.id === rankingMode)?.label ?? '站内综合'}，点击切换排序方式`}
                                  className="relative inline-flex min-h-6 items-center gap-1 whitespace-nowrap shrink-0 rounded-full border border-emerald-600/40 dark:border-emerald-400/40 bg-emerald-500/15 dark:bg-emerald-500/20 px-2.5 py-1 text-[11px] font-mono font-medium text-emerald-800 before:absolute before:-inset-y-2.5 before:inset-x-0 before:content-[''] hover:bg-emerald-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:text-emerald-200 cursor-pointer"
                                >
                                  <Sparkles className="h-2.5 w-2.5" />
                                  {/* 2026-12-01 移动端首屏：390px 下标题行会被这枚
                                      排序胶囊顶到折行，多出一整行 ~28px。窄屏只留
                                      图标 + chevron（aria-label 已写全），≥640 恢复文字。 */}
                                  <span className="hidden sm:inline">{RANKING_MODE_OPTIONS.find((o) => o.id === rankingMode)?.label ?? '站内综合'}</span>
                                  <ChevronDown className="h-2.5 w-2.5" />
                                </button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent
                                align="start"
                                className="w-56 bg-popover text-popover-foreground border border-border shadow-2xl ring-1 ring-black/5 dark:ring-white/10"
                              >
                                <DropdownMenuLabel className="text-[11px] text-muted-foreground font-semibold px-2 py-1">
                                  分类内排序方式
                                </DropdownMenuLabel>
                                {RANKING_MODE_OPTIONS.map((opt) => (
                                  <DropdownMenuItem
                                    key={opt.id}
                                    onClick={() => setRankingMode(opt.id)}
                                    className="flex items-center gap-2 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent"
                                  >
                                    {rankingMode === opt.id ? (
                                      <Check className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400 shrink-0" />
                                    ) : (
                                      <span className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                    )}
                                    <span className="min-w-0 flex flex-col">
                                      <span className="font-medium text-foreground">{opt.label}</span>
                                      <span className="truncate text-[11px] text-muted-foreground">{opt.hint}</span>
                                    </span>
                                  </DropdownMenuItem>
                                ))}
                              </DropdownMenuContent>
                            </DropdownMenu>
                            {/* 2026-11-21 要求 3：分类头两个无文字小图标补齐语义区分。
                                原来只有裸 title（约 1s 系统延迟、键盘聚焦不显示），
                                且两者视觉上都是「一个小方块图标」，用户分不清哪个做什么。
                                统一改成 Radix Tooltip + 明确动词短语：
                                  🔗 复制锚点链接（复制，不是跳转）
                                  🕸 打开生态图谱（新页面）
                                视觉上也拉开：复制用中性色、图谱用主色 hover。 */}
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <button
                                  type="button"
                                  onClick={handleCopyCategoryLink}
                                  className="relative inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-all before:absolute before:-inset-2 before:content-[''] hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
                                  aria-label={`复制「${category.title}」分类的直达链接`}
                                >
                                  <Link2 className="w-3.5 h-3.5" />
                                </button>
                              </TooltipTrigger>
                              <TooltipContent side="bottom" sideOffset={6}>
                                复制「{category.title}」直达链接
                              </TooltipContent>
                            </Tooltip>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Link
                                  href={`/graph?category=${encodeURIComponent(category.id)}`}
                                  prefetch={false}
                                  className="relative inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-all before:absolute before:-inset-2 before:content-[''] hover:bg-primary/10 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                  aria-label={`查看「${category.title}」的技术生态图谱`}
                                >
                                  <Network className="w-3.5 h-3.5" />
                                </Link>
                              </TooltipTrigger>
                              <TooltipContent side="bottom" sideOffset={6}>
                                打开「{category.title}」技术生态图谱
                              </TooltipContent>
                            </Tooltip>
                            <span className="text-xs font-mono px-2 py-0.5 rounded-full bg-muted/60 text-muted-foreground border border-border/40 font-medium">
                              {isFilterActive ? `${totalMatchedCount}/${totalCount} 匹配` : selectedSubCatId ? `${totalMatchedCount}/${totalCount} 站点` : `${totalCount} 站点`}
                            </span>
                            {!isCollapsed && totalCount >= 4 && !isFilterOpen && !filterKeyword && (
                              <button
                                type="button"
                                onClick={() => setIsFilterOpen(true)}
                                className="relative inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors before:absolute before:-inset-2 before:content-[''] hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:hidden cursor-pointer"
                                aria-label={`在「${category.title}」内快速筛选`}
                              >
                                <Search className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {isEditingLayout && isModuleCustomSized && (
                              <button
                                type="button"
                                onClick={() => {
                                  resetModuleSize()
                                  toast({ title: `🔄 已恢复「${category.title}」默认全宽与自适应高度` })
                                }}
                                className="inline-flex min-h-11 items-center gap-1 text-[11px] font-mono px-2 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/25 font-medium hover:bg-primary/20 transition-all cursor-pointer"
                                title="点击重置该模块窗口为默认全宽与自适应高度"
                                aria-label={`重置「${category.title}」模块窗口大小`}
                              >
                                <span>
                                  📐 {moduleColSpan === 12 ? '全宽' : `${moduleColSpan}/12列`}
                                  {moduleHeightPx ? `×${moduleHeightPx}px` : ''}
                                </span>
                                <RotateCcw className="w-2.5 h-2.5" />
                              </button>
                            )}
                            {isCollapsed && (
                              <button
                                type="button"
                                onClick={() => toggleCollapseCategory(category.id)}
                                className="inline-flex min-h-11 items-center gap-1 text-[11px] font-mono px-2 py-0.5 rounded-full bg-sky-500/10 text-sky-700 dark:text-sky-400 border border-sky-500/20 font-medium hover:bg-sky-500/20 transition-all cursor-pointer"
                                title="点击展开该分类"
                              >
                                <span>已收起 (点击展开)</span>
                              </button>
                            )}
                          </div>

                          {/* 类目内秒级精准筛选器：移动端未展开输入框时图标已紧跟数量胶囊展示，避免独占一整行空白 */}
                          {!isCollapsed && totalCount >= 4 && (
                            <div className={cn(
                              "items-center gap-1.5 ml-auto",
                              isFilterOpen || filterKeyword ? "flex w-full lg:w-auto justify-end" : "hidden lg:flex"
                            )}>
                              {categoryTopTags.length > 0 && (
                                <div
                                  role="toolbar"
                                  aria-label={`「${category.title}」热门标签筛选（←/→ 移动，回车切换）`}
                                  aria-orientation="horizontal"
                                  className="hidden lg:flex flex-wrap items-center gap-1"
                                  onKeyDown={(e) => {
                                    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && e.key !== 'Home' && e.key !== 'End') return
                                    const chips = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-tag-chip]'))
                                    if (chips.length === 0) return
                                    const current = chips.findIndex((chip) => chip === document.activeElement)
                                    if (current === -1) return
                                    e.preventDefault()
                                    const next =
                                      e.key === 'Home'
                                        ? 0
                                        : e.key === 'End'
                                          ? chips.length - 1
                                          : e.key === 'ArrowRight'
                                            ? (current + 1) % chips.length
                                            : (current - 1 + chips.length) % chips.length
                                    setTagFocusIndex(next)
                                    chips[next]?.focus()
                                  }}
                                >
                                  {categoryTopTags.map((tag, index) => {
                                    const isSelected = selectedTag === tag
                                    return (
                                      <button
                                        key={tag}
                                        type="button"
                                        data-tag-chip
                                        data-testid="category-tag"
                                        tabIndex={index === Math.min(tagFocusIndex, categoryTopTags.length - 1) ? 0 : -1}
                                        onFocus={() => setTagFocusIndex(index)}
                                        onClick={() => setSelectedTag(isSelected ? null : tag)}
                                        className={cn(
                                          "px-2 py-0.5 min-h-6 inline-flex items-center whitespace-nowrap shrink-0 rounded-md text-[11px] font-medium transition-colors cursor-pointer",
                                          isSelected
                                            ? "bg-primary text-primary-foreground shadow-2xs"
                                            : "bg-muted/50 hover:bg-muted text-muted-foreground hover:text-foreground border border-border/40"
                                        )}
                                        title={`按标签「${tag}」筛选`}
                                      >
                                        #{tag}
                                      </button>
                                    )
                                  })}
                                </div>
                              )}

                              {isFilterOpen || filterKeyword ? (
                                <div className="flex items-center gap-1 bg-background/90 border border-primary/40 focus-within:border-primary rounded-lg px-2 py-0.5 shadow-2xs">
                                  <Search className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                                  <input
                                    type="search"
                                    inputMode="search"
                                    enterKeyHint="search"
                                    autoCapitalize="off"
                                    autoCorrect="off"
                                    value={filterKeyword}
                                    onChange={(e) => setFilterKeyword(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Escape') {
                                        setFilterKeyword('')
                                        setIsFilterOpen(false)
                                      }
                                    }}
                                    placeholder={`筛选 ${category.title}...`}
                                    aria-label={`筛选${category.title}分类下的站点`}
                                    className="w-28 sm:w-32 text-base sm:text-xs bg-transparent border-none outline-none text-foreground placeholder:text-muted-foreground"
                                    autoFocus
                                  />
                                  {/* 16px 的 × 视觉不变，::after 把点击区无形扩到 44px */}
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setFilterKeyword('')
                                      setSelectedTag(null)
                                      setIsFilterOpen(false)
                                    }}
                                    className="relative p-0.5 rounded-full hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer after:absolute after:-inset-3.5 after:content-['']"
                                    title="关闭筛选"
                                  >
                                    <X className="w-3 h-3" />
                                  </button>
                                </div>
                              ) : (
                                /* 2026-11-21 要求 3：放大镜的行为确认——它**不是**重复聚焦
                                   顶部大搜索框，而是 setIsFilterOpen(true) 就地展开本类的
                                   内联筛选输入框（见上方 isFilterOpen 分支），
                                   因此保留，只把裸 title 升级为 Radix Tooltip 并写清
                                   「在『X』内筛选」以区别于全局搜索。 */
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <button
                                      type="button"
                                      onClick={() => setIsFilterOpen(true)}
                                      className="inline-flex h-7 items-center justify-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
                                      aria-label={`在「${category.title}」内快速筛选`}
                                    >
                                      {/* 2026-12-13 细则 #3：取消分类条右侧第二个放大镜，改为筛选漏斗/滑块图标，全站只保留顶栏唯一搜索放大镜 */}
                                      <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                                      <span className="hidden text-[11px] xl:inline">筛选</span>
                                    </button>
                                  </TooltipTrigger>
                                  <TooltipContent side="bottom" sideOffset={6}>
                                    在「{category.title}」内按标签或关键词筛选（全局搜索请用顶部搜索框）
                                  </TooltipContent>
                                </Tooltip>
                              )}
                            </div>
                          )}

                          {/* 就地可视化排版控制器：Phase 2 Bento 画布提供一键并排/通栏切换 + 属性面板 + 直接隐藏 */}
                          {isEditingLayout && embeddedInBento && (
                            <div className="flex items-center gap-1 shrink-0">
                              {onQuickToggleWidth && bentoTotalCols >= 8 && !bentoBlock?.locked && (
                                <button
                                  type="button"
                                  data-testid={`bento-quick-width-${category.id}`}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    const halfW = Math.floor(bentoTotalCols / 2)
                                    const nextW = (bentoBlock?.w ?? bentoTotalCols) < bentoTotalCols ? bentoTotalCols : halfW
                                    onQuickToggleWidth(category.id, nextW, bentoBreakpoint)
                                  }}
                                  className={cn(
                                    'inline-flex h-7 items-center gap-1 whitespace-nowrap shrink-0 rounded-lg border px-2 text-[11px] font-medium transition-colors cursor-pointer',
                                    (bentoBlock?.w ?? bentoTotalCols) < bentoTotalCols
                                      ? 'border-blue-500/50 bg-blue-500/12 text-blue-700 dark:text-blue-300 hover:bg-blue-500/20'
                                      : 'border-border/70 bg-background/90 text-muted-foreground hover:border-primary/50 hover:text-primary',
                                  )}
                                  title={
                                    (bentoBlock?.w ?? bentoTotalCols) < bentoTotalCols
                                      ? '一键恢复通栏全宽'
                                      : '一键缩为半宽，自动与相邻半宽区块左右并排'
                                  }
                                >
                                  <span>{(bentoBlock?.w ?? bentoTotalCols) < bentoTotalCols ? '恢复通栏' : '半宽并排'}</span>
                                </button>
                              )}
                              <button
                                type="button"
                                data-testid={`bento-inspect-${category.id}`}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  onSelectBlock?.(category.id)
                                }}
                                className={cn(
                                  'inline-flex h-7 items-center gap-1 whitespace-nowrap shrink-0 rounded-lg border px-2 text-[11px] font-medium transition-colors cursor-pointer',
                                  isBlockSelected
                                    ? 'border-blue-600 bg-blue-600 text-white shadow-xs'
                                    : 'border-border/70 bg-background/90 text-foreground hover:border-primary/50 hover:text-primary',
                                )}
                                title={`配置「${category.title}」的列宽、高度、卡片形态与锁定状态`}
                              >
                                <SlidersHorizontal className="h-3 w-3" />
                                <span className="font-mono">{bentoBlock?.w ?? 12}/{bentoTotalCols}</span>
                              </button>
                              {onTrashBlock && (
                                <button
                                  type="button"
                                  data-testid={`bento-hide-${category.id}`}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    onTrashBlock(category.id, category.title)
                                  }}
                                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-border/70 bg-background/90 text-muted-foreground hover:border-destructive/40 hover:bg-destructive/15 hover:text-destructive-text transition-colors cursor-pointer"
                                  title={`隐藏「${category.title}」（移入回收站，可随时原位恢复）`}
                                  aria-label={`隐藏分类：${category.title}`}
                                >
                                  <EyeOff className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          )}
                          {isEditingLayout && !embeddedInBento && (
                            <CategoryInSituControls
                              categoryId={category.id}
                              title={category.title}
                              isPinned={isPinned}
                              isCustom={isCustom}
                              canMoveUp={index > 0}
                              canMoveDown={index < totalCategories - 1}
                              allCategoryIds={allCategoryIds}
                              dragEnabled
                              dragGrip={dragKit?.DiyCategoryDragGrip}
                              onAddSite={() => setAddSiteTargetCatId(category.id)}
                            />
                          )}
                        </div>

                        {/* 未折叠时渲染分类下挂载的站点和二级分类（js-block-no-drag 严格隔离卡片区事件） */}
                        {!isCollapsed && (
                          <div
                            id={categoryContentId}
                            className={cn(
                              'js-block-no-drag',
                              // 首屏露出冲 40%（2026-11-21）：组间距 space-y-4 -> space-y-2。
                              // 组 mt-2（8px）与 space-y 取大者折叠，16px 的 space-y
                              // 是行距下限；压到 8px 后行距 206 -> 198px，首访态
                              // 第 4 行也开始露头（此前首访 39.8% 仅差 0.2pp）。
                              "space-y-2",
                              !embeddedInBento && moduleHeightPx && "overflow-y-auto pr-1.5 custom-scrollbar"
                            )}
                            style={!embeddedInBento && moduleHeightPx ? { maxHeight: `${moduleHeightPx}px` } : undefined}
                          >
                            {/* 二级分类快速切换导航轨（仅在拥有多个子分类且未折叠时渲染）
                                首屏瘦身：接入 HorizontalScrollFade（滚轮横滚、mask 渐隐、
                                左右箭头），替代手写 overflow-x-auto + 生硬裁剪；tablist
                                语义与 ←/→ 漫游经 role/onKeyDown 透传到滚动容器。 */}
                            {!isEditingLayout && subCats.length > 1 && (
                              <HorizontalScrollFade
                                role="tablist"
                                ariaLabel={`${category.title} 子分类快速切换`}
                                onKeyDown={(e) => {
                                  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
                                  const tabs = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
                                  const currentIndex = tabs.findIndex((tab) => tab === document.activeElement)
                                  if (currentIndex === -1) return
                                  e.preventDefault()
                                  const nextIndex =
                                    e.key === 'ArrowRight'
                                      ? (currentIndex + 1) % tabs.length
                                      : (currentIndex - 1 + tabs.length) % tabs.length
                                  tabs[nextIndex]?.focus()
                                  tabs[nextIndex]?.click()
                                }}
                                scrollClassName="flex items-center gap-1.5 pb-0.5 pt-0 text-xs"
                                showArrows
                                prevAriaLabel={`向左滚动${category.title}子分类`}
                                nextAriaLabel={`向右滚动${category.title}子分类`}
                              >
                                <button
                                  type="button"
                                  role="tab"
                                  aria-selected={selectedSubCatId === null}
                                  tabIndex={selectedSubCatId === null ? 0 : -1}
                                  onClick={() => handleSelectSubCat(null)}
                                  className={cn(
                                    /* 子分类 chip：min-h-11(44px) → h-7(28px)。这是「切换查看哪一组」的快筛，
                                           不是主操作；横向滚动 + 渐隐箭头保证可达性。 */
                                        "relative h-7 px-2.5 rounded-full text-[11px] font-medium shrink-0 transition-all cursor-pointer flex items-center gap-1 after:absolute after:inset-x-0 after:-inset-y-1.5 after:content-['']",
                                    selectedSubCatId === null
                                      ? "bg-primary text-primary-foreground shadow-2xs font-semibold"
                                      : "bg-muted/40 hover:bg-muted text-muted-foreground hover:text-foreground border border-border/40"
                                  )}
                                >
                                  <span>全部</span>
                                  <span className={cn("text-[10px] font-mono", selectedSubCatId === null ? "text-primary-foreground" : "text-muted-foreground")}>{`(${totalCount})`}</span>
                                </button>
                                {sortedDirectItems.length > 0 && (
                                  <button
                                    type="button"
                                    role="tab"
                                    aria-selected={selectedSubCatId === '__direct__'}
                                    tabIndex={selectedSubCatId === '__direct__' ? 0 : -1}
                                    onClick={() => handleSelectSubCat(selectedSubCatId === '__direct__' ? null : '__direct__')}
                                    className={cn(
                                      /* 子分类 chip：min-h-11(44px) → h-7(28px)。这是「切换查看哪一组」的快筛，
                                           不是主操作；横向滚动 + 渐隐箭头保证可达性。 */
                                        "relative h-7 px-2.5 rounded-full text-[11px] font-medium shrink-0 transition-all cursor-pointer flex items-center gap-1 after:absolute after:inset-x-0 after:-inset-y-1.5 after:content-['']",
                                      selectedSubCatId === '__direct__'
                                        ? "bg-primary text-primary-foreground shadow-2xs font-semibold"
                                        : "bg-muted/40 hover:bg-muted text-muted-foreground hover:text-foreground border border-border/40"
                                    )}
                                  >
                                    <span>精选直属</span>
                                    <span className={cn("text-[10px] font-mono", selectedSubCatId === '__direct__' ? "text-primary-foreground" : "text-muted-foreground")}>{`(${directRealTotal})`}</span>
                                  </button>
                                )}
                                {subCats.filter((sub) => isEditingLayout || (sub.items && sub.items.length > 0)).map((sub) => {
                                  const isCurrent = selectedSubCatId === sub.id
                                  const subItemCount = realSubCountOf(sub)
                                  return (
                                    <button
                                      key={sub.id}
                                      type="button"
                                      role="tab"
                                      aria-selected={isCurrent}
                                      tabIndex={isCurrent ? 0 : -1}
                                      onClick={() => handleSelectSubCat(isCurrent ? null : sub.id)}
                                      className={cn(
                                        /* 子分类 chip：min-h-11(44px) → h-7(28px)。这是「切换查看哪一组」的快筛，
                                           不是主操作；横向滚动 + 渐隐箭头保证可达性。 */
                                        "relative h-7 px-2.5 rounded-full text-[11px] font-medium shrink-0 transition-all cursor-pointer flex items-center gap-1 after:absolute after:inset-x-0 after:-inset-y-1.5 after:content-['']",
                                        isCurrent
                                          ? "bg-primary text-primary-foreground shadow-2xs font-semibold"
                                          : "bg-muted/40 hover:bg-muted text-muted-foreground hover:text-foreground border border-border/40"
                                      )}
                                    >
                                      <span>{sub.title}</span>
                                      <span className={cn("text-[10px] font-mono", isCurrent ? "text-primary-foreground" : "text-muted-foreground")}>{`(${subItemCount})`}</span>
                                    </button>
                                  )
                                })}
                              </HorizontalScrollFade>
                            )}

                            {/* 筛选零匹配友好空态 */}
                            {isFilterActive && totalMatchedCount === 0 && (
                              <div className="py-6 px-4 rounded-xl border border-dashed border-border/70 text-center space-y-2 bg-muted/20">
                                <p className="text-xs text-muted-foreground">
                                  在「{category.title}」分类中未找到匹配「{filterKeyword || selectedTag}」的站点
                                </p>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className="text-xs min-h-11"
                                  onClick={() => {
                                    setFilterKeyword('')
                                    setSelectedTag(null)
                                  }}
                                >
                                  清空此类目筛选
                                </Button>
                              </div>
                            )}
                            {/* 一级分类下直接挂载的站点 */}
                            {(showDirectGroup && (sortedDirectItems.length > 0 || isCustom)) && (
                              <div
                                ref={gridColumnRef}
                                data-nav-grid=""
                                data-card-mode={normalizedCardMode}
                                data-layout={displayResolved.layout}
                                data-surface={displayResolved.surface}
                                data-density={displayResolved.density}
                                data-reveal-count={directGroup.revealCount}
                                data-reveal-total={directGroup.revealTotal}
                                data-grid-folded={directGroup.items.length < filteredDirectItems.length ? '' : undefined}
                                data-grid-expanded={directGroup.items.length >= filteredDirectItems.length ? '' : undefined}
                                className={cn(effectiveGridClass, 'nav-site-grid')}
                                style={effectiveCardModeMeta.usesDensityGap ? { gap: 'var(--density-grid-gap, 14px)' } : undefined}
                              >
                                {renderBlockItemsGrid(directGroup.items, {
                                  sourceCategoryId: category.id,
                                  pinnedIds: categoryPinnedItemIds,
                                  onTogglePin: handleTogglePinDirect,
                                  onPeek: handlePeekDirect,
                                  displayedIds: directDisplayedIds,
                                  onMoveCard: handleMoveCardDirect,
                                })}

                                {/* 专属私人分类末尾的“添加自定义网址”槽位 */}
                                {isCustom && (
                                  <button
                                    type="button"
                                    onClick={() => setAddSiteTargetCatId(category.id)}
                                    className={cn(
                                      "group flex items-center justify-center gap-2 p-3 rounded-xl border border-dashed border-emerald-500/40 bg-emerald-500/5 hover:bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 text-xs font-semibold transition-all hover:scale-[1.02] cursor-pointer",
                                      cardDisplayMode === 'compact' ? "h-9" : "min-h-[72px]"
                                    )}
                                    title="添加自定义网站到该专属分类"
                                  >
                                    <Plus className="w-4 h-4 transition-transform group-hover:rotate-90" />
                                    <span>添加自定义网址</span>
                                  </button>
                                )}

                                {renderGroupToggle('__direct__', directRealTotal, { count: directGroup.revealCount, revealing: directGroup.revealing })}
                              </div>
                            )}

                            {/* 二级分类及其站点 */}
                            {subGroups.length > 0 &&
                              subGroups.map(({ subCategory, subPinnedItemIds, sortedSubItems, items, revealCount, revealTotal, revealing, displayedIds, onTogglePin, onPeek, onMoveCard }) => {
                                const hasSubCatRail = !isEditingLayout && subCats.length > 1
                                const isSubExpanded = Object.hasOwn(expandedGroups, subCategory.id) && expandedGroups[subCategory.id]
                                const subRealTotal = realSubCountOf(subCategory)
                                const hasUnloadedPartialSub = isPartialCategory && items.length < subRealTotal
                                const canExpandSub =
                                  hasUnloadedPartialSub ||
                                  (!forceFull &&
                                    !isFilterActive &&
                                    selectedSubCatId === null &&
                                    Number.isFinite(limit) &&
                                    subRealTotal > limit)
                                // 同级列表（↑/↓ 与拖拽的锚点）：取全部可见同级，不是当前
                                // 选中的 tab 过滤后的 subGroups——tab 选中时 subGroups 只有
                                // 一组，拿它当同级会把 ↑/↓ 全禁掉。
                                const siblingIds = sortedSubCategories.map((s) => s.subCategory.id)
                                const subIndex = siblingIds.indexOf(subCategory.id)
                                // 首屏露出冲 40%（2026-11-21）：组间距 mt-8 -> mt-2、组内
                                // space-y-3 -> space-y-2。默认 6 张/组 = 满一行，32px 组
                                // 间距过大；8px + 组头 28px + 8px 仍可清晰分区。行距
                                // 实测 222 -> 198px，1920x911 下第 4 行开始露头。
                                // 2026-12-13 UX 方案一：当上方子分类胶囊轨已激活单个子分类且非编辑态时，
                                // 裁撤第 6 层重复的可见子分类标题栏（保留 sr-only h3 供读屏与大纲），
                                // 立即释放 ~38px 首屏高度；「展开全部」收拢至卡片网格底部。
                                const suppressDuplicateSubHeader = hasSubCatRail && subGroups.length === 1 && !isEditingLayout
                                return (
                                  <div key={subCategory.id} id={subCategory.id} className={suppressDuplicateSubHeader ? "mt-1 space-y-2" : "mt-1.5 space-y-2 sm:mt-2"}>
                                    {suppressDuplicateSubHeader ? (
                                      <h3 className="sr-only">{subCategory.title}（{subRealTotal}）</h3>
                                    ) : (
                                    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 pb-0.5 pt-0.5 sm:gap-y-1.5 sm:pt-1">
                                      <div className="flex items-center gap-2 min-w-0">
                                        <span className="w-[3px] h-3.5 shrink-0 rounded-full bg-gradient-to-b from-primary to-primary/50 shadow-2xs" />
                                        <h3 className="text-xs font-semibold text-foreground/90 tracking-wider whitespace-nowrap">
                                          {subCategory.title}
                                        </h3>
                                        <span className="text-[10px] font-mono font-medium px-1.5 py-0.2 rounded-full bg-muted/70 text-muted-foreground border border-border/40 leading-none">
                                          {subRealTotal}
                                        </span>
                                      </div>
                                      <div className="flex flex-wrap items-center gap-1.5 max-w-full min-w-0">
                                        {isEditingLayout && (
                                          <CategoryInSituControls
                                            categoryId={subCategory.id}
                                            title={subCategory.title}
                                            isPinned={subPinnedItemIds.length > 0}
                                            isSubcategory
                                            canMoveUp={subIndex > 0}
                                            canMoveDown={subIndex >= 0 && subIndex < siblingIds.length - 1}
                                            allCategoryIds={siblingIds}
                                            dragEnabled
                                            dragGrip={dragKit?.DiyCategoryDragGrip}
                                            onAddSite={() => setAddSiteTargetCatId(subCategory.id)}
                                          />
                                        )}
                                        {canExpandSub && (
                                          <button
                                            type="button"
                                            tabIndex={hasSubCatRail ? -1 : 0}
                                            onClick={() => toggleGroupExpanded(subCategory.id)}
                                            aria-expanded={hasUnloadedPartialSub ? false : isSubExpanded}
                                            data-group-toggle={subCategory.id}
                                            title={hasSubCatRail ? '键盘用户可用上方子分类切换查看该组全部站点' : undefined}
                                            className="inline-flex items-center gap-1 whitespace-nowrap shrink-0 px-2.5 py-0.5 rounded-md text-xs font-medium text-muted-foreground hover:text-primary bg-muted/30 hover:bg-primary/10 border border-border/50 hover:border-primary/30 transition-all cursor-pointer"
                                          >
                                            <span>
                                              {hasUnloadedPartialSub
                                                ? (isLoadingFullCategory ? `加载全部 ${subRealTotal} 个中…` : `展开全部 ${subRealTotal} 个`)
                                                : isSubExpanded
                                                  ? (revealing ? `收起（已显示 ${revealCount}/${revealTotal}）` : '收起')
                                                  : `展开全部 ${subRealTotal} 个`}
                                            </span>
                                            <ChevronDown className={cn('w-3.5 h-3.5 transition-transform duration-200', !hasUnloadedPartialSub && isSubExpanded && 'rotate-180')} />
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                    )}
                                    <div
                                      ref={gridColumnRef}
                                      data-nav-grid=""
                                      data-card-mode={normalizedCardMode}
                                      data-layout={displayResolved.layout}
                                      data-surface={displayResolved.surface}
                                      data-density={displayResolved.density}
                                      data-reveal-count={revealCount}
                                      data-reveal-total={revealTotal}
                                      data-grid-folded={items.length < sortedSubItems.length ? '' : undefined}
                                      data-grid-expanded={items.length >= sortedSubItems.length ? '' : undefined}
                                      className={cn(effectiveGridClass, 'nav-site-grid', "transition-all duration-200")}
                                      style={effectiveCardModeMeta.usesDensityGap ? { gap: 'var(--density-grid-gap, 14px)' } : undefined}
                                    >
                                      {renderBlockItemsGrid(items, {
                                        sourceCategoryId: subCategory.id,
                                        pinnedIds: subPinnedItemIds,
                                        onTogglePin,
                                        onPeek,
                                        displayedIds,
                                        onMoveCard,
                                      })}
                                      {suppressDuplicateSubHeader && canExpandSub && (
                                        <button
                                          type="button"
                                          tabIndex={hasSubCatRail ? -1 : 0}
                                          onClick={() => toggleGroupExpanded(subCategory.id)}
                                          aria-expanded={hasUnloadedPartialSub ? false : isSubExpanded}
                                          data-group-toggle={subCategory.id}
                                          className="col-span-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-border/60 bg-muted/20 hover:bg-primary/5 px-3 py-1.5 text-xs font-medium text-muted-foreground hover:text-primary hover:border-primary/30 transition-all cursor-pointer"
                                        >
                                          <ChevronDown className={cn('w-3.5 h-3.5 transition-transform duration-200', !hasUnloadedPartialSub && isSubExpanded && 'rotate-180')} />
                                          <span>
                                            {hasUnloadedPartialSub
                                              ? (isLoadingFullCategory ? `加载全部 ${subRealTotal} 个中…` : `展开全部 ${subRealTotal} 个`)
                                              : isSubExpanded
                                                ? (revealing ? `收起（已显示 ${revealCount}/${revealTotal}）` : '收起')
                                                : `展开全部 ${subRealTotal} 个`}
                                          </span>
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                )
                              })}

                            {/* 全局「仅国内直连」模式透明告知条（不让用户误以为站点凭空丢失，支持一键切回全部或查平替） */}
                            {isCnDirectOnly && hiddenProxyCount > 0 && (
                              <div
                                data-testid="category-proxy-hidden-notice"
                                className={cn(
                                  'flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/60 bg-muted/20 px-3 py-2 text-xs text-muted-foreground',
                                  filteredDirectItems.length === 0 && filteredSubCategories.length === 0 && 'py-5 justify-center text-center',
                                )}
                              >
                                <span>
                                  {filteredDirectItems.length === 0 && filteredSubCategories.length === 0
                                    ? `当前分类下 ${hiddenProxyCount} 个站点均需海外网络，已在「仅国内直连」模式下隐藏`
                                    : `已隐藏本分类 ${hiddenProxyCount} 个需海外网络站点`}
                                </span>
                                <span className="flex items-center gap-2 shrink-0">
                                  <Link
                                    href={`/similar?q=${encodeURIComponent(category.title)}`}
                                    className="font-medium text-primary hover:underline"
                                  >
                                    查看国内直连平替
                                  </Link>
                                  <button
                                    type="button"
                                    onClick={() => setNetworkMode('all')}
                                    className="rounded-md border border-border/70 bg-background px-2 py-0.5 text-[11px] font-medium text-foreground hover:border-primary/40 hover:text-primary transition-colors cursor-pointer"
                                  >
                                    切换为全部站点
                                  </button>
                                </span>
                              </div>
                            )}

                            {/* 空分类提示 */}
                            {totalCount === 0 && !isCustom && (
                              <div className="text-center py-6 border border-dashed border-border/60 rounded-xl text-muted-foreground text-xs">
                                该分类下暂无收录站点，可通过卡片右上角的图钉或添加站点进行收录。
                              </div>
                            )}
                          </div>
                        )}
                      </div>
    </>
  )

  // Phase 1 & 2 模块 D：4,500+ 站点视口外跳过布局/绘制（在 Bento 画布内由外层统一控制）
  const sectionPerfStyle: React.CSSProperties | undefined =
    !embeddedInBento && !isModuleCustomSized && !showCompleteContent && index >= 2
      ? { contentVisibility: 'auto', containIntrinsicSize: 'auto 340px' }
      : undefined

  if (isEditingLayout && dragKit) {
    const { DiyCategoryDropTarget } = dragKit
    return (
      <section
        ref={sectionRef}
        key={category.id}
        id={category.id}
        className={sectionClassName}
        style={sectionPerfStyle}
      >
        <DiyCategoryDropTarget
          data={{ kind: 'category', categoryId: category.id, isCustom, title: category.title }}
          element={sectionRef}
          onDropTargetChange={setIsCategoryDropTarget}
        />
        {sectionInner}
      </section>
    )
  }

  return (
    <section
      ref={sectionRef}
      key={category.id}
      id={category.id}
      className={sectionClassName}
      style={sectionPerfStyle}
    >
      {sectionInner}
    </section>
  )
})
