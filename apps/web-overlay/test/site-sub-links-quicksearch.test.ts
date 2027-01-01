// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getEnhancedSiteData } from '../../../packages/core/src/ecosystem.ts'
import { SiteSubLinks } from '../src/components/site-sub-links'
import type { SiteSubLink } from '../src/lib/site-sub-links'

const google = getEnhancedSiteData('https://www.google.com/').actions ?? []
const docs = 'docs.google.com'
const office = '办公与创作'
let root: Root
let host: HTMLDivElement

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

function mount(actions: SiteSubLink[] = google) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', (media: string) => ({ matches: media === '(max-width: 639px)' }))
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  act(() => root.render(createElement(SiteSubLinks, {
    siteTitle: 'Google', template: 'ecosystem', actions, externalRel: 'noopener noreferrer',
  })))
  const toggle = host.querySelector<HTMLButtonElement>('[data-sub-links-wall] + button')!
  act(() => toggle.click())
  const input = host.querySelector<HTMLInputElement>('input[type=search]')!
  const wall = host.querySelector<HTMLElement>('[data-sub-links-wall]')!
  const headings = () => Array.from(wall.querySelectorAll('h3'))
  const button = (name: string) => headings().find(h => h.textContent?.startsWith(name))!.querySelector('button')!
  // jsdom 不做布局；这里只读窄屏实际 DOM 的两种折叠标记，最终可见性与 Tab 顺序由浏览器验。
  const shown = (el: Element) => !el.matches('.sl-c, .sl-mc, [hidden], [aria-hidden="true"]')
  const hosts = () => Array.from(wall.querySelectorAll<HTMLAnchorElement>('a[data-host]'))
    .filter(shown).map(a => a.dataset.host)
  const titles = () => headings().filter(shown).map(h => h.textContent)
  const state = () => ({ hosts: hosts(), titles: titles(), current: host.querySelector('[aria-current]')?.textContent })
  const search = (value: string) => {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe(value)
  }
  return { input, button, hosts, titles, search, state, wall }
}

describe('L 档子站速搜：匹配直显，退出还原用户选择', () => {
  it.each([0, 1, 2])('窄屏第二组切换 %i 次后，搜索只显示 Docs，清空后仍可一击切换', clicks => {
    const { input, button, search, state, hosts, titles } = mount()
    const officeButton = () => button(office)
    expect(officeButton().getAttribute('aria-expanded')).toBe('false')
    for (let i = 0; i < clicks; i++) {
      act(() => officeButton().click())
      expect(officeButton().getAttribute('aria-expanded')).toBe(String(i === 0))
    }
    const open = clicks === 1
    const before = state()
    expect(before.hosts).toHaveLength(open ? 24 : 8)
    expect(before.hosts.includes(docs)).toBe(open)
    input.focus()
    search(' DOCS.GOOGLE.COM ')
    expect(hosts()).toEqual([docs])
    expect(officeButton().getAttribute('aria-expanded')).toBe('true')
    expect(officeButton().disabled).toBe(true)
    expect(titles()).toEqual(['办公与创作 · 匹配 1 个'])
    act(() => officeButton().click())
    expect(hosts()).toEqual([docs])
    search('')
    expect(state()).toEqual(before)
    expect(officeButton().disabled).toBe(false)
    expect(officeButton().getAttribute('aria-expanded')).toBe(String(open))
    act(() => officeButton().click())
    expect(hosts().includes(docs)).toBe(!open)
  })

  it('换词同步跨组结果、无命中不留可操作的标题，空白恢复含当前分类的原状态', () => {
    const { input, button, hosts, titles, state, search, wall } = mount()
    vi.stubGlobal('requestAnimationFrame', () => 0) // jsdom 无滚动布局
    act(() => host.querySelector<HTMLButtonElement>('[data-sub-links-pill="常用"]')!.click())
    const before = state()
    expect(before.current).toBe('常用 8')
    expect(button('AI与研究').getAttribute('aria-expanded')).toBe('false')
    input.focus()
    search('gemini.google.com')
    expect(hosts()).toEqual(['gemini.google.com'])
    expect(button('AI与研究').getAttribute('aria-expanded')).toBe('true')
    search('youtube.com')
    expect(hosts().sort()).toEqual(['music.youtube.com', 'studio.youtube.com', 'youtube.com'])
    expect(titles()).toHaveLength(3)
    search('zz-no-hit-1829.invalid')
    expect(hosts()).toEqual([])
    expect(titles()).toEqual([])
    expect(wall.querySelector('button[aria-expanded="true"]')).toBeNull()
    expect(wall.querySelector('button:enabled:not([tabindex="-1"])')).toBeNull()
    search(docs)
    expect(hosts()).toEqual([docs])
    search('   ')
    expect(state()).toEqual(before)
  })

  it('按组匹配时组头与卡片同数，点击未命中的胶囊仍可清词并导航', () => {
    const { input, button, hosts, titles, search } = mount()
    vi.stubGlobal('requestAnimationFrame', () => 0)
    input.focus()
    search(office)
    expect(hosts()).toHaveLength(16)
    expect(titles()).toEqual(['办公与创作 · 匹配 16 个'])
    const pill = host.querySelector<HTMLButtonElement>('[data-sub-links-pill="AI与研究"]')!
    expect(pill.dataset.count).toBe('10')
    act(() => pill.click())
    expect(input.value).toBe('')
    expect(pill.getAttribute('aria-current')).toBe('location')
    expect(button('AI与研究').getAttribute('aria-expanded')).toBe('true')
    expect(button(office).getAttribute('aria-expanded')).toBe('false')
    expect(hosts()).toHaveLength(18)
  })

  it('非折叠墙按回退分组、名称、说明和用法命中时保留同一个文本标题', () => {
    const actions: SiteSubLink[] = Array.from({ length: 18 }, (_, i) => ({
      id: String(i), group: '常用', label: '入口', urlTemplate: 'https://example.org/' + i,
    }))
    actions.push({ id: 'docs', label: 'Writer', description: '在线文档', usage: '多人协作', urlTemplate: 'https://docs.google.com/' })
    const { input, hosts, titles, search, wall } = mount(actions)
    input.focus()
    for (const q of ['更多', 'WRITER', '在线文档', '多人协作']) {
      search(q)
      expect(hosts()).toEqual([docs])
      expect(titles()).toEqual(['更多 · 匹配 1 个'])
      expect(wall.querySelector('button')).toBeNull()
    }
  })
})
