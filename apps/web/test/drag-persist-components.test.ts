/**
 * §4.2 拖拽单栈组件真渲染（renderToString，node 环境既有做法）：
 *  - DiyCssGrid：CSS 网格流式放置，列数随宽（SSR 宽 0 → xs 档）、
 *    超宽钳到当前列数、行高/间距与旧 RGL 口径一致；
 *  - AdminSortableList：行可聚焦、读屏说明带序号、renderItem 收到
 *    非拖拽态；applyIndexMove 夹取边界；
 *  - NavigationList：把 AdminSortableList 与 NavigationCard 拼起来，
 *    首行不给「移到顶部」、末行不给「移到底部」。
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import { createElement, type ReactNode } from 'react'
import { renderToString } from 'react-dom/server'
// mock 卫生（mock-hygiene 守卫）：跨模块 vi.mock 的模块缓存须在文件结束时清掉，防 isolate:false 下跨文件驻留
afterAll(() => {
  vi.resetModules()
})

// NavigationCard 用 useRouter 做卡内跳转：node 渲染没有 app router，
// 给一个最小替身（只记录 push 调用面，渲染路径不触发）。
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, back: () => {} }),
  usePathname: () => '/admin/navigation',
  useSearchParams: () => new URLSearchParams(),
}))
import { DiyCssGrid } from '../src/components/diy/diy-css-grid'
import { GRID_COLS_BY_BREAKPOINT, GRID_MARGIN_PX, GRID_ROW_HEIGHT_PX } from '../src/lib/modular/grid-layout'
import {
  AdminSortableList,
  applyIndexMove,
  type AdminSortableListProps,
} from '../src/app/admin/navigation/components/AdminSortableList'
import { NavigationList, type NavigationListProps } from '../src/app/admin/navigation/components/NavigationList.impl'
import type { NavigationItem } from '../src/types/navigation'

describe('DiyCssGrid：CSS 网格流式放置', () => {
  it('按顺序渲染，超宽钳到 xs 列数，行高/间距与旧口径一致', () => {
    const widgets = [
      { id: 'w1', colSpan: 99, rowSpan: 2 },
      { id: 'w2', colSpan: 1, rowSpan: 99 },
    ]
    const html = renderToString(
      createElement(DiyCssGrid, {
        widgets,
        renderItem: (w: { id: string }) => createElement('span', null, `item-${w.id}`),
      }),
    )
    expect(html).toContain('item-w1')
    expect(html).toContain('item-w2')
    expect(html.indexOf('item-w1')).toBeLessThan(html.indexOf('item-w2'))
    // SSR 宽 0 → xs 档列数；w1 的 99 列被钳到 xs 列数，w2 行跨钳到上限 6
    expect(html).toContain(`repeat(${GRID_COLS_BY_BREAKPOINT.xs}, minmax(0, 1fr))`)
    expect(html).toContain(`grid-column:span ${GRID_COLS_BY_BREAKPOINT.xs}`)
    expect(html).toContain('grid-row:span 6')
    expect(html).toContain(`grid-auto-rows:${GRID_ROW_HEIGHT_PX}px`)
    expect(html).toContain(`gap:${GRID_MARGIN_PX}px`)
    expect(html).toContain('grid-auto-flow:row')
  })

  it('空看板渲染空网格不崩', () => {
    const html = renderToString(createElement(DiyCssGrid, { widgets: [], renderItem: () => null }))
    expect(html).toContain('display:grid')
  })
})

describe('AdminSortableList：行语义与索引移动', () => {
  it('行可聚焦、读屏说明带序号与键位，renderItem 收到非拖拽态', () => {
    const items = [
      { id: 'a', title: '甲' },
      { id: 'b', title: '乙' },
    ]
    const states: Array<{ isDragging: boolean; isDropTarget: boolean }> = []
    const props: AdminSortableListProps<{ id: string; title: string }> = {
      items,
      getId: (i) => i.id,
      onReorder: () => {},
      itemLabel: '导航项',
      renderItem: (i, _idx, state) => {
        states.push(state)
        return createElement('span', null, i.title)
      },
    }
    const List = AdminSortableList as (p: AdminSortableListProps<{ id: string; title: string }>) => ReactNode
    const html = renderToString(createElement(List, props))
    expect(html).toContain('甲')
    expect(html).toContain('乙')
    expect(html).toContain('导航项第 1 项')
    expect(html).toContain('导航项第 2 项')
    expect(html).toContain('按空格开始拖拽')
    expect(html).toContain('tabindex="0"')
    expect(states).toEqual([
      { isDragging: false, isDropTarget: false },
      { isDragging: false, isDropTarget: false },
    ])
  })

  it('applyIndexMove：目标夹取到合法槽位，源越界原样返回新数组', () => {
    expect(applyIndexMove(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a'])
    expect(applyIndexMove(['a', 'b', 'c'], 2, 99)).toEqual(['a', 'b', 'c'])
    expect(applyIndexMove(['a', 'b', 'c'], 1, -5)).toEqual(['b', 'a', 'c'])
    const src = ['a', 'b']
    const out = applyIndexMove(src, 9, 0)
    expect(out).toEqual(['a', 'b'])
    expect(out).not.toBe(src)
  })
})

describe('NavigationList：首末行移动按钮显隐', () => {
  it('三项时首行无「移到顶部」、末行无「移到底部」、中间行都有', () => {
    const items = [
      { id: 'n1', title: '一' },
      { id: 'n2', title: '二' },
      { id: 'n3', title: '三' },
    ] as unknown as NavigationItem[]
    const props: NavigationListProps = {
      items,
      onReorder: () => {},
      onUpdate: () => {},
      onMoveToTop: () => {},
      onMoveToBottom: () => {},
    }
    const html = renderToString(createElement(NavigationList, props))
    expect(html).toContain('一')
    expect(html).toContain('三')
    // 置顶/置底按钮的 aria-label：首行无置顶、末行无置底、中间行都有
    expect(html.split('aria-label="置顶"').length - 1).toBe(2)
    expect(html.split('aria-label="置底"').length - 1).toBe(2)
  })
})
