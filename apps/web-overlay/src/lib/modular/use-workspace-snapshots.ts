/**
 * B 线：时光机抽屉的状态 hook（列表 / 锁定 / 恢复 / 删除 / 撤销条）。
 *
 * 恢复走 A 线 `restoreWorkspaceSnapshot`：恢复前先把当前 state 自动存为
 * restore-auto 快照，再经调用方注入的提交路径写进快照 state。画布内
 * 注入走 hook replace 压历史的 IO（恢复后 Ctrl+Z 能撤回），不要用
 * `browserWorkspaceWorkbenchIO` 的直接写路径（那条不进撤销栈）。
 *
 * 删除只放行手动快照：自动备份由 keep-2 记账清理，不可手动删除。
 */
'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  browserWorkspaceSnapshotStorage,
  countPinnedSnapshots,
  deleteWorkspaceSnapshot,
  listWorkspaceSnapshots,
  restoreWorkspaceSnapshot,
  saveWorkspaceSnapshot,
  setWorkspaceSnapshotPinned,
  WORKSPACE_SNAPSHOT_MAX_PINNED,
  type WorkspaceSnapshot,
  type WorkspaceWorkbenchIO,
} from './workspace-snapshots'
import {
  dismissUndoBar as dismissUndoBarState,
  isUndoBarActive,
  startUndoBar,
  type UndoBarState,
} from './undo-bar-state'

export interface SnapshotActionResult {
  ok: boolean
  message: string
}

export function useWorkspaceSnapshots(workbench: WorkspaceWorkbenchIO | null) {
  const [snapshots, setSnapshots] = useState<WorkspaceSnapshot[]>([])
  const [undoBar, setUndoBar] = useState<UndoBarState | null>(null)
  const [restoringId, setRestoringId] = useState<string | null>(null)
  const workbenchRef = useRef(workbench)
  workbenchRef.current = workbench

  const refresh = useCallback(() => {
    const storage = browserWorkspaceSnapshotStorage()
    if (!storage) {
      setSnapshots([])
      return
    }
    setSnapshots(listWorkspaceSnapshots(storage))
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh])

  // 撤销条 10 秒过期后自动消失
  useEffect(() => {
    if (!undoBar) return
    const timer = setInterval(() => {
      if (!isUndoBarActive(undoBar)) setUndoBar(null)
    }, 500)
    return () => clearInterval(timer)
  }, [undoBar])

  /** 展示一条 10 秒撤销条：撤销目标是写入前刚抓的那份快照。 */
  const showUndoBarFor = useCallback((snapshot: WorkspaceSnapshot | null, actionLabel: string) => {
    const bar = startUndoBar(snapshot, actionLabel)
    if (bar) setUndoBar(bar)
  }, [])

  const dismissUndoBar = useCallback(() => {
    setUndoBar(dismissUndoBarState())
  }, [])

  const saveManual = useCallback(
    (name?: string): SnapshotActionResult => {
      const storage = browserWorkspaceSnapshotStorage()
      const current = workbenchRef.current?.readCurrentState() ?? null
      if (!storage || !current) {
        return { ok: false, message: '当前工作台读不到，手动保存失败' }
      }
      const saved = saveWorkspaceSnapshot(storage, current, name, { source: 'manual' })
      if (!saved) return { ok: false, message: '手动保存失败：浏览器存储写不进去' }
      refresh()
      return { ok: true, message: `已保存工作台版本「${saved.name}」` }
    },
    [refresh],
  )

  const togglePin = useCallback(
    (id: string): SnapshotActionResult => {
      const storage = browserWorkspaceSnapshotStorage()
      if (!storage) return { ok: false, message: '浏览器存储不可用' }
      const target = snapshots.find((s) => s.id === id)
      if (!target) return { ok: false, message: '找不到这个版本，可能已被删除' }
      if (!target.pinned && countPinnedSnapshots(snapshots) >= WORKSPACE_SNAPSHOT_MAX_PINNED) {
        return { ok: false, message: `最多锁定 ${WORKSPACE_SNAPSHOT_MAX_PINNED} 条，先解锁一条再锁定` }
      }
      if (!setWorkspaceSnapshotPinned(storage, id, !target.pinned)) {
        return { ok: false, message: '锁定失败：浏览器存储写不进去' }
      }
      refresh()
      return {
        ok: true,
        message: target.pinned ? `已解锁「${target.name}」` : `已锁定「${target.name}」，不会被自动清理挤掉`,
      }
    },
    [refresh, snapshots],
  )

  const deleteSnapshot = useCallback(
    (id: string): SnapshotActionResult => {
      const storage = browserWorkspaceSnapshotStorage()
      if (!storage) return { ok: false, message: '浏览器存储不可用' }
      const target = snapshots.find((s) => s.id === id)
      if (!target) return { ok: false, message: '找不到这个版本，可能已被删除' }
      if (target.source !== 'manual') {
        return { ok: false, message: '自动备份由系统记账清理，不可手动删除' }
      }
      if (!deleteWorkspaceSnapshot(storage, id)) {
        return { ok: false, message: '删除失败：浏览器存储写不进去' }
      }
      refresh()
      return { ok: true, message: `已删除版本「${target.name}」` }
    },
    [refresh, snapshots],
  )

  /**
   * 恢复某版本：非破坏性回滚——恢复前当前 state 已自动存为 restore-auto
   * 快照（A 线语义），恢复失败时 state 不动。恢复成功后对那份 restore-auto
   * 备份再挂一条 10 秒撤销条（恢复本身也可撤销）。
   */
  const restoreSnapshot = useCallback(
    (id: string): SnapshotActionResult => {
      const storage = browserWorkspaceSnapshotStorage()
      const io = workbenchRef.current
      if (!storage || !io) return { ok: false, message: '浏览器存储不可用，恢复失败' }
      setRestoringId(id)
      try {
        const result = restoreWorkspaceSnapshot(storage, io, id)
        if (!result.ok) return { ok: false, message: `恢复失败：${result.reason}` }
        refresh()
        if (result.backup) {
          showUndoBarFor(result.backup, '恢复快照')
        }
        return {
          ok: true,
          message: `已恢复到「${result.snapshot.name}」的本机工作台布局${result.backup ? '' : '（恢复前自动备份没能保存）'}`,
        }
      } finally {
        setRestoringId(null)
      }
    },
    [refresh, showUndoBarFor],
  )

  /** 撤销条的「撤销」：恢复写入前刚抓的那份快照（同样先备份当前态）。 */
  const undoLastWrite = useCallback((): SnapshotActionResult => {
    if (!undoBar) return { ok: false, message: '没有可撤销的操作' }
    const result = restoreSnapshot(undoBar.snapshotId)
    setUndoBar(null)
    return result.ok
      ? { ok: true, message: `已撤销本次${undoBar.actionLabel}，回到写入前的本机工作台布局` }
      : result
  }, [undoBar, restoreSnapshot])

  return {
    snapshots,
    pinnedCount: countPinnedSnapshots(snapshots),
    maxPinned: WORKSPACE_SNAPSHOT_MAX_PINNED,
    refresh,
    saveManual,
    togglePin,
    deleteSnapshot,
    restoreSnapshot,
    restoringId,
    undoBar,
    showUndoBarFor,
    dismissUndoBar,
    undoLastWrite,
  }
}
