/**
 * B 线：10 秒撤销条状态机（纯函数，无 React 依赖）。
 *
 * 撤销条、Ctrl+Z 内存撤销、快照是三套不同机制，文案不得混淆：
 * - 撤销条：本次写入刚抓的那份 install-auto / restore-auto 快照，
 *   10 秒内点「撤销」即非破坏性恢复（恢复前同样先备份当前态，
 *   走 `restoreWorkspaceSnapshot` 的 restore-auto 语义）；
 * - Ctrl+Z：会话内内存撤销栈，刷新即失；
 * - 快照（时光机）：跨会话的命名版本，手动恢复。
 */
import type { WorkspaceSnapshot } from './workspace-snapshots'

/** 撤销条展示时长：10 秒 */
export const UNDO_BAR_DURATION_MS = 10_000

export interface UndoBarState {
  /** 撤销目标：写入前刚抓的那份快照 id */
  snapshotId: string
  /** 快照名（展示用，如「安装前自动备份」） */
  snapshotName: string
  /** 触发写入的动作名（展示用，如「安装预设」） */
  actionLabel: string
  /** 展示起始毫秒时间戳（调用方传 Date.now()，便于单测注入） */
  startedAt: number
  /** 过期毫秒时间戳 = startedAt + 10 秒 */
  expiresAt: number
}

/** 开始一条撤销条：快照缺失时返回 null（没有可撤销的目标就不展示）。 */
export function startUndoBar(
  snapshot: WorkspaceSnapshot | null | undefined,
  actionLabel: string,
  now: number = Date.now(),
): UndoBarState | null {
  if (!snapshot) return null
  return {
    snapshotId: snapshot.id,
    snapshotName: snapshot.name,
    actionLabel,
    startedAt: now,
    expiresAt: now + UNDO_BAR_DURATION_MS,
  }
}

/** 撤销条是否仍在 10 秒有效期内（过期即自动消失，不再可撤销）。 */
export function isUndoBarActive(state: UndoBarState | null | undefined, now: number = Date.now()): boolean {
  if (!state) return false
  return now < state.expiresAt
}

/** 剩余展示毫秒数（<=0 表示已过期）；无撤销条时返回 0。 */
export function undoBarRemainingMs(state: UndoBarState | null | undefined, now: number = Date.now()): number {
  if (!state) return 0
  return Math.max(0, state.expiresAt - now)
}

/** 关闭撤销条（点「关闭」或撤销完成后）：直接置空，无副作用。 */
export function dismissUndoBar(): null {
  return null
}
