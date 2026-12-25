import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import React from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SiteDecisionKit } from '@/components/site-decision-kit'
import type { SiteDecision } from '@/lib/site-decision'
import type { HubSite } from '@/lib/navhub-api/types'

const ROOT = resolve(process.cwd())
const NOW_MS = Date.parse('2026-12-25T08:00:00Z')

const site: HubSite = {
  id: 'site-google',
  title: 'Google',
  url: 'https://www.google.com/',
  description: '全球综合搜索引擎与生态产品矩阵。',
  status: 'active',
  tags: ['搜索', 'AI'],
  facets: { platform: ['web'] },
  screenshotKey: '/brand-icons/baidu.png',
} as unknown as HubSite

const decision: SiteDecision = {
  pricing: { value: 'free', label: '完全免费' },
  categoryRank: { rank: 1, total: 50, percentile: 100 },
  favoritesCount: 12,
  health: {
    ok: true,
    httpStatus: 200,
    latencyMs: 90,
    lastCheckedAt: NOW_MS - 3600_000,
    checks: 10,
    okRate: 1,
    trend: 'stable',
    freshness: 'fresh',
    checkedAgeMs: 3600_000,
  },
  screenshotKey: '/brand-icons/baidu.png',
  visitCount: 300,
  popularity: {
    tier: 'T1_top100',
    bandLabel: '全球网站排名 Top 100 档',
    dataDate: '2026-12-24',
    stale: false,
    basis: 'public_rank_composite',
  },
  toolFacts: {
    level: 'basic',
    fields: [
      {
        field: 'pricingModel',
        status: 'verified',
        value: '免费',
        verifiedAt: '2026-12-20',
        sourceUrl: 'https://about.google/',
        note: null,
        stale: false,
      },
    ],
  },
  trustBadges: [
    { kind: 'health_fresh', label: '近期巡检可达', evidence: 'lastCheckedAt=2026-12-25' },
    { kind: 'popularity', label: '全球网站排名 Top 100 档', evidence: 'dataDate=2026-12-24' },
    { kind: 'verified_facts', label: '已核验 1 项', evidence: 'pricingModel' },
    { kind: 'favorites', label: '12 位用户收藏', evidence: 'favorites count=12' },
  ],
}

describe('阶段3 详情信任/决策区去重、直角图标框与触控热区', () => {
  it('SiteDecisionKit 去重与客户端 TrustBadges 重复的 popularity，保留带溯源 evidence 的服务端徽标', () => {
    const html = renderToString(
      React.createElement(SiteDecisionKit, {
        site,
        decision,
        categoryTitle: '搜索引擎',
        alternatives: [],
        showScreenshot: false,
      }),
    )
    const visibleText = html.replace(/title="[^"]*"/g, '').replace(/<[^>]+>/g, ' ')
    const popHits = visibleText.match(/全球网站排名 Top 100 档/g) ?? []
    expect(popHits).toHaveLength(1)
    expect(html).toContain('aria-label="信任徽标"')
    expect(html).toContain('近期巡检可达')
    expect(html).toContain('12 位用户收藏')
    expect(html).not.toContain('data-site-screenshot')
    expect(html).not.toContain('aggregateRating')
  })

  it('SiteDetailView 传入 showScreenshot={false}、底栏对齐 effectiveHealth 且图标框直角/移动端 44px 触控', () => {
    const src = readFileSync(resolve(ROOT, 'apps/web-overlay/src/components/site-detail-view.tsx'), 'utf8')
    expect(src).toContain('showScreenshot={false}')
    expect(src).toContain('effectiveHealth?.lastCheckedAt')
    expect(src).toContain("site.status === 'broken' ? '（历史记录）' : isDecisionHealthStale ? '（已过期）' : ''")
    expect(src).not.toMatch(/w-16 h-16 rounded-2xl/)
    expect(src).not.toMatch(/w-9 h-9 rounded-lg/)
    const outboundMobile = src.match(/min-h-11 min-w-11 sm:min-h-0 sm:min-w-0 items-center justify-center text-muted-foreground hover:text-primary p-1/g) ?? []
    expect(outboundMobile.length).toBeGreaterThanOrEqual(2)
  })
})
