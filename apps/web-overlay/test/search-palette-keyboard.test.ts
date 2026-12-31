// @vitest-environment jsdom
import { act, createElement, Fragment } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeSearchAiMode } from '@/lib/search-ai-mode'
import { ThemeProvider } from '@/components/theme-provider'
import { SearchPaletteInputBar, SearchPaletteModeHeader } from '@/components/search/search-palette-presentation'
import { useSearchPaletteController } from '@/hooks/use-search-palette-controller'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}))

afterAll(() => {
  vi.resetModules()
})

// 保留真实输入、控制器和页签，只隔离与键盘无关的网络请求和结果面板。
function Palette() {
  const c = useSearchPaletteController({})
  return createElement(Fragment, null,
    createElement(SearchPaletteInputBar, { c }),
    createElement(SearchPaletteModeHeader, { c }),
  )
}

describe('顶栏搜索键盘导航', () => {
  let root: Root
  let host: HTMLDivElement
  let input: HTMLInputElement

  beforeEach(async () => {
    // 上一例即便在 AI 模式中断也不能改变本例默认起点。
    writeSearchAiMode(false)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    vi.stubGlobal('fetch', async () => Response.json({ items: [] }))
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => root.render(createElement(ThemeProvider, { children: createElement(Palette) })))
    input = host.querySelector<HTMLInputElement>('input[type="search"][data-search-input]')!
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    writeSearchAiMode(false)
    vi.unstubAllGlobals()
  })

  function tab(options: KeyboardEventInit = {}) {
    const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true, ...options })
    act(() => { input.dispatchEvent(event) })
    return event.defaultPrevented
  }

  it('接管原生表单后仍然只有一个标有 data-search-input 的搜索框', async () => {
    await act(async () => input.focus())
    expect(host.querySelectorAll('input[type="search"]')).toHaveLength(1)
    expect(input.name).toBe('q')
  })

  it.each([false, true])('沿展示顺序循环四个模式并保留焦点，Shift=%s', async (shiftKey) => {
    await act(async () => input.focus())
    const tabs = [...host.querySelectorAll('[role="tab"]')]
    expect(tabs.map(t => t.textContent)).toEqual(['全站检索', '任务', 'AI 找站', '找相似'])
    const selected = () => tabs.filter(t => t.getAttribute('aria-selected') === 'true').map(t => t.textContent)
    expect(selected()).toEqual(['全站检索'])
    for (const i of shiftKey ? [3, 2, 1, 0] : [1, 2, 3, 0]) {
      expect(tab({ shiftKey })).toBe(true)
      expect(selected()).toEqual([tabs[i]!.textContent])
      expect(document.activeElement).toBe(input)
    }
  })

  it('面板未聚焦、输入法合成中及键码 229 均放行 Tab', async () => {
    expect(tab()).toBe(false)
    await act(async () => input.focus())
    expect(tab({ isComposing: true })).toBe(false)
    expect(tab({ keyCode: 229, shiftKey: true })).toBe(false)
    expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('全站检索')
  })
})
