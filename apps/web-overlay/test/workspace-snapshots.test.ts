/**
 * A 线：工作台命名快照——存取删、keep-2 记账、手动不被挤、恢复前自动备份、
 * 写失败返回 null、配额满行为。只测纯存储层 lib/modular/workspace-snapshots.ts；
 * 恢复的提交路径以可注入的 WorkspaceWorkbenchIO 测（hook 侧接线是 B/C 线的活）。
 */
import { describe, expect, it } from 'vitest'
import {
  WORKSPACE_SNAPSHOTS_KEY,
  WORKSPACE_SNAPSHOT_INSTALL_AUTO_BACKUP_KEEP,
  WORKSPACE_SNAPSHOT_INSTALL_AUTO_BACKUP_PREFIX,
  WORKSPACE_SNAPSHOT_MAX_BYTES,
  WORKSPACE_SNAPSHOT_MAX_COUNT,
  WORKSPACE_SNAPSHOT_RESTORE_AUTO_BACKUP_KEEP,
  WORKSPACE_SNAPSHOT_RESTORE_AUTO_BACKUP_PREFIX,
  browserWorkspaceWorkbenchIO,
  deleteWorkspaceSnapshot,
  getWorkspaceSnapshot,
  listWorkspaceSnapshots,
  readWorkspaceSnapshotState,
  restoreWorkspaceSnapshot,
  saveInstallAutoBackup,
  saveRestoreAutoBackup,
  saveWorkspaceSnapshot,
  type WorkspaceSnapshotStorage,
  type WorkspaceWorkbenchIO,
} from '@/lib/modular/workspace-snapshots'
import type { WorkspaceState } from '@/lib/modular/use-modular-layout'
import { STORAGE_KEY } from '@/lib/modular/layout-storage'

function widget(id: string, type: string, config: Record<string, unknown> = {}) {
  return { id, type, colSpan: 4, rowSpan: 1, config, createdAt: 1780000000000 }
}

function validState(): WorkspaceState {
  return {
    version: 2,
    activeBoardId: 'board-home',
    boards: [
      {
        id: 'board-home',
        name: '我的工作台',
        widgets: [widget('w-1', 'clock'), widget('w-2', 'weather', { city: '上海' })],
      },
      { id: 'board-focus', name: '专注', widgets: [widget('w-3', 'quick-notes', { text: '待办' })] },
    ],
  }
}

function makeStorage(initial: Record<string, string> = {}): WorkspaceSnapshotStorage {
  const map = new Map<string, string>(Object.entries(initial))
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

/** 捕获 window.dispatchEvent 的 stub（node 下 window 不存在时才装） */
function installWindowStub() {
  const dispatched: string[] = []
  const prev = (globalThis as { window?: unknown }).window
  ;(globalThis as { window?: unknown }).window = {
    dispatchEvent: (e: { type: string }) => {
      dispatched.push(e.type)
      return true
    },
  }
  return {
    dispatched,
    restore: () => {
      if (prev === undefined) delete (globalThis as { window?: unknown }).window
      else (globalThis as { window?: unknown }).window = prev
    },
  }
}

describe('workspace-snapshots', () => {
  it('保存后列得出；换一个读取方（模拟重载）仍能读到同一份', () => {
    const storage = makeStorage()
    const saved = saveWorkspaceSnapshot(storage, validState(), '改版前')
    expect(saved).not.toBeNull()
    expect(saved!.id.startsWith('wsnap_')).toBe(true)
    expect(saved!.name).toBe('改版前')
    expect(saved!.source).toBe('manual')

    const reloaded = listWorkspaceSnapshots(storage)
    expect(reloaded).toHaveLength(1)
    expect(reloaded[0]!.id).toBe(saved!.id)
    expect(reloaded[0]!.state).toEqual(validState())
  })

  it('恢复：读出已校验的状态；恢复后原快照仍在（可反复恢复）', () => {
    const storage = makeStorage()
    const saved = saveWorkspaceSnapshot(storage, validState(), 'v1')!
    const res = readWorkspaceSnapshotState(storage, saved.id)
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.state).toEqual(validState())
      expect(res.snapshot.id).toBe(saved.id)
    }
    expect(getWorkspaceSnapshot(storage, saved.id)).not.toBeNull()
  })

  it('删除：手动快照从列表里消失；不存在的 id 返回 false', () => {
    const storage = makeStorage()
    const a = saveWorkspaceSnapshot(storage, validState(), 'a')!
    const b = saveWorkspaceSnapshot(storage, validState(), 'b')!
    expect(deleteWorkspaceSnapshot(storage, a.id)).toBe(true)
    expect(listWorkspaceSnapshots(storage).map((s) => s.id)).toEqual([b.id])
    expect(deleteWorkspaceSnapshot(storage, 'no-such-id')).toBe(false)
    expect(readWorkspaceSnapshotState(storage, a.id).ok).toBe(false)
  })

  it('超过上限时只保留最新的 20 个', () => {
    const storage = makeStorage()
    for (let i = 0; i < WORKSPACE_SNAPSHOT_MAX_COUNT + 1; i++) {
      saveWorkspaceSnapshot(storage, validState(), `v${i}`)
    }
    const list = listWorkspaceSnapshots(storage)
    expect(list).toHaveLength(WORKSPACE_SNAPSHOT_MAX_COUNT)
    expect(list[0]!.name).toBe(`v${WORKSPACE_SNAPSHOT_MAX_COUNT}`)
  })

  it('写不进去（配额满）返回 null，不抛错，且已有列表不受损', () => {
    const storage = makeStorage()
    const kept = saveWorkspaceSnapshot(storage, validState(), 'kept')!
    storage.setItem = () => {
      throw new Error('QuotaExceededError')
    }
    expect(saveWorkspaceSnapshot(storage, validState(), 'x')).toBeNull()
    expect(storage.getItem(WORKSPACE_SNAPSHOTS_KEY)).toContain('kept')
    expect(listWorkspaceSnapshots(storage)).toHaveLength(1)
    expect(listWorkspaceSnapshots(storage)[0]!.id).toBe(kept.id)
  })

  it('单份超字节守卫返回 null（512KB 上限，实测最坏合成仅约 47KB）', () => {
    const storage = makeStorage()
    const huge = validState()
    huge.boards[0]!.widgets[0]!.config = { text: 'x'.repeat(WORKSPACE_SNAPSHOT_MAX_BYTES) }
    expect(saveWorkspaceSnapshot(storage, huge, 'huge')).toBeNull()
    expect(listWorkspaceSnapshots(storage)).toHaveLength(0)
    // 刚好在守卫内的中等体积仍能保存
    const mid = validState()
    mid.boards[0]!.widgets[0]!.config = { text: 'x'.repeat(40_000) }
    expect(saveWorkspaceSnapshot(storage, mid, 'mid')).not.toBeNull()
  })

  it('安装前自动备份单独记账：连续 5 次安装后自动备份 ≤2 份，手动版本仍在', () => {
    const storage = makeStorage()
    const manual = saveWorkspaceSnapshot(storage, validState(), '手动版本')!
    for (let i = 0; i < 5; i++) {
      saveInstallAutoBackup(storage, validState(), 'demo-plugin')
    }
    const list = listWorkspaceSnapshots(storage)
    const auto = list.filter((s) => s.source === 'install-auto')
    expect(auto).toHaveLength(WORKSPACE_SNAPSHOT_INSTALL_AUTO_BACKUP_KEEP)
    expect(auto.every((s) => s.name.startsWith(WORKSPACE_SNAPSHOT_INSTALL_AUTO_BACKUP_PREFIX))).toBe(true)
    expect(auto.every((s) => s.pluginSlug === 'demo-plugin')).toBe(true)
    expect(list.some((s) => s.id === manual.id)).toBe(true)
    expect(list).toHaveLength(WORKSPACE_SNAPSHOT_INSTALL_AUTO_BACKUP_KEEP + 1)
  })

  it('恢复前自动备份单独记账：连续 5 次恢复备份后 ≤2 份，手动版本仍在', () => {
    const storage = makeStorage()
    const manual = saveWorkspaceSnapshot(storage, validState(), '手动版本')!
    for (let i = 0; i < 5; i++) {
      saveRestoreAutoBackup(storage, validState())
    }
    const list = listWorkspaceSnapshots(storage)
    const auto = list.filter((s) => s.source === 'restore-auto')
    expect(auto).toHaveLength(WORKSPACE_SNAPSHOT_RESTORE_AUTO_BACKUP_KEEP)
    expect(auto.every((s) => s.name.startsWith(WORKSPACE_SNAPSHOT_RESTORE_AUTO_BACKUP_PREFIX))).toBe(true)
    expect(list.some((s) => s.id === manual.id)).toBe(true)
    expect(list).toHaveLength(WORKSPACE_SNAPSHOT_RESTORE_AUTO_BACKUP_KEEP + 1)
  })

  it('两类自动备份分开记账：安装 2 份 + 恢复 2 份 + 手动 1 份共存，互不挤占', () => {
    const storage = makeStorage()
    saveWorkspaceSnapshot(storage, validState(), '手动版本')
    for (let i = 0; i < 2; i++) saveInstallAutoBackup(storage, validState(), 'p')
    for (let i = 0; i < 2; i++) saveRestoreAutoBackup(storage, validState())
    const list = listWorkspaceSnapshots(storage)
    expect(list.filter((s) => s.source === 'install-auto')).toHaveLength(2)
    expect(list.filter((s) => s.source === 'restore-auto')).toHaveLength(2)
    expect(list.filter((s) => s.source === 'manual')).toHaveLength(1)
    expect(list).toHaveLength(5)
  })

  it('手动保存不触发自动备份清理：自动备份已有 2 份时再存手动版本，自动备份不动', () => {
    const storage = makeStorage()
    for (let i = 0; i < 2; i++) saveInstallAutoBackup(storage, validState(), 'p')
    saveWorkspaceSnapshot(storage, validState(), '手动版本')
    const list = listWorkspaceSnapshots(storage)
    expect(list.filter((s) => s.source === 'install-auto')).toHaveLength(2)
    expect(list).toHaveLength(3)
  })

  it('手动快照列表损坏时返回空列表，不抛错；脏条目被跳过', () => {
    const badList = makeStorage({ [WORKSPACE_SNAPSHOTS_KEY]: '{broken' })
    expect(listWorkspaceSnapshots(badList)).toEqual([])
    const dirty = makeStorage({
      [WORKSPACE_SNAPSHOTS_KEY]: JSON.stringify([
        { id: 'wsnap_dirty', name: '脏', createdAt: 1, state: { version: 2, activeBoardId: 'x', boards: 'nope' }, source: 'manual' },
        { id: 'wsnap_ok', name: '好', createdAt: 2, state: validState(), source: 'manual' },
      ]),
    })
    const list = listWorkspaceSnapshots(dirty)
    expect(list.map((s) => s.id)).toEqual(['wsnap_ok'])
  })

  it('非法 state 拒绝保存：boards 不是数组、看板缺 widgets 都返回 null', () => {
    const storage = makeStorage()
    expect(saveWorkspaceSnapshot(storage, { version: 2, activeBoardId: 'x', boards: 'nope' } as never, 'bad')).toBeNull()
    expect(
      saveWorkspaceSnapshot(
        storage,
        { version: 2, activeBoardId: 'x', boards: [{ id: 'b', name: 'b' }] } as never,
        'bad2',
      ),
    ).toBeNull()
    expect(listWorkspaceSnapshots(storage)).toHaveLength(0)
  })
})

describe('restoreWorkspaceSnapshot', () => {
  function seedWorkbench(current: WorkspaceState, storage: WorkspaceSnapshotStorage): WorkspaceWorkbenchIO {
    storage.setItem(STORAGE_KEY, JSON.stringify(current))
    return browserWorkspaceWorkbenchIO(storage)
  }

  it('恢复：写 STORAGE_KEY + 恢复前自动备份当前 state + 派发 navhub_workbench_updated', () => {
    const storage = makeStorage()
    const current = validState()
    const snapshotState: WorkspaceState = {
      version: 2,
      activeBoardId: 'board-old',
      boards: [{ id: 'board-old', name: '旧工作台', widgets: [widget('w-old', 'clock')] }],
    }
    const saved = saveWorkspaceSnapshot(storage, snapshotState, '旧版本')!
    const { dispatched, restore } = installWindowStub()
    try {
      const workbench = seedWorkbench(current, storage)
      const res = restoreWorkspaceSnapshot(storage, workbench, saved.id)
      expect(res.ok).toBe(true)
      if (res.ok) {
        expect(res.snapshot.id).toBe(saved.id)
        expect(res.backup).not.toBeNull()
        expect(res.backup!.source).toBe('restore-auto')
        expect(res.backup!.name.startsWith(WORKSPACE_SNAPSHOT_RESTORE_AUTO_BACKUP_PREFIX)).toBe(true)
        expect(res.backup!.state).toEqual(current)
      }
      expect(JSON.parse(storage.getItem(STORAGE_KEY)!)).toEqual(snapshotState)
      expect(dispatched).toContain('navhub_workbench_updated')
      // 恢复不删除快照，可反复恢复
      expect(getWorkspaceSnapshot(storage, saved.id)).not.toBeNull()
    } finally {
      restore()
    }
  })

  it('恢复时当前无存量：跳过自动备份，仍能恢复', () => {
    const storage = makeStorage()
    const saved = saveWorkspaceSnapshot(storage, validState(), 'v1')!
    const workbench = browserWorkspaceWorkbenchIO(storage)
    const res = restoreWorkspaceSnapshot(storage, workbench, saved.id)
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.backup).toBeNull()
    expect(JSON.parse(storage.getItem(STORAGE_KEY)!)).toEqual(validState())
  })

  it('恢复时提交路径写失败：返回 ok:false，STORAGE_KEY 原样不动', () => {
    const storage = makeStorage()
    const current = validState()
    const saved = saveWorkspaceSnapshot(storage, validState(), 'v1')!
    const failing: WorkspaceWorkbenchIO = {
      readCurrentState: () => current,
      applyState: () => false,
    }
    const before = storage.getItem(STORAGE_KEY)
    const res = restoreWorkspaceSnapshot(storage, failing, saved.id)
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.reason).toContain('未改动')
    expect(storage.getItem(STORAGE_KEY)).toBe(before)
  })

  it('恢复失败时刚写的「恢复前自动备份」被清理，列表无残留', () => {
    const storage = makeStorage()
    const current = validState()
    const saved = saveWorkspaceSnapshot(storage, validState(), 'v1')!
    const failing: WorkspaceWorkbenchIO = {
      readCurrentState: () => current,
      applyState: () => false,
    }
    const res = restoreWorkspaceSnapshot(storage, failing, saved.id)
    expect(res.ok).toBe(false)
    // 备份写成功过（当前有存量可备），但 applyState 失败 → 备份被删，
    // 列表里只剩原本那份手动快照，没有 source 为 restore-auto 的残留
    expect(listWorkspaceSnapshots(storage)).toHaveLength(1)
    expect(listWorkspaceSnapshots(storage)[0]!.id).toBe(saved.id)
    expect(listWorkspaceSnapshots(storage).filter((s) => s.source === 'restore-auto')).toHaveLength(0)
    expect(getWorkspaceSnapshot(storage, saved.id)).not.toBeNull()
  })

  it('恢复不存在的 id 返回 ok:false；自动备份写失败不阻断恢复但 backup 为 null', () => {
    const storage = makeStorage()
    const workbench = browserWorkspaceWorkbenchIO(storage)
    expect(restoreWorkspaceSnapshot(storage, workbench, 'no-such-id').ok).toBe(false)

    // 快照列表写不进（配额满）时：恢复前备份为 null，但恢复本身照常完成
    const storage2 = makeStorage()
    const saved = saveWorkspaceSnapshot(storage2, validState(), 'v1')!
    const current: WorkspaceState = {
      version: 2,
      activeBoardId: 'board-now',
      boards: [{ id: 'board-now', name: '现在', widgets: [widget('w-now', 'clock')] }],
    }
    storage2.setItem(STORAGE_KEY, JSON.stringify(current))
    const origSetItem = storage2.setItem.bind(storage2)
    storage2.setItem = (k, v) => {
      if (k === WORKSPACE_SNAPSHOTS_KEY) throw new Error('QuotaExceededError')
      origSetItem(k, v)
    }
    const res = restoreWorkspaceSnapshot(storage2, browserWorkspaceWorkbenchIO(storage2), saved.id)
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.backup).toBeNull()
    expect(JSON.parse(storage2.getItem(STORAGE_KEY)!)).toEqual(validState())
  })

  it('恢复走注入的提交路径：applyState 收到快照 state，调用方可在此压历史', () => {
    const storage = makeStorage()
    const saved = saveWorkspaceSnapshot(storage, validState(), 'v1')!
    const applied: WorkspaceState[] = []
    const io: WorkspaceWorkbenchIO = {
      readCurrentState: () => null,
      applyState: (s) => {
        applied.push(s)
        return true
      },
    }
    expect(restoreWorkspaceSnapshot(storage, io, saved.id).ok).toBe(true)
    expect(applied).toEqual([validState()])
  })
})
