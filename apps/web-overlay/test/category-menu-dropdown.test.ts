import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { CategoryMenuDropdown } from '../src/components/category-menu-dropdown'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..', 'web-overlay')
const readOverlay = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')

describe('CategoryMenuDropdown（菜单栏方案 A：右端固定「全部 ▾」）', () => {
  it('SSR 渲染触发器：44px 触控高度、aria-haspopup=menu、0px 直角与文案', () => {
    const html = renderToString(
      createElement(CategoryMenuDropdown, {
        items: [
          { id: 'ai', label: 'AI 工具', count: 1019, group: '全部分类' },
          { id: 'design', label: '设计与创意', count: 105, group: '全部分类' },
        ],
        activeId: 'ai',
        onSelect: () => {},
        triggerLabel: '全部',
      }),
    )
    expect(html).toContain('aria-haspopup="menu"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('min-h-11')
    expect(html).toContain('rounded-none')
    expect(html).toContain('全部')
  })

  it('hidden 或空条目时不渲染占位按钮', () => {
    expect(
      renderToString(createElement(CategoryMenuDropdown, { items: [], onSelect: () => {} })),
    ).toBe('')
    expect(
      renderToString(
        createElement(CategoryMenuDropdown, {
          items: [{ id: 'a', label: 'A' }],
          onSelect: () => {},
          hidden: true,
        }),
      ),
    ).toBe('')
  })

  it('已接入 category-quick-jump-bar（手机+平板可见、DIY 编辑态隐藏）与 navigation-category-section 二级轨', () => {
    const src = readOverlay('src/components/category-menu-dropdown.tsx')
    expect(src).toContain("e.key === 'Escape'")
    expect(src).toContain("e.key === 'ArrowDown'")
    expect(src).toContain("pointerdown")
    expect(src).toContain('aria-current={isActive ? \'true\' : undefined}')
    expect(src).toContain('z-50')

    const jump = readOverlay('src/components/category-quick-jump-bar.tsx')
    expect(jump).toContain('<CategoryMenuDropdown')
    expect(jump).toContain('activeId={activeId}')
    expect(jump).toContain('hidden={isEditingLayout}')

    const content = readOverlay('src/components/navigation-content.tsx')
    expect(content).toContain('className="block lg:hidden"')
    expect(content).toContain('isEditingLayout={isEditingLayout}')

    const sec = readOverlay('src/components/navigation-category-section.tsx')
    expect(sec).toContain('<CategoryMenuDropdown')
    expect(sec).toContain('hidden={isEditingLayout}')
  })
})
