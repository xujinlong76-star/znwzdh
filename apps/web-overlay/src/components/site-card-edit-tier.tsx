'use client'

/**
 * 卡片编辑层（Wave 2 §2.2 卡片分层）。
 *
 * 本文件只在进入编辑态（isEditingLayout 或 isDraggable）时经
 * navigation-card.tsx 的动态 import() 加载，浏览路由的同步包不包含：
 *  - diy-drag-context 的每卡订阅（拖拽手柄 ref / 键盘拖拽活跃 / 合并目标）；
 *  - use-home-diy 的单卡多选订阅；
 *  - 编辑胶囊、拖拽手柄、⋯ 菜单（DiyCardMenu 本体仍 dynamic 懒加载）。
 *
 * 行为口径与分层前逐字一致：EditableSiteCard 用完整控制器渲染与浏览层
 * 共享的 SiteCardBody，编辑专属渲染（胶囊/手柄/菜单移动）在此覆写
 * 基座的惰性空实现。浏览层见 navigation-card.tsx 的 BrowseSiteCard。
 */

import dynamic from 'next/dynamic'
import { Check, EyeOff, GripVertical } from 'lucide-react'
import {
  useDiyDragActive,
  useDiyDragHandleRef,
  useIsDiyMergeTarget,
} from '@/components/diy/diy-drag-context'
import { DIY_DRAG_INSTRUCTIONS_ID, type CardMoveDirection } from '@/lib/modular/diy-drag'
import { useIsDiyItemSelected } from '@/lib/modular/use-home-diy'
import { toast } from '@/components/ui/use-toast'
import { cn } from '@/lib/utils'
import {
  useSiteItemControllerBase,
  type SiteItemController,
  type UseSiteItemControllerParams,
} from '@/components/site-item-shell'
import { SiteCardBody, type NavigationCardProps } from '@/components/navigation-card'

const DiyCardMenu = dynamic(
  () => import('@/components/diy/diy-card-menu').then((m) => m.DiyCardMenu),
  { ssr: false, loading: () => null },
)

/**
 * 编辑层完整控制器：基座 + DIY 订阅注入 + 编辑专属渲染覆写。
 * 覆写三件：handleMenuMove（菜单移动+播报）、renderDragControls
 * （控制器口径：编辑态返回 null、手柄由胶囊/整卡拖拽承担）、
 * renderEditCapsule（合并提示 + 迷你胶囊条）。
 */
export function useEditableSiteItemController(
  params: UseSiteItemControllerParams,
): SiteItemController {
  const dragHandleRef = useDiyDragHandleRef()
  const keyboardDragActive = useDiyDragActive()
  const base = useSiteItemControllerBase(params, { dragHandleRef, keyboardDragActive })
  const { item } = base
  const {
    onMoveCard,
    cardIndex = 0,
    cardTotal = 1,
    bentoSpan = '1x1',
    onChangeBentoSpan,
    isDiySelected = false,
    onDiySelectClick,
    isMergeTarget = false,
    sourceCategoryId,
    siteTitleById,
  } = params
  const { isEditingLayout, showDragHandle, handleCopyLink, handlePruneSite } = base

  // 移动卡片位置：调 onMoveCard 并提示移动后是第几个
  const handleMenuMove = (direction: CardMoveDirection) => {
    onMoveCard?.(item.id, direction)
    const directionLabel =
      direction === 'up' ? '上移' : direction === 'down' ? '下移' : direction === 'top' ? '移到顶部' : '移到末尾'
    const toPosition =
      direction === 'up' ? cardIndex : direction === 'down' ? cardIndex + 2 : direction === 'top' ? 1 : cardTotal
    toast({
      title: `已将「${item.title}」${directionLabel}，现在是第 ${toPosition} 个，共 ${cardTotal} 个`,
    })
  }

  // Phase 1 卡片编辑态净化：不再在卡片内部常驻挤占标题的拖拽手柄/更多图标，
  // 改为整卡直接可拖 + 悬停/聚焦时右上角浮现轻量迷你胶囊条（见 SiteItemShell）。
  const renderDragControls = (sizeClass: string) =>
    isEditingLayout ? null : (
      <>
        {showDragHandle && dragHandleRef && (
          <button
            type="button"
            tabIndex={-1}
            data-card-action=""
            data-diy-drag-handle=""
            ref={dragHandleRef}
            style={{ touchAction: 'none' }}
            className={cn(
              sizeClass,
              'inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-accent cursor-grab active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60',
            )}
            title="拖动排序（按住拖动；键盘：聚焦后按空格开始，方向键移动，回车放下，Esc 取消）"
            aria-label={`拖动排序：${item.title}`}
            aria-describedby={DIY_DRAG_INSTRUCTIONS_ID}
          >
            <GripVertical className="h-3.5 w-3.5" />
          </button>
        )}
      </>
    )

  // 渲染编辑态胶囊：合并目标提示等
  const renderEditCapsule = () =>
    isEditingLayout ? (
      <>
        {isMergeTarget && (
          <div
            data-testid="merge-intent-badge"
            className="pointer-events-none absolute -top-3.5 left-1/2 z-50 -translate-x-1/2 whitespace-nowrap rounded-full bg-primary px-2.5 py-0.5 text-[10px] font-semibold text-primary-foreground shadow-lg ring-2 ring-background animate-in zoom-in-95 duration-150"
          >
            松手合并为文件夹
          </div>
        )}
        <div
          data-diy-card-capsule="true"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          className="pointer-events-none absolute bottom-[calc(100%-3px)] right-1.5 z-40 flex items-center gap-0.5 rounded-full border border-border bg-popover px-1 py-0.5 shadow-lg opacity-0 transition-opacity duration-150 group-hover/card:pointer-events-auto group-hover/card:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100"
        >
          {onDiySelectClick && (
            <button
              type="button"
              tabIndex={-1}
              data-card-action=""
              data-testid="card-action-select"
              aria-pressed={isDiySelected}
              onClick={(e) => {
                e.preventDefault()
                e.stopPropagation()
                onDiySelectClick(e, item.id, sourceCategoryId)
              }}
              title={isDiySelected ? '取消选中此卡片' : '选中卡片（也可 Ctrl+单击 或 按住 Alt 拖框批量选）'}
              aria-label={isDiySelected ? `取消选中：${item.title}` : `选中站点：${item.title}`}
              className={cn(
                'inline-flex h-5 w-5 items-center justify-center rounded-full border transition-colors cursor-pointer mr-0.5',
                isDiySelected
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border/80 bg-background text-muted-foreground hover:border-info hover:text-info-foreground',
              )}
            >
              <Check className="h-3 w-3" strokeWidth={3} />
            </button>
          )}
          {onChangeBentoSpan && (
            <div
              role="group"
              aria-label="切换卡片尺寸"
              className="flex items-center gap-0.5 border-r border-border/60 pr-1 mr-0.5"
            >
              {(['1x1', '2x1', '2x2'] as const).map((spanOpt) => (
                <button
                  key={spanOpt}
                  type="button"
                  tabIndex={-1}
                  data-card-action=""
                  data-testid={`card-span-${spanOpt}`}
                  aria-pressed={bentoSpan === spanOpt}
                  onClick={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    onChangeBentoSpan(spanOpt, item.id, sourceCategoryId, item.title)
                  }}
                  title={`切换为 ${spanOpt.replace('x', '×')} Bento 形态`}
                  className={cn(
                    'inline-flex h-5 items-center justify-center rounded-full px-1.5 font-mono text-[10px] font-semibold transition-colors cursor-pointer',
                    bentoSpan === spanOpt
                      ? 'bg-primary text-primary-foreground shadow-2xs'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                  )}
                >
                  {spanOpt.replace('x', '×')}
                </button>
              ))}
            </div>
          )}
          {onMoveCard && (
            <DiyCardMenu
              title={item.title}
              index={cardIndex}
              total={cardTotal}
              onMove={handleMenuMove}
              onCopy={() => void handleCopyLink()}
              onDelete={() => handlePruneSite()}
              sizeClass="h-6 w-6 rounded-full"
              siteId={item.id}
              siteTitleById={siteTitleById}
            />
          )}
          <button
            type="button"
            tabIndex={-1}
            data-card-action=""
            data-testid="card-action-hide"
            onClick={handlePruneSite}
            title="隐藏至回收站（可 Ctrl+Z 撤销或随时还原）"
            aria-label={`隐藏站点：${item.title}`}
            className="inline-flex h-6 w-6 items-center justify-center rounded-full text-destructive-text transition-colors hover:bg-destructive/15 cursor-pointer"
          >
            <EyeOff className="h-3.5 w-3.5" />
          </button>
        </div>
      </>
    ) : null

  return {
    ...base,
    handleMenuMove,
    renderDragControls,
    renderEditCapsule,
  }
}

/**
 * 编辑层卡片：完整 DIY 订阅 + 编辑专属渲染，渲染共享的 SiteCardBody。
 * 只在编辑态挂载（navigation-card.tsx 的 NavigationCard 开关动态加载）。
 */
export function EditableSiteCard(props: NavigationCardProps) {
  "use memo"
  const {
    item,
    onPeek,
    isPinnedInCategory = false,
    onTogglePinInCategory,
    isDraggable = false,
    sourceCategoryId,
    selectable = false,
    selected = false,
    onToggleSelect,
    bentoSpan = '1x1',
    customQuickLinks,
    onChangeBentoSpan,
    isDiySelected: propIsDiySelected = false,
    onDiySelectClick,
    keyboardHintId,
    isEditingLayout: propIsEditingLayout,
    isSpeedDialPinned = false,
    onToggleSpeedDialPin,
    linkTarget: propLinkTarget = '_blank',
    externalRel = 'noopener noreferrer nofollow',
    onMoveCard,
    cardIndex = 0,
    cardTotal = 1,
    dialDigit,
    quickDialDigit,
    siteTitleById,
  } = props

  const effectiveEditing = propIsEditingLayout ?? isDraggable
  const storeDiySelected = useIsDiyItemSelected(effectiveEditing ? item.id : undefined)
  const isDiySelected = propIsDiySelected || storeDiySelected
  const isMergeTarget = useIsDiyMergeTarget(effectiveEditing ? item.id : undefined)

  const controller = useEditableSiteItemController({
    item,
    onPeek,
    isPinnedInCategory,
    onTogglePinInCategory,
    isDraggable,
    sourceCategoryId,
    selectable,
    selected,
    onToggleSelect,
    bentoSpan,
    customQuickLinks,
    onChangeBentoSpan,
    isDiySelected,
    onDiySelectClick,
    isMergeTarget,
    keyboardHintId,
    isEditingLayout: propIsEditingLayout,
    isSpeedDialPinned,
    onToggleSpeedDialPin,
    linkTarget: propLinkTarget,
    externalRel,
    onMoveCard,
    cardIndex,
    cardTotal,
    dialDigit,
    quickDialDigit,
    siteTitleById,
  })

  const { isEditingLayout, showDragHandle, dragHandleRef, handleMenuMove, handleCopyLink, handlePruneSite } =
    controller

  /**
   * 卡片 ⋯ 菜单的移动：菜单只负责选方向，播报在控制器 handleMenuMove 做。
   *
   * 拖拽手柄 + ⋯ 菜单：标准/紧凑形态共用（与分层前 navigation-card.tsx
   * 的本地 renderDragControls 逐字一致）。
   *
   * 手柄是 dnd-kit 的 handle（touch-action:none，激活阈值走
   * PointerSensor 库默认值：鼠标按下即激活，触屏 250ms + 5px 容差）：
   * 鼠标、触屏、键盘（Space 拿起 → 方向键 → Enter 放下 → Esc 取消）
   * 都从它出发；菜单是完全不依赖拖拽库的等效替代。
   * 两个按钮都带 data-card-action，进卡片操作区的方向键漫游。
   */
  const renderDragControls = (sizeClass: string) => (
    <>
      {showDragHandle && dragHandleRef && (
        <button
          type="button"
          tabIndex={-1}
          data-card-action=""
          data-diy-drag-handle=""
          ref={dragHandleRef}
          style={{ touchAction: 'none' }}
          className={cn(sizeClass, 'text-muted-foreground hover:text-foreground hover:bg-accent cursor-grab active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60')}
          title="拖动排序（按住拖动；键盘：聚焦后按空格开始，方向键移动，回车放下，Esc 取消）"
          aria-label={`拖动排序：${item.title}`}
          aria-describedby={DIY_DRAG_INSTRUCTIONS_ID}
        >
          <GripVertical className="w-3.5 h-3.5" />
        </button>
      )}
      {isEditingLayout && onMoveCard && (
        <DiyCardMenu
          title={item.title}
          index={cardIndex}
          total={cardTotal}
          onMove={handleMenuMove}
          onCopy={() => void handleCopyLink()}
          onDelete={() => handlePruneSite()}
          sizeClass={sizeClass}
          siteId={item.id}
          siteTitleById={siteTitleById}
        />
      )}
    </>
  )

  return (
    <SiteCardBody
      {...props}
      controller={controller}
      isDiySelected={isDiySelected}
      isMergeTarget={isMergeTarget}
      keyboardDragActive={controller.keyboardDragActive}
      renderDragControls={renderDragControls}
    />
  )
}
