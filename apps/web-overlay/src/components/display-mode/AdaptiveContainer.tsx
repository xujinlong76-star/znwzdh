'use client'

import type { ReactNode } from 'react'
import { Popover, PopoverContent, PopoverTrigger } from '@/registry/new-york/ui/popover'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/registry/new-york/ui/sheet'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

export interface AdaptiveContainerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** <768px 走 Bottom Sheet，否则走桌面 Popover（与旧切换器同一阈值）。 */
  isMobile: boolean
  trigger: ReactNode
  /** 桌面端触发器 tooltip 文案。 */
  tooltipLabel: string
  onCloseAutoFocus: (e: Event) => void
  children: ReactNode
}

/**
 * 自适应容器：桌面 Popover / 移动 Bottom Sheet /（inline 由控制器直铺）。
 *
 * testid 共存：桌面 PopoverContent 直接带 `display-panel`（它此前无 testid）；
 * 移动 SheetContent 带 `display-panel`，旧钩子 `site-display-mode-sheet`
 * 落在内容内层 div 上（可见性与 Sheet 同步，旧矩阵 spec 的
 * toBeVisible/toBeHidden 不受影响）。
 *
 * Sheet 默认高 46vh（规格 2，报告 §7.2 第 4 条）：固定高度（不是 max-h），
 * 须固定预览区几何，让后阶段 E2E 的 tap 坐标成立；内容超出时内部滚动。
 * 抽屉外的轻触关闭与防穿透走 Radix Sheet 默认的模态遮罩行为，不另起实现。
 */
export function AdaptiveContainer({
  open,
  onOpenChange,
  isMobile,
  trigger,
  tooltipLabel,
  onCloseAutoFocus,
  children,
}: AdaptiveContainerProps) {
  if (isMobile) {
    return (
      <>
        {trigger}
        <Sheet open={open} onOpenChange={onOpenChange}>
          <SheetContent
            side="bottom"
            data-testid="display-panel"
            onCloseAutoFocus={onCloseAutoFocus}
            className="h-[46vh] supports-[height:46dvh]:h-[46dvh] overflow-y-auto overscroll-contain rounded-t-2xl border-t border-border/80 bg-popover pt-3 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] pl-[max(1rem,env(safe-area-inset-left,0px))] pr-[max(1rem,env(safe-area-inset-right,0px))] shadow-2xl"
          >
            <div data-testid="site-display-mode-sheet">
              <div aria-hidden="true" className="mx-auto mb-2.5 h-1 w-10 rounded-full bg-border" />
              <SheetHeader className="mb-3 space-y-0.5 text-left">
                <div className="flex items-center gap-2">
                  <SheetTitle className="text-sm font-bold tracking-tight">网址展示模式</SheetTitle>
                  <span className="rounded-full bg-primary/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-primary">
                    5 种骨架
                  </span>
                </div>
                <SheetDescription className="text-xs">
                  选择最顺手的网址浏览形态，偏好跨刷新自动同步。
                </SheetDescription>
              </SheetHeader>
              {children}
            </div>
          </SheetContent>
        </Sheet>
      </>
    )
  }

  // 桌面端（>= 768px）：540px 宽对称分组 2 列卡片网格 Popover（实底防透字 + collisionPadding 防贴边）
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>{trigger}</PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {tooltipLabel}
        </TooltipContent>
      </Tooltip>

      <PopoverContent
        side="left"
        align="start"
        sideOffset={8}
        collisionPadding={8}
        // side=left + align=start + sticky=always（2026-12-13 探针实证）：
        // 触发器在「更多」菜单底部（1440×900 时 y≈473），540×640 面板
        // 默认向下放不下、翻到触发器上方后顶边 y=-175，骨架首项
        // layout-opt-card（y=-104）整项沉到视口外不可点（display-mode
        // 偏好无损 / view-modes-matrix 1024/1280/1440 同红，sticky 单独
        // 改 always 不挪位实测）。改从菜单左侧级联展开：纵轴 align=start
        // + sticky=always 把面板 shift 回视口内（同探针 y=252..892、
        // card y=323 可点）；窄桌面左侧放不下时 Radix 自动翻右侧。
        sticky="always"
        data-testid="display-panel"
        onCloseAutoFocus={onCloseAutoFocus}
        className="w-[min(540px,calc(100vw-1.5rem))] max-h-[min(82vh,640px)] overflow-y-auto rounded-2xl border border-border bg-popover p-3.5 text-popover-foreground shadow-2xl ring-1 ring-black/5 dark:ring-white/10"
      >
        {children}
      </PopoverContent>
    </Popover>
  )
}
