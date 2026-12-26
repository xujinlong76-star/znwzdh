'use client'

/**
 * partial（预览裁剪）分类的全量取数判定与状态条（2026-12-26 从
 * navigation-category-section.tsx 抽出，文件行数棘轮返修：巨型分区
 * 组件只降不升，新增逻辑进新模块）。功能与原地实现逐字一致：
 * 预览缺口组装、needsFullCategory 判定、自动取数只尝试一次的闩锁、
 * 加载/失败/重试状态条（data-testid 不变）。
 */
import { useEffect, useRef } from 'react'
import { RotateCcw } from 'lucide-react'
import { partialPreviewHasShortfall } from '@/lib/modular/category-index'

export interface PartialCategoryFullFetchArgs {
  category: { id: string; previewTrimmed?: unknown }
  /** 各子分类真实总数（totalCount 口径，缺省已归 0）。 */
  subCategoryTotalCounts: ReadonlyArray<number>
  isCollapsed: boolean
  selectedSubCatId: string | null
  isEditingLayout: boolean
  /** 隐藏过滤后直属组可见条数（delivered 口径）。 */
  sortedDirectCount: number
  /** 分类真实总数（totalCount 口径）。 */
  totalCount: number
  sortedSubCategories: ReadonlyArray<{
    subCategory: { id: string; totalCount?: unknown }
    sortedSubItems: ReadonlyArray<unknown>
  }>
  previewLimit: number
  showCompleteContent: boolean
  expandedGroups: Record<string, boolean>
  isFilterActive: boolean
  initialSelectedSubCatId: string | null
  defaultSubCatId: string | null
  onNeedFullCategory?: () => void
}

/**
 * 预览裁剪 partial 分类的全量取数判定：返回分区渲染仍需要的
 * showDirectGroup / directTotalCount，并在需要全量时经
 * onNeedFullCategory 通知父级按需取数替换。
 */
export function usePartialCategoryFullFetch(args: PartialCategoryFullFetchArgs): {
  showDirectGroup: boolean
  directTotalCount: number
} {
  const {
    category,
    subCategoryTotalCounts,
    isCollapsed,
    selectedSubCatId,
    isEditingLayout,
    sortedDirectCount,
    totalCount,
    sortedSubCategories,
    previewLimit,
    showCompleteContent,
    expandedGroups,
    isFilterActive,
    initialSelectedSubCatId,
    defaultSubCatId,
    onNeedFullCategory,
  } = args

  const showDirectGroup =
    selectedSubCatId === null ||
    selectedSubCatId === '__direct__' ||
    (isEditingLayout && sortedDirectCount > 0)

  // 预览裁剪时直属组真实总数 = 分类总数 - 各子分类总数（totalCount 同口径）。
  const directTotalCount = category.previewTrimmed
    ? Math.max(
        sortedDirectCount,
        totalCount - subCategoryTotalCounts.reduce((acc, n) => acc + n, 0),
      )
    : sortedDirectCount

  /**
   * 预览缺口（2026-12-26 RSC 瘦身返修）：初始每组默认只下发 6 条，
   * 水合后 previewLimit 按真实列数×模式算（宽屏 standard 8、
   * icon-wall 16 等），超过已下发可见条数时若不取全量，首屏卡片
   * 静默停在 6 张（standard 还出现 4+2 孤儿行）。只看当前可见组：
   * 直属组（showDirectGroup 时）+ 当前选中的子分类组（未选=全部
   * 平铺组）；折叠态不触发（预览不可见，展开折叠后再判）。列数
   * 未知时 previewLimit=cardsPerGroup（默认 4）不触发，SSR/水合
   * 首帧不发请求，列数测得后才补取。
   */
  const previewShortfall =
    category.previewTrimmed === true &&
    !isCollapsed &&
    partialPreviewHasShortfall(
      [
        ...(showDirectGroup
          ? [{ delivered: sortedDirectCount, total: directTotalCount }]
          : []),
        ...(selectedSubCatId === '__direct__'
          ? []
          : sortedSubCategories
              .filter(
                (entry) =>
                  selectedSubCatId === null || entry.subCategory.id === selectedSubCatId,
              )
              .map((entry) => ({
                delivered: entry.sortedSubItems.length,
                total:
                  typeof entry.subCategory.totalCount === 'number'
                    ? entry.subCategory.totalCount
                    : entry.sortedSubItems.length,
              }))),
      ],
      previewLimit,
    )

  // 预览裁剪 partial：预览张数超过已下发条数 / 用户展开任一组 /
  // 启用筛选 / 切到非默认子分类 / 聚焦全量展示时需要全量数据，
  // 通知父级按需取数替换。默认选中子分类（多子类分类的初始态）
  // 本身不触发（但其预览缺口会触发，见上）。
  const needsFullCategory =
    category.previewTrimmed === true &&
    (previewShortfall ||
      showCompleteContent ||
      Object.values(expandedGroups).some(Boolean) ||
      isFilterActive ||
      (selectedSubCatId !== null && selectedSubCatId !== (initialSelectedSubCatId ?? defaultSubCatId)))
  /**
   * 自动取数每分类只尝试一次（直到取到全量、previewTrimmed 消失
   * 后重置）：onNeedFullCategory 是父级内联回调、每轮渲染新身份，
   * 若失败后 effect 随重渲染反复触发，会形成失败重试环（父级
   * setFailedCategoryIds 每轮新建 Set 又触发重渲染）。失败后由
   * 分区失败条的重试按钮手动再取，不自动连环重试。
   */
  const fullFetchAttemptedForRef = useRef<string | null>(null)
  useEffect(() => {
    if (category.previewTrimmed !== true) {
      fullFetchAttemptedForRef.current = null
      return
    }
    if (
      needsFullCategory &&
      onNeedFullCategory &&
      fullFetchAttemptedForRef.current !== category.id
    ) {
      fullFetchAttemptedForRef.current = category.id
      onNeedFullCategory()
    }
  }, [needsFullCategory, onNeedFullCategory, category.id, category.previewTrimmed])

  return { showDirectGroup, directTotalCount }
}

/**
 * partial 分类全量取数状态条（2026-12-26 RSC 瘦身返修）：
 * 预览缺口/展开触发取数期间给加载态，失败给重试入口，
 * 不让用户面对「展开了只有已下发的几张」且无从重试。
 * 取到全量后 previewTrimmed 消失，本条自动撤下。
 */
export function PartialCategoryStatusBar({
  title,
  previewTrimmed,
  isLoadingFullCategory,
  loadFullCategoryFailed,
  onRetry,
}: {
  title: string
  previewTrimmed?: unknown
  isLoadingFullCategory: boolean
  loadFullCategoryFailed: boolean
  onRetry?: () => void
}) {
  if (previewTrimmed !== true) return null
  return (
    <>
      {isLoadingFullCategory && (
        <div
          role="status"
          data-testid="partial-category-loading"
          className="mb-2 flex items-center gap-2 rounded-lg border border-border/60 bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground"
        >
          <span
            aria-hidden="true"
            className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-border border-t-primary"
          />
          <span>正在载入「{title}」全部站点…</span>
        </div>
      )}
      {!isLoadingFullCategory && loadFullCategoryFailed && (
        <div
          role="alert"
          data-testid="partial-category-failed"
          className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/15 px-3 py-1.5 text-xs text-destructive-text"
        >
          <span>「{title}」全部站点载入失败，当前只显示部分站点。</span>
          <button
            type="button"
            data-testid="partial-category-retry"
            onClick={() => onRetry?.()}
            className="inline-flex min-h-7 items-center gap-1 rounded-md border border-destructive/40 px-2 py-0.5 font-medium hover:bg-destructive/15 cursor-pointer"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            <span>重试</span>
          </button>
        </div>
      )}
    </>
  )
}
