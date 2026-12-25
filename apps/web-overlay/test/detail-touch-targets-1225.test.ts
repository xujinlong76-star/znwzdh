/**
 * 单17：详情页 390px 触摸目标 ≥44px 根治守卫（2026-12-25，先红后绿）。
 *
 * 背景：单14（feat/integration2-1225@74ca89cc）真实 Chrome 390px 审计实测
 * detail 页仍存 12 个 <44px <button>：
 *   - 2× 去对比（site-detail-view.tsx renderComparePickBar，62×28）
 *   - 9× .sl-pill（globals.css，min-h-9 = 36px）
 *   - 1× 纠错（site-decision-kit.tsx，22×18）
 *
 * 本守卫锁三处根治：移动端均达 ≥44px（h-11 / min-h-11 + min-w-11），桌面端保持紧凑。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SiteDecisionKit } from '../src/components/site-decision-kit'
import type { HubSite } from '../src/lib/navhub-api/types'
import type { SiteDecision } from '../src/lib/site-decision'

const HERE = dirname(fileURLToPath(import.meta.url))
function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('overlay 缺少文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

describe('单17 · 详情页 390px 触摸目标 ≥44px 根治守卫', () => {
  it('site-detail-view.tsx 的 renderComparePickBar「去对比」按钮改 h-11 sm:h-7', () => {
    const src = overlayFile('src/components/site-detail-view.tsx')
    const fnStart = src.indexOf('const renderComparePickBar = () =>')
    expect(fnStart).toBeGreaterThan(-1)
    const labelAt = src.indexOf('去对比', fnStart)
    expect(labelAt).toBeGreaterThan(fnStart)
    const btnStart = src.lastIndexOf('<Button', labelAt)
    expect(btnStart).toBeGreaterThan(fnStart)
    const btnTag = src.slice(btnStart, src.indexOf('>', btnStart) + 1)
    expect(btnTag).toContain('h-11 sm:h-7')
    expect(btnTag).not.toContain('className="h-7 text-xs"')
  })

  it('globals.css 的 .sl-pill 在移动端达 min-h-11（≥44px），桌面保持 min-h-8', () => {
    const css = overlayFile('src/styles/globals.css')
    const start = css.indexOf('.sl-pill {')
    expect(start).toBeGreaterThan(-1)
    const block = css.slice(start, css.indexOf('}', start))
    expect(block).toContain('min-h-11')
    expect(block).toContain('sm:min-h-8')
    expect(block).not.toContain('min-h-9')
  })

  it('SiteDecisionKit「纠错」按钮在移动端达 min-h-11 min-w-11 且具键盘焦点环', () => {
    const sampleSite = {
      id: 'touch-sample',
      title: 'Google',
      url: 'https://www.google.com/',
      description: '搜索',
      tags: ['搜索'],
      facets: { platform: ['web'] },
      actions: [],
    } as unknown as HubSite
    const decision: SiteDecision = {
      pricing: { value: 'free', label: '完全免费' },
      categoryRank: { rank: 1, total: 50, percentile: 98 },
      favoritesCount: 10,
      health: {
        ok: true,
        httpStatus: 200,
        latencyMs: 120,
        lastCheckedAt: 1_735_000_000_000,
        checks: 10,
        okRate: 1,
        trend: 'stable',
      },
      screenshotKey: null,
      visitCount: 100,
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
    const html = renderToStaticMarkup(
      React.createElement(SiteDecisionKit, {
        site: sampleSite,
        decision,
        categoryTitle: '搜索引擎',
        alternatives: [],
        onReportFact: () => {},
      }),
    )
    const idx = html.indexOf('>纠错</button>')
    expect(idx).toBeGreaterThan(-1)
    const btnStart = html.lastIndexOf('<button', idx)
    const btnTag = html.slice(btnStart, html.indexOf('>', btnStart) + 1)
    expect(btnTag).toContain('min-h-11')
    expect(btnTag).toContain('min-w-11')
    expect(btnTag).toContain('sm:min-h-0')
    expect(btnTag).toContain('sm:min-w-0')
    expect(btnTag).toContain('focus-visible:ring-2')
  })
})
