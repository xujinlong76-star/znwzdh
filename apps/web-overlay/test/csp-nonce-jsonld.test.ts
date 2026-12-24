/**
 * JSON-LD 内联脚本的 CSP nonce 挂载（nonce 档 enforce 下无 nonce 的
 * 内联脚本会被浏览器直接拦掉，结构化数据等于白写）。
 *
 * 真实渲染断言：SiteDecisionKit 的 FAQ JSON-LD 在 meta nonce 在场时
 * script 标签带同一 nonce；无 meta（构建期档/SSR 首帧）时不带 nonce
 * 属性也不抛错。渲染走 react-dom/server（仓库无 jsdom，见
 * accessible-dialog.test.ts 头注），document 以最小桩提供 meta 查询——
 * 被测的是组件 + hook 的真实取值链，不是源码文本。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { SiteDecisionKit } from '../src/components/site-decision-kit'
import type { HubSite } from '../src/lib/navhub-api'
import type { SiteDecision } from '../src/lib/site-decision'

const site = {
  id: 'site-1',
  title: '示例站',
  url: 'https://example.com',
  description: '示例',
  tags: [],
  facets: {},
  health: null,
  iconKey: null,
  screenshotKey: null,
} as unknown as HubSite

const decision: SiteDecision = {
  pricing: { value: 'free', label: '完全免费' },
  categoryRank: { rank: 3, total: 20, percentile: 85 },
  favoritesCount: 12,
  health: {
    ok: true,
    httpStatus: 200,
    latencyMs: 120,
    lastCheckedAt: 1765000000000,
    checks: 5,
    okRate: 1,
    trend: 'stable',
  },
  screenshotKey: null,
  visitCount: 42,
}

function renderKit(): string {
  return renderToString(
    createElement(SiteDecisionKit, {
      site,
      decision,
      categoryTitle: '工具',
      alternatives: [],
    }),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('SiteDecisionKit FAQ JSON-LD nonce', () => {
  it('meta nonce 在场：ld+json script 带同一 nonce', () => {
    vi.stubGlobal('document', {
      querySelector: (selector: string) =>
        selector === 'meta[name="csp-nonce"]'
          ? { getAttribute: (name: string) => (name === 'content' ? 'kitnonce99' : null) }
          : null,
    })
    const html = renderKit()
    expect(html).toContain('application/ld+json')
    expect(html).toContain('nonce="kitnonce99"')
    expect(html).toContain('FAQPage')
  })

  it('无 meta（构建期档）：script 不带 nonce 且内容完整', () => {
    const html = renderKit()
    expect(html).toContain('application/ld+json')
    expect(html).not.toContain('nonce=')
    expect(html).toContain('FAQPage')
  })

  it('decision 为 null：不渲染 FAQ 块（无数据不冒充）', () => {
    const html = renderToString(
      createElement(SiteDecisionKit, {
        site,
        decision: null,
        categoryTitle: null,
        alternatives: [],
      }),
    )
    expect(html).not.toContain('FAQPage')
    expect(html).toContain('决策摘要')
  })
})
