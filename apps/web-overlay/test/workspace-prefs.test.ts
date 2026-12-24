import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ACTIVE_WORKSPACE_CHANGED_EVENT,
  ACTIVE_WORKSPACE_STORAGE_KEY,
  WORKSPACE_VIEW_PREFS_KEY,
  isPresetWorkspaceId,
  labelForWorkspaceViewFilter,
  readActiveWorkspaceId,
  readWorkspaceViewFilter,
  removeWorkspaceViewFilter,
  writeActiveWorkspaceId,
  writeWorkspaceViewFilter,
} from '../src/lib/workspace-prefs'

function createMemoryWindow() {
  const store = new Map<string, string>()
  const target = new EventTarget()
  return {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, String(value))
      },
      removeItem: (key: string) => {
        store.delete(key)
      },
      clear: () => store.clear(),
    },
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
    store,
  }
}

describe('workspace-prefs：选中工作区同步与视角记忆', () => {
  beforeEach(() => {
    vi.stubGlobal('window', createMemoryWindow())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('writeActiveWorkspaceId 写入存储并派发同页同步事件', () => {
    const received: Array<string | undefined> = []
    window.addEventListener(ACTIVE_WORKSPACE_CHANGED_EVENT, (evt) => {
      received.push((evt as CustomEvent<{ workspaceId?: string }>).detail?.workspaceId)
    })

    expect(readActiveWorkspaceId()).toBeNull()
    writeActiveWorkspaceId('ws-team-shared')
    expect(window.localStorage.getItem(ACTIVE_WORKSPACE_STORAGE_KEY)).toBe('ws-team-shared')
    expect(readActiveWorkspaceId()).toBe('ws-team-shared')
    expect(received).toEqual(['ws-team-shared'])
  })

  it('read/write/removeWorkspaceViewFilter 按空间 ID 隔离并兼容损坏 JSON', () => {
    writeWorkspaceViewFilter('ws-personal', 'ai')
    writeWorkspaceViewFilter('ws-team-shared', 'dev')
    expect(readWorkspaceViewFilter('ws-personal')).toBe('ai')
    expect(readWorkspaceViewFilter('ws-team-shared')).toBe('dev')
    expect(labelForWorkspaceViewFilter('dev')).toBe('研发全栈')

    removeWorkspaceViewFilter('ws-personal')
    expect(readWorkspaceViewFilter('ws-personal')).toBeNull()
    expect(readWorkspaceViewFilter('ws-team-shared')).toBe('dev')

    window.localStorage.setItem(WORKSPACE_VIEW_PREFS_KEY, '{broken-json')
    expect(readWorkspaceViewFilter('ws-team-shared')).toBeNull()

    expect(isPresetWorkspaceId('ws-personal')).toBe(true)
    // C2-F6 后预设只剩个人空间，旧团队预设不再是预设
    expect(isPresetWorkspaceId('ws-team-shared')).toBe(false)
    expect(isPresetWorkspaceId('ws-123-custom')).toBe(false)
  })
})
