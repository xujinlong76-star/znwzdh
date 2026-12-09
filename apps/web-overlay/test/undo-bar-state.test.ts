/**
 * B 线：10 秒撤销条状态机（lib/modular/undo-bar-state.ts，纯函数）。
 * 撤销条、Ctrl+Z 内存撤销、快照是三套不同机制——这里只测撤销条
 * 自己的 10 秒生命周期。
 */
import { describe, expect, it } from 'vitest'
import {
  dismissUndoBar,
  isUndoBarActive,
  startUndoBar,
  undoBarRemainingMs,
  UNDO_BAR_DURATION_MS,
  type UndoBarState,
} from '@/lib/modular/undo-bar-state'
import type { WorkspaceSnapshot } from '@/lib/modular/workspace-snapshots'

function snapshot(): WorkspaceSnapshot {
  return {
    id: 'wsnap_test',
    name: '安装前自动备份',
    createdAt: 1780000000000,
    state: { version: 2, activeBoardId: 'b1', boards: [] },
    source: 'install-auto',
    pluginSlug: 'demo-plugin',
  }
}

describe('startUndoBar', () => {
  it('快照存在时建条：10 秒有效期、带快照 id 与动作名', () => {
    const bar = startUndoBar(snapshot(), '安装预设', 1000)
    expect(bar).not.toBeNull()
    expect(bar!.snapshotId).toBe('wsnap_test')
    expect(bar!.snapshotName).toBe('安装前自动备份')
    expect(bar!.actionLabel).toBe('安装预设')
    expect(bar!.startedAt).toBe(1000)
    expect(bar!.expiresAt).toBe(1000 + UNDO_BAR_DURATION_MS)
  })

  it('快照为 null 时不建条（没有可撤销的目标就不展示）', () => {
    expect(startUndoBar(null, '安装预设', 1000)).toBeNull()
    expect(startUndoBar(undefined, '安装预设', 1000)).toBeNull()
  })
})

describe('isUndoBarActive / undoBarRemainingMs', () => {
  it('10 秒内有效、剩余毫秒递减；第 10 秒整点过期', () => {
    const bar = startUndoBar(snapshot(), '套用模板', 1000) as UndoBarState
    expect(isUndoBarActive(bar, 1000)).toBe(true)
    expect(isUndoBarActive(bar, 1000 + 9999)).toBe(true)
    expect(undoBarRemainingMs(bar, 1000 + 5000)).toBe(5000)
    expect(isUndoBarActive(bar, 1000 + UNDO_BAR_DURATION_MS)).toBe(false)
    expect(isUndoBarActive(bar, 1000 + UNDO_BAR_DURATION_MS + 1)).toBe(false)
    expect(undoBarRemainingMs(bar, 1000 + UNDO_BAR_DURATION_MS + 1)).toBe(0)
  })

  it('无撤销条时一律无效、剩余 0', () => {
    expect(isUndoBarActive(null)).toBe(false)
    expect(isUndoBarActive(undefined)).toBe(false)
    expect(undoBarRemainingMs(null)).toBe(0)
  })
})

describe('dismissUndoBar', () => {
  it('点关闭即置空', () => {
    expect(dismissUndoBar()).toBeNull()
  })
})
