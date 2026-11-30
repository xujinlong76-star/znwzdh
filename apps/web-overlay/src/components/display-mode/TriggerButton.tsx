'use client'

import { forwardRef, useCallback, type Ref } from 'react'
import {
  ChevronDown,
  Grid3X3,
  LayoutGrid,
  List,
  Sparkles,
  Rows3,
  Image as ImageIcon,
  AlignLeft,
  LayoutDashboard,
  Gem,
  BookOpen,
  Terminal,
} from 'lucide-react'
import { Button } from '@/registry/new-york/ui/button'
import { cn } from '@/lib/utils'
import type { CanonicalCardDisplayMode, ViewModeConfig } from '@/lib/modular/card-display-modes'

function ModeIcon({ mode, className }: { mode: CanonicalCardDisplayMode; className?: string }) {
  const cls = cn('h-4 w-4 shrink-0', className)
  switch (mode) {
    case 'bento':
      return <LayoutDashboard className={cls} />
    case 'glass-dock':
      return <Gem className={cls} />
    case 'magazine':
      return <BookOpen className={cls} />
    case 'terminal':
      return <Terminal className={cls} />
    case 'icon-wall':
      return <Grid3X3 className={cls} />
    case 'list':
      return <List className={cls} />
    case 'minimal':
      return <Sparkles className={cls} />
    case 'compact':
      return <Rows3 className={cls} />
    case 'rich':
      return <ImageIcon className={cls} />
    case 'directory':
      return <AlignLeft className={cls} />
    case 'standard':
    default:
      return <LayoutGrid className={cls} />
  }
}

export interface TriggerButtonProps {
  currentMode: CanonicalCardDisplayMode
  currentMeta: ViewModeConfig
  isCustomMode: boolean
  open: boolean
  triggerRef: Ref<HTMLButtonElement>
  /** 移动端由按钮自身打开 Bottom Sheet；桌面端由 PopoverTrigger 接管，传 undefined。 */
  onClick?: () => void
  className?: string
}

/**
 * 展示切换触发按钮。
 *
 * 两个 testid 共存：一个元素只能带一个 data-testid，所以新钩子
 * `display-trigger` 落在紧包按钮的外层 span 上（无内边距、盒子与按钮
 * 等大，点它等于点按钮），旧钩子 `site-display-mode-trigger` 保留在
 * 按钮本身不动——旧矩阵 spec（view-modes-matrix.spec.ts）仍在用，
 * 共存期两者互不干扰。
 *
 * ref 必须转发到 DOM 按钮（forwardRef + 与 triggerRef 合并）：
 * AdaptiveContainer 里 PopoverTrigger asChild + TooltipTrigger asChild
 * 两层 Slot 把 Radix 的锚点 ref 合并进来——TriggerButton 若是普通函数
 * 组件且不认 ref，该 ref 在此丢掉，Popper 拿不到 anchor、useFloating
 * 的 isPositioned 永为 false，桌面 Popover 永远停在
 * translate(0,-200%) 的待定位位（y=-2h，实测 -1280），面板打不开。
 * （2026-11-30 实测：wrapper 行内样式 transform: translate(0px, -200%)，
 * 与 @radix-ui/react-popper 的未定位回退一字不差。）
 */
export const TriggerButton = forwardRef<HTMLButtonElement, TriggerButtonProps>(
  function TriggerButton(
    {
      currentMode,
      currentMeta,
      isCustomMode,
      open,
      triggerRef,
      onClick,
      className,
    }: TriggerButtonProps,
    ref: Ref<HTMLButtonElement>,
  ) {
    // Radix Slot 合并进来的 ref 与控制器自带的 triggerRef 都要落到同一按钮上。
    const setButtonRef = useCallback(
      (node: HTMLButtonElement | null) => {
        if (typeof ref === 'function') ref(node)
        else if (ref) ref.current = node
        if (typeof triggerRef === 'function') triggerRef(node)
        else if (triggerRef) triggerRef.current = node
      },
      [ref, triggerRef],
    )
    return (
      <span data-testid="display-trigger" className="inline-flex">
        <Button
          ref={setButtonRef}
          type="button"
          variant="ghost"
          data-testid="site-display-mode-trigger"
          aria-label={`切换网址展示模式，当前为${currentMeta.name}`}
          aria-expanded={open}
          aria-haspopup="dialog"
          onClick={onClick}
          className={cn(
            'relative flex h-11 w-11 flex-col items-center justify-center gap-0.5 rounded-lg px-0 transition-colors sm:w-auto sm:flex-row sm:gap-1.5 sm:px-2.5 md:w-11 md:px-0 xl:w-auto xl:px-2.5',
            isCustomMode
              ? 'border border-primary/30 bg-primary/[0.08] text-primary hover:bg-primary/[0.14]'
              : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
            className,
          )}
        >
          <ModeIcon mode={currentMode} className="h-4 w-4 shrink-0" />
          <span className="whitespace-nowrap text-[10px] leading-none sm:text-xs sm:font-medium">
            <span className="sm:hidden">展示</span>
            <span className="hidden sm:inline md:hidden">{currentMeta.shortName}</span>
            <span className="hidden xl:inline">{currentMeta.shortLabel}</span>
          </span>
          <ChevronDown
            className={cn(
              'hidden h-3 w-3 shrink-0 opacity-65 transition-transform duration-150 sm:inline-block md:hidden xl:inline-block',
              open && 'rotate-180',
            )}
          />
        </Button>
      </span>
    )
  },
)
