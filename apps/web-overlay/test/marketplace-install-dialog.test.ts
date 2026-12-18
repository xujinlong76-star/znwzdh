// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MarketplaceInstallDialog } from '../src/components/plugins/marketplace-install-dialog'

const { fetchPluginDetail, installUI } = vi.hoisted(() => ({
  fetchPluginDetail: vi.fn(),
  installUI: vi.fn((_props: unknown) => null),
}))
vi.mock('@/lib/navhub-api/plugins', () => ({ fetchPluginDetail }))
vi.mock('@/components/ui/button', () => ({ Button: 'button' }))
vi.mock('@/components/ui/dialog', () => ({ Dialog: 'section' }))
vi.mock('@/components/ui/accessible-dialog', () => ({
  AccessibleDialogContent: ({ children }: { children: React.ReactNode }) => createElement('div', {}, children),
}))
vi.mock('../src/components/plugins/plugin-install-modal', () => ({ PluginInstallModal: installUI }))

const card = {
  id: '1', slug: 'workspace', kind: 'workspace-preset', name: 'Workspace', description: '',
  version: '1.0.0', source: 'import', status: 'published', installCount: 0, starCount: 0, reportCount: 0, updatedAt: 0,
} as const
const full = { ...card, manifest: { payload: { boards: [{ name: 'Full board', widgets: [] }] } } }

describe('marketplace lazy install detail', () => {
  let root: Root
  let node: HTMLDivElement
  const render = (mode: ComponentProps<typeof MarketplaceInstallDialog>['mode'] = 'install') =>
    root.render(createElement(MarketplaceInstallDialog, {
      card, mode, identity: 'identity-a', onOpenChange: vi.fn(),
    }))

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    node = document.createElement('div')
    document.body.appendChild(node)
    root = createRoot(node)
    fetchPluginDetail.mockReset()
    installUI.mockClear()
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    node.remove()
    vi.unstubAllGlobals()
  })

  it('waits for detail before exposing the existing preview/install modal', async () => {
    let resolve!: (response: unknown) => void
    fetchPluginDetail.mockReturnValueOnce(new Promise((r) => { resolve = r }))
    expect(fetchPluginDetail).not.toHaveBeenCalled()
    await act(async () => render('upgrade'))
    expect(fetchPluginDetail).toHaveBeenCalledWith('workspace', 'identity-a', undefined, expect.any(AbortSignal))
    expect(node.textContent).toContain('正在加载')
    expect(installUI).not.toHaveBeenCalled()

    await act(async () => resolve({ plugin: full }))
    expect(installUI.mock.lastCall?.[0]).toMatchObject({ plugin: full, mode: 'upgrade', open: true })
  })

  it('does not expose an install action for failed detail, and can retry', async () => {
    fetchPluginDetail.mockResolvedValueOnce(null).mockResolvedValueOnce({ plugin: full })
    await act(async () => render())
    expect(node.textContent).toContain('未执行任何操作')
    expect(installUI).not.toHaveBeenCalled()
    await act(async () => node.querySelector('button')?.click())
    expect(fetchPluginDetail).toHaveBeenCalledTimes(2)
    expect(installUI.mock.lastCall?.[0]).toMatchObject({ plugin: full, mode: 'install' })
  })

  it('keeps an uninstall request in uninstall mode after loading', async () => {
    fetchPluginDetail.mockResolvedValueOnce({ plugin: { ...full, installed: true } })
    await act(async () => render('uninstall'))
    expect(installUI.mock.lastCall?.[0]).toMatchObject({
      plugin: { ...full, installed: true }, mode: 'uninstall', open: true,
    })
  })

  it('aborts outstanding detail when the dialog is closed', async () => {
    let resolve!: (response: unknown) => void
    fetchPluginDetail.mockReturnValueOnce(new Promise((r) => { resolve = r }))
    await act(async () => render())
    const signal = fetchPluginDetail.mock.lastCall?.[3] as AbortSignal
    await act(async () => root.render(null))
    expect(signal.aborted).toBe(true)
    await act(async () => resolve({ plugin: full }))
    expect(installUI).not.toHaveBeenCalled()
  })
})

// Drop cross-module mocks and their cached imports after this suite.
afterAll(() => {
  vi.doUnmock('@/lib/navhub-api/plugins')
  vi.doUnmock('@/components/ui/button')
  vi.doUnmock('@/components/ui/dialog')
  vi.doUnmock('@/components/ui/accessible-dialog')
  vi.doUnmock('../src/components/plugins/plugin-install-modal')
  vi.resetModules()
})
