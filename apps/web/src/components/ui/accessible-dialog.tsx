'use client'

/**
 * toast / Dialog 无障碍共享封装（批 F B12）。
 *
 * 现状（基底 02a6e737）：Dialog 只是 Radix 透传（components/ui/dialog.tsx 与
 * registry/new-york/ui/dialog.tsx），Title/Description 全靠各调用方自行补，
 * 无项目层强制；焦点归还只依赖 Radix 默认（程序化打开、无触发器时关后焦点
 * 落到 body）；关闭按钮只有英文 sr-only "Close"。本文件是插件市场侧 Dialog
 * 调用的统一入口：
 *
 *  - AccessibleDialogContent：title 必填（类型层强制，读屏必有
 *    aria-labelledby）；description 可选（有则接 aria-describedby）；
 *    打开时按 initialFocus 聚焦首个可聚焦元素（缺省）/ 内容本身 / 关闭按钮 /
 *    指定选择器；关闭时焦点归还到打开前聚焦的元素（程序化打开也归还，
 *    Radix 默认只回触发器）；Esc 关闭与焦点陷阱沿用 Radix 模态默认，不另造；
 *    关闭按钮带中文 aria-label="关闭对话框"。
 *  - AccessibleConfirmDialog：destructive 确认的现成壳（替代 window.confirm）；
 *    默认聚焦取消按钮（安全动作），Esc/遮罩关闭一律视为取消。
 *
 * 不在本文件做的事：不改 ui/dialog.tsx 与 registry dialog（未迁移的调用方
 * 保持原行为）；不碰管理台 confirm()（批 D-9 守卫测试钉死了
 * handleApprove 的 confirm 原文形，本线不动）。
 */

import * as React from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { X } from 'lucide-react'

import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'

/** 与 ui/dialog.tsx 的 DialogContent 逐字同款式（只换关闭按钮的无障碍名）。 */
const ACCESSIBLE_DIALOG_CONTENT_CLASS =
  'fixed left-[50%] top-[50%] z-50 grid w-[calc(100%-2rem)] max-w-lg max-h-[calc(100dvh-3rem)] overflow-y-auto sm:w-full translate-x-[-50%] translate-y-[-50%] gap-4 border bg-background p-5 sm:p-6 shadow-lg duration-200 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[state=closed]:slide-out-to-left-1/2 data-[state=closed]:slide-out-to-top-[48%] data-[state=open]:slide-in-from-left-1/2 data-[state=open]:slide-in-from-top-[48%] rounded-xl sm:rounded-lg'

const ACCESSIBLE_DIALOG_CLOSE_CLASS =
  'absolute right-4 top-4 rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 disabled:pointer-events-none data-[state=open]:bg-accent data-[state=open]:text-muted-foreground'

/** 首个可聚焦元素：按钮 / 链接 / 输入 / 选择 / 文本域 / 正 tabindex。 */
const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

function focusFirstFocusable(content: HTMLElement): boolean {
  const el = content.querySelector<HTMLElement>(FOCUSABLE_SELECTOR)
  if (!el) return false
  el.focus()
  return true
}

export interface AccessibleDialogContentProps
  extends Omit<
    React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content>,
    'title'
  > {
  /** 必填：读屏的 aria-labelledby 来源，不许出现无标题对话框。 */
  title: React.ReactNode
  /** 可选：有则接 aria-describedby；无则不渲染（不编造隐藏文案）。 */
  description?: React.ReactNode
  /** 标题上方的眉题（如种类徽章 + 版本号），渲染在标题之前。 */
  eyebrow?: React.ReactNode
  /** 标题栏（DialogHeader）的额外类名，如底部分隔线；缺省用标准样式。 */
  headerClassName?: string
  /**
   * 打开时的初始焦点：'first'（缺省，内容里首个可聚焦元素，找不到则回落
   * Radix 默认聚焦内容本身）；'content'（聚焦内容容器）；'close'（聚焦
   * 关闭按钮）。确认框如需指定按钮，用 initialFocusSelector。
   */
  initialFocus?: 'first' | 'content' | 'close'
  /** 打开时聚焦内容里的该选择器（如确认框的取消按钮）；优先于 initialFocus。 */
  initialFocusSelector?: string
  /**
   * 关闭后焦点归还目标：缺省为打开前聚焦的元素（触发器或程序化打开时的
   * 当前焦点）；Radix 默认只回触发器，程序化打开会落到 body，本封装补上。
   */
  returnFocusTo?: HTMLElement | null
}

const AccessibleDialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  AccessibleDialogContentProps
>(
  (
    {
      className,
      children,
      title,
      description,
      eyebrow,
      headerClassName,
      initialFocus = 'first',
      initialFocusSelector,
      returnFocusTo,
      onOpenAutoFocus,
      onCloseAutoFocus,
      ...props
    },
    ref,
  ) => {
    const contentRef = React.useRef<HTMLDivElement | null>(null)
    // 打开前聚焦的元素：必须在 onOpenAutoFocus 里记——Radix 自动聚焦后
    // document.activeElement 已是内容本身，mount 时的 effect 里记就晚了。
    const triggerRef = React.useRef<Element | null>(null)

    const setRefs = React.useCallback(
      (node: HTMLDivElement | null) => {
        contentRef.current = node
        if (typeof ref === 'function') {
          ref(node)
        } else if (ref) {
          ;(ref as React.MutableRefObject<HTMLDivElement | null>).current = node
        }
      },
      [ref],
    )

    const handleOpenAutoFocus = (event: Event) => {
      // 先记触发器（此时焦点还没被 Radix 移走），再跑调用方钩子。
      if (!triggerRef.current) {
        const active = document.activeElement
        triggerRef.current =
          active && active !== document.body ? active : null
      }
      onOpenAutoFocus?.(event)
      if (event.defaultPrevented) return
      const content = contentRef.current
      if (!content) return
      if (initialFocusSelector) {
        const target = content.querySelector<HTMLElement>(initialFocusSelector)
        if (target) {
          event.preventDefault()
          target.focus()
          return
        }
      }
      if (initialFocus === 'close') {
        const closeButton = content.querySelector<HTMLElement>(
          '[data-accessible-dialog-close]',
        )
        if (closeButton) {
          event.preventDefault()
          closeButton.focus()
          return
        }
      }
      if (initialFocus === 'first') {
        // 首个可聚焦元素存在才接管；没有则不 preventDefault，让 Radix
        // 按默认聚焦内容本身（总有可聚焦落点，不悬空）。
        if (focusFirstFocusable(content)) {
          event.preventDefault()
        }
      }
      // 'content'：不干预，Radix 默认即聚焦内容本身。
    }

    const handleCloseAutoFocus = (event: Event) => {
      onCloseAutoFocus?.(event)
      if (event.defaultPrevented) return
      const target = returnFocusTo ?? triggerRef.current
      if (
        target instanceof HTMLElement &&
        target !== document.body &&
        document.contains(target) &&
        !target.hasAttribute('disabled')
      ) {
        // 触发器仍在文档里：显式归还（与 Radix 默认回触发器同果；
        // 程序化打开无触发器时，Radix 只会落到 body，这里补上归还）。
        event.preventDefault()
        target.focus()
      }
      // 目标已卸载/禁用：不 preventDefault，走 Radix 默认（落 body），
      // 不把焦点送到不存在的元素上。
    }

    return (
      <DialogPortal>
        <DialogOverlay />
        <DialogPrimitive.Content
          ref={setRefs}
          className={cn(ACCESSIBLE_DIALOG_CONTENT_CLASS, className)}
          onOpenAutoFocus={handleOpenAutoFocus}
          onCloseAutoFocus={handleCloseAutoFocus}
          {...props}
        >
          <DialogHeader className={headerClassName}>
            {eyebrow}
            <DialogTitle>{title}</DialogTitle>
            {description ? (
              <DialogDescription>{description}</DialogDescription>
            ) : null}
          </DialogHeader>
          {children}
          <DialogPrimitive.Close
            data-accessible-dialog-close
            aria-label="关闭对话框"
            className={ACCESSIBLE_DIALOG_CLOSE_CLASS}
          >
            <X className="h-4 w-4" aria-hidden />
          </DialogPrimitive.Close>
        </DialogPrimitive.Content>
      </DialogPortal>
    )
  },
)
AccessibleDialogContent.displayName = 'AccessibleDialogContent'

export interface AccessibleConfirmDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: React.ReactNode
  description?: React.ReactNode
  confirmLabel?: string
  cancelLabel?: string
  /** 点确认的回调：成功后由调用方自己关弹窗（onOpenChange(false)）。 */
  onConfirm: () => void | Promise<void>
  /** destructive 时确认按钮用危险样式；缺省为默认样式。 */
  destructive?: boolean
  busy?: boolean
  /**
   * 打开时聚焦哪个按钮：'cancel'（缺省，安全动作，避免回车误触确认）或
   * 'confirm'（仅非 destructive 确认可用，destructive 确认不许默认聚焦确认）。
   */
  initialFocus?: 'cancel' | 'confirm'
}

/**
 * destructive 确认的现成壳（替代 window.confirm：原生 confirm 无焦点管理、
 * 无 role/aria、读屏只读系统文案）。
 * Esc / 遮罩点击 / 取消按钮一律视为取消（只关弹窗，不调 onConfirm）。
 */
export function AccessibleConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = '确定',
  cancelLabel = '取消',
  onConfirm,
  destructive = false,
  busy = false,
  initialFocus = 'cancel',
}: AccessibleConfirmDialogProps) {
  const focusSelector =
    initialFocus === 'confirm' && !destructive
      ? '[data-confirm-ok]'
      : '[data-confirm-cancel]'
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <AccessibleDialogContent
        title={title}
        description={description}
        initialFocusSelector={focusSelector}
        className="max-w-md"
      >
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            data-confirm-cancel
            disabled={busy}
            onClick={() => onOpenChange(false)}
          >
            {cancelLabel}
          </Button>
          <Button
            type="button"
            variant={destructive ? 'destructive' : 'default'}
            data-confirm-ok
            disabled={busy}
            onClick={() => void onConfirm()}
          >
            {busy ? '处理中…' : confirmLabel}
          </Button>
        </DialogFooter>
      </AccessibleDialogContent>
    </Dialog>
  )
}

export { AccessibleDialogContent }
