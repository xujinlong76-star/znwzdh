/**
 * P20 找站问卷 v1（W6）：/search 结果页集成——问卷横幅 + 隐藏成本行 +
 * 全表出口 + P12 占位 + Q2 空态。
 *
 * 真渲染断言：用 react-dom/server 的 renderToStaticMarkup 直接渲染
 * SearchResults / ResultRow（search-plugin-results.test.ts 与
 * p3-13-search-result-row.test.ts 同款先例；node 无 jsdom）。
 * next/link 替成直通 <a>；ZeroResultActions / WantedActions 是客户端岛，
 * 本文件只测 quiz 分支的挂载与否，不测它们本身（沿用插件测试的桩口径）。
 *
 * W4 文件（lib/find-site-quiz.ts / find-site-quiz-rules.json /
 * find-site-quiz-copy.ts）截至本轮尚未落盘：本文件只测 SearchResults 的
 * quiz prop 渲染，不 import W4 模块；W4 落盘后复核 page.tsx 接线。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ResultRow, SearchResults, type FindSiteQuizContext } from '../src/app/search/search-results'
import type { HubSearchHit, HubSearchResult, HubSite } from '../src/lib/navhub-api'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel + '（候选：' + candidates.join(' | ') + '）')
  return readFileSync(hit, 'utf8')
}

// mock 卫生兜底：isolate:false 下同 worker 的后续文件会看到本文件留下的
// 跨模块 mock，这里统一清掉（drama-due-badge.test.ts 同款）。
afterAll(() => {
  vi.resetModules()
})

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

vi.mock('@/components/search/zero-result-actions', async () => {
  const React = await import('react')
  return {
    ZeroResultActions: ({ query }: { query: string }) =>
      React.createElement(
        'div',
        { 'data-testid': 'zero-result-actions' },
        `让 AI 帮我找「${query}」`,
        '投稿收录这个站',
      ),
  }
})

vi.mock('@/components/search/wanted-actions', async () => {
  const React = await import('react')
  return {
    WantedActions: () =>
      React.createElement('div', { 'data-testid': 'wanted-actions' }, '存为待找', '新建收藏'),
  }
})

/* ---------- fixtures（W2 清单原文） ---------- */

/** freemium 站隐藏成本注记（W2 §5 原文：起点中文网 Tier B）。 */
const QIDIAN_HIDDEN_COST = {
  siteId: 'site-qidian',
  label: '付费章节',
  detail: '免费章节之后按章节/VIP 付费；免费额度只覆盖部分内容。',
}

/** Q2「言情」偏好在 Tier A 下为空的原因（W2 §3.3 原文口径）。 */
const YANQING_EMPTY_REASON =
  '该偏好下本站暂无完全免费的小说站：言情站均为免费章节 + 付费章节，无完全免费站。'

const QUIZ: FindSiteQuizContext = {
  ruleIds: ['q1-default'],
  hiddenCosts: [QIDIAN_HIDDEN_COST],
  emptyReason: YANQING_EMPTY_REASON,
}

function siteHit(id: string, title: string, url: string): HubSearchHit {
  return {
    siteId: id,
    score: 1,
    contributions: {},
    site: {
      id,
      title,
      url,
      description: `${title} 的描述`,
      tags: ['小说'],
      status: 'active',
    } as unknown as HubSite,
  }
}

function siteResult(over: Partial<HubSearchResult> = {}): HubSearchResult {
  return {
    hits: [],
    suggestions: [],
    popular: [],
    ...over,
  } as unknown as HubSearchResult
}

function renderSearch(props: Partial<Parameters<typeof SearchResults>[0]>): string {
  return renderToStaticMarkup(
    createElement(SearchResults, {
      q: '',
      page: 1,
      tag: '小说',
      facets: { pricing: ['free', 'freemium', 'open_source'] },
      result: siteResult(),
      failed: false,
      unavailable: [],
      plugins: null,
      recommended: [],
      ...props,
    }),
  )
}

function renderQuizHits(): string {
  return renderSearch({
    quiz: QUIZ,
    result: siteResult({
      hits: [
        siteHit('site-fanqie', '番茄小说', 'https://www.fanqienovel.com'),
        siteHit('site-qidian', '起点中文网', 'https://www.qidian.com'),
      ],
    }),
  })
}

/** W1 §6.2 黑名单（结果页 + 问卷 UI，零出现）。 */
const BANNED_WORDS = [
  '最好',
  '第一',
  '首选',
  '推荐',
  '最优',
  '最值得',
  '必备',
  '必看',
  '第一名',
  'Top1',
  '排名',
  '胜者',
  '冠军',
  '完胜',
  '碾压',
  '强烈推荐',
  '不容错过',
  '闭眼选',
  '无脑选',
  'AI 推荐',
  '智能推荐',
  '为你精选',
  '猜你喜欢',
]

/* ---------- 横幅 ---------- */

describe('P20 W6：问卷横幅（两句标注 + 弱溯源注明）', () => {
  it('横幅含两句标注：规则匹配，非 AI 生成 / 粗筛、未逐站核实', () => {
    const html = renderQuizHits()
    expect(html).toContain('data-quiz-banner')
    expect(html).toContain('规则匹配，非 AI 生成')
    expect(html).toContain('粗筛、未逐站核实')
  })

  it('弱溯源注明存在：日期写「记录更新于」，不写「核实于」；unknown 写未标注', () => {
    const html = renderQuizHits()
    expect(html).toContain('记录更新于')
    expect(html).not.toContain('核实于')
    expect(html).toContain('未标注（尚未核实，不代表免费）')
  })

  it('无 quiz 时不渲染横幅（行为零变化）', () => {
    const html = renderSearch({
      result: siteResult({ hits: [siteHit('site-fanqie', '番茄小说', 'https://www.fanqienovel.com')] }),
    })
    expect(html).not.toContain('data-quiz-banner')
    expect(html).not.toContain('规则匹配，非 AI 生成')
    expect(html).not.toContain('粗筛、未逐站核实')
  })
})

/* ---------- 隐藏成本单独成行 ---------- */

describe('P20 W6：隐藏成本单独成行', () => {
  it('freemium 站（起点）单独成行，label/detail 原样展示', () => {
    const html = renderQuizHits()
    expect(html).toContain('可能产生的费用：')
    expect(html).toContain('付费章节')
    expect(html).toContain('免费章节之后按章节/VIP 付费；免费额度只覆盖部分内容。')
    // 单独成行：独立 <p> 元素，不是并进站描述。
    expect(html).toMatch(/<p data-quiz-hidden-cost[^>]*>/)
  })

  it('free 站（番茄）无隐藏成本行：全页只出现一次费用行，不写空行', () => {
    const html = renderQuizHits()
    expect(html.match(/可能产生的费用：/g)).toHaveLength(1)
    expect(html.match(/data-quiz-hidden-cost/g)).toHaveLength(1)
  })

  it('ResultRow 直渲染：有注记出独立行，无注记不出行', () => {
    const withCost = renderToStaticMarkup(
      createElement(ResultRow, {
        hit: siteHit('site-qidian', '起点中文网', 'https://www.qidian.com'),
        q: '',
        hiddenCost: QIDIAN_HIDDEN_COST,
      }),
    )
    expect(withCost).toContain('data-quiz-hidden-cost')
    const withoutCost = renderToStaticMarkup(
      createElement(ResultRow, {
        hit: siteHit('site-fanqie', '番茄小说', 'https://www.fanqienovel.com'),
        q: '',
      }),
    )
    expect(withoutCost).not.toContain('data-quiz-hidden-cost')
    expect(withoutCost).not.toContain('可能产生的费用：')
  })
})

/* ---------- 全表出口 ---------- */

describe('P20 W6：全表出口（两个纯 <a> 链接）', () => {
  it('查看全部小说站（清掉问卷 facets 的 tag=小说列表）与清除问卷筛选（回 /search 空态）', () => {
    const html = renderQuizHits()
    expect(html).toContain('>查看全部小说站</a>')
    expect(html).toContain('href="/search?tag=%E5%B0%8F%E8%AF%B4"')
    expect(html).toContain('>清除问卷筛选</a>')
    expect(html).toContain('href="/search"')
  })
})

/* ---------- P12 占位 ---------- */

describe('P20 W6：P12 对比卡入口占位', () => {
  it('占位按钮为 disabled、无 href，文案与说明照抄 W3 §3.2', () => {
    const html = renderQuizHits()
    expect(html).toContain('并排对照（即将推出）')
    expect(html).toContain('对照功能正在接入中，先看看下面这些站的详情。')
    const button = html.match(/<button[^>]*>并排对照（即将推出）<\/button>/)
    expect(button).not.toBeNull()
    expect(button?.[0]).toContain('disabled')
    expect(button?.[0]).not.toContain('href')
  })

  it('每站保留真实的站详情出口（标题链进 /site/:id）', () => {
    const html = renderQuizHits()
    expect(html).toContain('href="/site/site-fanqie"')
    expect(html).toContain('href="/site/site-qidian"')
  })

  it('无 quiz 时不渲染占位按钮', () => {
    const html = renderSearch({
      result: siteResult({ hits: [siteHit('site-fanqie', '番茄小说', 'https://www.fanqienovel.com')] }),
    })
    expect(html).not.toContain('并排对照（即将推出）')
  })
})

/* ---------- Q2 空态 ---------- */

describe('P20 W6：Q2 空态（言情/同人偏好在 Tier A 下为空）', () => {
  it('空态 + 明示原因 + 保留全表出口，不出现通用零结果文案', () => {
    const html = renderSearch({ quiz: QUIZ, result: siteResult({ hits: [] }) })
    expect(html).toContain('data-quiz-empty-state')
    expect(html).toContain(YANQING_EMPTY_REASON)
    expect(html).toContain('>查看全部小说站</a>')
    expect(html).toContain('>清除问卷筛选</a>')
    // 通用 EmptyResults 被替换，不再出现「标签下暂时没有站点」。
    expect(html).not.toContain('标签「小说」下暂时没有站点。')
  })

  it('无偏好原因时用通用空态文案，仍保留全表出口', () => {
    const html = renderSearch({
      quiz: { ruleIds: [], hiddenCosts: [], emptyReason: null },
      result: siteResult({ hits: [] }),
    })
    expect(html).toContain('按问卷偏好筛选后，暂无完全免费的小说站。')
    expect(html).toContain('>查看全部小说站</a>')
    expect(html).toContain('>清除问卷筛选</a>')
  })
})

/* ---------- 措辞禁令 ---------- */

describe('P20 W6：全页措辞禁令（黑名单零出现）', () => {
  it('问卷结果页（有结果态 + 空态）渲染 HTML 不含黑名单措辞', () => {
    const pages = [
      renderQuizHits(),
      renderSearch({ quiz: QUIZ, result: siteResult({ hits: [] }) }),
    ]
    for (const html of pages) {
      for (const word of BANNED_WORDS) {
        expect(html).not.toContain(word)
      }
    }
  })
})

/* ---------- 接线锚定（W1 §3.3：参数名定稿写进测试） ---------- */

describe('P20 W6：page.tsx 问卷接线锚定', () => {
  it('问卷跳转参数名为 quiz=free-novel，page.tsx 组装 quiz prop 传给 SearchResults', () => {
    const pageSrc = overlaySource('src/app/search/page.tsx')
    expect(pageSrc).toContain("sp.quiz === 'free-novel'")
    expect(pageSrc).toContain('quiz={quiz}')
    // 隐藏成本行接 W4 规则表（只读 import），且只取 freemium/paid 注记。
    expect(pageSrc).toContain('QUIZ_RULES.hiddenCosts')
    expect(pageSrc).toContain("entry.pricing === 'freemium'")
    const resultsSrc = overlaySource('src/app/search/search-results.tsx')
    expect(resultsSrc).toContain('quiz?: FindSiteQuizContext')
  })
})
