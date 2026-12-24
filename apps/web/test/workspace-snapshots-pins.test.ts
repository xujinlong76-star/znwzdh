/**
 * B 线：时光机锁定——锁状态随快照记录持久化、被锁定的永不被
 * FIFO（MAX_COUNT 截断）与自动备份 keep-2 记账挤掉、最多 5 条。
 * 测 A 线 `workspace-snapshots.ts` 的 B 线扩展（pinned 字段 +
 * setWorkspaceSnapshotPinned + 记账豁免）。
 */
import { describe, expect, it } from 'vitest'
import {
  countPinnedSnapshots,
  listWorkspaceSnapshots,
  saveInstallAutoBackup,
  saveWorkspaceSnapshot,
  setWorkspaceSnapshotPinned,
  WORKSPACE_SNAPSHOT_INSTALL_AUTO_BACKUP_KEEP,
  WORKSPACE_SNAPSHOT_MAX_COUNT,
  WORKSPACE_SNAPSHOT_MAX_PINNED,
  type WorkspaceSnapshotStorage,
} from '@/lib/modular/workspace-snapshots'
import type { WorkspaceState } from '@/lib/modular/use-modular-layout'

function widget(id: string, type: string) {
  return { id, type, colSpan: 4, rowSpan: 1, config: {}, createdAt: 1780000000000 }
}

function validState(boardId = 'board-home'): WorkspaceState {
  return {
    version: 2,
    activeBoardId: boardId,
    boards: [{ id: boardId, name: `看板 ${boardId}`, widgets: [widget('w-1', 'clock')] }],
  }
}

function makeStorage(): WorkspaceSnapshotStorage {
  const map = new Map<string, string>()
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v)
    },
    removeItem: (k) => {
      map.delete(k)
    },
    keys: () => [...map.keys()],
  }
}

describe('setWorkspaceSnapshotPinned', () => {
  it('锁定状态随记录持久化：重读列表仍是 pinned', () => {
    const storage = makeStorage()
    const saved = saveWorkspaceSnapshot(storage, validState(), '手动版本 A')
    expect(saved).not.toBeNull()
    expect(setWorkspaceSnapshotPinned(storage, saved!.id, true)).toBe(true)
    expect(listWorkspaceSnapshots(storage)[0]!.pinned).toBe(true)
    expect(countPinnedSnapshots(listWorkspaceSnapshots(storage))).toBe(1)
  })

  it('解锁后恢复正常：pinned 字段被清掉', () => {
    const storage = makeStorage()
    const saved = saveWorkspaceSnapshot(storage, validState(), '手动版本 A')
    setWorkspaceSnapshotPinned(storage, saved!.id, true)
    expect(setWorkspaceSnapshotPinned(storage, saved!.id, false)).toBe(true)
    expect(listWorkspaceSnapshots(storage)[0]!.pinned).toBeUndefined()
  })

  it('锁定不存在的 id 返回 false', () => {
    const storage = makeStorage()
    expect(setWorkspaceSnapshotPinned(storage, 'wsnap_missing', true)).toBe(false)
  })

  it(`最多锁定 ${WORKSPACE_SNAPSHOT_MAX_PINNED} 条：第 6 条锁定失败、已有 5 条不动`, () => {
    const storage = makeStorage()
    const ids: string[] = []
    for (let i = 0; i < WORKSPACE_SNAPSHOT_MAX_PINNED + 1; i++) {
      const saved = saveWorkspaceSnapshot(storage, validState(`board-${i}`), `手动版本 ${i}`)
      ids.push(saved!.id)
    }
    for (let i = 0; i < WORKSPACE_SNAPSHOT_MAX_PINNED; i++) {
      expect(setWorkspaceSnapshotPinned(storage, ids[i]!, true)).toBe(true)
    }
    expect(setWorkspaceSnapshotPinned(storage, ids[WORKSPACE_SNAPSHOT_MAX_PINNED]!, true)).toBe(false)
    expect(countPinnedSnapshots(listWorkspaceSnapshots(storage))).toBe(WORKSPACE_SNAPSHOT_MAX_PINNED)
    // 解锁一条后，第 6 条就能锁定了
    expect(setWorkspaceSnapshotPinned(storage, ids[0]!, false)).toBe(true)
    expect(setWorkspaceSnapshotPinned(storage, ids[WORKSPACE_SNAPSHOT_MAX_PINNED]!, true)).toBe(true)
  })
})

describe('被锁定的永不被记账挤掉', () => {
  it('锁定的 install-auto 不被 keep-2 挤掉：连抓 4 份后它还在', () => {
    const storage = makeStorage()
    const first = saveInstallAutoBackup(storage, validState('board-0'), 'plugin-a')
    expect(first).not.toBeNull()
    expect(setWorkspaceSnapshotPinned(storage, first!.id, true)).toBe(true)
    saveInstallAutoBackup(storage, validState('board-1'), 'plugin-b')
    saveInstallAutoBackup(storage, validState('board-2'), 'plugin-c')
    saveInstallAutoBackup(storage, validState('board-3'), 'plugin-d')
    const list = listWorkspaceSnapshots(storage)
    expect(list.map((s) => s.id)).toContain(first!.id)
    expect(list.filter((s) => s.source === 'install-auto')).toHaveLength(
      WORKSPACE_SNAPSHOT_INSTALL_AUTO_BACKUP_KEEP + 1,
    )
    // 未锁定的旧自动备份仍按 keep-2 清理：最早的未锁定那份已被挤掉
    expect(list.map((s) => s.state.activeBoardId)).not.toContain('board-1')
  })

  it('锁定的手动版本不被 MAX_COUNT 截断：20 份满后它还在', () => {
    const storage = makeStorage()
    const first = saveWorkspaceSnapshot(storage, validState('board-pinned'), '被锁定的手动版本')
    expect(setWorkspaceSnapshotPinned(storage, first!.id, true)).toBe(true)
    for (let i = 0; i < WORKSPACE_SNAPSHOT_MAX_COUNT; i++) {
      saveWorkspaceSnapshot(storage, validState(`board-${i}`), `手动版本 ${i}`)
    }
    const list = listWorkspaceSnapshots(storage)
    expect(list).toHaveLength(WORKSPACE_SNAPSHOT_MAX_COUNT)
    expect(list.map((s) => s.id)).toContain(first!.id)
  })

  it('解锁后恢复正常淘汰：再抓一份 install-auto 就把它挤掉', () => {
    const storage = makeStorage()
    const first = saveInstallAutoBackup(storage, validState('board-0'), 'plugin-a')
    setWorkspaceSnapshotPinned(storage, first!.id, true)
    saveInstallAutoBackup(storage, validState('board-1'), 'plugin-b')
    saveInstallAutoBackup(storage, validState('board-2'), 'plugin-c')
    expect(listWorkspaceSnapshots(storage).map((s) => s.id)).toContain(first!.id)
    setWorkspaceSnapshotPinned(storage, first!.id, false)
    saveInstallAutoBackup(storage, validState('board-3'), 'plugin-d')
    expect(listWorkspaceSnapshots(storage).map((s) => s.id)).not.toContain(first!.id)
  })
})
