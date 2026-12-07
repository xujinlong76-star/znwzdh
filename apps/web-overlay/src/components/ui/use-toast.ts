import * as React from "react"
import { toast as sonnerToast } from "sonner"

/**
 * Toast 薄适配层（§1.2 全站统一到 Sonner，2026-12-07）。
 *
 * 历史：本文件曾是 Radix toast 的状态仓库（reducer + listeners），与
 * Sonner 双通道并存，位置/动效/键盘可达性全站不统一。现改为转发
 * Sonner：调用方 API 保持不变（`toast({ title, description, variant,
 * action })`、`useToast()` 返回 `{ toast, dismiss }`），内部统一走
 * Sonner 渲染（挂载点在 components/providers.tsx 的 SonnerToaster）。
 *
 * B12 播报语义保留：destructive 走 Sonner error 通道，并同步写入
 * providers 挂载的 assertive 播报区（#navhub-toast-assertive）立即
 * 播报；其余走 Sonner 默认 polite 区域。
 */

export type ToastVariant = "default" | "destructive"

export interface ToastProps {
  variant?: ToastVariant
  title?: React.ReactNode
  description?: React.ReactNode
  action?: React.ReactNode
  duration?: number
  onOpenChange?: (open: boolean) => void
}

export type ToastActionElement = React.ReactElement<{
  altText: string
  onClick?: () => void
  children?: React.ReactNode
}>

/**
 * Toast 操作按钮（适配层标记组件）：调用方照旧写
 * `<ToastAction altText="撤销" onClick={...}>撤销</ToastAction>`，
 * 适配层从元素 props 提取 label/onClick 转交 Sonner 的 action；
 * 本组件自身不直接渲染（Sonner 渲染自己的操作按钮）。
 */
export function ToastAction({
  altText,
  onClick,
  children,
}: {
  altText: string
  onClick?: () => void
  children?: React.ReactNode
}) {
  return React.createElement(
    "button",
    { type: "button", "aria-label": altText, onClick },
    children,
  )
}

type ToasterToast = ToastProps & { id: string }

function toSonnerAction(action: React.ReactNode) {
  if (!React.isValidElement(action)) return undefined
  const props = action.props as {
    altText?: string
    onClick?: () => void
    children?: React.ReactNode
  }
  const label = typeof props.children === "string" ? props.children : props.altText
  if (!label || !props.onClick) return undefined
  return { label, onClick: props.onClick }
}

function announceAssertive(title: React.ReactNode, description: React.ReactNode) {
  if (typeof document === "undefined") return
  const region = document.getElementById("navhub-toast-assertive")
  if (!region) return
  const text = [title, description]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join("：")
  if (!text) return
  // 先清空再写入，确保相同文本连续触发时读屏也重新播报
  region.textContent = ""
  requestAnimationFrame(() => {
    region.textContent = text
  })
}

/**
 * 发一条 toast（转发 Sonner）：返回 id、更新与关闭方法。
 * @param props toast 内容
 * @returns toast id、更新与关闭方法
 */
function toast({ ...props }: ToastProps) {
  const { title, description, variant, action, duration, onOpenChange } = props
  const options = {
    description,
    duration,
    action: toSonnerAction(action),
    onDismiss: () => onOpenChange?.(false),
    onAutoClose: () => onOpenChange?.(false),
  }
  const id =
    variant === "destructive"
      ? sonnerToast.error(title ?? "", options)
      : sonnerToast(title ?? "", options)
  if (variant === "destructive") announceAssertive(title, description)

  return {
    id: String(id),
    dismiss: () => sonnerToast.dismiss(id),
    update: (next: ToastProps) => {
      const nextOptions = {
        description: next.description,
        duration: next.duration,
        action: toSonnerAction(next.action),
        id,
      }
      if (next.variant === "destructive") {
        sonnerToast.error(next.title ?? "", nextOptions)
        announceAssertive(next.title, next.description)
      } else {
        sonnerToast(next.title ?? "", nextOptions)
      }
    },
  }
}

const EMPTY_TOASTS: ToasterToast[] = []

function dismiss(toastId?: string) {
  sonnerToast.dismiss(toastId)
}

/**
 * 取 toast 操作（适配层无本地状态：列表由 Sonner 托管，
 * toasts 恒为空数组，仅为旧调用方解构兼容保留）。
 * 返回值三件套引用恒定（模块级常量/函数），调用方把它们放进
 * effect 依赖也不会因引用变化反复触发。
 * @returns toast 列表（空）、发 toast 与关闭方法
 */
const TOAST_API = Object.freeze({
  toasts: EMPTY_TOASTS,
  toast,
  dismiss,
})

function useToast() {
  return TOAST_API
}

export { useToast, toast }
