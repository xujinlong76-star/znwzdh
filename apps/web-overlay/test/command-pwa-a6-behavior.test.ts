// @vitest-environment jsdom
/**
 * A6 返修行为级守卫（G1 / G6 / G7，TDD 先红后绿）。
 *
 * 与源码字符串断言不同，本文件在 JSDOM 中真实挂载组件并派发 DOM 事件验证：
 *  - G1：HomeTaskCapsuleHub 同页响应 HOME_TASK_SELECT_EVENT 与 popstate 即切换 active tab；
 *  - G6：SpotlightModal 打开 → 输入 → ↑↓ → aria-activedescendant / aria-selected 同步 → Enter 直达 → Esc 关闭；
 *  - G7：选中行触发 scrollIntoView({ block: 'nearest' })；
 *  - G7：Spotlight 系统指令含可达的 cmd-pwa-guide 跳转 /offline#home-guide；
 *  - G7：PwaHomeGuide 点击复制后卸载清理定时器（不泄漏 setTimeout）；
 *  - G7：/api/hub/scenes 失败（503）后进入负缓存冷却，冷却期内重开不重复请求，到期后可重试。
 */
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

afterAll(() => {
  vi.resetModules()
})

const hoisted = vi.hoisted(() => ({
  routerPush: vi.fn(),
  query: 'PPT',
  setQuery: vi.fn((next: string) => {
    hoisted.query = next
  }),
  selectedIndex: 0,
  setSelectedIndex: vi.fn((next: number | ((prev: number) => number)) => {
    hoisted.selectedIndex = typeof next === 'function' ? next(hoisted.selectedIndex) : next
  }),
  moveSelection: vi.fn((delta: number, total: number) => {
    if (total <= 0) return
    hoisted.selectedIndex = (hoisted.selectedIndex + delta + total) % total
  }),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: hoisted.routerPush, replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/',
}))

vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _prefetch, ...rest }: { href: string; children?: ReactNode; prefetch?: boolean; [k: string]: unknown }) =>
    createElement('a', { href, ...rest }, children),
}))

vi.mock('next/dynamic', () => ({
  default: () => function DynamicStub() {
    return null
  },
}))

vi.mock('@/hooks/use-unified-omnibar', () => ({
  useUnifiedOmnibar: () => ({
    query: hoisted.query,
    setQuery: hoisted.setQuery,
    loading: false,
    hits: [],
    pluginHits: null,
    videoHits: [],
    totalVideoCount: 0,
    suggestions: [],
    sitesUnavailable: false,
    semanticUnavailable: false,
    pluginFailed: false,
    pluginSemanticFallback: false,
    recent: [],
    recentVisits: [],
    confirmClearRecent: false,
    selectedIndex: hoisted.selectedIndex,
    setSelectedIndex: hoisted.setSelectedIndex,
    moveSelection: hoisted.moveSelection,
    nocorrectQuery: '',
    setNocorrectQuery: vi.fn(),
    rankedHits: { exact: [], keyword: [], related: [], ordered: [] },
    didYouMean: null,
    correction: null,
    mode: { isCommandMode: false, isAiMode: false, cleanCmd: '', cleanAiPrompt: '', geekTool: null },
    quicklink: { match: { kind: 'none' }, active: false, offset: 0 },
    deleteRecent: vi.fn(),
    clearRecent: vi.fn(),
    applySuggestion: vi.fn(),
  }),
}))

vi.mock('@/hooks/useFavorites', () => ({
  useFavorites: () => ({ items: [], recordOpened: vi.fn() }),
}))

import { HomeTaskCapsuleHub } from '@/components/home-task-capsule-hub'
import { HOME_TASK_SELECT_EVENT } from '@/lib/home-task-capsules'
import { SpotlightModal } from '@/components/search/spotlight-modal'
import { buildSpotlightSystemCommands } from '@/components/search/omnibar-extensions'
import { PwaHomeGuide } from '@/components/pwa-home-guide'
import { SCENES_FAILURE_COOLDOWN_MS } from '@/lib/search/spotlight-quick-jumps'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const SpotlightModalView = SpotlightModal as (props: { initialOpen?: boolean }) => ReactNode

function mount(node: ReactNode): { container: HTMLDivElement; root: Root; rerender: (next: ReactNode) => void; unmount: () => void } {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(node)
  })
  return {
    container,
    root,
    rerender: (next: ReactNode) => {
      act(() => {
        root.render(next)
      })
    },
    unmount: () => {
      act(() => {
        root.unmount()
      })
      container.remove()
    },
  }
}

describe('A6 返修行为级守卫（G1 / G6 / G7）', () => {
  beforeEach(() => {
    hoisted.routerPush.mockClear()
    hoisted.query = 'PPT'
    hoisted.selectedIndex = 0
    hoisted.setQuery.mockClear()
    hoisted.setSelectedIndex.mockClear()
    hoisted.moveSelection.mockClear()
    window.history.replaceState(null, '', '/')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    document.body.innerHTML = ''
  })

  it('G1：HomeTaskCapsuleHub 同页派发 HOME_TASK_SELECT_EVENT 与 popstate 立即切换激活任务标签', () => {
    const view = mount(createElement(HomeTaskCapsuleHub, { totalCategories: 19 }))
    const tabByLabel = (label: string) =>
      Array.from(view.container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((el) =>
        el.textContent?.includes(label),
      )

    expect(tabByLabel('精选')?.getAttribute('aria-selected')).toBe('true')

    act(() => {
      window.history.replaceState(null, '', '/?task=ppt')
      window.dispatchEvent(new CustomEvent(HOME_TASK_SELECT_EVENT, { detail: { taskId: 'ppt' } }))
    })
    expect(tabByLabel('做PPT')?.getAttribute('aria-selected')).toBe('true')
    expect(tabByLabel('精选')?.getAttribute('aria-selected')).toBe('false')

    act(() => {
      window.history.replaceState(null, '', '/?task=express')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(tabByLabel('查快递')?.getAttribute('aria-selected')).toBe('true')
    view.unmount()
  })

  it('G6/G7：Spotlight 键盘旅程（ArrowDown → ArrowUp → Enter 同页切换任务 → Esc）+ ARIA + scrollIntoView', async () => {
    const scrollIntoViewMock = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoViewMock

    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          ok: true,
          scenes: [{ id: 'make-ppt', title: '做一份 PPT', description: '大纲到排版', siteCount: 12, stepCount: 4 }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    const taskSelectEvents: string[] = []
    const onTaskEvent = (e: Event) => {
      const id = (e as CustomEvent<{ taskId?: string }>).detail?.taskId
      if (id) taskSelectEvents.push(id)
    }
    window.addEventListener(HOME_TASK_SELECT_EVENT, onTaskEvent)

    const view = mount(createElement(SpotlightModalView, { initialOpen: true }))
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    const input = view.container.querySelector<HTMLInputElement>('input[role="combobox"]')
    expect(input).not.toBeNull()
    expect(input!.getAttribute('aria-expanded')).toBe('true')
    expect(input!.getAttribute('aria-controls')).toBe('spotlight-quickjump-listbox')
    expect(input!.getAttribute('aria-activedescendant')).toBe('spotlight-option-0')

    const options = Array.from(view.container.querySelectorAll<HTMLElement>('#spotlight-quickjump-listbox [role="option"]'))
    expect(options.length).toBeGreaterThanOrEqual(2)
    expect(options[0]!.getAttribute('aria-selected')).toBe('true')

    const dialog = view.container.querySelector<HTMLElement>('[role="dialog"]')!
    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    })
    view.rerender(createElement(SpotlightModalView, { initialOpen: true }))
    expect(hoisted.selectedIndex).toBe(1)
    expect(view.container.querySelector('input[role="combobox"]')?.getAttribute('aria-activedescendant')).toBe('spotlight-option-1')
    expect(view.container.querySelector('#spotlight-option-1')?.getAttribute('aria-selected')).toBe('true')
    expect(scrollIntoViewMock).toHaveBeenCalledWith({ block: 'nearest' })

    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }))
    })
    view.rerender(createElement(SpotlightModalView, { initialOpen: true }))
    expect(hoisted.selectedIndex).toBe(0)

    // Enter on row 0 (task: 做PPT) while on '/' must dispatch HOME_TASK_SELECT_EVENT and close modal
    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(taskSelectEvents).toEqual(['ppt'])
    expect(window.location.search).toContain('task=ppt')
    expect(view.container.querySelector('[role="dialog"]')).toBeNull()

    // Reopen via event then verify Escape closes
    act(() => {
      window.dispatchEvent(new CustomEvent('open-spotlight'))
    })
    expect(view.container.querySelector('[role="dialog"]')).not.toBeNull()
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(view.container.querySelector('[role="dialog"]')).toBeNull()

    window.removeEventListener(HOME_TASK_SELECT_EVENT, onTaskEvent)
    view.unmount()
  })

  it('G7：/api/hub/scenes 失败（503）后负缓存冷却，冷却期内重开不重复请求，到期后重试', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse('2026-12-26T09:30:00+08:00'))
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ error: 'unavailable' }), { status: 503, headers: { 'content-type': 'application/json' } }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const view = mount(createElement(SpotlightModalView, { initialOpen: true }))
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Close & immediately reopen within cooldown -> must NOT refetch
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    act(() => {
      window.dispatchEvent(new CustomEvent('open-spotlight'))
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Advance past cooldown -> close & reopen -> retries once
    act(() => {
      vi.advanceTimersByTime(SCENES_FAILURE_COOLDOWN_MS + 1000)
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    act(() => {
      window.dispatchEvent(new CustomEvent('open-spotlight'))
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    view.unmount()
  })

  it('G7：PwaHomeGuide 复制网址定时器在卸载时被清理', async () => {
    const clearSpy = vi.spyOn(window, 'clearTimeout')
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn(async () => undefined) },
    })

    const view = mount(createElement(PwaHomeGuide))
    const btn = view.container.querySelector<HTMLButtonElement>('[data-testid="pwa-home-guide-copy"]')!
    await act(async () => {
      btn.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(btn.textContent).toContain('已复制网址')
    const callsBeforeUnmount = clearSpy.mock.calls.length
    view.unmount()
    expect(clearSpy.mock.calls.length).toBeGreaterThan(callsBeforeUnmount)
  })

  it('G7：Spotlight 系统指令提供常驻可达的 PWA 设主页/新标签页引导入口', () => {
    const close = vi.fn()
    const navigate = vi.fn()
    const commands = buildSpotlightSystemCommands({
      close,
      setQuery: vi.fn(),
      navigate,
      openHealthAudit: vi.fn(),
      openStarMap: vi.fn(),
      openAirdrop: vi.fn(),
      openCopilot: vi.fn(),
      modKey: '⌘',
      toastSuccess: vi.fn(),
    })
    const cmd = commands.find((c) => c.id === 'cmd-pwa-guide')
    expect(cmd).toBeDefined()
    cmd!.handler()
    expect(close).toHaveBeenCalledTimes(1)
    expect(navigate).toHaveBeenCalledWith('/offline#home-guide')
  })
})
