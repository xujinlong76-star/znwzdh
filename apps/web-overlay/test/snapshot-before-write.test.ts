/**
 * B 线：Snapshot-Before-Write 接线——触发点判定 + 写前抓快照。
 * 只测纯函数层（lib/modular/snapshot-before-write.ts）；hook 与
 * 直接安装路径的接线由真机验证覆盖。
 */
import { describe, expect, it } from 'vitest'
import {
  decideSnapshotBeforeWrite,
  snapshotBeforeWrite,
  SNAPSHOT_TRIGGER_LABELS,
  type SnapshotTriggerAction,
} from '@/lib/modular/snapshot-before-write'
import {
  listWorkspaceSnapshots,
  WORKSPACE_SNAPSHOT_INSTALL_AUTO_BACKUP_PREFIX,
  type WorkspaceSnapshotStorage,
} from '@/lib/modular/workspace-snapshots'
import type { WorkspaceState } from '@/lib/modular/use-modular-layout'

function widget(id: string, type: string) {
  return { id, type, colSpan: 4, rowSpan: 1, config: {}, createdAt: 1780000000000 }
}

function validState(): WorkspaceState {
  return {
    version: 2,
    activeBoardId: 'board-home',
    boards: [
      {
        id: 'board-home',
        name: '我的工作台',
        widgets: [widget('w-1', 'clock'), widget('w-2', 'weather')],
      },
    ],
  }
}

function makeStorage(): WorkspaceSnapshotStorage & { map: Map<string, string> } {
  const map = new Map<string, string>()
  return {
    map,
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

describe('decideSnapshotBeforeWrite（报告 §6.4 触发点）', () => {
  it.each([
    ['install-direct', true],
    ['install-hook', true],
    ['import-replace', true],
    ['apply-template', true],
    ['reset-default', true],
    ['pin-dock', true],
    ['ai-install', true],
  ] as Array<[SnapshotTriggerAction, boolean]>)('%s 写前抓快照', (action, snapshot) => {
    expect(decideSnapshotBeforeWrite(action).snapshot).toBe(snapshot)
  })

  it.each([
    ['import-append', false],
    ['pin-favorite-only', false],
    ['drag-resize', false],
  ] as Array<[SnapshotTriggerAction, boolean]>)('%s 写前不抓快照', (action, snapshot) => {
    expect(decideSnapshotBeforeWrite(action).snapshot).toBe(snapshot)
    expect(decideSnapshotBeforeWrite(action).reason).toBeTruthy()
  })

  it('每个抓快照的动作都有撤销条文案用的动作名', () => {
    for (const action of [
      'install-direct',
      'install-hook',
      'import-replace',
      'apply-template',
      'reset-default',
      'pin-dock',
      'ai-install',
    ] as const) {
      expect(SNAPSHOT_TRIGGER_LABELS[action]).toBeTruthy()
    }
  })

  it('判定表覆盖全部触发动作：每个动作都有明确的 snapshot 与理由', () => {
    // 新动作加进 SnapshotTriggerAction 时须同步登记判定，否则这里失败
    const allActions: SnapshotTriggerAction[] = [
      'install-direct',
      'install-hook',
      'import-replace',
      'import-append',
      'apply-template',
      'reset-default',
      'pin-dock',
      'pin-favorite-only',
      'ai-install',
      'drag-resize',
    ]
    for (const action of allActions) {
      const decision = decideSnapshotBeforeWrite(action)
      expect(typeof decision.snapshot).toBe('boolean')
      expect(decision.reason).toBeTruthy()
    }
  })
})

describe('snapshotBeforeWrite', () => {
  it('抓当前 state 深拷贝、写一份 install-auto 快照，输入 state 不被改动', () => {
    const storage = makeStorage()
    const state = validState()
    const snapshot = snapshotBeforeWrite(storage, state, 'demo-plugin')
    expect(snapshot).not.toBeNull()
    expect(snapshot!.source).toBe('install-auto')
    expect(snapshot!.pluginSlug).toBe('demo-plugin')
    expect(snapshot!.name.startsWith(WORKSPACE_SNAPSHOT_INSTALL_AUTO_BACKUP_PREFIX)).toBe(true)
    expect(listWorkspaceSnapshots(storage)).toHaveLength(1)
    // 深拷贝：事后改原 state，快照里的 boards 不跟着变
    state.boards[0]!.widgets.push(widget('w-9', 'clock'))
    expect(listWorkspaceSnapshots(storage)[0]!.state.boards[0]!.widgets).toHaveLength(2)
  })

  it('state 为 null / 非法时返回 null，不写盘、不抛错', () => {
    const storage = makeStorage()
    expect(snapshotBeforeWrite(storage, null)).toBeNull()
    expect(snapshotBeforeWrite(storage, { version: 2, activeBoardId: 'x', boards: 'nope' } as never)).toBeNull()
    expect(listWorkspaceSnapshots(storage)).toHaveLength(0)
  })

  it('存储写不进（setItem 抛错）时返回 null', () => {
    const storage = makeStorage()
    storage.setItem = () => {
      throw new Error('QuotaExceededError')
    }
    expect(snapshotBeforeWrite(storage, validState())).toBeNull()
  })
})
