'use client'

/**
 * 全局撤销监听的挂载件（P0-2 地板瘦身）。
 *
 * useGlobalUndo 的监听逻辑只在用户按下 Ctrl/Cmd+Z 后才有意义，
 * 由 Providers 以 ssr:false 动态挂载：监听在水合后注册，
 * 首屏不为撤销分发逻辑付字节。撤销栈状态在 lib/undo-stack
 * 模块级 store，与 UndoBar 共享同一异步 chunk。
 */
import { useGlobalUndo } from '@/hooks/use-global-undo'

export function GlobalUndoRuntime() {
  useGlobalUndo()
  return null
}
