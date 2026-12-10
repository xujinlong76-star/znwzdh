/**
 * Spotlight（⌘K 超级搜索）呈现层行为守卫（PR #608 双面板合体拆分）。
 *
 * 拆分把呈现子组件搬进 spotlight-presentation.tsx / spotlight-results.tsx，
 * 状态与副作用收进 use-spotlight-controller.ts；原有守卫只读源码，
 * 三个新文件零行为覆盖，patch 覆盖率门禁判红（且新增零覆盖文件拦截）。
 * 本文件以真实控制器探针为基底、按状态覆写，真实渲染各面板并断言：
 *  - 壳：initialOpen 开/关两态；
 *  - 头部：三模式占位语、activedescendant、清空与输入回调；
 *  - 指令列表：真实系统指令表渲染、点击执行、无匹配空态、极客工具态；
 *  - AI 面板：问题回显、推荐提问回填、发问按钮；
 *  - 空态：常用站点、最近搜索删除/清空、功能速览六入口；
 *  - 零结果：站点通道失败 / 插件通道失败 / 真空态三分支互斥文案、
 *    纠错与建议出口、全网聚合出口；
 *  - 搜索内容：quicklink 直达行、语义未就绪提示、纠错横幅、
 *    站点/视频/插件三段结果、死链徽标与复制/归档动作、站外出口；
 *  - 按需弹窗四件套的挂载开关。
 *
 * node 环境无 jsdom：renderToString + 元素树真实调用回调（同
 * search-palette-presentation.test.ts 范式）。重型弹窗经 dynamic 桩隔离，
 * 只测挂载开关与回调透传。
 */
import { createElement, type ReactElement, type ReactNode } from 'react'
import { renderToString } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
// mock 卫生（mock-hygiene 守卫）：跨模块 vi.mock 的模块缓存须在文件结束时清掉，防 isolate:false 下跨文件驻留
afterAll(() => {
  vi.resetModules()
})


vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}))

vi.mock('next/link', async () => {
  const React = await import('react')
  return {
    default: ({ href, children, ...props }: { href?: string; children?: ReactNode }) =>
      React.createElement('a', { href: typeof href === 'string' ? href : '#', ...props }, children),
  }
})

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

const hoisted = vi.hoisted(() => ({ modalProps: [] as Array<Record<string, unknown>> }))

vi.mock('next/dynamic', () => ({
  default: () =>
    function DynamicStub(props: Record<string, unknown>) {
      hoisted.modalProps.push(props)
      return createElement('div', { 'data-testid': 'dynamic-modal' }, '弹窗')
    },
}))

import { ThemeProvider } from '@/components/theme-provider'
import {
  useSpotlightController,
  type SpotlightController,
} from '@/hooks/use-spotlight-controller'
import { SpotlightModal } from '@/components/search/spotlight-modal'
import {
  SpotlightAiPanel,
  SpotlightCommandList,
  SpotlightEmptyState,
  SpotlightFooter,
  SpotlightHeader,
  SpotlightOnDemandModals,
  SpotlightSearchContent,
  SpotlightZeroResults,
} from '@/components/search/spotlight-presentation'
import { SpotlightResults } from '@/components/search/spotlight-results'
import { buildSpotlightSystemCommands } from '@/components/search/omnibar-extensions'
import type { HubSearchHit } from '@/lib/navhub-api'

let base: SpotlightController

function Probe() {
  // 测试探针：SSR 无 effect 可用，渲染期捕获控制器是唯一取法（同 crdt-roaming-sync 先例）
  // eslint-disable-next-line react-hooks/globals
  base = useSpotlightController({ initialOpen: true })
  return createElement('div', null, 'probe')
}

beforeAll(() => {
  renderToString(createElement(ThemeProvider, null, createElement(Probe)))
  expect(base).toBeTruthy()
})

function withC(overrides: Partial<SpotlightController>): SpotlightController {
  return { ...base, ...overrides }
}

function render(node: ReactNode): string {
  return renderToString(createElement(ThemeProvider, null, node))
}

function findAll(node: ReactNode, pred: (el: ReactElement) => boolean, out: ReactElement[] = []): ReactElement[] {
  if (node == null || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, pred, out)
    return out
  }
  const el = node as ReactElement<{ children?: ReactNode }>
  if (pred(el)) out.push(el)
  return findAll(el.props?.children, pred, out)
}

function subtreeText(node: ReactNode): string {
  if (node == null) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(subtreeText).join('')
  if (typeof node === 'object') {
    return subtreeText((node as ReactElement<{ children?: ReactNode }>).props?.children)
  }
  return ''
}

function findClickable(node: ReactNode, text: string): ReactElement | null {
  const hits = findAll(node, (el) => {
    const props = el.props as { onClick?: unknown; children?: ReactNode }
    return typeof props.onClick === 'function' && subtreeText(props.children).includes(text)
  })
  return hits[0] ?? null
}

function clickEl(el: ReactElement | null, label: string) {
  expect(el, `找不到可点击元素：${label}`).not.toBeNull()
  const onClick = (el!.props as { onClick?: (e: unknown) => void }).onClick
  expect(onClick, `${label} 缺 onClick`).toBeTypeOf('function')
  onClick!({ preventDefault: vi.fn(), stopPropagation: vi.fn() })
}

function makeHit(siteId: string, title: string, extra: Record<string, unknown> = {}): HubSearchHit {
  return {
    siteId,
    score: 9.5,
    contributions: { exact: { rank: 1, value: 3 }, semantic: { rank: 2, value: 1 } },
    site: {
      id: siteId,
      url: `https://${siteId}.example.com/`,
      title,
      description: `${title} 简介`,
      iconKey: null,
      tags: ['工具'],
      categoryId: 'cat-1',
      status: 'active',
      ...extra,
    },
  } as unknown as HubSearchHit
}

const hits = [makeHit('github', 'GitHub'), makeHit('dead', '已失效站', { status: 'broken' })]

describe('SpotlightModal 壳', () => {
  it('initialOpen=true 渲染弹窗骨架，false 不渲染', () => {
    const Modal = SpotlightModal as (props: { initialOpen?: boolean }) => ReactElement
    const openHtml = render(createElement(Modal, { initialOpen: true }))
    expect(openHtml).toContain('全局超级搜索与系统指令')
    expect(openHtml).toContain('RRF Multi-Channel Fusion')
    const closedHtml = render(createElement(Modal, { initialOpen: false }))
    expect(closedHtml).not.toContain('全局超级搜索与系统指令')
  })
})

describe('SpotlightHeader', () => {
  it('三模式占位语与徽章', () => {
    const cmdHtml = render(createElement(SpotlightHeader, { c: withC({ isCommandMode: true, query: '> ' }) }))
    expect(cmdHtml).toContain('输入指令（如 canvas, copilot, theme, backup...）')
    expect(cmdHtml).toContain('指令模式')
    const aiHtml = render(createElement(SpotlightHeader, { c: withC({ isAiMode: true, query: '? ' }) }))
    expect(aiHtml).toContain('AI Copilot')
    const searchHtml = render(createElement(SpotlightHeader, { c: withC({ query: '' }) }))
    expect(searchHtml).toContain('搜索站点、精选视频、插件')
  })

  it('activedescendant 与清空/输入回调', () => {
    const setQuery = vi.fn()
    const setSelectedIndex = vi.fn()
    const c = withC({
      query: 'git',
      setQuery,
      setSelectedIndex,
      hasListbox: true,
      listboxId: 'spotlight-site-listbox',
      activeOptionId: 'spotlight-opt-0',
    })
    const tree = SpotlightHeader({ c })
    const html = render(tree)
    expect(html).toContain('aria-activedescendant="spotlight-opt-0"')
    expect(html).toContain('aria-controls="spotlight-site-listbox"')
    const clearBtn = findAll(tree, (el) => (el.props as { 'aria-label'?: string })['aria-label'] === '清空输入')[0]
    clickEl(clearBtn ?? null, '清空输入')
    expect(setQuery).toHaveBeenCalledWith('')
    const input = findAll(tree, (el) => (el.props as { role?: string }).role === 'combobox')[0]
    ;(input!.props as { onChange: (e: unknown) => void }).onChange({ target: { value: 'vue' } })
    expect(setQuery).toHaveBeenCalledWith('vue')
    expect(setSelectedIndex).toHaveBeenCalledWith(0)
  })
})

describe('SpotlightCommandList', () => {
  const actions = {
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
  const commands = buildSpotlightSystemCommands(actions)

  it('指令表渲染：分组文案、选中行、点击执行 handler', () => {
    const c = withC({ isCommandMode: true, filteredCommands: commands, selectedIndex: 0 })
    const tree = SpotlightCommandList({ c })
    const html = render(tree)
    expect(html).toContain('系统控制台快捷指令')
    expect(html).toContain('全站健康自治巡检')
    expect(html).toContain('aria-selected="true"')
    clickEl(findClickable(tree, '工作台画布'), '工作台画布指令')
    expect(actions.close).toHaveBeenCalled()
    expect(actions.navigate).toHaveBeenCalledWith('/custom')
  })

  it('无匹配指令空态给出示例', () => {
    const html = render(
      createElement(SpotlightCommandList, { c: withC({ isCommandMode: true, filteredCommands: [] }) }),
    )
    expect(html).toContain('未匹配到相关指令')
    expect(html).toContain('&gt; canvas')
  })

  it('极客工具态渲染微工具区', () => {
    const html = render(
      createElement(SpotlightCommandList, {
        c: withC({ isCommandMode: true, isGeekToolActive: true, query: '> b64 aGVsbG8=' }),
      }),
    )
    expect(html.length).toBeGreaterThan(0)
    expect(html).not.toContain('系统控制台快捷指令')
  })
})

describe('SpotlightAiPanel', () => {
  it('有问题时回显分析文案，推荐提问回填带 ? 前缀', () => {
    const setQuery = vi.fn()
    const handleSelectCurrent = vi.fn()
    const c = withC({ isAiMode: true, cleanAiPrompt: '对比三家云服务', setQuery, handleSelectCurrent })
    const tree = SpotlightAiPanel({ c })
    const html = render(tree)
    expect(html).toContain('准备深入分析问题：“对比三家云服务”')
    clickEl(findClickable(tree, '推荐 5 个好用的'), '推荐提问')
    expect(setQuery).toHaveBeenCalledWith('? 推荐 5 个好用的 Next.js 动画动效库')
    clickEl(findClickable(tree, '向 AI 发问'), '发问按钮')
    expect(handleSelectCurrent).toHaveBeenCalled()
  })

  it('无问题时给通用引导文案', () => {
    const html = render(createElement(SpotlightAiPanel, { c: withC({ isAiMode: true, cleanAiPrompt: '' }) }))
    expect(html).toContain('随时向 AI Copilot 提问')
  })
})

describe('SpotlightEmptyState', () => {
  it('常用站点、最近搜索与功能速览六入口', () => {
    const setQuery = vi.fn()
    const handleDeleteRecent = vi.fn()
    const setStarMapOpen = vi.fn()
    const router = { push: vi.fn() }
    const c = withC({
      query: '',
      recentVisits: [{ id: 'v1', title: '常去站', href: 'https://www.often.example.com/x', icon: null }] as unknown as SpotlightController['recentVisits'],
      recentQueries: [{ id: 'r1', query: '考研' }] as unknown as SpotlightController['recentQueries'],
      setQuery,
      handleDeleteRecent,
      setStarMapOpen,
      router: router as unknown as SpotlightController['router'],
    })
    const tree = SpotlightEmptyState({ c })
    const html = render(tree)
    expect(html).toContain('常用与最近常去')
    expect(html).toContain('often.example.com')
    expect(html).toContain('最近搜索')
    expect(html).toContain('功能速览')
    clickEl(findClickable(tree, '考研'), '最近搜索 chip')
    expect(setQuery).toHaveBeenCalledWith('考研')
    clickEl(findClickable(tree, '知识拓扑星图'), '星图入口')
    expect(setStarMapOpen).toHaveBeenCalledWith(true)
    clickEl(findClickable(tree, '工作台画布'), '画布入口')
    expect(router.push).toHaveBeenCalledWith('/custom')
  })
})

describe('SpotlightZeroResults', () => {
  const zeroBase = { query: '不存在的词', loading: false, displayHits: [] as HubSearchHit[] }

  it('站点通道失败：说「无法确认」并给重试，不说没有找到', () => {
    const retry = vi.fn()
    const c = withC({ ...zeroBase, sitesUnavailable: true, omni: { ...base.omni, retry } })
    const tree = SpotlightZeroResults({ c })
    const html = render(tree)
    expect(html).toContain('站点检索请求失败，暂时无法确认有没有匹配结果')
    expect(html).not.toContain('没有找到相关站点')
    clickEl(findClickable(tree, '重试'), '零结果重试')
    expect(retry).toHaveBeenCalled()
  })

  it('插件通道失败：站点无匹配但插件无法确认', () => {
    const html = render(
      createElement(SpotlightZeroResults, { c: withC({ ...zeroBase, pluginUnavailable: true }) }),
    )
    expect(html).toContain('插件检索通道本次不可用')
  })

  it('真空态：没有找到相关站点 + 纠错出口 + 全网聚合', () => {
    const handleApplySuggestion = vi.fn()
    const setNocorrectQuery = vi.fn()
    const c = withC({
      ...zeroBase,
      query: 'githb',
      correction: { original: 'githb', corrected: 'github' } as SpotlightController['correction'],
      handleApplySuggestion,
      setNocorrectQuery,
    })
    const tree = SpotlightZeroResults({ c })
    const html = render(tree)
    expect(html).toContain('没有找到相关站点')
    expect(html).toContain('已替你纠正为')
    expect(html).toContain('一键全网聚合搜索')
    clickEl(findClickable(tree, '搜原来的'), '按原词搜索')
    expect(setNocorrectQuery).toHaveBeenCalledWith('githb')
  })

  it('didYouMean 与建议 chips 出口', () => {
    const handleApplySuggestion = vi.fn()
    const html = render(
      createElement(SpotlightZeroResults, {
        c: withC({ ...zeroBase, didYouMean: 'github', suggestions: ['git 教程'], handleApplySuggestion }),
      }),
    )
    expect(html).toContain('您是不是想搜')
    expect(html).toContain('相关搜索推荐')
    expect(html).toContain('git 教程')
  })
})

describe('SpotlightResults 三段结果', () => {
  function resultsProps(overrides: Partial<Parameters<typeof SpotlightResults>[0]> = {}) {
    return {
      displayHits: hits,
      relatedStartIndex: 1,
      relatedCount: 1,
      videoHits: [
        {
          id: 'vid-1',
          title: 'React 教程',
          href: 'https://www.bilibili.com/video/BV1',
          enabled: true,
          videoConfig: { type: 'bilibili', author: 'UP主甲', durationSec: 372 },
        },
      ] as unknown as Parameters<typeof SpotlightResults>[0]['videoHits'],
      totalVideoCount: 3,
      pluginHits: {
        items: [{ slug: 'p-one', name: '插件一', description: '插件简介', kind: 'tool' }],
      } as unknown as Parameters<typeof SpotlightResults>[0]['pluginHits'],
      pluginSemanticFallback: true,
      selectedIndex: 0,
      quicklinkOffset: 0,
      copiedId: null,
      query: 'git',
      optionIdOf: (i: number) => `spotlight-opt-${i}`,
      openSite: vi.fn(),
      handleCopy: vi.fn(),
      onHealed: vi.fn(),
      onHealToast: vi.fn(),
      onArchive: vi.fn(),
      onNavigate: vi.fn(),
      onClose: vi.fn(),
      ...overrides,
    }
  }

  it('站点行：渠道徽标、相关推荐分隔、死链徽标、选中态', () => {
    const props = resultsProps()
    const html = render(createElement(SpotlightResults, props))
    expect(html).toContain('导航站点（RRF 混合多通道排序）')
    expect(html).toContain('条命中')
    expect(html).toContain('相关推荐')
    expect(html).toContain('可能死链')
    expect(html).toContain('精确')
    expect(html).toContain('语义')
    expect(html).toContain('id="spotlight-opt-0"')
  })

  it('点击站点行打开站点并关闭，复制/归档按钮独立动作', () => {
    const props = resultsProps()
    const tree = SpotlightResults(props)
    const row = findAll(tree, (el) => (el.props as { id?: string }).id === 'spotlight-opt-0')[0]
    clickEl(row ?? null, '站点行')
    expect(props.openSite).toHaveBeenCalled()
    expect(props.onClose).toHaveBeenCalled()

    const copyBtn = findAll(tree, (el) => String((el.props as { 'aria-label'?: string })['aria-label'] ?? '').startsWith('复制网址'))[0]
    clickEl(copyBtn ?? null, '复制按钮')
    expect(props.handleCopy).toHaveBeenCalledWith('https://github.example.com/', 'github', expect.anything())

    const archiveBtn = findAll(tree, (el) => String((el.props as { 'aria-label'?: string })['aria-label'] ?? '').startsWith('离线纯净阅读'))[0]
    clickEl(archiveBtn ?? null, '归档按钮')
    expect(props.onArchive).toHaveBeenCalled()
  })

  it('已复制态显示对勾，视频与插件段渲染并可跳转', () => {
    const props = resultsProps({ copiedId: 'github' })
    const tree = SpotlightResults(props)
    const html = render(tree)
    expect(html).toContain('精选技术视频 (Video Hub)')
    expect(html).toContain('UP主: UP主甲')
    expect(html).toContain('B站')
    expect(html).toContain('插件市场组件 (Plugins)')
    expect(html).toContain('语义未就绪 · 关键词匹配')
    clickEl(findClickable(tree, '查看全部视频'), '查看全部视频')
    expect(props.onNavigate).toHaveBeenCalledWith('/videos?q=git')
  })
})

describe('SpotlightSearchContent', () => {
  it('quicklink 直达行 + 结果 + 站外出口', () => {
    const openQuicklink = vi.fn()
    const c = withC({
      query: '!gh react',
      quicklinkActive: true,
      quicklinkOffset: 1,
      quicklinkMatch: {
        kind: 'hit',
        entry: { quickPrefix: 'gh', title: 'GitHub', href: 'https://github.com/search?q={q}', siteId: 'github' },
        arg: 'react',
        url: 'https://github.com/search?q=react',
      } as unknown as SpotlightController['quicklinkMatch'],
      openQuicklink,
      displayHits: hits,
      externalSearchHref: 'https://www.google.com/search?q=react',
      externalSearchName: 'Google',
    })
    const tree = SpotlightSearchContent({ c })
    const html = render(tree)
    expect(html).toContain('!gh')
    expect(html).toContain('&quot;react&quot;')
    expect(html).toContain('全网聚合搜索')
    expect(html).toContain('在 Google 中搜索')
    clickEl(findClickable(tree, '回车直达'), 'quicklink 行')
    expect(openQuicklink).toHaveBeenCalled()
  })

  it('加载态与语义未就绪提示', () => {
    const loadingHtml = render(
      createElement(SpotlightSearchContent, { c: withC({ query: 'git', loading: true }) }),
    )
    expect(loadingHtml).toContain('正在执行 RRF 多通道混合召回')
    const semanticHtml = render(
      createElement(SpotlightSearchContent, {
        c: withC({ query: 'git', loading: false, semanticUnavailable: true, displayHits: hits }),
      }),
    )
    expect(semanticHtml).toContain('语义检索未就绪')
  })

  it('纠错横幅与关闭按钮', () => {
    const dismissCorrection = vi.fn()
    const c = withC({
      query: 'githb',
      correction: { original: 'githb', corrected: 'github' } as SpotlightController['correction'],
      omni: { ...base.omni, dismissCorrection },
      displayHits: hits,
    })
    const tree = SpotlightSearchContent({ c })
    const html = render(tree)
    expect(html).toContain('已替你纠正为')
    const closeBtn = findAll(tree, (el) => (el.props as { 'aria-label'?: string })['aria-label'] === '关闭纠正提示')[0]
    clickEl(closeBtn ?? null, '关闭纠正提示')
    expect(dismissCorrection).toHaveBeenCalled()
  })
})

describe('SpotlightFooter 与 OnDemandModals', () => {
  it('底栏快捷键指南', () => {
    const html = render(createElement(SpotlightFooter, { c: withC({}) }))
    expect(html).toContain('指令模式')
    expect(html).toContain('AI 问答')
    expect(html).toContain('RRF Multi-Channel Fusion')
  })

  it('四件套弹窗按开关挂载', () => {
    hoisted.modalProps = []
    const closedHtml = render(createElement(SpotlightOnDemandModals, { c: withC({}) }))
    expect(closedHtml).not.toContain('dynamic-modal')
    const openHtml = render(
      createElement(SpotlightOnDemandModals, {
        c: withC({ healthAuditOpen: true, starMapOpen: true, archiveReaderOpen: true, airdropOpen: true }),
      }),
    )
    expect(openHtml).toContain('dynamic-modal')
    expect(hoisted.modalProps.length).toBeGreaterThanOrEqual(4)
  })
})
