/**
 * 插件市场 board 第 2 批（P2-8 / P2-13 / P2-14 / P2-15）。
 *
 * 覆盖层次（本仓 vitest 是 node 环境、无 jsdom，组件 effect 跑不起来，
 * 所以“行为级”按能真实跑到的层次分层钉死，不拿源码 toContain 充数）：
 *
 *  1. 真渲染（renderToString）：hero 6 按钮的焦点 class、类型筛选器的
 *     option、移动端横滑布局 class——全部断言渲染出的 HTML。
 *  2. 真行为（纯函数）：「全部插件」回默认视图的 URL 契约——
 *     DEFAULT_MARKETPLACE_SORT + buildMarketplaceQuery，真实调用、
 *     真实断言返回值。
 *  3. 接线守卫（补充）：handleTopicClick 的 all 分支写 DEFAULT 而不是
 *     写死的 'popular'——只钉接线，行为本身由第 2 层覆盖；与
 *     plugin-market-load-failure.test.ts 的守卫同款。
 *
 * 未覆盖、需浏览器复核的缺口：Tab 到 hero 按钮时焦点框是否肉眼可见、
 * 390×844 首屏是否真的看见搜索框——node 环境没有布局与 :focus-visible，
 * 只能由 Playwright / 真机走查验证；这里覆盖到：焦点 class 真的落在
 * 6 个按钮上且基底的 outline-none 被 twMerge 合并掉、移动端横滑 class
 * 真的落在 hero 按钮行与胶囊行上。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { PluginMarketBoard } from '../src/components/plugin-market-board'
import type { HubPluginItem } from '../src/lib/navhub-api'
import {
  buildMarketplaceQuery,
  DEFAULT_MARKETPLACE_SORT,
  type MarketplaceFilterState,
} from '../src/lib/plugins/marketplace-filters'
import { PLUGIN_MANIFEST_VERSION } from '../src/lib/plugins/plugin-manifest'

const HERE = dirname(fileURLToPath(import.meta.url))

/** 定位 overlay 里的文件；镜像副本（apps/web/test）不会被误当成源 */
function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel + '（候选：' + candidates.join(' | ') + '）')
  return readFileSync(hit, 'utf8')
}

// board 的客户端导航与本地编排 hook 在 SSR 测试中不需要 Next 运行时；
// 只替换外部边界，hero / 筛选器 / 三态列表仍由真实组件渲染。
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {} }),
}))

vi.mock('@/lib/modular/use-home-diy', () => ({
  useHomeDIY: () => ({
    applyDeclarativeLayoutPack: () => {},
    categoryOrder: [],
  }),
}))

// next/link 在 node 测试环境没有 Next 运行时：替成直通 <a>，只保留 href/文案。
vi.mock('next/link', async () => {
  const React = await import('react')
  return {
    default: ({ href, children, ...props }: { href?: string; children?: React.ReactNode }) =>
      React.createElement(
        'a',
        { href: typeof href === 'string' ? href : '#', ...props },
        children,
      ),
  }
})

// next/dynamic 的弹窗在 SSR 输出里不渲染：替成空组件（与 home-drama-cinema-ssr
// 隔离 Link / hook 的做法同款；弹窗本身的覆盖在其余测试里）。
vi.mock('next/dynamic', () => ({
  default: () => () => null,
}))

// PluginCard 只测 board 的分支路由，不测卡片本身：卡片只渲染插件名。
vi.mock('@/components/plugins/plugin-card', async () => {
  const React = await import('react')
  return {
    PluginCard: ({ plugin }: { plugin: { name: string } }) =>
      React.createElement('div', { 'data-testid': 'plugin-card-stub' }, plugin.name),
  }
})

function pluginItem(slug: string, name: string): HubPluginItem {
  return {
    id: `id-${slug}`,
    slug,
    kind: 'theme',
    name,
    description: `${name} 的描述`,
    version: '1.0.0',
    manifest: {
      manifestVersion: PLUGIN_MANIFEST_VERSION,
      kind: 'theme',
      name,
      description: `${name} 的描述`,
      version: '1.0.0',
      payload: {},
    },
    source: 'test',
    status: 'published',
    installCount: 0,
    starCount: 0,
    reportCount: 0,
    createdAt: 0,
    updatedAt: 0,
  }
}

afterEach(() => {
  // mock 卫生：本文件 mock 了 next/link、next/dynamic、@/components/plugins/plugin-card
  // 三个跨模块目标，清理模块缓存，避免驻留同 worker 的后续文件。
  vi.resetModules()
})

function renderBoardHtml(): string {
  return renderToString(
    createElement(PluginMarketBoard, {
      initialItems: [pluginItem('demo-theme', '演示主题')],
      initialTotal: 1,
      initialFeatured: null,
      initialRankings: null,
    }),
  )
}

function renderBoardHtmlWith(items: HubPluginItem[], total: number, initialQ = '', initialKind = '', initialInvalidKind = ''): string {
  return renderToString(
    createElement(PluginMarketBoard, {
      initialItems: items,
      initialTotal: total,
      initialFeatured: null,
      initialRankings: null,
      initialQ,
      initialKind,
      initialInvalidKind,
    }),
  )
}

/** 统计子串出现次数 */
function countOf(html: string, needle: string): number {
  return html.split(needle).length - 1
}

const HERO_LABELS = ['已安装管家', 'Taps 订阅源', '导入插件文件', '作者中心', 'AI 生成插件', '发布插件']

/* ------------------------------------------------------------------ *
 * P2-8 — hero 6 按钮键盘焦点可见（WCAG 2.4.7）
 * ------------------------------------------------------------------ */
describe('P2-8 hero 6 按钮：Tab 聚焦时有 solid 2px 焦点框', () => {
  it('6 个 hero 按钮都带 focus-visible solid 2px outline class', () => {
    const html = renderBoardHtml()
    for (const label of HERO_LABELS) expect(html).toContain(label)
    expect(countOf(html, 'focus-visible:outline-solid')).toBe(6)
    expect(countOf(html, 'focus-visible:outline-2')).toBe(6)
    expect(countOf(html, 'focus-visible:outline-ring')).toBe(6)
    expect(countOf(html, 'focus-visible:outline-offset-2')).toBe(6)
  })

  it('渲染出的 board 里没有残留 focus-visible:outline-none（基底被 twMerge 合并掉）', () => {
    const html = renderBoardHtml()
    // 有数据态、总数已满：页面里唯一的 Button 实例就是 hero 6 个；
    // 加载更多、空态按钮、卡片按钮均不渲染，outline-none 出现即回归。
    expect(html).not.toContain('focus-visible:outline-none')
  })
})

/* ------------------------------------------------------------------ *
 * P2-13 — site-pack 筛选项（曾因种子为 0 隐藏，线上已有数据后加回）
 * ------------------------------------------------------------------ */
describe('P2-13 类型筛选器：网站包与其它 kind 都在', () => {
  it('渲染出的筛选器含 site-pack 与其余 4 个 kind', () => {
    const html = renderBoardHtml()
    expect(html).toContain('value="site-pack"')
    expect(html).toContain('网站包')
    expect(html).toContain('value="workspace-preset"')
    expect(html).toContain('value="theme"')
    expect(html).toContain('value="search-pack"')
    expect(html).toContain('value="bundle"')
  })

  it('从 URL 打开网站包筛选时，激活胶囊用中文标签而不是 slug', () => {
    const html = renderBoardHtmlWith([], 0, '', 'site-pack')
    expect(html).toContain('aria-label="移除类型筛选 网站包"')
    expect(html).not.toContain('aria-label="移除类型筛选 site-pack"')
  })
})

/* ------------------------------------------------------------------ *
 * P2-14 — 「全部插件」胶囊回默认视图（不再切到 popular）
 * ------------------------------------------------------------------ */
describe('P2-14 「全部插件」回到默认视图', () => {
  it('默认排序就是 trending，且默认状态写回地址栏是空串（/marketplace 干净）', () => {
    expect(DEFAULT_MARKETPLACE_SORT).toBe('trending')
    const clean: MarketplaceFilterState = { kind: '', q: '', sort: DEFAULT_MARKETPLACE_SORT, starred: false }
    expect(buildMarketplaceQuery(clean)).toBe('')
    // 对照：旧行为 popular 会落 ?sort=popular，地址栏不再是默认视图
    expect(buildMarketplaceQuery({ ...clean, sort: 'popular' })).toBe('?sort=popular')
  })

  it('接线守卫：handleTopicClick 的 all 分支写 DEFAULT_MARKETPLACE_SORT，不写死 popular', () => {
    const src = overlayFile('src/components/plugin-market-board.tsx')
    expect(src).not.toContain("setSort('popular')")
    const allBranch = src.slice(src.indexOf("if (topic.id === 'all')"), src.indexOf("} else if (topic.id === 'trending')"))
    expect(allBranch).toContain('setSort(DEFAULT_MARKETPLACE_SORT)')
  })
})

/* ------------------------------------------------------------------ *
 * P2-15 — 移动端 hero 精简，390px 首屏可见搜索框
 * ------------------------------------------------------------------ */
describe('P2-15 移动端 hero：6 按钮与胶囊横滑一行，不再占 610px', () => {
  it('hero 按钮行是移动端横滑一行、≥sm 恢复 3 列网格', () => {
    const html = renderBoardHtml()
    expect(html).toContain('flex gap-2 overflow-x-auto pb-1 shrink-0 sm:grid sm:grid-cols-3 sm:overflow-visible sm:pb-0')
    // 6 个 hero 按钮在横滑行里不被压扁
    expect(countOf(html, 'shrink-0')).toBeGreaterThanOrEqual(6)
  })

  it('胶囊行移动端横滑一行、≥sm 恢复换行', () => {
    const html = renderBoardHtml()
    expect(html).toContain('flex flex-nowrap overflow-x-auto items-center gap-1.5 sm:flex-wrap sm:gap-2 sm:overflow-visible')
  })

  it('hero 移动端内边距收紧（p-4 → p-3），桌面 p-7 不变', () => {
    const html = renderBoardHtml()
    expect(html).toContain('market-hero p-3 sm:p-7')
  })
})

/* ------------------------------------------------------------------ *
 * P3-7 — 空态文案不顶虚线边：空态盒子加横向 padding
 * ------------------------------------------------------------------ */
describe('P3-7 空态盒子有横向 padding，390px 下文案不贴虚线边', () => {
  it('空态盒子带 px-6：文案与虚线边框之间有 24px 缓冲', () => {
    const html = renderBoardHtmlWith([], 0)
    expect(html).toContain('市场还空着')
    expect(html).toContain('px-6 py-14 text-center border border-dashed border-border/70 rounded-2xl space-y-3')
  })

  it('有数据时不渲染空态盒子（padding 只落在空态上）', () => {
    const html = renderBoardHtml()
    expect(html).not.toContain('px-6 py-14 text-center border border-dashed border-border/70 rounded-2xl space-y-3')
  })
})

/* ------------------------------------------------------------------ *
 * P3-9 — 0 插件时排序退化说明也出现（默认 trending 等同最新发布）
 * ------------------------------------------------------------------ */
describe('P3-9 排序退化提示：0 插件环境也有说明', () => {
  it('市场为空（0 插件、无筛选、默认 trending）时退化说明仍渲染', () => {
    const html = renderBoardHtmlWith([], 0)
    expect(html).toContain('sort-degenerate-note')
    expect(html).toContain('排序结果与最新发布一致')
    expect(html).toContain('市场还空着')
  })

  it('有结果且计数全 0 时说明照常出现（旧行为不回归）', () => {
    const html = renderBoardHtml()
    expect(html).toContain('sort-degenerate-note')
    expect(html).toContain('排序结果与最新发布一致')
  })

  it('有筛选的 0 命中不显示退化说明：那是筛选无匹配，不是市场为空', () => {
    const html = renderBoardHtmlWith([], 0, '不存在的词')
    expect(html).toContain('没有匹配的插件')
    expect(html).not.toContain('sort-degenerate-note')
  })

  it('无效 kind 空态不显示「市场还空着」（深测 1224 N2：市场实际有插件）', () => {
    const html = renderBoardHtmlWith([], 0, '', '', 'nonexistent-kind-xyz')
    expect(html).not.toContain('市场还空着')
    expect(html).toContain('没有匹配的插件')
    expect(html).toContain('empty-clear-filters')
    expect(html).not.toContain('sort-degenerate-note')
  })

  it('接线守卫：退化提示不再以 items.length > 0 为渲染前提', () => {
    const src = overlayFile('src/components/plugin-market-board.tsx')
    expect(src).not.toContain('list.items.length > 0 && sortDegenerate')
  })
})
