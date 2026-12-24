'use client'

import Link from 'next/link'
import { useRef, type ReactNode, type RefObject } from 'react'
import { Info } from 'lucide-react'
import type { NavigationSubItem } from '@/types/navigation'
import { resolveSiteThumbnail, type SiteThumbnail } from '@/lib/site-thumbnails'
import {
  extractDisplayHostname,
  VIEW_MODE_REGISTRY,
  type CanonicalCardDisplayMode,
  type ViewModeDiyHandleStyle,
} from '@/lib/modular/card-display-modes'
import type { CardMoveDirection } from '@/lib/modular/diy-drag'
import {
  removeFeatureFromMask,
  useCardFeatureMask,
  type CardElementsMask,
} from '@/lib/modular/feature-mask-store'
import { siteHealthState, type SiteHealthState } from '@/lib/site-health'
import { toast } from '@/components/ui/use-toast'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Button } from '@/registry/new-york/ui/button'
import { pinSiteToWorkbench } from '@/lib/modular/workbench-bridge'
import { useExternalLinkTarget } from '@/lib/user-preferences'
import { resolveBatchKeyboardAction } from '@/lib/batch-keyboard'
import {
  isAnyDialogOpen,
  isAnyMenuOpen,
  isDragHandleFocused,
  isEventTargetTyping,
} from '@/lib/keyboard-guards'
import { recordOfflineVisit } from '@/lib/offline-recent'
import { getIdentity } from '@/lib/identity'
import { reportClick } from '@/lib/navhub-api/search'
import { copyText } from '@/lib/clipboard'
import { safeHref } from '@/lib/safe-url'
import type { SiteCardSpan, SiteQuickLink } from '@/lib/modular/workspace-layout-v2'
import { cn } from '@/lib/utils'
import { siteDetailPath } from '@/lib/seo/site-url'

export interface UseSiteItemControllerParams {
  item: NavigationSubItem
  onPeek?: (item: NavigationSubItem) => void
  isPinnedInCategory?: boolean
  onTogglePinInCategory?: (siteId: string) => void
  isDraggable?: boolean
  sourceCategoryId?: string
  selectable?: boolean
  selected?: boolean
  onToggleSelect?: (siteId: string) => void
  /** Phase 3：单卡 Bento 尺寸、可选快捷子链与切换回调 */
  bentoSpan?: SiteCardSpan
  customQuickLinks?: SiteQuickLink[]
  onChangeBentoSpan?: (span: SiteCardSpan, siteId?: string, containerId?: string, title?: string) => void
  /** Phase 3：DIY 多选态与修饰键点选回调 */
  isDiySelected?: boolean
  onDiySelectClick?: (e: React.MouseEvent, siteId?: string, containerId?: string) => void
  /** Phase 3：是否正处于悬停合并文件夹热区高亮态 */
  isMergeTarget?: boolean
  keyboardHintId?: string
  isEditingLayout?: boolean
  isSpeedDialPinned?: boolean
  onToggleSpeedDialPin?: (siteId: string) => void
  linkTarget?: '_blank' | '_self'
  externalRel?: string
  onMoveCard?: (cardId: string, direction: CardMoveDirection) => void
  cardIndex?: number
  cardTotal?: number
  dialDigit?: number
  quickDialDigit?: string
  siteTitleById?: ReadonlyMap<string, string>
}

export interface SiteItemController {
  item: NavigationSubItem
  hostname: string
  thumbnail: SiteThumbnail | null
  topAlternative: NonNullable<NavigationSubItem['relations']>[number] | undefined
  linkTarget: '_blank' | '_self'
  externalRel: string
  linkRef: RefObject<HTMLAnchorElement | null>
  selectable: boolean
  selected: boolean
  selectionClass: string
  isPinnedInCategory: boolean
  isEditingLayout: boolean
  isSpeedDialPinned: boolean
  hasSiteDetail: boolean
  siteDetailHref: string
  dialDigit?: number
  dialKeyshortcuts: string
  keyboardHintId?: string
  showDragHandle: boolean
  dragHandleRef: ((element: Element | null) => void) | null
  keyboardDragActive: boolean
  effectiveCardElements: CardElementsMask
  tooltipsHidden: boolean
  /**
   * 展示视图分层（Phase 2）：巡检健康分级（null = 未巡检）。
   * 供变体渲染健康圆点（launchpad/directory 的 dot、list 窄容器的 dot）；
   * 内联三形态仍用 navigation-card.tsx 本地算的 healthState 画徽标。
   */
  healthState: SiteHealthState | null
  handleLinkClick: (e: React.MouseEvent) => void
  handleDetailClick: (e: React.MouseEvent) => void
  handleTagClick: (e: React.MouseEvent) => void
  handleKeyDown: (e: React.KeyboardEvent<HTMLAnchorElement>) => void
  handleActionsKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void
  handlePruneSite: (e?: React.MouseEvent | React.KeyboardEvent) => void
  handleToggleSpeedDial: (e: React.MouseEvent) => void
  handleCategoryPin?: (e: React.MouseEvent) => void
  handleWorkbenchPin: (e: React.MouseEvent) => void
  handleCopyLink: (e?: React.MouseEvent) => Promise<void>
  handleMenuMove: (direction: CardMoveDirection) => void
  onPeek?: (item: NavigationSubItem) => void
  renderDragControls: (sizeClass: string) => ReactNode
  renderEditCapsule: () => ReactNode
  detailAction: (sizeClass: string) => ReactNode
}

/**
 * 编辑层注入状态（Wave 2 §2.2 卡片分层）：DIY 拖拽手柄 ref 与键盘拖拽活跃态
 * 只在编辑层（site-card-edit-tier.tsx）订阅 diy-drag-context 后注入；
 * 浏览层不传，控制器按「无拖拽」语义运行（与改前非编辑态逐字等价）。
 */
export interface SiteItemEditState {
  dragHandleRef: ((element: Element | null) => void) | null
  keyboardDragActive: boolean
}

/**
 * 7 大网址展示模式共享的无头交互控制器基座（Headless Controller Hook）。
 *
 * 集中承载：
 *  1. 键盘无障碍模型（整卡单一 Tab 停留点：Space 速览、→ 进操作区、←/→ 漫游、Esc 返回、Delete 隐藏）；
 *  2. 点击统计埋点与离线最近访问记录；
 *  3. 收藏/分类置顶/速览坞钉选/固定工作台/复制链接/移入回收站/多选批量切换；
 *  4. 速拨位快捷键声明（`dialKeyshortcuts`）。
 *
 * 表现层渲染器只消费本 Hook 返回的语义回调与派生状态，彻底消除 7 套模式之间的交互漂移。
 *
 * 分层口径（§2.2）：本基座不订阅任何 DIY Context、不引入编辑菜单——
 * 编辑专属渲染（编辑胶囊、拖拽手柄、⋯ 菜单移动）由编辑层的
 * useEditableSiteItemController 在基座之上覆写；浏览层经
 * useBrowseSiteItemController 直接使用基座，编辑成员为惰性空实现。
 */
export function useSiteItemControllerBase(
  params: UseSiteItemControllerParams,
  editState?: SiteItemEditState,
): SiteItemController {
  return useSiteItemControllerImpl(params, editState)
}

/**
 * 浏览层控制器：零 DIY 订阅、零编辑件引入。编辑成员（renderEditCapsule /
 * renderDragControls / handleMenuMove）为惰性空实现——浏览态下改前实现
 * 本就返回 null / 不可达（编辑胶囊与菜单只在 isEditingLayout 时渲染，
 * 拖拽手柄只在 isDraggable 时渲染，两者都归编辑层），行为等价。
 */
export function useBrowseSiteItemController(params: UseSiteItemControllerParams): SiteItemController {
  return useSiteItemControllerImpl(params, undefined)
}

function useSiteItemControllerImpl({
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
  isDiySelected = false,
  onDiySelectClick,
  isMergeTarget = false,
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
}: UseSiteItemControllerParams, editState?: SiteItemEditState): SiteItemController {
  void bentoSpan
  void customQuickLinks
  void onChangeBentoSpan
  void onDiySelectClick
  void onMoveCard
  void cardIndex
  void cardTotal
  void siteTitleById
  const linkTarget = useExternalLinkTarget(propLinkTarget)
  const isEditingLayout = propIsEditingLayout ?? isDraggable
  const { effectiveCardElements, tooltipsHidden } = useCardFeatureMask()
  // §2.2 分层：拖拽手柄 ref 与键盘拖拽活跃态由编辑层注入；浏览层恒为
  // null / false（改前非编辑态下 useDiyDragHandleRef 无 provider 时同为
  // null、键盘拖拽不可能发生，语义等价）。
  const dragHandleRef = editState?.dragHandleRef ?? null
  const showDragHandle = isDraggable && dragHandleRef !== null
  const keyboardDragActive = editState?.keyboardDragActive ?? false
  const linkRef = useRef<HTMLAnchorElement>(null)

  const hostname = extractDisplayHostname(item.href)
  const thumbnail = resolveSiteThumbnail(item)
  const healthState = siteHealthState(item.health)
  const topAlternative = item.relations?.find((r) => r.relationType === 'alternative')
  const hasSiteDetail = !item.id.startsWith('custom_site_')
  const siteDetailHref = siteDetailPath(item)

  const dialKeyshortcuts = [
    'Space',
    'ArrowRight',
    ...(dialDigit ? [String(dialDigit)] : []),
    ...(quickDialDigit ? [`Ctrl+Shift+${quickDialDigit}`] : []),
  ].join(' ')

  const selectionClass = cn(
    selectable && 'cursor-pointer ring-2 ring-primary/25 hover:ring-primary/45',
    selectable && selected && 'ring-primary/70 border-primary/60 bg-primary/5',
    isEditingLayout && isDiySelected && 'ring-2 ring-info border-info bg-info/[0.06] shadow-sm',
    isEditingLayout && isMergeTarget && 'scale-[1.03] ring-2 ring-info border-solid border-info bg-info/10 shadow-lg z-20',
  )

  // §2.2 分层：菜单移动是编辑专属动作，真实实现归编辑层覆写
  // （site-card-edit-tier.tsx 的 useEditableSiteItemController）；基座为
  // 惰性空实现——浏览态没有菜单入口，此回调不可达。
  const handleMenuMove = (_direction: CardMoveDirection) => {}

  // 隐藏该站点：从特性遮罩里移除
  const handlePruneSite = (e?: React.MouseEvent | React.KeyboardEvent) => {
    if (e) {
      e.preventDefault()
      e.stopPropagation()
    }
    removeFeatureFromMask({
      id: `site:${item.id}`,
      level: 'L3_SITE',
      title: item.title,
      parentTitle: sourceCategoryId ? `所属分类 (${sourceCategoryId})` : '站点卡片',
    })
    toast({
      title: `🙈 已隐藏站点「${item.title}」`,
      description: '已移入时间轴回收站，按 Ctrl/Cmd+Z 可立即撤销，或在 DIY 恢复中心随时还原。',
    })
  }

  // 钉入 / 移除速览坞，并提示结果
  const handleToggleSpeedDial = (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (onToggleSpeedDialPin) {
      onToggleSpeedDialPin(item.id)
      toast({
        title: isSpeedDialPinned
          ? `已从速览坞移除: ${item.title}`
          : `📌 已钉入速览坞: ${item.title}`,
      })
    }
  }

  // 点卡片链接：编辑布局态下不跳转，修饰键点击走 DIY 选中
  const handleLinkClick = (e: React.MouseEvent) => {
    if (isEditingLayout) {
      e.preventDefault()
      e.stopPropagation()
      if (e.metaKey || e.ctrlKey || e.shiftKey) {
        onDiySelectClick?.(e, item.id, sourceCategoryId)
      }
      return
    }
    if (!selectable) {
      recordOfflineVisit({ id: item.id, title: item.title, href: item.href, icon: item.icon })
      reportClick(item.id, getIdentity())
      return
    }
    e.preventDefault()
    e.stopPropagation()
    onToggleSelect?.(item.id)
  }

  // 点详情：编辑布局态下不跳转，不可选时不响应
  const handleDetailClick = (e: React.MouseEvent) => {
    if (isEditingLayout) {
      e.preventDefault()
      e.stopPropagation()
      return
    }
    if (!selectable) return
    e.preventDefault()
    e.stopPropagation()
    onToggleSelect?.(item.id)
  }

  // 点标签：编辑布局态下不跳转，不可选时不响应
  const handleTagClick = (e: React.MouseEvent) => {
    if (isEditingLayout) {
      e.preventDefault()
      e.stopPropagation()
      return
    }
    if (!selectable) return
    e.preventDefault()
    e.stopPropagation()
    onToggleSelect?.(item.id)
  }

  // 钉入工作台：把站点钉到工作台
  const handleWorkbenchPin = (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const res = pinSiteToWorkbench({
      siteId: item.id,
      title: item.title,
      href: item.href,
      icon: item.icon,
      description: item.description,
    })
    toast({
      title: res.ok ? '📌 已固定到工作台' : '固定提示',
      description: res.message,
    })
  }

  const handleCategoryPin = onTogglePinInCategory
    ? (e: React.MouseEvent) => {
        e.preventDefault()
        e.stopPropagation()
        onTogglePinInCategory(item.id)
        toast({
          title: isPinnedInCategory ? '已取消分类内置顶' : '📌 已在当前分类置顶',
          description: isPinnedInCategory
            ? `站点「${item.title}」已恢复默认排序`
            : `站点「${item.title}」已优先排至该分类首位`,
        })
      }
    : undefined

  // 复制卡片链接：成功提示「已复制网址」
  const handleCopyLink = async (e?: React.MouseEvent) => {
    e?.preventDefault()
    e?.stopPropagation()
    const res = await copyText(item.href)
    if (res.ok) {
      toast({
        title: '已复制网址',
        description: `「${item.title}」链接已复制到剪贴板`,
      })
    } else {
      toast({
        title: '复制失败',
        description: res.reason,
        variant: 'destructive',
      })
    }
  }

  // 卡片键盘操作：空格速览、回车打开、Delete/Backspace 隐藏
  const handleKeyDown = (e: React.KeyboardEvent<HTMLAnchorElement>) => {
    if (
      selectable &&
      (e.key === ' ' || e.code === 'Space' || e.key === 'Enter' || e.key === 'Delete' || e.key === 'Backspace')
    ) {
      if (keyboardDragActive) return
      const action = resolveBatchKeyboardAction(
        {
          key: e.key,
          code: e.code,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          shiftKey: e.shiftKey,
          altKey: e.altKey,
          isComposing: e.nativeEvent.isComposing,
        },
        {
          composing: e.nativeEvent.isComposing ?? false,
          typing: isEventTargetTyping(e.nativeEvent),
          dialogOpen: isAnyDialogOpen(),
          menuOpen: isAnyMenuOpen(),
          editingLayout: isEditingLayout,
          dragHandleFocused: isDragHandleFocused(),
        },
        { surface: 'home', inBatchMode: true, focusedSiteId: item.id },
      )
      if (action?.kind === 'toggle-focused') {
        e.preventDefault()
        e.stopPropagation()
        onToggleSelect?.(item.id)
      }
      return
    }
    if (e.key === ' ' || e.code === 'Space') {
      e.preventDefault()
      onPeek?.(item)
      return
    }
    if (e.key === 'Delete' || (e.key === 'Backspace' && (e.metaKey || e.ctrlKey || isEditingLayout))) {
      e.preventDefault()
      handlePruneSite(e)
      return
    }
    if (e.key === 'ArrowRight') {
      const card = (e.currentTarget as HTMLElement).closest('[data-navhub-site-id]')
      const first = card?.querySelector<HTMLElement>('[data-card-action]')
      if (first) {
        e.preventDefault()
        first.focus()
      }
    }
  }

  // 卡片操作区键盘处理：只在操作按钮上响应
  const handleActionsKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!(e.target as HTMLElement | null)?.closest?.('[data-card-action]')) {
      return
    }
    if (
      keyboardDragActive &&
      (document.activeElement as HTMLElement | null)?.hasAttribute('data-diy-drag-handle')
    ) {
      return
    }
    const actions = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[data-card-action]'))
    const index = actions.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'ArrowRight') {
      e.preventDefault()
      actions[index + 1 < actions.length ? index + 1 : 0]?.focus()
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      if (index <= 0) linkRef.current?.focus()
      else actions[index - 1]?.focus()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      linkRef.current?.focus()
    }
  }
  // §2.2 分层：拖拽手柄与编辑胶囊是编辑专属渲染，真实实现归编辑层覆写
  // （site-card-edit-tier.tsx）；基座为惰性空实现——改前浏览态下拖拽手柄
  // 因 showDragHandle=false 不渲染、编辑胶囊因 isEditingLayout=false 返回
  // null，逐字等价。Phase 1 编辑态净化口径（整卡可拖 + 悬停浮现迷你胶囊）
  // 在编辑层原样保留。
  const renderDragControls = (_sizeClass: string) => null

  const renderEditCapsule = () => null

  // 渲染详情操作按钮：无详情页返回空
  const detailAction = (sizeClass: string) =>
    hasSiteDetail ? (
      <Button
        asChild
        tabIndex={-1}
        data-card-action=""
        variant="ghost"
        size="icon"
        className={cn(sizeClass, 'text-muted-foreground hover:text-foreground hover:bg-accent')}
        title="查看站点详情"
      >
        <Link
          href={siteDetailHref}
          prefetch={false}
          tabIndex={-1}
          onClick={handleDetailClick}
          aria-label={`查看站点详情：${item.title}`}
        >
          <Info className="h-3.5 w-3.5" />
          <span className="sr-only">{`查看站点详情：${item.title}`}</span>
        </Link>
      </Button>
    ) : null

  return {
    item,
    hostname,
    thumbnail,
    topAlternative,
    linkTarget,
    externalRel,
    linkRef,
    selectable,
    selected,
    selectionClass,
    isPinnedInCategory,
    isEditingLayout,
    isSpeedDialPinned,
    hasSiteDetail,
    siteDetailHref,
    dialDigit,
    dialKeyshortcuts,
    keyboardHintId,
    showDragHandle,
    dragHandleRef,
    keyboardDragActive,
    effectiveCardElements,
    tooltipsHidden,
    healthState,
    handleLinkClick,
    handleDetailClick,
    handleTagClick,
    handleKeyDown,
    handleActionsKeyDown,
    handlePruneSite,
    handleToggleSpeedDial,
    handleCategoryPin,
    handleWorkbenchPin,
    handleCopyLink,
    handleMenuMove,
    onPeek,
    renderDragControls,
    renderEditCapsule,
    detailAction,
  }
}

interface SiteItemShellProps {
  mode: CanonicalCardDisplayMode
  controller: SiteItemController
  className?: string
  linkClassName?: string
  /** 是否包裹详情提示 Tooltip（列表/标准卡已展示简介可省略，图标/胶囊/目录开启） */
  withTooltip?: boolean
  /** 主链接聚焦时的快捷键提示浮标 */
  quickLookBadge?: ReactNode
  children: ReactNode
}

/**
 * 网址展示无头交互壳（`SiteItemShell`）。
 *
 * 统一挂载：
 * - 根容器语义属性（`data-navhub-site-id`、`data-navhub-selected`、`data-card-variant`、`data-diy-handle-style`）
 * - 操作区键盘漫游事件（`onKeyDown={controller.handleActionsKeyDown}`）
 * - 单一 Tab 停留点整卡外链覆盖层（`<a>` + `sr-only` 可读名 + 键盘事件 + 点击统计）
 * - 可选 Radix Tooltip
 */
export function SiteItemShell({
  mode,
  controller,
  className,
  linkClassName,
  withTooltip = false,
  quickLookBadge,
  children,
}: SiteItemShellProps) {
  const {
    item,
    hostname,
    linkTarget,
    externalRel,
    linkRef,
    selectable,
    selected,
    selectionClass,
    isEditingLayout,
    dialKeyshortcuts,
    keyboardHintId,
    tooltipsHidden,
    handleLinkClick,
    handleKeyDown,
    handleActionsKeyDown,
    renderEditCapsule,
  } = controller

  const diyHandleStyle: ViewModeDiyHandleStyle = VIEW_MODE_REGISTRY[mode].diyCompatible.handleStyle

  const surface = (
    <div
      data-testid="site-card"
      data-site-id={item.id}
      data-navhub-site-id={item.id}
      data-navhub-selected={selected ? 'true' : undefined}
      data-card-variant={mode}
      data-diy-handle-style={diyHandleStyle}
      className={cn(
        className,
        selectionClass,
        isEditingLayout && 'overflow-visible! border-dashed border-primary/35 select-none',
      )}
      onKeyDown={handleActionsKeyDown}
    >
      {renderEditCapsule()}
      <a
        href={safeHref(item.href)}
        target={linkTarget}
        rel={externalRel}
        data-prefetch-target="true"
        onClick={handleLinkClick}
        ref={linkRef}
        onKeyDown={handleKeyDown}
        aria-keyshortcuts={dialKeyshortcuts}
        aria-describedby={keyboardHintId}
        aria-label={selectable ? `选择站点：${item.title}，按空格切换选中` : `访问 ${item.title}`}
        draggable={false}
        className={cn(
          'peer absolute inset-0 z-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/45 focus-visible:ring-offset-1',
          linkClassName,
        )}
      >
        <span className="sr-only">{`访问 ${item.title}`}</span>
      </a>
      {quickLookBadge}
      {children}
    </div>
  )

  if (!withTooltip || isEditingLayout) return surface

  return (
    <Tooltip>
      <TooltipTrigger asChild>{surface}</TooltipTrigger>
      {!tooltipsHidden && (
        <TooltipContent side="bottom" align="center" className="max-w-[260px] text-xs">
          <p className="font-semibold text-foreground">{item.title}</p>
          {item.description && (
            <p className="mt-0.5 leading-relaxed text-muted-foreground">{item.description}</p>
          )}
          <p className="mt-1 border-t pt-1 font-mono text-[10px] text-muted-foreground">
            {hostname ? `${hostname} · ` : ''}按 Space 速览
          </p>
        </TooltipContent>
      )}
    </Tooltip>
  )
}

/** 共享站点标题：普通收录站可直达 `/site/{id}`，自建合成站或 DIY 编辑态渲染纯文本避免拦截拖拽 */
export function SiteItemTitle({
  controller,
  className,
}: {
  controller: SiteItemController
  className: string
}) {
  if (controller.hasSiteDetail && !controller.isEditingLayout) {
    return (
      <Link
        href={controller.siteDetailHref}
        prefetch={false}
        draggable={false}
        onClick={controller.handleDetailClick}
        tabIndex={-1}
        title={controller.item.title}
        className={cn(
          'pointer-events-auto rounded-sm hover:underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40',
          className,
        )}
      >
        {controller.item.title}
      </Link>
    )
  }
  return (
    <span title={controller.item.title} className={className}>
      {controller.item.title}
    </span>
  )
}
