/**
 * 卡片编辑层行为守卫（Wave 2 §2.2 卡片分层，PR #607）。
 *
 * 分层把编辑专属渲染（胶囊/拖拽手柄/⋯ 菜单移动）从 navigation-card
 * 搬到 site-card-edit-tier.tsx，只在编辑态动态加载。原有守卫
 * （card-tiering-guard.test.ts）只钉源码形态，编辑层 227 行零行为覆盖，
 * patch 覆盖率门禁因此判红。本文件用真实渲染 + 真实回调补行为覆盖：
 *  - 编辑胶囊：合并提示、选中按钮、Bento 尺寸切换、隐藏按钮、⋯ 菜单接线；
 *  - 菜单移动四方向：onMoveCard 参数与播报文案的位置计算；
 *  - 非编辑态拖拽手柄：showDragHandle 时渲染、aria 指向拖拽说明；
 *  - EditableSiteCard：编辑态判定（prop ?? isDraggable）、DIY 选中合并、
 *    本地 renderDragControls 的手柄+菜单双渲染；
 *  - bentoSpanGridClass：异形卡网格类三档（迁入 diy-drag.ts 的纯函数）。
 *
 * 仓库 vitest 是 node 环境：renderToString 做服务端渲染断言；按钮回调
 * 通过遍历 React 元素树取 props.onClick 真实调用（不是源码字符串断言）。
 * DiyCardMenu 本体是 dynamic 懒加载、SiteCardBody 在 navigation-card
 * 已有覆盖，这里用桩隔离，只测编辑层自己的接线。
 */
import { createElement, type ReactElement, type ReactNode } from 'react'
import { renderToString } from 'react-dom/server'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
// mock 卫生（mock-hygiene 守卫）：跨模块 vi.mock 的模块缓存须在文件结束时清掉，防 isolate:false 下跨文件驻留
afterAll(() => {
  vi.resetModules()
})


import type { NavigationSubItem } from '@/types/navigation'
import type { SiteItemController, UseSiteItemControllerParams } from '@/components/site-item-shell'

const hoisted = vi.hoisted(() => ({
  toast: vi.fn(),
  menuProps: null as Record<string, unknown> | null,
  bodyProps: null as Record<string, unknown> | null,
}))

vi.mock('@/components/ui/use-toast', () => ({ toast: hoisted.toast }))

vi.mock('next/dynamic', () => ({
  default: () =>
    function DiyCardMenuStub(props: Record<string, unknown>) {
      hoisted.menuProps = props
      return createElement(
        'button',
        { type: 'button', 'data-testid': 'diy-card-menu', 'data-title': String(props.title ?? '') },
        '菜单',
      )
    },
}))

vi.mock('@/components/navigation-card', () => ({
  SiteCardBody: (props: Record<string, unknown>) => {
    hoisted.bodyProps = props
    const renderDragControls = props.renderDragControls as
      | ((sizeClass: string) => ReactNode)
      | undefined
    return createElement(
      'div',
      { 'data-testid': 'site-card-body' },
      renderDragControls ? renderDragControls('h-6 w-6') : null,
    )
  },
}))

import { EditableSiteCard, useEditableSiteItemController } from '@/components/site-card-edit-tier'
import { DiyDragHandleContext } from '@/components/diy/diy-drag-context'
import { DIY_DRAG_INSTRUCTIONS_ID, bentoSpanGridClass } from '@/lib/modular/diy-drag'

const item: NavigationSubItem = {
  id: 'site-1',
  title: '示例站点',
  href: 'https://example.com/',
  enabled: true,
}

const dragHandleRef = () => {}

function fakeEvent() {
  return { preventDefault: vi.fn(), stopPropagation: vi.fn() }
}

/** 在 React 元素树里按 data-testid 找元素（遍历 props.children） */
function findByTestId(node: ReactNode, testId: string): ReactElement | null {
  if (node == null || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findByTestId(child, testId)
      if (hit) return hit
    }
    return null
  }
  const el = node as ReactElement<{ 'data-testid'?: string; children?: ReactNode }>
  if (el.props?.['data-testid'] === testId) return el
  return findByTestId(el.props?.children, testId)
}

function click(node: ReactNode, testId: string) {
  const el = findByTestId(node, testId)
  expect(el, `找不到 data-testid=${testId}`).not.toBeNull()
  const onClick = (el!.props as { onClick?: (e: unknown) => void }).onClick
  expect(onClick, `${testId} 缺 onClick`).toBeTypeOf('function')
  const e = fakeEvent()
  onClick!(e)
  return e
}

let captured: SiteItemController | null = null

function Probe({ params }: { params: UseSiteItemControllerParams }) {
  // 测试探针：SSR 无 effect 可用，渲染期捕获控制器是唯一取法（同 crdt-roaming-sync 先例）
  // eslint-disable-next-line react-hooks/globals
  captured = useEditableSiteItemController(params)
  return createElement(
    'div',
    null,
    captured.renderEditCapsule(),
    captured.renderDragControls('h-6 w-6'),
  )
}

function renderProbe(params: UseSiteItemControllerParams, withHandle = false) {
  captured = null
  const tree = withHandle
    ? createElement(
        DiyDragHandleContext.Provider,
        { value: dragHandleRef },
        createElement(Probe, { params }),
      )
    : createElement(Probe, { params })
  const html = renderToString(tree)
  expect(captured).not.toBeNull()
  return { html, controller: captured! }
}

beforeEach(() => {
  hoisted.toast.mockClear()
  hoisted.menuProps = null
  hoisted.bodyProps = null
})

describe('编辑胶囊（renderEditCapsule）', () => {
  it('编辑态全量胶囊：合并提示、选中、Bento 尺寸、菜单、隐藏都在', () => {
    const onDiySelectClick = vi.fn()
    const onChangeBentoSpan = vi.fn()
    const onMoveCard = vi.fn()
    const { html, controller } = renderProbe({
      item,
      isDraggable: true,
      isEditingLayout: true,
      isMergeTarget: true,
      isDiySelected: true,
      onDiySelectClick,
      onChangeBentoSpan,
      onMoveCard,
      bentoSpan: '2x1',
      cardIndex: 1,
      cardTotal: 4,
      sourceCategoryId: 'cat-1',
    })
    expect(html).toContain('松手合并为文件夹')
    expect(html).toContain('data-testid="card-action-select"')
    expect(html).toContain('aria-pressed="true"')
    expect(html).toContain('取消选中：示例站点')
    expect(html).toContain('data-testid="card-span-2x1"')
    expect(html).toContain('data-testid="diy-card-menu"')
    expect(html).toContain('data-testid="card-action-hide"')
    expect(html).toContain('隐藏站点：示例站点')
    // 编辑态控制器口径：拖拽手柄不渲染（整卡拖拽承担）
    expect(html).not.toContain('data-diy-drag-handle')

    const capsule = controller.renderEditCapsule()
    const selectEvent = click(capsule, 'card-action-select')
    expect(selectEvent.preventDefault).toHaveBeenCalled()
    expect(onDiySelectClick).toHaveBeenCalledWith(expect.anything(), 'site-1', 'cat-1')

    click(capsule, 'card-span-2x2')
    expect(onChangeBentoSpan).toHaveBeenCalledWith('2x2', 'site-1', 'cat-1', '示例站点')

    click(capsule, 'card-action-hide')
    expect(hoisted.toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: expect.stringContaining('已隐藏站点「示例站点」') }),
    )
  })

  it('编辑态无可选回调：只剩隐藏按钮，无合并提示', () => {
    const { html } = renderProbe({ item, isDraggable: true, isEditingLayout: true })
    expect(html).toContain('data-diy-card-capsule="true"')
    expect(html).toContain('data-testid="card-action-hide"')
    expect(html).not.toContain('松手合并为文件夹')
    expect(html).not.toContain('card-action-select')
    expect(html).not.toContain('card-span-')
    expect(html).not.toContain('diy-card-menu')
  })

  it('未选中态选中按钮文案为「选中站点」', () => {
    const { html } = renderProbe({
      item,
      isDraggable: true,
      isEditingLayout: true,
      isDiySelected: false,
      onDiySelectClick: vi.fn(),
    })
    expect(html).toContain('选中站点：示例站点')
    expect(html).toContain('aria-pressed="false"')
  })

  it('非编辑态胶囊为 null', () => {
    const { html, controller } = renderProbe({ item, isDraggable: false, isEditingLayout: false })
    expect(controller.renderEditCapsule()).toBeNull()
    expect(html).not.toContain('data-diy-card-capsule')
  })
})

describe('菜单移动播报（handleMenuMove）', () => {
  it('四方向：onMoveCard 参数与「第几个」位置计算逐字一致', () => {
    const onMoveCard = vi.fn()
    const { controller } = renderProbe({
      item,
      isDraggable: true,
      isEditingLayout: true,
      onMoveCard,
      cardIndex: 2,
      cardTotal: 5,
    })
    controller.handleMenuMove('up')
    expect(onMoveCard).toHaveBeenLastCalledWith('site-1', 'up')
    expect(hoisted.toast).toHaveBeenLastCalledWith({
      title: '已将「示例站点」上移，现在是第 2 个，共 5 个',
    })
    controller.handleMenuMove('down')
    expect(onMoveCard).toHaveBeenLastCalledWith('site-1', 'down')
    expect(hoisted.toast).toHaveBeenLastCalledWith({
      title: '已将「示例站点」下移，现在是第 4 个，共 5 个',
    })
    controller.handleMenuMove('top')
    expect(hoisted.toast).toHaveBeenLastCalledWith({
      title: '已将「示例站点」移到顶部，现在是第 1 个，共 5 个',
    })
    controller.handleMenuMove('bottom')
    expect(hoisted.toast).toHaveBeenLastCalledWith({
      title: '已将「示例站点」移到末尾，现在是第 5 个，共 5 个',
    })
  })

  it('胶囊菜单接线：onMove/onCopy/onDelete 都落到控制器', async () => {
    const onMoveCard = vi.fn()
    renderProbe({
      item,
      isDraggable: true,
      isEditingLayout: true,
      onMoveCard,
      cardIndex: 0,
      cardTotal: 3,
    })
    expect(hoisted.menuProps).not.toBeNull()
    expect(hoisted.menuProps!.title).toBe('示例站点')
    expect(hoisted.menuProps!.index).toBe(0)
    expect(hoisted.menuProps!.total).toBe(3)
    ;(hoisted.menuProps!.onMove as (d: string) => void)('down')
    expect(onMoveCard).toHaveBeenCalledWith('site-1', 'down')
    ;(hoisted.menuProps!.onDelete as () => void)()
    expect(hoisted.toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: expect.stringContaining('已隐藏站点') }),
    )
    await (hoisted.menuProps!.onCopy as () => Promise<void>)()
  })
})

describe('非编辑态拖拽手柄（renderDragControls）', () => {
  it('可拖且有手柄 ref：渲染手柄，aria 指向拖拽说明', () => {
    const { html } = renderProbe({ item, isDraggable: true, isEditingLayout: false }, true)
    expect(html).toContain('data-diy-drag-handle')
    expect(html).toContain('拖动排序：示例站点')
    expect(html).toContain(`aria-describedby="${DIY_DRAG_INSTRUCTIONS_ID}"`)
  })

  it('无手柄 ref：不渲染手柄', () => {
    const { html } = renderProbe({ item, isDraggable: true, isEditingLayout: false })
    expect(html).not.toContain('data-diy-drag-handle')
  })
})

describe('EditableSiteCard 接线', () => {
  it('编辑态：SiteCardBody 收到控制器与合并态，手柄+菜单双渲染', () => {
    const onMoveCard = vi.fn()
    const html = renderToString(
      createElement(
        DiyDragHandleContext.Provider,
        { value: dragHandleRef },
        createElement(EditableSiteCard, {
          item,
          isDraggable: true,
          isEditingLayout: true,
          isDiySelected: true,
          onMoveCard,
          cardIndex: 1,
          cardTotal: 3,
        }),
      ),
    )
    expect(html).toContain('data-testid="site-card-body"')
    expect(html).toContain('data-diy-drag-handle')
    expect(html).toContain('data-testid="diy-card-menu"')
    expect(hoisted.bodyProps).not.toBeNull()
    expect(hoisted.bodyProps!.isDiySelected).toBe(true)
    expect(hoisted.bodyProps!.isMergeTarget).toBe(false)
    expect(hoisted.bodyProps!.controller).toBeTypeOf('object')
    ;(hoisted.menuProps!.onMove as (d: string) => void)('up')
    expect(onMoveCard).toHaveBeenCalledWith('site-1', 'up')
  })

  it('isEditingLayout 缺省时回退 isDraggable：不可拖则无菜单', () => {
    const html = renderToString(
      createElement(EditableSiteCard, { item, isDraggable: false, onMoveCard: vi.fn() }),
    )
    expect(html).toContain('data-testid="site-card-body"')
    expect(html).not.toContain('diy-card-menu')
    expect(html).not.toContain('data-diy-drag-handle')
  })
})

describe('bentoSpanGridClass（diy-drag 纯函数）', () => {
  it('三档尺寸与缺省的网格类', () => {
    expect(bentoSpanGridClass('2x2')).toBe('@[420px]:col-span-2 @[420px]:row-span-2')
    expect(bentoSpanGridClass('2x1')).toBe('@[420px]:col-span-2')
    expect(bentoSpanGridClass('1x1')).toBe('')
    expect(bentoSpanGridClass(undefined)).toBe('')
  })
})
