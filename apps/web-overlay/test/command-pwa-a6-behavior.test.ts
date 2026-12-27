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
  rankedHits: { exact: [], keyword: [], related: [], ordered: [] } as {
    exact: unknown[]
    keyword: unknown[]
    related: unknown[]
    ordered: unknown[]
  },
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
    rankedHits: hoisted.rankedHits,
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
import { rankSearchHits } from '@/lib/search-rerank'
import { getModifierKey } from '@/lib/platform'
import { spotlightHotkeyHint, topSearchHotkeyHint, topSearchHotkeyMatches } from '@/lib/user-preferences'
import { KeyboardShortcutsDialog } from '@/components/keyboard-shortcuts-dialog'
import { BentoSearchBlock } from '@/components/diy/bento-block-widgets'
import type { LayoutBlock } from '@/lib/modular/workspace-layout-v2'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { HubSearchHit } from '@/lib/navhub-api/types'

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
    hoisted.rankedHits = { exact: [], keyword: [], related: [], ordered: [] }
    window.history.replaceState(null, '', '/')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    document.body.innerHTML = ''
  })

  it('G1：HomeTaskCapsuleHub 同页派发 HOME_TASK_SELECT_EVENT 与 popstate 立即切换激活任务标签并按需加载入口', async () => {
    const view = mount(createElement(HomeTaskCapsuleHub, { totalCategories: 19 }))
    const tabByLabel = (label: string) =>
      Array.from(view.container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((el) =>
        el.textContent?.includes(label),
      )

    expect(tabByLabel('精选')?.getAttribute('aria-selected')).toBe('true')

    await act(async () => {
      window.history.replaceState(null, '', '/?task=ppt')
      window.dispatchEvent(new CustomEvent(HOME_TASK_SELECT_EVENT, { detail: { taskId: 'ppt' } }))
      await Promise.resolve()
    })
    expect(tabByLabel('做PPT')?.getAttribute('aria-selected')).toBe('true')
    expect(tabByLabel('精选')?.getAttribute('aria-selected')).toBe('false')
    expect(view.container.querySelector('#home-task-capsule-panel')?.textContent).toContain('做PPT · 精选入口')

    await act(async () => {
      window.history.replaceState(null, '', '/?task=express')
      window.dispatchEvent(new PopStateEvent('popstate'))
      await Promise.resolve()
    })
    expect(tabByLabel('查快递')?.getAttribute('aria-selected')).toBe('true')
    expect(view.container.querySelector('#home-task-capsule-panel')?.textContent).toContain('顺丰速运')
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

  it('G2：HomeTaskCapsuleHub 命令面板按钮派发 open-spotlight 且按键提示与真实生效键一致', () => {
    const onOpenSpotlight = vi.fn()
    const onFocusSearch = vi.fn()
    window.addEventListener('open-spotlight', onOpenSpotlight)
    window.addEventListener('navhub:focus-search', onFocusSearch)

    const view = mount(createElement(HomeTaskCapsuleHub, { totalCategories: 19 }))
    const btn = view.container.querySelector<HTMLButtonElement>('[data-testid="hero-spotlight-trigger"]')
    expect(btn).not.toBeNull()
    const kbdText = btn!.querySelector('kbd')?.textContent?.trim()
    expect(kbdText).toBe(spotlightHotkeyHint('both', getModifierKey()))
    expect(kbdText).not.toBe('⌘K')

    act(() => {
      btn!.click()
    })
    expect(onOpenSpotlight).toHaveBeenCalledTimes(1)
    expect(onFocusSearch).toHaveBeenCalledTimes(0)

    window.removeEventListener('open-spotlight', onOpenSpotlight)
    window.removeEventListener('navhub:focus-search', onFocusSearch)
    view.unmount()
  })

  it('G3：/api/search 命中经 rankSearchHits 保留 actions，Spotlight 仅展开安全直达子站，无父站时不编造', async () => {
    const windowOpenSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true, scenes: [] }), { status: 200 })))

    const rawHits: HubSearchHit[] = [
      {
        siteId: 'nav-baidu',
        score: 1,
        contributions: { exact: { rank: 1, value: 1 } },
        site: {
          id: 'nav-baidu',
          title: '百度搜索',
          url: 'https://www.baidu.com',
          categoryId: 'cat-search',
          tags: [],
          status: 'active',
          actions: [
            { id: 'tieba', label: '百度贴吧', urlTemplate: 'https://tieba.baidu.com/', description: '兴趣主题社区与论坛' },
            { id: 'fanyi', label: '百度翻译', urlTemplate: 'https://fanyi.baidu.com/', description: '多语言翻译' },
            { id: 'search-tpl', label: '百度站内搜', urlTemplate: 'https://www.baidu.com/s?wd={q}' },
            { id: 'bad-url', label: '危险跳转', urlTemplate: 'javascript:alert(1)' },
          ],
        },
      },
    ]

    hoisted.query = '百度'
    const ranked = rankSearchHits(rawHits, '百度')
    expect(ranked.ordered[0]?.site?.actions?.length).toBe(4)
    hoisted.rankedHits = ranked

    const view = mount(createElement(SpotlightModalView, { initialOpen: true }))
    await act(async () => {
      await Promise.resolve()
    })
    const subsiteOptions = Array.from(view.container.querySelectorAll<HTMLElement>('#spotlight-quickjump-listbox [role="option"]'))
    const texts = subsiteOptions.map((el) => el.textContent ?? '')
    expect(texts.some((t) => t.includes('子站') && t.includes('百度贴吧') && t.includes('百度搜索'))).toBe(true)
    expect(texts.some((t) => t.includes('百度翻译'))).toBe(true)
    expect(texts.some((t) => t.includes('百度站内搜'))).toBe(false)
    expect(texts.some((t) => t.includes('危险跳转'))).toBe(false)

    act(() => {
      subsiteOptions.find((el) => el.textContent?.includes('百度贴吧'))!.click()
    })
    expect(windowOpenSpy).toHaveBeenCalledWith('https://tieba.baidu.com/', '_blank', 'noopener,noreferrer')
    view.unmount()

    // 无父站 actions 的独立子站命中：诚实降格，不编造子站行
    const standaloneHits: HubSearchHit[] = [
      {
        siteId: 'nav-fanyi',
        score: 1,
        contributions: { exact: { rank: 1, value: 1 } },
        site: {
          id: 'nav-fanyi',
          title: '百度翻译',
          url: 'https://fanyi.baidu.com/',
          categoryId: 'cat-tool',
          tags: [],
          status: 'active',
        },
      },
    ]
    hoisted.query = '百度翻译'
    hoisted.rankedHits = rankSearchHits(standaloneHits, '百度翻译')
    const view2 = mount(createElement(SpotlightModalView, { initialOpen: true }))
    await act(async () => {
      await Promise.resolve()
    })
    // 无父站 actions 的独立子站命中：诚实降格，不编造子站行（可能仍命中合法「翻译」任务胶囊）
    const view2Options = Array.from(view2.container.querySelectorAll<HTMLElement>('#spotlight-quickjump-listbox [role="option"]'))
    expect(view2Options.some((el) => (el.textContent ?? '').includes('子站'))).toBe(false)
    view2.unmount()
  })

  it('G2 同型收口：KeyboardShortcutsDialog 裸 / 不再派发 navhub:focus-search（单源归 Spotlight）', () => {
    const onFocusSearch = vi.fn()
    window.addEventListener('navhub:focus-search', onFocusSearch)

    const view = mount(createElement(KeyboardShortcutsDialog, { open: false, onOpenChange: vi.fn() }))
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true }))
    })
    expect(onFocusSearch).toHaveBeenCalledTimes(0)

    window.removeEventListener('navhub:focus-search', onFocusSearch)
    view.unmount()
  })

  it('G2 同型收口：BentoSearchBlock 与用户中心快捷键文案统一同源，无硬编码旧 ⌘K', () => {
    const block = { id: 'blk-search', type: 'search', x: 0, y: 0, w: 6, h: 2 } as LayoutBlock
    const view = mount(
      createElement(BentoSearchBlock, {
        block,
        isEditing: false,
        isSelected: false,
        isCompactOutline: false,
        totalCols: 12,
        onSelect: vi.fn(),
        onTriggerSearch: vi.fn(),
      }),
    )
    const expectedTopKey = topSearchHotkeyHint(getModifierKey())
    const kbdText = view.container.querySelector('kbd')?.textContent?.trim()
    expect(kbdText).toBe(expectedTopKey)
    expect(view.container.textContent).toContain(expectedTopKey)
    expect(view.container.textContent).not.toContain('⌘K')
    view.unmount()

    const overlayRoot = resolve(process.cwd(), 'apps/web-overlay/src/components')
    const entryGroups = readFileSync(resolve(overlayRoot, 'user-center/dashboard/entry-groups.tsx'), 'utf8')
    const settingsPanel = readFileSync(resolve(overlayRoot, 'user-center/settings-panel.tsx'), 'utf8')
    const bentoWidgets = readFileSync(resolve(overlayRoot, 'diy/bento-block-widgets.tsx'), 'utf8')

    expect(entryGroups).toContain('spotlightHotkeyHint(')
    expect(entryGroups).not.toContain("'⌘K /'")
    expect(entryGroups).not.toContain("'⌘K 或 /'")
    expect(entryGroups).not.toContain("'⌘K'")
    expect(settingsPanel).toContain('spotlightHotkeyHint(')
    expect(settingsPanel).toContain('topSearchHotkeyHint(')
    expect(settingsPanel).not.toContain('>⌘K 或 /<')
    expect(bentoWidgets).toContain('topSearchHotkeyHint(')
    expect(bentoWidgets).not.toContain('badge="⌘K"')
  })

  it('G2 同型收口：分类聚焦态与内联搜索徽章对齐单源偏好（排除 Ctrl+Shift+K 与裸 / 冲突）', () => {
    const mk = (overrides: Partial<KeyboardEvent>): KeyboardEvent =>
      ({ key: 'k', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...overrides }) as KeyboardEvent
    expect(topSearchHotkeyMatches(mk({ ctrlKey: true, key: 'k' }), 'both')).toBe(true)
    expect(topSearchHotkeyMatches(mk({ ctrlKey: true, key: 'k' }), 'mod+k')).toBe(true)
    expect(topSearchHotkeyMatches(mk({ ctrlKey: true, key: 'k' }), 'slash')).toBe(false)
    expect(topSearchHotkeyMatches(mk({ ctrlKey: true, shiftKey: true, key: 'K' }), 'both')).toBe(false)
    expect(topSearchHotkeyMatches(mk({ key: '/' }), 'both')).toBe(false)

    const componentsRoot = resolve(process.cwd(), 'apps/web-overlay/src/components')
    const navContent = readFileSync(resolve(componentsRoot, 'navigation-content.tsx'), 'utf8')
    expect(navContent).toContain('!e.isComposing && focusedCategoryId && !focusedQuickDrawerOpen && !inEditable && topSearchHotkeyMatches(e, shortcutMode)')
    expect(navContent).not.toContain("e.key === '/' && !e.shiftKey")

    const palettePres = readFileSync(resolve(componentsRoot, 'search/search-palette-presentation.tsx'), 'utf8')
    expect(palettePres).toContain("preferences.spotlightShortcut !== 'slash'")
    expect(palettePres).toContain("preferences.spotlightShortcut !== 'mod+k'")
    expect(palettePres).toContain('topSearchHotkeyHint(modKey)')
    expect(palettePres).not.toContain('title="按 ⌘K / Ctrl+K 聚焦搜索框"')
  })
})
