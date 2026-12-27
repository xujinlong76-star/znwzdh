// @vitest-environment jsdom
/**
 * A6 拆出原语与冬眠收藏区块的行为级覆盖测试。
 *
 * 覆盖 commit 66be5ba39 从 settings-panel.tsx 拆出的两个新文件：
 *  - src/components/user-center/settings-primitives.tsx（SettingsSelect / ToggleRow）
 *  - src/components/user-center/hibernation-settings-section.tsx（HibernationSettingsSection）
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'

const mockState = vi.hoisted(() => ({
  enabled: true,
  thresholdDays: 90,
  writeHibernationSettings: vi.fn(),
}))

vi.mock('@/hooks/useHibernationSettings', () => ({
  useHibernationSettings: () => ({
    enabled: mockState.enabled,
    thresholdDays: mockState.thresholdDays,
  }),
  writeHibernationSettings: mockState.writeHibernationSettings,
}))

import { SettingsSelect, ToggleRow } from '@/components/user-center/settings-primitives'
import { HibernationSettingsSection } from '@/components/user-center/hibernation-settings-section'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

afterAll(() => {
  vi.resetModules()
})

function mount(node: React.ReactNode) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(node)
  })
  return {
    container,
    unmount: () => {
      act(() => {
        root.unmount()
      })
      container.remove()
    },
  }
}

describe('settings-primitives & hibernation-settings-section 行为覆盖', () => {
  afterEach(() => {
    mockState.enabled = true
    mockState.thresholdDays = 90
    mockState.writeHibernationSettings.mockClear()
    document.body.innerHTML = ''
  })

  it('SettingsSelect 透传 aria-label、className、disabled 与 onChange', () => {
    const onChange = vi.fn()
    const view = mount(
      createElement(
        SettingsSelect,
        { label: '排序方式', value: 'b', className: 'extra-cls', onChange },
        createElement('option', { value: 'a' }, 'A'),
        createElement('option', { value: 'b' }, 'B'),
      ),
    )
    const select = view.container.querySelector('select')
    expect(select?.getAttribute('aria-label')).toBe('排序方式')
    expect(select?.className).toContain('extra-cls')
    expect(select?.value).toBe('b')

    act(() => {
      if (select) {
        select.value = 'a'
        select.dispatchEvent(new Event('change', { bubbles: true }))
      }
    })
    expect(onChange).toHaveBeenCalledTimes(1)
    view.unmount()

    const defaultClsView = mount(createElement(SettingsSelect, { label: '默认下拉', defaultValue: '' }))
    expect(defaultClsView.container.querySelector('select')?.getAttribute('aria-label')).toBe('默认下拉')
    defaultClsView.unmount()
  })

  it('ToggleRow 渲染标题、提示、图标与 aria-pressed，并在非 busy 时触发 onToggle', () => {
    const onToggle = vi.fn()
    const viewOn = mount(
      createElement(ToggleRow, {
        title: '快捷开关',
        hint: '开启说明',
        enabled: true,
        busy: false,
        onToggle,
        icon: createElement('span', { 'data-testid': 'row-icon' }, '★'),
      }),
    )
    expect(viewOn.container.querySelector('[data-testid="row-icon"]')?.textContent).toBe('★')
    const btnOn = viewOn.container.querySelector('button')
    expect(btnOn?.textContent).toBe('已开启')
    expect(btnOn?.getAttribute('aria-pressed')).toBe('true')
    act(() => {
      btnOn?.click()
    })
    expect(onToggle).toHaveBeenCalledTimes(1)
    viewOn.unmount()

    const viewOff = mount(
      createElement(ToggleRow, {
        title: '关闭态',
        hint: '关闭说明',
        enabled: false,
        busy: true,
        onToggle,
      }),
    )
    const btnOff = viewOff.container.querySelector('button')
    expect(btnOff?.textContent).toBe('已关闭')
    expect(btnOff?.getAttribute('aria-pressed')).toBe('false')
    expect(btnOff?.disabled).toBe(true)
    viewOff.unmount()
  })

  it('HibernationSettingsSection 支持开关切换、阈值调整与关闭态禁用下拉', () => {
    const view = mount(createElement(HibernationSettingsSection, { busy: false, idPrefix: 'me' }))
    const label = view.container.querySelector('label[for="me-hibernation-threshold-days"]')
    const select = view.container.querySelector<HTMLSelectElement>('#me-hibernation-threshold-days')
    const toggleBtn = view.container.querySelector('button')

    expect(label?.textContent).toContain('冬眠阈值')
    expect(select?.disabled).toBe(false)
    expect(view.container.textContent).toContain('超过阈值没打开的收藏沉到底部折叠区')

    act(() => {
      toggleBtn?.click()
    })
    expect(mockState.writeHibernationSettings).toHaveBeenCalledWith({ enabled: false })

    const nextOption = select?.querySelectorAll('option')[0]
    act(() => {
      if (select && nextOption) {
        select.value = nextOption.value
        select.dispatchEvent(new Event('change', { bubbles: true }))
      }
    })
    expect(mockState.writeHibernationSettings).toHaveBeenCalledWith({
      thresholdDays: Number(nextOption?.value),
    })
    view.unmount()

    mockState.enabled = false
    const disabledView = mount(createElement(HibernationSettingsSection, { busy: false, idPrefix: 'panel' }))
    expect(disabledView.container.textContent).toContain('已关闭：全部收藏按原来顺序显示')
    expect(disabledView.container.querySelector<HTMLSelectElement>('#panel-hibernation-threshold-days')?.disabled).toBe(true)
    disabledView.unmount()
  })
})
