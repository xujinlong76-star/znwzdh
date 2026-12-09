/**
 * B 线：10 秒撤销条。每次经本线接线的写入（安装/应用预设/恢复/模板覆盖）
 * 完成后展示 10 秒；点「撤销」即恢复写入前刚抓的那份 install-auto /
 * restore-auto 快照（非破坏性：撤销前同样先备份当前态）。
 *
 * 文案口径：这是「撤销本次写入」，不是 Ctrl+Z 内存撤销、也不是时光机
 * 手动恢复——三套机制不混淆。
 */
'use client'

import { useEffect, useState } from 'react'
import { Undo2, X } from 'lucide-react'
import { undoBarRemainingMs, type UndoBarState } from '@/lib/modular/undo-bar-state'
import { Button } from '@/registry/new-york/ui/button'

export interface WorkspaceUndoBarProps {
  state: UndoBarState | null
  onUndo: () => void
  onDismiss: () => void
}

export function WorkspaceUndoBar({ state, onUndo, onDismiss }: WorkspaceUndoBarProps) {
  const [remainingMs, setRemainingMs] = useState(() => undoBarRemainingMs(state))

  useEffect(() => {
    setRemainingMs(undoBarRemainingMs(state))
    if (!state) return
    const timer = setInterval(() => {
      setRemainingMs(undoBarRemainingMs(state))
    }, 250)
    return () => clearInterval(timer)
  }, [state])

  if (!state) return null
  const seconds = Math.ceil(remainingMs / 1000)

  return (
    <div
      role="status"
      className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 px-3 py-2 rounded-xl bg-foreground text-background shadow-xl text-xs max-w-[calc(100vw-2rem)]"
    >
      <Undo2 className="w-4 h-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0">
        已{state.actionLabel}，写入前已自动备份本机工作台布局（{state.snapshotName}），{seconds} 秒内可撤销
      </span>
      <Button
        size="sm"
        variant="secondary"
        className="min-h-9 px-3 text-xs rounded-lg shrink-0"
        onClick={onUndo}
      >
        撤销
      </Button>
      <Button
        size="sm"
        variant="ghost"
        className="h-9 w-9 p-0 shrink-0 text-background hover:text-background hover:bg-background/10"
        onClick={onDismiss}
        aria-label="关闭撤销条"
      >
        <X className="w-4 h-4" />
      </Button>
    </div>
  )
}
