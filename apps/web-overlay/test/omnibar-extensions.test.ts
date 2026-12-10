/**
 * 万能栏扩展注册表行为守卫（PR #608 双面板合体拆分）。
 *
 * omnibar-extensions.tsx 是双面板共享的意图卡/自愈动作/系统指令注册表，
 * 拆分后零行为覆盖（patch 覆盖 19/580）。本文件真实执行：
 *  - buildSpotlightSystemCommands：指令表完整性与每条 handler 的动作
 *    （导航/回填查询/开关弹窗/主题切换）；
 *  - useOmnibarIntentExtensions：本地意图分类（投机计算/对比/配方）
 *    与 triggerAiRecipe 的请求接线（fetch 桩）；
 *  - OmnibarIntentCardView：无意图不渲染、有意图透传给意图卡；
 *  - WaybackHealAction：fail-closed——非管理员会话不渲染自愈按钮
 *    （服务端 write 作用域要求管理员，匿名点击必 403）；
 *  - OMNIBAR_EXTENSIONS 注册表：双面板能力对齐清单。
 */
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
// mock 卫生（mock-hygiene 守卫）：跨模块 vi.mock 的模块缓存须在文件结束时清掉，防 isolate:false 下跨文件驻留
afterAll(() => {
  vi.resetModules()
})


const hoisted = vi.hoisted(() => ({
  intentCardProps: null as Record<string, unknown> | null,
  healSiteWayback: vi.fn(),
  hasAdminAccess: vi.fn(async () => false),
}))

vi.mock('next/dynamic', () => ({
  default: () =>
    function InstantIntentCardStub(props: Record<string, unknown>) {
      hoisted.intentCardProps = props
      return createElement('div', { 'data-testid': 'intent-card' }, '意图卡')
    },
}))

vi.mock('@/lib/navhub-api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, healSiteWayback: hoisted.healSiteWayback }
})

vi.mock('@/lib/client-auto-auth', () => ({
  hasAdminAccess: hoisted.hasAdminAccess,
}))

import {
  OMNIBAR_EXTENSIONS,
  OmnibarIntentCardView,
  WaybackHealAction,
  buildSpotlightSystemCommands,
  useOmnibarIntentExtensions,
  type OmnibarIntentExtensionState,
} from '@/components/search/omnibar-extensions'

describe('buildSpotlightSystemCommands', () => {
  function makeActions() {
    return {
      close: vi.fn(),
      setQuery: vi.fn(),
      navigate: vi.fn(),
      openHealthAudit: vi.fn(),
      openStarMap: vi.fn(),
      openAirdrop: vi.fn(),
      openCopilot: vi.fn(),
      modKey: '⌘',
      toastSuccess: vi.fn(),
    }
  }

  it('指令表覆盖巡检/极客工具/页面直达/AI/管理/外观/备份各组', () => {
    const commands = buildSpotlightSystemCommands(makeActions())
    const ids = commands.map((c) => c.id)
    expect(ids).toContain('cmd-audit')
    expect(ids).toContain('cmd-tool-b64')
    expect(ids).toContain('cmd-tool-jwt')
    expect(ids).toContain('cmd-canvas')
    expect(ids).toContain('cmd-copilot')
    expect(ids).toContain('cmd-admin')
    expect(ids).toContain('cmd-theme-dark')
    expect(new Set(ids).size).toBe(ids.length)
    for (const cmd of commands) {
      expect(cmd.title.length).toBeGreaterThan(0)
      expect(cmd.description.length).toBeGreaterThan(0)
      expect(cmd.handler).toBeTypeOf('function')
    }
  })

  it('极客工具 handler 回填 > 前缀查询，不关闭面板', () => {
    const actions = makeActions()
    const commands = buildSpotlightSystemCommands(actions)
    const byId = new Map(commands.map((c) => [c.id, c]))
    byId.get('cmd-tool-b64')!.handler()
    expect(actions.setQuery).toHaveBeenCalledWith('> b64 ')
    byId.get('cmd-tool-time')!.handler()
    expect(actions.setQuery).toHaveBeenCalledWith('> time now')
    byId.get('cmd-tool-uuid')!.handler()
    expect(actions.setQuery).toHaveBeenCalledWith('> uuid 1')
    expect(actions.close).not.toHaveBeenCalled()
  })

  it('页面直达与弹窗类 handler 先关闭再动作', () => {
    const actions = makeActions()
    const byId = new Map(buildSpotlightSystemCommands(actions).map((c) => [c.id, c]))
    byId.get('cmd-canvas')!.handler()
    expect(actions.navigate).toHaveBeenCalledWith('/custom')
    byId.get('cmd-audit')!.handler()
    expect(actions.openHealthAudit).toHaveBeenCalled()
    byId.get('cmd-copilot')!.handler()
    expect(actions.openCopilot).toHaveBeenCalled()
    byId.get('cmd-ask')!.handler()
    expect(actions.navigate).toHaveBeenCalledWith('/ask')
    expect(actions.close).toHaveBeenCalledTimes(4)
  })

  it('主题切换 handler 改 document class 并提示', () => {
    const classes = new Set<string>()
    vi.stubGlobal('document', {
      documentElement: {
        classList: {
          add: (c: string) => classes.add(c),
          remove: (c: string) => classes.delete(c),
        },
      },
    })
    const actions = makeActions()
    const byId = new Map(buildSpotlightSystemCommands(actions).map((c) => [c.id, c]))
    byId.get('cmd-theme-dark')!.handler()
    expect(classes.has('dark')).toBe(true)
    expect(actions.toastSuccess).toHaveBeenCalledWith('已切换为深色暗夜模式')
    byId.get('cmd-theme-light')!.handler()
    expect(classes.has('dark')).toBe(false)
    expect(actions.toastSuccess).toHaveBeenCalledWith('已切换为浅色明亮模式')
    vi.unstubAllGlobals()
  })
})

describe('useOmnibarIntentExtensions 本地意图分类', () => {
  let captured: OmnibarIntentExtensionState | null = null
  function Probe({ query, enabled = true }: { query: string; enabled?: boolean }) {
    captured = useOmnibarIntentExtensions(query, enabled)
    return createElement('div', null, 'probe')
  }
  function probe(query: string, enabled = true): OmnibarIntentExtensionState {
    captured = null
    renderToString(createElement(Probe, { query, enabled }))
    expect(captured).not.toBeNull()
    return captured!
  }

  it('算式查询命中投机即时计算', () => {
    const ext = probe('2^10 * 8')
    expect(ext.speculativeResult).not.toBeNull()
    expect(ext.hasIntent).toBe(true)
  })

  it('vs 查询命中本地对比矩阵', () => {
    const ext = probe('react vs vue')
    expect(ext.comparisonMatrix).not.toBeNull()
    expect(ext.hasIntent).toBe(true)
  })

  it('普通站点词无意图，关闭投机开关后算式也不命中', () => {
    expect(probe('github').hasIntent).toBe(false)
    expect(probe('2^10 * 8', false).speculativeResult).toBeNull()
  })

  it('triggerAiRecipe 请求配方接口并容错', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ item: { id: 'recipe-1' } }),
    }))
    vi.stubGlobal('fetch', fetchMock)
    const ext = probe('本地 rag 知识库')
    await ext.triggerAiRecipe()
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/hub/recipes?q='),
    )
    vi.unstubAllGlobals()
  })

  it('空查询 triggerAiRecipe 不发请求', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await probe('').triggerAiRecipe()
    expect(fetchMock).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})

describe('OmnibarIntentCardView', () => {
  const emptyExt: OmnibarIntentExtensionState = {
    speculativeResult: null,
    comparisonMatrix: null,
    aiComparisonMatrix: null,
    aiComparisonLoading: false,
    architectureRecipe: null,
    aiRecipe: null,
    aiRecipeLoading: false,
    actionIntentData: null,
    actionIntentLoading: false,
    triggerAiRecipe: async () => {},
    hasIntent: false,
  }

  it('无意图且无工具时不渲染（不下载意图卡 chunk）', () => {
    hoisted.intentCardProps = null
    const html = renderToString(createElement(OmnibarIntentCardView, { query: 'github', ext: emptyExt }))
    expect(html).not.toContain('intent-card')
    expect(hoisted.intentCardProps).toBeNull()
  })

  it('有意图时透传全部状态给意图卡', () => {
    const ext = { ...emptyExt, hasIntent: true, aiComparisonLoading: true }
    const html = renderToString(createElement(OmnibarIntentCardView, { query: 'react vs vue', ext }))
    expect(html).toContain('intent-card')
    expect(hoisted.intentCardProps!.query).toBe('react vs vue')
    expect(hoisted.intentCardProps!.aiComparisonLoading).toBe(true)
    expect(hoisted.intentCardProps!.onGenerateRecipe).toBe(ext.triggerAiRecipe)
  })
})

describe('WaybackHealAction fail-closed', () => {
  afterEach(() => {
    hoisted.hasAdminAccess.mockClear()
  })

  it('非管理员会话不渲染自愈按钮（点击必 403 的动作不露出）', () => {
    const html = renderToString(
      createElement(WaybackHealAction, { siteId: 'dead-1', onHealed: vi.fn(), onToast: vi.fn() }),
    )
    expect(html).not.toContain('自愈')
    expect(html).toBe('')
  })
})

describe('OMNIBAR_EXTENSIONS 注册表', () => {
  it('双面板共享能力登记齐全，面板专属能力标注面', () => {
    const byId = new Map(OMNIBAR_EXTENSIONS.map((e) => [e.id, e]))
    for (const id of ['speculative', 'comparison', 'architecture', 'action-intent', 'wayback-heal', 'geek-tools', 'quicklinks'] as const) {
      expect(byId.get(id)?.surfaces, `${id} 应双面板共享`).toEqual(['palette', 'spotlight'])
    }
    expect(byId.get('ai-tab')?.surfaces).toEqual(['palette'])
    expect(byId.get('system-commands')?.surfaces).toEqual(['spotlight'])
    expect(byId.get('videos')?.surfaces).toEqual(['spotlight'])
  })
})
