"use client"

/**
 * Tooltip 统一事实源（覆盖 apps/web 上游底座的同名文件）。
 *
 * 2026-11-09 修复两处实测缺陷：
 *
 * A. 视口越界：最右侧卡片的 align="center" / max-w-[280px] 气泡在 1440px 视口下
 *    落到 left=1422 / right=1702，溢出 262px。根因不是碰撞算法算错——Popper 已按
 *    视口算出 translate(1134px)，但 Content 原先 inline 渲染在带 `transform` 的卡片
 *    祖先内，position:fixed 被降级为相对该祖先定位，叠加网格左边距 288px 后正好 1422。
 *    → Portal 到 body + avoidCollisions + collisionPadding=12 + max-width 兜底。
 *
 * B. 驻留粘连：hover 后把鼠标移开，data-state 仍是 delayed-open 且浮层常驻。
 *    → Root 改受控包装，Trigger 上显式接 pointerleave / blur 强制关闭，
 *      不再只依赖 Radix 内部的隐式关闭路径。
 */
import * as React from "react"
import * as TooltipPrimitive from "@radix-ui/react-tooltip"
import { cn } from "@/lib/utils"

/**
 * P0-2 地板瘦身：根布局不再全站挂 TooltipProvider（无 tooltip 的路由不必
 * 为 Radix tooltip 原语付首屏字节）。改为：
 * - Tooltip 自带 Provider 兜底：任何调用点无需改动即可工作；
 * - 需要跨 tooltip 延迟分组（skipDelay）的子树用 TooltipProvider 包一层，
 *   作用域内的 Tooltip 直接用该 Provider，不再自带。
 */
const TooltipScopeContext = React.createContext(false)

const ScopedTooltipProvider = ({
  delayDuration = 200,
  skipDelayDuration = 100,
  children,
  ...props
}: React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Provider>) => (
  <TooltipScopeContext.Provider value={true}>
    <TooltipPrimitive.Provider
      delayDuration={delayDuration}
      skipDelayDuration={skipDelayDuration}
      {...props}
    >
      {children}
    </TooltipPrimitive.Provider>
  </TooltipScopeContext.Provider>
)

/** 把「立即关闭」能力传给 Trigger，作为 pointerleave / blur 的兜底。 */
const TooltipCloseContext = React.createContext<() => void>(() => {})

type TooltipRootProps = React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Root>

// 提示气泡：支持受控与非受控打开态
const Tooltip = ({ open: controlledOpen, onOpenChange, children, ...props }: TooltipRootProps) => {
  "use memo"
  const inScope = React.useContext(TooltipScopeContext)
  const [internalOpen, setInternalOpen] = React.useState(false)
  const isControlled = controlledOpen !== undefined
  const open = isControlled ? controlledOpen : internalOpen
  // React Compiler 试点（2026-12-04）：原手写 useCallback×2 由 Compiler 自动等价
  // memo 化（依赖 isControlled/onOpenChange/handleOpenChange），故删除手写版。
  const handleOpenChange = (next: boolean) => {
    if (!isControlled) setInternalOpen(next)
    onOpenChange?.(next)
  }
  const forceClose = () => handleOpenChange(false)

  const root = (
    <TooltipCloseContext.Provider value={forceClose}>
      <TooltipPrimitive.Root
        open={open}
        onOpenChange={handleOpenChange}
        disableHoverableContent
        {...props}
      >
        {children}
      </TooltipPrimitive.Root>
    </TooltipCloseContext.Provider>
  )

  // 无作用域 Provider 时自带一个（延迟口径与原根布局一致）
  return inScope ? (
    root
  ) : (
    <TooltipPrimitive.Provider delayDuration={200} skipDelayDuration={100}>
      {root}
    </TooltipPrimitive.Provider>
  )
}
Tooltip.displayName = "Tooltip"

type TooltipTriggerProps = React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Trigger>

const TooltipTrigger = React.forwardRef<
  React.ElementRef<typeof TooltipPrimitive.Trigger>,
  TooltipTriggerProps
>(({ onPointerLeave, onBlur, ...props }, ref) => {
  "use memo"
  const forceClose = React.useContext(TooltipCloseContext)
  return (
    <TooltipPrimitive.Trigger
      ref={ref}
      onPointerLeave={(e) => {
        onPointerLeave?.(e)
        if (!e.defaultPrevented) forceClose()
      }}
      onBlur={(e) => {
        onBlur?.(e)
        if (!e.defaultPrevented) forceClose()
      }}
      {...props}
    />
  )
})
TooltipTrigger.displayName = TooltipPrimitive.Trigger.displayName

type TooltipContentProps = React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Content>

const TooltipContent = React.forwardRef<
  React.ElementRef<typeof TooltipPrimitive.Content>,
  TooltipContentProps
>(({ className, sideOffset = 4, collisionPadding = 12, ...props }, ref) => {
  "use memo"
  return (
  <TooltipPrimitive.Portal>
    <TooltipPrimitive.Content
      ref={ref}
      sideOffset={sideOffset}
      avoidCollisions
      collisionPadding={collisionPadding}
      collisionBoundary={
        typeof document === "undefined" ? undefined : document.documentElement
      }
      sticky="partial"
      className={cn(
        "z-50 overflow-visible rounded-none border border-border-strong bg-popover px-3 py-2 text-sm text-popover-foreground shadow-md",
        "max-w-[min(280px,calc(100vw-24px))]",
        "animate-in fade-in-0 zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95",
        "data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2",
        className
      )}
      {...props}
    >
      <TooltipPrimitive.Arrow
        className="fill-popover"
        width={14}
        height={12}
      />
      {props.children}
    </TooltipPrimitive.Content>
  </TooltipPrimitive.Portal>
  )
})
TooltipContent.displayName = TooltipPrimitive.Content.displayName

export { Tooltip, TooltipTrigger, TooltipContent, ScopedTooltipProvider as TooltipProvider }
