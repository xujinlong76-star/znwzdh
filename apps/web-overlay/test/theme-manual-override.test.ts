/**
 * C1：本机手动明暗覆盖（工具栏月亮）——优先级纯函数 + 存储读写。
 *
 * resolveSessionTheme 不碰 window，直接单测；存储函数接受 ByteStore 替身
 * （与 lib/user-settings.ts 同款），在内存 Map 上跑全分支。
 */
import { describe, expect, it } from 'vitest'
import {
  MANUAL_THEME_OVERRIDE_KEY,
  clearManualThemeOverride,
  getManualThemeOverride,
  resolveSessionTheme,
  setManualThemeOverride,
  type ByteStore,
} from '../src/lib/theme-manual-override'

function memoryStore(entries: Record<string, string> = {}): ByteStore {
  const map = new Map(Object.entries(entries))
  return {
    get length() {
      return map.size
    },
    key(index: number) {
      return [...map.keys()][index] ?? null
    },
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v)
    },
    removeItem: (k: string) => {
      map.delete(k)
    },
  }
}

describe('resolveSessionTheme：手动覆盖 > 账号偏好 > 未设置', () => {
  it('手动选择胜出：账号 dark + 手动 light → light', () => {
    expect(resolveSessionTheme('dark', 'light')).toBe('light')
  })

  it('手动选择胜出：账号 light + 手动 dark → dark', () => {
    expect(resolveSessionTheme('light', 'dark')).toBe('dark')
  })

  it('手动选择胜出：账号 system + 手动 dark → dark（不再跟随系统）', () => {
    expect(resolveSessionTheme('system', 'dark')).toBe('dark')
  })

  it('无手动选择：按账号偏好走', () => {
    expect(resolveSessionTheme('dark', null)).toBe('dark')
    expect(resolveSessionTheme('light', null)).toBe('light')
    expect(resolveSessionTheme('system', null)).toBe('system')
  })

  it('两者都无：null，交给默认行为', () => {
    expect(resolveSessionTheme(null, null)).toBeNull()
  })

  it('账号值是脏字符串时当未设置（与 normalizeUserSettings 同口径）', () => {
    expect(resolveSessionTheme('banana', null)).toBeNull()
    expect(resolveSessionTheme('banana', 'dark')).toBe('dark')
  })
})

describe('手动覆盖的存储读写', () => {
  it('写入后读回同一值', () => {
    const store = memoryStore()
    setManualThemeOverride('dark', store)
    expect(store.getItem(MANUAL_THEME_OVERRIDE_KEY)).toBe('dark')
    expect(getManualThemeOverride(store)).toBe('dark')
  })

  it('清除后读回 null', () => {
    const store = memoryStore({ [MANUAL_THEME_OVERRIDE_KEY]: 'light' })
    clearManualThemeOverride(store)
    expect(getManualThemeOverride(store)).toBeNull()
  })

  it('非法值当没有：不把脏数据当成手动选择', () => {
    const store = memoryStore({ [MANUAL_THEME_OVERRIDE_KEY]: 'system' })
    expect(getManualThemeOverride(store)).toBeNull()
    const store2 = memoryStore({ [MANUAL_THEME_OVERRIDE_KEY]: 'banana' })
    expect(getManualThemeOverride(store2)).toBeNull()
  })

  it('空存储读回 null', () => {
    expect(getManualThemeOverride(memoryStore())).toBeNull()
  })
})
