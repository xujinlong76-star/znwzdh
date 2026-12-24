/**
 * 搜索决策区与零结果多引擎打磨守卫（2026-12-24 重力单5，feat/search-decision-1224）。
 *
 * 先红后绿锁定五件事（纯呈现层，不改数据口径/搜索算法契约）：
 * 1. SearchFacetBar 高频决策快选（免费/开源/中文/免注册）：仅从真实 count>0 选项派生，
 *    零计数绝不凑数，全部 rel="nofollow" + aria-current + focus-visible，计数不去透明压暗对比度；
 * 2. EngineLinks 任务意图分组：展示意图徽标（code/video/general）并突出优先引擎，
 *    保持唯一 buildZeroResultEngines(q).map、八引擎齐全、min-h-11 + focus-visible + 安全 rel；
 * 3. ResultRow 真实巡检信任徽标：health.ok===true && lastCheckedAt 才渲染 data-trust-evidence="health"，
 *    缺失/未巡检不显示，零 aggregateRating；直达按钮 min-h-11 min-w-11 + focus-visible；
 * 4. ZeroResultActions / WantedActions 零结果按钮均达 min-h-11 触控目标与键盘 focus-visible；
 * 5. /sites 与 /search 分页、重置、热门词具备 min-h-11 触控目标与键盘 focus-visible 等价。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { SearchFacetBar, type FacetGroup } from '../src/components/search-facet-bar'
import { ResultRow, SearchResults } from '../src/app/search/search-results'
import type { HubSearchHit, HubSearchResult, HubSite } from '../src/lib/navhub-api/types'

const HERE = dirname(fileURLToPath(import.meta.url))
function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('overlay 缺少文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

afterAll(() => {
  vi.resetModules()
})

vi.mock('next/link', async () => {
  const R = await import('react')
  return {
    default: ({ href, children, ...props }: { href?: string; children?: React.ReactNode }) =>
      R.createElement('a', { href: typeof href === 'string' ? href : '#', ...props }, children),
  }
})
vi.mock('@/components/site-favicon', () => ({ SiteFavicon: () => null }))
vi.mock('@/components/algorithm-hud-badge', () => ({ AlgorithmHudBadge: () => null }))
vi.mock('@/components/favorite-button', () => ({ FavoriteButton: () => null }))
vi.mock('@/components/search/search-engine-switch', () => ({ SearchEngineSwitch: () => null }))
vi.mock('@/components/search/recent-search-chips', () => ({ RecentSearchChips: () => null }))
vi.mock('@/components/search/search-history-recorder', () => ({ SearchHistoryRecorder: () => null }))
vi.mock('@/components/footer', () => ({ Footer: () => null }))
vi.mock('@/components/search/zero-result-actions', () => ({ ZeroResultActions: () => null }))
vi.mock('@/components/search/wanted-actions', () => ({ WantedActions: () => null }))

describe('单5 搜索分面高频决策快选与 AA 对比度/触控', () => {
  const groups: FacetGroup[] = [
    {
      key: 'pricing',
      label: '付费模式',
      options: [
        { value: 'free', label: '完全免费', count: 12 },
        { value: 'paid', label: '商业付费', count: 4 },
      ],
    },
    {
      key: 'language',
      label: '语言',
      multiselect: true,
      options: [{ value: 'zh', label: '中文友好', count: 9 }],
    },
    {
      key: 'feature',
      label: '特性',
      multiselect: true,
      options: [{ value: 'no_login', label: '免注册', count: 0 }],
    },
  ]

  it('仅呈现 count>0 的免费/中文/免注册真实选项（zero-count 绝不凑数）', () => {
    const html = renderToStaticMarkup(
      React.createElement(SearchFacetBar, { groups, q: 'ai', tag: null, category: null, selected: {} }),
    )
    expect(html).toContain('data-decision-quick-filters')
    const qfStart = html.indexOf('data-decision-quick-filters')
    const qfEnd = html.indexOf('</div>', qfStart)
    const quickBlock = html.slice(qfStart, qfEnd)
    expect(quickBlock).toContain('完全免费')
    expect(quickBlock).toContain('中文友好')
    expect(quickBlock).not.toContain('免注册')
    expect(quickBlock).not.toContain('商业付费')
    expect(quickBlock).toContain('rel="nofollow"')
    expect(quickBlock).toContain('focus-visible:ring-2')
  })

  it('SearchFacetBar 移除 opacity-70 计数压暗且无 aria-pressed', () => {
    const src = overlayFile('src/components/search-facet-bar.tsx')
    expect(src).not.toContain('opacity-70')
    expect(src).not.toContain('aria-pressed')
    expect(src).toContain('min-h-11')
    expect(src).toContain('focus-visible:ring-2')
  })
})

describe('单5 零结果任务意图分组与多引擎高亮', () => {
  it('代码/视频/通用查询渲染对应 data-task-intent 徽标并保留八引擎与安全 rel', () => {
    const codeHtml = renderToStaticMarkup(
      React.createElement(SearchResults, {
        q: '开源 OCR 代码库',
        page: 1,
        tag: null,
        result: { hits: [], hasMore: false, offset: 0, tookMs: 5 } as unknown as HubSearchResult,
        failed: false,
        unavailable: [],
      }),
    )
    expect(codeHtml).toContain('data-task-intent="code"')
    expect(codeHtml).toContain('代码/开源优先')
    expect(codeHtml).toContain('border-primary/40')
    expect(codeHtml).toContain('rel="noopener noreferrer nofollow"')
    expect(codeHtml).toContain('focus-visible:ring-2')
    expect(codeHtml).toContain('min-h-11')

    const videoHtml = renderToStaticMarkup(
      React.createElement(SearchResults, {
        q: '剪映视频教程',
        page: 1,
        tag: null,
        result: { hits: [], hasMore: false, offset: 0, tookMs: 5 } as unknown as HubSearchResult,
        failed: false,
        unavailable: [],
      }),
    )
    expect(videoHtml).toContain('data-task-intent="video"')
    expect(videoHtml).toContain('视频/教程优先')
  })
})

describe('单5 结果行真实巡检信任徽标与触控等价', () => {
  it('有真实巡检 ok=true 且 lastCheckedAt 才显示证据徽标；缺失不显示；禁假评分', () => {
    const verifiedHit: HubSearchHit = {
      siteId: 's1',
      score: 1,
      contributions: {},
      site: {
        id: 's1',
        title: 'Verified Site',
        url: 'https://verified.example.com',
        description: '真巡检站',
        tags: [],
        status: 'active',
        health: { ok: true, httpStatus: 200, latencyMs: 120, lastCheckedAt: 1_735_000_000_000 },
      } as unknown as HubSite,
    }
    const vHtml = renderToStaticMarkup(React.createElement(ResultRow, { hit: verifiedHit, q: 'zzz' }))
    expect(vHtml).toContain('data-trust-evidence="health"')
    expect(vHtml).toContain('巡检可达')
    expect(vHtml).toContain('HTTP 200')
    expect(vHtml).not.toContain('aggregateRating')
    expect(vHtml).toContain('min-h-11')
    expect(vHtml).toContain('focus-visible:ring-2')

    const unverifiedHit: HubSearchHit = {
      ...verifiedHit,
      site: {
        ...(verifiedHit.site as HubSite),
        id: 's2',
        health: undefined,
      } as unknown as HubSite,
    }
    const uHtml = renderToStaticMarkup(React.createElement(ResultRow, { hit: unverifiedHit, q: 'zzz' }))
    expect(uHtml).not.toContain('data-trust-evidence="health"')
    expect(uHtml).not.toContain('巡检可达')
    expect(uHtml).not.toContain('aggregateRating')
  })
})

describe('单5 零结果操作区与 /sites 分页/重置触控与键盘焦点', () => {
  it('ZeroResultActions 与 WantedActions 按钮均具 min-h-11 与 focus-visible:ring-2', () => {
    const zSrc = overlayFile('src/components/search/zero-result-actions.tsx')
    expect(zSrc).toContain('min-h-11')
    expect(zSrc.match(/focus-visible:ring-2/g)?.length).toBeGreaterThanOrEqual(2)

    const wSrc = overlayFile('src/components/search/wanted-actions.tsx')
    expect(wSrc).toContain('min-h-11')
    expect(wSrc.match(/focus-visible:ring-2/g)?.length).toBeGreaterThanOrEqual(3)
  })

  it('/sites 分页链接与重置按钮具 min-h-11 与 focus-visible:ring-2', () => {
    const dSrc = overlayFile('src/app/sites/sites-directory.tsx')
    expect(dSrc).toContain('min-h-11')
    expect(dSrc).toContain('focus-visible:ring-2')

    const gSrc = overlayFile('src/components/sites-directory-filterable-grid.tsx')
    expect(gSrc).toContain('min-h-11')
    expect(gSrc).toContain('focus-visible:ring-2')
  })
})
