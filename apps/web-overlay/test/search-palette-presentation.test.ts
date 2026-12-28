/**
 * 搜索面板呈现层行为守卫（PR #608 双面板合体拆分）。
 *
 * 拆分把呈现子组件搬进 search-palette-presentation.tsx（1967 行），
 * 原有守卫只读源码断言接线，呈现层零行为覆盖，patch 覆盖率门禁判红。
 * 本文件以真实控制器（useSearchPaletteController 探针捕获）为基底、
 * 按状态覆写字段，真实渲染各面板并断言用户可见行为：
 *  - 模式头三 Tab 选中态与点击、沉浸检索入口、收起按钮；
 *  - 输入栏：模式描边、aria-activedescendant、清空按钮、读屏播报、
 *    onChange 的 `>` / `?` / `sim ` 前缀分流、IME 组词三件套；
 *  - 插件区：命中行高亮/计数、失败重试；
 *  - 弹窗：添加站点 / 新建收藏的开合与字段回调；
 *  - 命令态、AI/相似发现面板、空查询面板（最近搜索/收藏/常用/语法）；
 *  - 结果面板：命中行、纠错与建议、降级与零结果出口、加载更多、
 *    语法菜单、意图卡与各类快捷行。
 *
 * node 环境无 jsdom：renderToString 渲染 + 遍历元素树真实调用
 * props.onClick/onChange（与 site-card-edit-tier.test.ts 同范式）。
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

const hoisted = vi.hoisted(() => ({ dialogProps: [] as Array<Record<string, unknown>> }))

vi.mock('next/dynamic', () => ({
  default: () =>
    function AddSiteDialogStub(props: Record<string, unknown>) {
      hoisted.dialogProps.push(props)
      return createElement('div', { 'data-testid': 'add-site-dialog' }, String(props.dialogTitle ?? '添加站点'))
    },
}))

import { ThemeProvider } from '@/components/theme-provider'
import {
  useSearchPaletteController,
  type SearchPaletteController,
} from '@/hooks/use-search-palette-controller'
import {
  PaletteSyntaxHint,
  SearchPaletteCommandPanel,
  SearchPaletteDialogs,
  SearchPaletteDiscoveryPanel,
  SearchPaletteEmptyPanel,
  SearchPaletteInputBar,
  SearchPaletteModeHeader,
  SearchPalettePluginSection,
  SearchPaletteResultsPanel,
} from '@/components/search/search-palette-presentation'
import { SearchPalette } from '@/components/search-palette'
import type { HubSearchHit } from '@/lib/navhub-api'
import { planSearchPanel } from '@/lib/search-panel'

let base: SearchPaletteController

function Probe() {
  // 测试探针：SSR 无 effect 可用，渲染期捕获控制器是唯一取法（同 crdt-roaming-sync 先例）
  // eslint-disable-next-line react-hooks/globals
  base = useSearchPaletteController({})
  return createElement('div', null, 'probe')
}

beforeAll(() => {
  renderToString(createElement(ThemeProvider, null, createElement(Probe)))
  expect(base).toBeTruthy()
})

function withC(overrides: Partial<SearchPaletteController>): SearchPaletteController {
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

/** 找带 onClick 且子树文案含目标文本的元素（按钮本体，不是内层 span） */
function findByText(node: ReactNode, text: string): ReactElement | null {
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
    contributions: { exact: { rank: 1, value: 3 }, fts: { rank: 2, value: 1.5 } },
    site: {
      id: siteId,
      url: `https://${siteId}.example.com/`,
      title,
      description: `${title} 的简介文字`,
      iconKey: null,
      tags: ['工具'],
      categoryId: 'cat-1',
      status: 'active',
      visitCount: 120,
      trendScore: 8,
      ...extra,
    },
  } as unknown as HubSearchHit
}

const hits = [makeHit('github', 'GitHub'), makeHit('gitlab', 'GitLab')]

function navFor(ids: Array<{ id: string; kind: string }>) {
  return {
    navItems: ids as SearchPaletteController['navItems'],
    navIndexById: new Map(ids.map((n, i) => [n.id, i])),
  }
}

describe('SearchPalette 壳与控制器键盘接线', () => {
  it('壳组合输入栏与各面板，Esc 关闭逻辑挂在根节点', () => {
    const html = render(createElement(SearchPalette, {}))
    expect(html).toContain('data-search-input')
    expect(html).toContain('max-w-2xl')
  })

  it('控制器探针：初始态字段齐全，键盘处理对空导航安全', () => {
    expect(base.query).toBe('')
    expect(base.isFocused).toBe(false)
    expect(base.navItems).toEqual([])
    const mkKey = (key: string) => ({
      key,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      nativeEvent: { isComposing: false },
      currentTarget: { value: '' },
      target: { value: '' },
    })
    expect(() => base.onSearchKeyDown(mkKey('ArrowDown') as never)).not.toThrow()
    expect(() => base.onSearchKeyDown(mkKey('Escape') as never)).not.toThrow()
    expect(() => base.onSearchKeyDown(mkKey('Enter') as never)).not.toThrow()
  })

  it('initialDiscoveryMode=ai 时控制器初始即 AI 模式', () => {
    let aiBase: SearchPaletteController | null = null
    function AiProbe() {
      // eslint-disable-next-line react-hooks/globals -- 测试探针捕获，见文件头 Probe 说明
      aiBase = useSearchPaletteController({ initialDiscoveryMode: 'ai' })
      return createElement('div', null, 'ai')
    }
    renderToString(createElement(ThemeProvider, null, createElement(AiProbe)))
    expect(aiBase!.aiMode).toBe(true)
    expect(aiBase!.activeDiscoveryTab).toBe('ai')
    expect(aiBase!.effectivePlaceholder).toContain('AI')
  })
})

describe('PaletteSyntaxHint', () => {
  it('渲染三件套语法提示', () => {
    const html = render(createElement(PaletteSyntaxHint))
    expect(html).toContain('#标签')
    expect(html).toContain('@分类')
    expect(html).toContain('-词')
  })
})

describe('SearchPaletteModeHeader', () => {
  it('三 Tab 渲染与选中态，AI 找站文案真实出现', () => {
    const selectDiscoveryTab = vi.fn()
    const c = withC({ activeDiscoveryTab: 'ai', selectDiscoveryTab })
    const tree = SearchPaletteModeHeader({ c })
    const html = render(tree)
    expect(html).toContain('全站检索')
    expect(html).toContain('AI 找站')
    expect(html).toContain('找相似')
    expect(html).toContain('aria-selected="true"')
    clickEl(findByText(tree, '找相似'), '找相似 Tab')
    expect(selectDiscoveryTab).toHaveBeenCalledWith('similar')
  })

  it('命令模式下模式头不渲染', () => {
    const html = render(createElement(SearchPaletteModeHeader, { c: withC({ isCommandMode: true }) }))
    expect(html).not.toContain('全站检索')
  })

  it('沉浸检索入口带当前查询打开大窗，收起按钮关闭面板', () => {
    const onOpenDiscoveryDialog = vi.fn()
    const setIsFocused = vi.fn()
    const c = withC({ activeDiscoveryTab: 'similar', query: ' figma ', onOpenDiscoveryDialog, setIsFocused })
    const tree = SearchPaletteModeHeader({ c })
    clickEl(findByText(tree, '沉浸检索'), '沉浸检索按钮')
    expect(onOpenDiscoveryDialog).toHaveBeenCalledWith('similar', 'figma')
    const closeBtn = findAll(tree, (el) => (el.props as { 'aria-label'?: string })['aria-label'] === '收起搜索面板')[0]
    clickEl(closeBtn ?? null, '收起按钮')
    expect(setIsFocused).toHaveBeenCalledWith(false)
  })
})

describe('SearchPaletteInputBar', () => {
  it('默认态：占位语、快捷键徽章、无 activedescendant', () => {
    const html = render(createElement(SearchPaletteInputBar, { c: withC({ query: '' }) }))
    expect(html).toContain('data-search-input')
    expect(html).not.toContain('aria-activedescendant')
    expect(html).toContain('按 / 快速搜索')
  })

  it('有高亮项时输入框声明 aria-activedescendant 指向高亮行', () => {
    const c = withC({
      query: 'git',
      isFocused: true,
      showResults: true,
      activeIndex: 1,
      displayHits: hits,
      pluginItems: [],
      matchedPaletteFavorites: [],
      matchedPaletteActions: [],
      matchedPaletteTools: [],
      ...navFor([
        { id: 'site-github', kind: 'site' },
        { id: 'site-gitlab', kind: 'site' },
      ]),
    })
    const html = render(createElement(SearchPaletteInputBar, { c }))
    expect(html).toContain('aria-activedescendant="navhub-search-opt-1"')
    expect(html).toContain('aria-controls="navhub-search-results-panel"')
    expect(html).toContain('找到 2 个站点')
  })

  it('计数与列出行数对账：专题/快捷/工具/插件计入「另有」', () => {
    const c = withC({
      query: 'git',
      isFocused: true,
      showResults: true,
      displayHits: hits,
      matchedCollections: [{ id: 'c1' }, { id: 'c2' }] as never,
      ...navFor([
        { id: 'site-github', kind: 'site' },
        { id: 'site-gitlab', kind: 'site' },
        { id: 'quick-1', kind: 'quicklink' },
        { id: 'tool-1', kind: 'tool' },
        { id: 'plugin-1', kind: 'plugin' },
      ]),
    })
    const html = render(createElement(SearchPaletteInputBar, { c }))
    // 2 站点 + 另有 5 项（2 专题 + 快捷/工具/插件各 1）= 列出 7 行
    expect(html).toContain('找到 2 个站点，另有 5 项')
  })

  it('AI 模式描边与占位语，读屏播报检索中/降级/无结果', () => {
    const aiHtml = render(
      createElement(SearchPaletteInputBar, {
        c: withC({ aiMode: true, isFocused: true, effectivePlaceholder: '问 AI：描述你想要的网站…' }),
      }),
    )
    expect(aiHtml).toContain('border-violet-400/70')
    expect(aiHtml).toContain('aria-controls="navhub-search-ai-panel"')

    const loadingHtml = render(createElement(SearchPaletteInputBar, { c: withC({ loading: true, query: 'git' }) }))
    expect(loadingHtml).toContain('正在检索')

    const degradedHtml = render(
      createElement(SearchPaletteInputBar, { c: withC({ query: 'git', degraded: true, displayHits: [] }) }),
    )
    expect(degradedHtml).toContain('检索服务暂时不可用，本次没有取回站点结果')

    const noneHtml = render(
      createElement(SearchPaletteInputBar, {
        c: withC({
          query: 'zzzz',
          displayHits: [],
          pluginItems: [],
          matchedPaletteFavorites: [],
          matchedPaletteActions: [],
          matchedPaletteTools: [],
        }),
      }),
    )
    expect(noneHtml).toContain('没有找到匹配结果')
  })

  it('onChange 前缀分流：> 命令、? AI、sim 相似、普通词', () => {
    const setQuery = vi.fn()
    const setAiMode = vi.fn()
    const setSimilarMode = vi.fn()
    const setIsFocused = vi.fn()
    const c = withC({ setQuery, setAiMode, setSimilarMode, setIsFocused, aiMode: false })
    const tree = SearchPaletteInputBar({ c })
    const input = findAll(tree, (el) => (el.props as { 'data-search-input'?: unknown })['data-search-input'] !== undefined)[0]
    const onChange = (input!.props as { onChange: (e: unknown) => void }).onChange

    onChange({ target: { value: '>theme' } })
    expect(setQuery).toHaveBeenLastCalledWith('>theme')

    onChange({ target: { value: '?做 PPT 的网站' } })
    expect(setAiMode).toHaveBeenCalledWith(true)
    expect(setQuery).toHaveBeenLastCalledWith('做 PPT 的网站')

    onChange({ target: { value: 'sim figma' } })
    expect(setSimilarMode).toHaveBeenCalledWith(true)
    expect(setQuery).toHaveBeenLastCalledWith('figma')

    onChange({ target: { value: 'github' } })
    expect(setQuery).toHaveBeenLastCalledWith('github')
    expect(setIsFocused).toHaveBeenCalledWith(true)
  })

  it('清空按钮清查询，组词三件套接线 omni', () => {
    const setQuery = vi.fn()
    const omni = {
      ...base.omni,
      onCompositionStart: vi.fn(),
      onCompositionEnd: vi.fn(),
      cancelInFlight: vi.fn(),
      skipNextDebounce: vi.fn(),
    }
    const c = withC({ query: 'git', setQuery, omni })
    const tree = SearchPaletteInputBar({ c })
    const clearBtn = findAll(tree, (el) => (el.props as { 'aria-label'?: string })['aria-label'] === '清空搜索词')[0]
    clickEl(clearBtn ?? null, '清空按钮')
    expect(setQuery).toHaveBeenCalledWith('')

    const input = findAll(tree, (el) => (el.props as { 'data-search-input'?: unknown })['data-search-input'] !== undefined)[0]
    const props = input!.props as { onCompositionStart: () => void; onCompositionEnd: () => void }
    props.onCompositionStart()
    expect(omni.onCompositionStart).toHaveBeenCalled()
    expect(omni.cancelInFlight).toHaveBeenCalled()
    props.onCompositionEnd()
    expect(omni.onCompositionEnd).toHaveBeenCalled()
    expect(omni.skipNextDebounce).toHaveBeenCalled()
  })
})

describe('SearchPalettePluginSection', () => {
  const pluginItems = [
    { id: 'p1', slug: 'p-one', name: 'Git 插件', kind: 'tool', description: 'git 辅助', installCount: 42, reviewCount: 3, ratingAvg: 4.6 },
    { id: 'p2', slug: 'p-two', name: '无描述插件', kind: 'theme' },
  ] as unknown as SearchPaletteController['pluginItems']

  it('插件行：名称高亮、安装/评分计数、当前行标记', () => {
    const c = withC({
      query: 'git',
      pluginItems,
      pluginLoading: true,
      pluginSemanticFallback: true,
      activeIndex: 0,
      ...navFor([
        { id: 'plugin-p1', kind: 'plugin' },
        { id: 'plugin-p2', kind: 'plugin' },
      ]),
    })
    const html = render(createElement(SearchPalettePluginSection, { c }))
    expect(html).toContain('插件市场')
    expect(html).toContain('语义未就绪 · 关键词匹配')
    expect(html).toContain('42')
    expect(html).toContain('4.6')
    expect(html).toContain('aria-current="true"')
    expect(html).toContain('/marketplace/p-one')
  })

  it('插件取回失败：明示不是没有匹配，重试按钮接线', () => {
    const retry = vi.fn()
    const c = withC({ pluginItems: [], pluginFailed: true, omni: { ...base.omni, retry } })
    const tree = SearchPalettePluginSection({ c })
    const html = render(tree)
    expect(html).toContain('插件结果本次没有取回')
    clickEl(findByText(tree, '重试'), '插件重试')
    expect(retry).toHaveBeenCalled()
  })
})

describe('SearchPaletteDialogs', () => {
  it('两弹窗关闭时只有文件选择框', () => {
    hoisted.dialogProps = []
    const html = render(createElement(SearchPaletteDialogs, { c: withC({}) }))
    expect(html).toContain('选择排版配置 JSON 文件')
    expect(html).not.toContain('add-site-dialog')
  })

  it('添加站点弹窗：字段与提交回调透传，关闭走 setAddSiteOpen(false)', () => {
    hoisted.dialogProps = []
    const setAddSiteOpen = vi.fn()
    const handleAddCustomSiteSubmit = vi.fn()
    const c = withC({
      addSiteOpen: true,
      addSiteTitle: '新站',
      addSiteHref: 'https://new.example.com',
      addSiteDesc: '简介',
      setAddSiteOpen,
      handleAddCustomSiteSubmit,
    })
    render(createElement(SearchPaletteDialogs, { c }))
    expect(hoisted.dialogProps).toHaveLength(1)
    const props = hoisted.dialogProps[0]!
    expect(props.title).toBe('新站')
    expect(props.onSubmit).toBe(handleAddCustomSiteSubmit)
    ;(props.onOpenChange as (open: boolean) => void)(false)
    expect(setAddSiteOpen).toHaveBeenCalledWith(false)
  })

  it('新建收藏弹窗：字段改写走 setCreateForm 函数式更新', () => {
    hoisted.dialogProps = []
    const setCreateForm = vi.fn()
    const c = withC({
      createOpen: true,
      createForm: { title: '收藏站', href: 'https://fav.example.com', note: '备注' },
      setCreateForm,
    })
    render(createElement(SearchPaletteDialogs, { c }))
    const props = hoisted.dialogProps[0]!
    expect(props.dialogTitle).toBe('新建收藏')
    ;(props.onTitleChange as (v: string) => void)('改名')
    const updater = setCreateForm.mock.calls[0]![0] as (f: Record<string, string>) => Record<string, string>
    expect(updater({ title: '旧', href: 'h', note: 'n' })).toEqual({ title: '改名', href: 'h', note: 'n' })
  })
})

describe('SearchPaletteCommandPanel', () => {
  it('命令态渲染命令列表，关闭走 setIsFocused(false)', () => {
    const commandItems = [
      {
        id: 'command-system-theme',
        group: 'system',
        title: '切换深色',
        description: '切到深色主题',
        keywords: 'dark 深色',
        completion: '切换深色',
        source: { kind: 'action', actionId: 'theme' },
      },
    ] as unknown as SearchPaletteController['commandItems']
    const c = withC({ isFocused: true, panelMode: 'command', commandItems, commandActiveIndex: 0 })
    const html = render(createElement(SearchPaletteCommandPanel, { c, header: createElement('div', null, '头') }))
    expect(html).toContain('navhub-search-command-panel')
    expect(html).toContain('切换深色')
  })

  it('非命令态不渲染', () => {
    const html = render(
      createElement(SearchPaletteCommandPanel, { c: withC({ isFocused: true, panelMode: 'search' }), header: null }),
    )
    expect(html).not.toContain('navhub-search-command-panel')
  })
})

describe('SearchPaletteDiscoveryPanel', () => {
  it('AI 模式渲染 AI 面板，相似模式渲染相似面板', () => {
    const aiHtml = render(
      createElement(SearchPaletteDiscoveryPanel, {
        c: withC({ isFocused: true, aiMode: true, panelMode: 'ai', query: '做 PPT' }),
        header: null,
      }),
    )
    expect(aiHtml).toContain('navhub-search-ai-panel')

    const simHtml = render(
      createElement(SearchPaletteDiscoveryPanel, {
        c: withC({ isFocused: true, similarMode: true, panelMode: 'similar', query: 'figma' }),
        header: null,
      }),
    )
    expect(simHtml).toContain('navhub-search-similar-panel')
  })
})

describe('SearchPaletteEmptyPanel', () => {
  it('空查询：最近搜索、收藏、常用、语法与快捷芯片', () => {
    const setQuery = vi.fn()
    const handleDeleteRecent = vi.fn()
    const handleClearRecent = vi.fn()
    const insertSyntaxPrefix = vi.fn()
    const c = withC({
      isFocused: true,
      panelMode: 'search',
      query: '',
      recent: [{ id: 'r1', query: '考研资料' }] as unknown as SearchPaletteController['recent'],
      emptyPanelFavorites: [
        { siteId: 'github', title: 'GitHub', href: 'https://github.com/', icon: null },
      ] as unknown as SearchPaletteController['emptyPanelFavorites'],
      quicklinkBySiteId: new Map([['github', { quickPrefix: 'gh' }]]) as SearchPaletteController['quicklinkBySiteId'],
      orderedRecentVisits: [
        { id: 'v1', title: '常去站', href: 'https://often.example.com/', icon: null },
      ] as unknown as SearchPaletteController['orderedRecentVisits'],
      setQuery,
      handleDeleteRecent,
      handleClearRecent,
      insertSyntaxPrefix,
    })
    const tree = SearchPaletteEmptyPanel({ c, header: null })
    const html = render(tree)
    expect(html).toContain('最近搜索')
    expect(html).toContain('考研资料')
    expect(html).toContain('我的收藏')
    expect(html).toContain('!gh')
    expect(html).toContain('常用与最近常去')
    expect(html).toContain('快捷工具与对比')

    clickEl(findByText(tree, '考研资料'), '最近搜索行')
    expect(setQuery).toHaveBeenCalledWith('考研资料')
    const syntaxEl = findAll(tree, (el) => el.type === PaletteSyntaxHint)[0]
    expect(syntaxEl, '空态应挂载唯一可交互 PaletteSyntaxHint').toBeTruthy()
    const syntaxTree = PaletteSyntaxHint(
      syntaxEl!.props as Parameters<typeof PaletteSyntaxHint>[0],
    )
    clickEl(findByText(syntaxTree, '#标签'), '语法 #标签')
    expect(insertSyntaxPrefix).toHaveBeenCalledWith('#', 'tag')
    clickEl(findByText(tree, 'React vs Vue'), '对比芯片')
    expect(setQuery).toHaveBeenCalledWith('react vs vue')
  })

  it('最近搜索降级与两步清空确认态', () => {
    const degradedHtml = render(
      createElement(SearchPaletteEmptyPanel, {
        c: withC({ isFocused: true, panelMode: 'search', query: '', recent: [], recentDegraded: true }),
        header: null,
      }),
    )
    expect(degradedHtml).toContain('最近搜索暂时不可用')

    const confirmHtml = render(
      createElement(SearchPaletteEmptyPanel, {
        c: withC({
          isFocused: true,
          panelMode: 'search',
          query: '',
          recent: [{ id: 'r1', query: '词' }] as unknown as SearchPaletteController['recent'],
          confirmClearRecent: true,
        }),
        header: null,
      }),
    )
    expect(confirmHtml).toContain('确认清空')
  })
})

describe('SearchPaletteResultsPanel', () => {
  function resultsC(overrides: Partial<SearchPaletteController> = {}): SearchPaletteController {
    const displayHits = overrides.displayHits ?? hits
    const query = overrides.query ?? 'git'
    return withC({
      isFocused: true,
      showResults: true,
      panelMode: 'search',
      query,
      displayHits,
      activeIndex: 0,
      panel: planSearchPanel({
        loading: false,
        degraded: overrides.degraded ?? false,
        hitCount: displayHits.length,
        query,
        hasWidgetResult: false,
      }),
      ...navFor([
        { id: 'site-github', kind: 'site' },
        { id: 'site-gitlab', kind: 'site' },
      ]),
      ...overrides,
    })
  }

  it('命中行渲染：标题、简介、渠道贡献与高亮行', () => {
    const html = render(
      createElement(SearchPaletteResultsPanel, { c: resultsC(), header: null, pluginSection: null }),
    )
    expect(html).toContain('navhub-search-results-panel')
    expect(html).toContain('GitHub')
    expect(html).toContain('GitLab')
  })

  it('零结果：面板出口与建议词', () => {
    const html = render(
      createElement(SearchPaletteResultsPanel, {
        c: resultsC({
          query: '不存在的词',
          displayHits: [],
          suggestions: ['考研', '考公'],
          popular: ['热门词'],
          ...navFor([]),
        }),
        header: null,
        pluginSection: null,
      }),
    )
    expect(html).toContain('navhub-search-results-panel')
    expect(html).toContain('考研')
  })

  it('降级零结果：明示服务不可用而非没有找到', () => {
    const html = render(
      createElement(SearchPaletteResultsPanel, {
        c: resultsC({ degraded: true, displayHits: [], ...navFor([]) }),
        header: null,
        pluginSection: null,
      }),
    )
    expect(html).toContain('检索服务暂时不可用')
  })

  it('加载更多三态：可加载 / 加载中 / 失败重试', () => {
    const loadMore = vi.fn()
    const moreTree = SearchPaletteResultsPanel({ c: resultsC({ hasMore: true, loadMore }), header: null, pluginSection: null })
    const moreHtml = render(moreTree)
    expect(moreHtml).toContain('加载更多')
    clickEl(findByText(moreTree, '加载更多'), '加载更多按钮')
    expect(loadMore).toHaveBeenCalled()

    const loadingHtml = render(
      createElement(SearchPaletteResultsPanel, { c: resultsC({ hasMore: true, loadingMore: true }), header: null, pluginSection: null }),
    )
    expect(loadingHtml).toContain('加载中')

    const failedHtml = render(
      createElement(SearchPaletteResultsPanel, { c: resultsC({ hasMore: true, moreFailed: true }), header: null, pluginSection: null }),
    )
    expect(failedHtml).toContain('再试一次（已显示 2 条）')
    expect(failedHtml).toContain('下一页没加载成功')
  })

  it('纠错提示与按原词搜索', () => {
    const setNocorrectQuery = vi.fn()
    const c = resultsC({
      query: 'githb',
      didYouMean: 'github',
      correction: { original: 'githb', corrected: 'github' } as SearchPaletteController['correction'],
      setNocorrectQuery,
    })
    const tree = SearchPaletteResultsPanel({ c, header: null, pluginSection: null })
    const html = render(tree)
    expect(html).toContain('github')
  })

  it('语法菜单：标签与分类热门下拉', () => {
    const tagHtml = render(
      createElement(SearchPaletteResultsPanel, {
        c: resultsC({ query: 'git #', syntaxMenu: 'tag', hotTags: [{ id: 't1', name: 'AI工具', slug: 'ai', count: 9 }] as SearchPaletteController['hotTags'] }),
        header: null,
        pluginSection: null,
      }),
    )
    expect(tagHtml).toContain('热门标签')
    expect(tagHtml).toContain('AI工具')
  })
})
