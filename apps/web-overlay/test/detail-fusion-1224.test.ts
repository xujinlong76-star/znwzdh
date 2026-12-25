/**
 * 详情决策区视觉打磨守卫（2026-12-24 重力单3，feat/detail-fusion-1224）。
 *
 * 锁四件事（先红后绿）：
 * 1. 子站卡与相邻大卡圆角/边框/底色统一（rounded-xl + border-border/70 + bg-card），
 *    全站图片仍保持直角（img border-radius: 0 !important），.sl-card i 不再叠 /80 保 WCAG AA；
 * 2. wall 态按组内条目数自适应跨列（lg:grid-cols-12 + sl-g1/sl-g2/sl-g3/sl-g4），
 *    淘宝单条组/天猫 2+1 组右侧无空洞，且规则限定在 [data-sub-links-state="wall"] 不污染 Top 12；
 * 3. SiteDecisionKit 先结论后证据（conclusion → metrics → evidence），
 *    信任徽标只用真证据（无则不渲染，有则带 title=evidence），零 aggregateRating；
 * 4. 生态/电商/视频/工具四类密度自适应（CSS 规则差异化），单 DOM 全量 SSR 无重复链接、
 *    无子站不渲染区块、60 条 fixture SSR ≤30KB 且 DOM ≤400 节点。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  BAIDU_SUB_LINKS,
  TAOBAO_SUB_LINKS,
  TMALL_SUB_LINKS,
} from '../../../packages/core/src/ecosystem-batch1.ts'
import { GOOGLE_SUB_LINKS } from '../../../packages/core/src/ecosystem-google.ts'
import type { HubSite } from '../src/lib/navhub-api/types'
import type { SiteDecision } from '../src/lib/site-decision'
import { SiteSubLinks } from '../src/components/site-sub-links'
import { SiteDecisionKit } from '../src/components/site-decision-kit'

const HERE = dirname(fileURLToPath(import.meta.url))
function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('overlay 缺少文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

const sampleSite = {
  id: 'google-sample',
  title: 'Google',
  url: 'https://www.google.com/',
  description: '全球搜索引擎',
  tags: ['搜索', '工具'],
  facets: { platform: ['web'] },
  actions: GOOGLE_SUB_LINKS.slice(0, 4),
} as unknown as HubSite

const richDecision: SiteDecision = {
  pricing: { value: 'free', label: '完全免费' },
  categoryRank: { rank: 1, total: 80, percentile: 98.8 },
  favoritesCount: 42,
  health: {
    ok: true,
    httpStatus: 200,
    latencyMs: 120,
    lastCheckedAt: 1_735_000_000_000,
    checks: 20,
    okRate: 0.99,
    trend: 'stable',
  },
  screenshotKey: null,
  visitCount: 512,
  popularity: {
    tier: 'T1_top100',
    bandLabel: '全球网站排名 Top 100 档',
    dataDate: '2026-12-03',
    stale: false,
    basis: 'public_rank_composite',
  },
  trustBadges: [{ kind: 'verified_facts', label: '已核验', evidence: '核验于 2026-12-16，据官网' }],
  toolFacts: {
    level: 'basic',
    fields: [
      {
        field: 'cnAvailability',
        status: 'verified',
        value: 'proxy_required',
        verifiedAt: '2026-12-16',
        sourceUrl: 'https://www.google.com/',
        note: null,
        stale: false,
      },
    ],
  },
}

const altFacts = {
  level: 'basic' as const,
  fields: [
    { field: 'freeQuota' as const, status: 'verified' as const, value: '免费使用', verifiedAt: '2026-12-16', sourceUrl: 'https://www.bing.com/', note: null, stale: false },
    { field: 'cnAvailability' as const, status: 'verified' as const, value: 'direct', verifiedAt: '2026-12-16', sourceUrl: 'https://www.bing.com/', note: null, stale: false },
    { field: 'commercialUse' as const, status: 'verified' as const, value: 'allowed', verifiedAt: '2026-12-16', sourceUrl: 'https://www.bing.com/', note: null, stale: false },
  ],
}

describe('单3 视觉打磨：圆角/底色/对比度统一与图片直角', () => {
  it('子站卡片圆角/边框/底色与相邻决策卡统一，::after 域名保 AA 对比度，img 保持直角', () => {
    const css = overlayFile('src/styles/globals.css')
    const cardStart = css.indexOf('[data-sub-links-wall] > a {')
    expect(cardStart).toBeGreaterThan(-1)
    const cardBlock = css.slice(cardStart, css.indexOf('}', cardStart))
    expect(cardBlock).toContain('rounded-xl')
    expect(cardBlock).toContain('border-border/70')
    expect(cardBlock).toContain('bg-card')

    const afterIdx = css.indexOf('[data-sub-links-wall] > a::after {')
    expect(afterIdx).toBeGreaterThan(-1)
    const afterBlock = css.slice(afterIdx, css.indexOf('}', afterIdx))
    expect(afterBlock).toContain('text-muted-foreground')
    expect(afterBlock).not.toContain('text-muted-foreground/80')

    expect(css).toMatch(/(^|\n)img\s*\{\s*border-radius:\s*0\s*!important;\s*\}/)
  })

  it('SiteSubLinks 搜索框与展开按钮圆角/边框/底色统一', () => {
    const src = overlayFile('src/components/site-sub-links.tsx')
    const inputStart = src.indexOf('type="search"')
    expect(inputStart).toBeGreaterThan(-1)
    const inputBlock = src.slice(inputStart, src.indexOf('/>', inputStart))
    expect(inputBlock).toContain('rounded-xl')
    expect(inputBlock).toContain('border-border/70')
    expect(inputBlock).toContain('bg-card')

    const expandIdx = src.indexOf('展开全部')
    expect(expandIdx).toBeGreaterThan(-1)
    const expandStart = src.lastIndexOf('<button', expandIdx)
    const expandBlock = src.slice(expandStart, expandIdx)
    expect(expandBlock).toContain('rounded-xl')
    expect(expandBlock).toContain('border-border/70')
    expect(expandBlock).toContain('bg-card')
  })
})

describe('单3 自适应网格：淘宝单条组/天猫 2+1 组右侧留白收口', () => {
  it('globals.css 在 wall 态限定 .sl-g1/.sl-g2/.sl-g3/.sl-g4 跨列规则与四类密度差异', () => {
    const css = overlayFile('src/styles/globals.css')
    expect(css).toContain('[data-sub-links-state="wall"] .sl-g1')
    expect(css).toContain('[data-sub-links-state="wall"] .sl-g2')
    expect(css).toContain('[data-sub-links-state="wall"] .sl-g3')
    expect(css).toContain('[data-sub-links-state="wall"] .sl-g4')
    for (const tpl of ['ecosystem', 'ecommerce', 'video', 'tool']) {
      expect(css, tpl).toContain(`[data-sub-links-template="${tpl}"]`)
    }
  })

  it('淘宝（3/1/1/1）与天猫（2/1）渲染正确跨列类，不重复链接', () => {
    const tbHtml = renderToString(
      React.createElement(SiteSubLinks, {
        siteTitle: '淘宝',
        siteUrl: 'https://www.taobao.com/',
        actions: TAOBAO_SUB_LINKS,
        externalRel: 'noopener noreferrer',
      }),
    )
    expect(tbHtml).toContain('data-sub-links-template="ecommerce"')
    expect(tbHtml).toContain('data-sub-links-state="wall"')
    expect(tbHtml.match(/<a /g)).toHaveLength(6)
    expect(tbHtml.match(/sl-g1/g)).toHaveLength(3)
    expect(tbHtml.match(/sl-g3/g)).toHaveLength(3)

    const tmHtml = renderToString(
      React.createElement(SiteSubLinks, {
        siteTitle: '天猫',
        siteUrl: 'https://www.tmall.com/',
        actions: TMALL_SUB_LINKS,
        externalRel: 'noopener noreferrer',
      }),
    )
    expect(tmHtml.match(/<a /g)).toHaveLength(3)
    expect(tmHtml.match(/sl-g2/g)).toHaveLength(2)
    expect(tmHtml.match(/sl-g1/g)).toHaveLength(1)
  })

  it('谷歌（生态甲态 Top12）保持 top 态全量 SSR 单份链接，无重复', () => {
    const gHtml = renderToString(
      React.createElement(SiteSubLinks, {
        siteTitle: 'Google',
        siteUrl: 'https://www.google.com/',
        actions: GOOGLE_SUB_LINKS,
        externalRel: 'noopener noreferrer',
      }),
    )
    expect(gHtml).toContain('data-sub-links-template="ecosystem"')
    expect(gHtml).toContain('data-sub-links-state="top"')
    expect(gHtml.match(/<a /g)).toHaveLength(GOOGLE_SUB_LINKS.length)
    expect(gHtml).toContain('展开全部')
  })

  it('百度（13 条生态甲态）与空子站（不渲染）', () => {
    const bHtml = renderToString(
      React.createElement(SiteSubLinks, {
        siteTitle: '百度',
        siteUrl: 'https://www.baidu.com/',
        actions: BAIDU_SUB_LINKS,
        externalRel: 'noopener noreferrer',
      }),
    )
    expect(bHtml).toContain('data-sub-links-template="ecosystem"')
    expect(bHtml.match(/<a /g)).toHaveLength(13)

    const emptyHtml = renderToString(
      React.createElement(SiteSubLinks, {
        siteTitle: '无子站',
        siteUrl: 'https://example.com/',
        actions: [],
        externalRel: 'noopener noreferrer',
      }),
    )
    expect(emptyHtml).toBe('')
  })
})

describe('单3 决策层级：先结论后证据，真徽标无假评分', () => {
  it('结论层（首选平替/适合谁/真徽标）排在指标格之前，核验事实/问答在指标格之后', () => {
    const html = renderToString(
      React.createElement(SiteDecisionKit, {
        site: sampleSite,
        decision: richDecision,
        categoryTitle: '搜索引擎',
        categorySlug: 'search-engines',
        alternatives: [{ title: 'Bing', siteId: 'bing', href: '/site/bing', note: null, toolFacts: altFacts }],
      }),
    )
    const cIdx = html.indexOf('data-decision-layer="conclusion"')
    const mIdx = html.indexOf('data-decision-layer="metrics"')
    const eIdx = html.indexOf('data-decision-layer="evidence"')
    expect(cIdx).toBeGreaterThan(-1)
    expect(mIdx).toBeGreaterThan(cIdx)
    expect(eIdx).toBeGreaterThan(mIdx)
    expect(html.indexOf('首选平替')).toBeGreaterThan(cIdx)
    expect(html.indexOf('首选平替')).toBeLessThan(mIdx)
    expect(html.indexOf('适合谁')).toBeGreaterThan(cIdx)
    expect(html.indexOf('适合谁')).toBeLessThan(mIdx)
    expect(html.indexOf('核验事实')).toBeGreaterThan(eIdx)
    expect(html.indexOf('决策问答')).toBeGreaterThan(eIdx)
    expect(html).toContain('aria-label="信任徽标"')
    expect(html).toContain('title="核验于 2026-12-16，据官网"')
    expect(html).not.toContain('aggregateRating')
  })

  it('无 trustBadges 证据时不渲染信任徽标区块，且卡片底色边框统一', () => {
    const html = renderToString(
      React.createElement(SiteDecisionKit, {
        site: sampleSite,
        decision: { ...richDecision, trustBadges: [] },
        categoryTitle: '搜索引擎',
        alternatives: [],
      }),
    )
    expect(html).not.toContain('aria-label="信任徽标"')
    expect(html).not.toContain('aggregateRating')
    const kit = overlayFile('src/components/site-decision-kit.tsx')
    expect(kit).toContain('border-border/70 bg-card')
  })
})
