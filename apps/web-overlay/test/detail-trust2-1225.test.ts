/**
 * 单38 详情信任证据链先红守卫（2026-12-25，feat/detail-trust2-1225）。
 *
 * 覆盖：
 * 1. SiteDecisionKit 与 filterServerTrustBadges：异常仓库 / broken / stale / 反爬 403 / 无证据 / 空字段一律拦截；
 * 2. resolveTrustBadges：401/403/429 反爬与 404/5xx 状态码即使 ok=true 也不得发正向存活标；
 * 3. 健康格与 FAQ / trendDisplay：stale 过期降级、unchecked 不冒充可访问、broken 不出绿点、403 不报「可正常打开」；
 * 4. toolFactRows 与 verifiedFactMetaSuffix：非法/缺失 verifiedAt 纵深降级；
 * 5. popularityDisplay：manual 校核档位不得冒充纯五源合成；
 * 6. deriveClientDecisionFallback：裸「免费/订阅」与「开箱即用/零门槛」不误推；
 * 7. 零假评分、禁 aggregateRating，page.tsx 下发 serverNowMs，site-detail-view hero 胶囊对齐过期降级，similar 去掉「认证平替」。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import React from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import * as trustBadgeMod from '@/lib/trust-badge'
import { SiteDecisionKit } from '@/components/site-decision-kit'
import {
  buildDecisionFaq,
  faqPageJsonLd,
  popularityDisplay,
  toolFactRows,
  trendDisplay,
  type SiteDecision,
} from '@/lib/site-decision'
import { verifiedFactMetaSuffix } from '@/lib/seo/site-description'
import { deriveClientDecisionFallback } from '@/lib/similar-helpers'
import type { HubSite } from '@/lib/navhub-api/types'

const ROOT = resolve(process.cwd())
const readOverlay = (rel: string) =>
  readFileSync(resolve(ROOT, 'apps/web-overlay', rel), 'utf8')

const NOW_MS = Date.parse('2026-12-25T04:00:00Z')

const anomalySite = {
  id: 'nav-703b40d00e31',
  title: 'cc-switch',
  url: 'https://github.com/farion1231/cc-switch',
  description: '配置切换工具',
  status: 'active',
  tags: ['开源'],
  facets: { platform: ['web'] },
} as unknown as HubSite

const baseDecision: SiteDecision = {
  pricing: null,
  categoryRank: null,
  favoritesCount: 0,
  health: {
    ok: true,
    httpStatus: 200,
    latencyMs: 120,
    lastCheckedAt: NOW_MS - 3600_000,
    checks: 10,
    okRate: 1,
    trend: 'stable',
    freshness: 'fresh',
    checkedAgeMs: 3600_000,
  },
  screenshotKey: null,
  visitCount: 0,
  popularity: {
    tier: 'T3_top10k',
    bandLabel: '全球网站排名 Top 1万 档',
    dataDate: '2026-12-24',
    stale: false,
    basis: 'public_rank_composite',
  },
  trustBadges: [
    { kind: 'health_fresh', label: '近期巡检可达', evidence: 'lastCheckedAt=2026-12-25T03:00:00.000Z' },
    { kind: 'health_stable', label: '巡检稳定', evidence: 'checks=10 okRate=1' },
    { kind: 'popularity', label: '全球网站排名 Top 1万 档', evidence: 'dataDate=2026-12-24' },
  ],
}

describe('单38 信任徽标与异常仓/失效站/反爬拦截', () => {
  it('resolveTrustBadges 对 401/403/429 反爬及 404/5xx 即使 ok=true 也不得发存活绿标', () => {
    for (const httpStatus of [401, 403, 429, 404, 410, 500, 503]) {
      const badges = trustBadgeMod.resolveTrustBadges({
        url: 'https://example.com',
        health: {
          ok: true,
          httpStatus,
          trend: 'stable',
          freshness: 'fresh',
          lastCheckedAt: NOW_MS,
        } as trustBadgeMod.TrustBadgeInput['health'],
      })
      expect(badges, `httpStatus=${httpStatus}`).toEqual([])
    }
  })

  it('SiteDecisionKit 过滤 decision.trustBadges：异常仓禁 popularity、broken 禁 health、stale 禁假绿、零 aggregateRating', () => {
    const anomalyHtml = renderToString(
      React.createElement(SiteDecisionKit, {
        site: anomalySite,
        decision: baseDecision,
        categoryTitle: '开发工具',
        alternatives: [],
      }),
    )
    expect(anomalyHtml).not.toContain('Top 1万 档')
    expect(anomalyHtml).not.toContain('aggregateRating')
    const badgeListStart = anomalyHtml.indexOf('aria-label="信任徽标"')
    expect(badgeListStart).toBeGreaterThan(-1)
    const badgeListSlice = anomalyHtml.slice(badgeListStart, anomalyHtml.indexOf('</ul>', badgeListStart))
    expect(badgeListSlice).toContain('rounded-none')
    expect(badgeListSlice).not.toContain('rounded-full')

    const brokenSite = { ...anomalySite, id: 'broken-1', url: 'https://dead.example.com', status: 'broken' } as unknown as HubSite
    const brokenHtml = renderToString(
      React.createElement(SiteDecisionKit, {
        site: brokenSite,
        decision: baseDecision,
        categoryTitle: '开发工具',
        alternatives: [],
      }),
    )
    expect(brokenHtml).not.toContain('近期巡检可达')
    expect(brokenHtml).not.toContain('巡检稳定')
    expect(brokenHtml).not.toContain('稳定可达')
    expect(brokenHtml).not.toContain('data-trust-badge="alive"')
    expect(brokenHtml).toContain('已标记失效')
    const brokenHealthStart = brokenHtml.indexOf('<span>健康</span>')
    expect(brokenHealthStart).toBeGreaterThan(-1)
    const brokenHealthSlice = brokenHtml.slice(brokenHealthStart - 300, brokenHealthStart + 300)
    expect(brokenHealthSlice).not.toContain('bg-success')

    const staleDecision: SiteDecision = {
      ...baseDecision,
      health: {
        ...baseDecision.health,
        freshness: 'stale',
        lastCheckedAt: NOW_MS - 15 * 86_400_000,
        checkedAgeMs: 15 * 86_400_000,
      },
      popularity: { ...baseDecision.popularity!, stale: true },
    }
    const staleHtml = renderToString(
      React.createElement(SiteDecisionKit, {
        site: { ...anomalySite, id: 'stale-1', url: 'https://stale.example.com' } as unknown as HubSite,
        decision: staleDecision,
        categoryTitle: '开发工具',
        alternatives: [],
      }),
    )
    expect(staleHtml).not.toContain('近期巡检可达')
    expect(staleHtml).not.toContain('巡检稳定')
    expect(staleHtml).not.toContain('bg-success')
    expect(staleHtml).toContain('已过期')
    expect(staleHtml).not.toContain('aggregateRating')
  })

  it('filterServerTrustBadges 导出存在且拦截空字段/过期/零核验/零收藏', () => {
    const fn = (trustBadgeMod as Record<string, unknown>).filterServerTrustBadges
    expect(typeof fn).toBe('function')
    const filter = fn as (
      badges: SiteDecision['trustBadges'],
      ctx: Record<string, unknown>,
    ) => NonNullable<SiteDecision['trustBadges']>
    const out = filter(
      [
        { kind: 'health_fresh', label: '近期巡检可达', evidence: 'ok' },
        { kind: 'popularity', label: '', evidence: 'dataDate=2026-12-24' },
        { kind: 'verified_facts', label: '1 项事实已核验', evidence: 'pricingModel' },
        { kind: 'favorites', label: '1 位用户收藏', evidence: 'favorites table count' },
      ],
      {
        url: 'https://example.com',
        status: 'active',
        health: { ok: true, httpStatus: 403, freshness: 'fresh', lastCheckedAt: NOW_MS },
        popularity: baseDecision.popularity,
        toolFacts: {
          level: 'unverified',
          fields: [
            { field: 'pricingModel', status: 'verified', value: 'free', verifiedAt: '2026-02-31', sourceUrl: 'https://example.com', note: null, stale: false },
          ],
        },
        favoritesCount: 0,
      },
    )
    expect(out).toEqual([])
  })
})

describe('单38 新鲜度、核验日期纵深防御与知名度溯源', () => {
  it('trendDisplay 与 buildDecisionFaq 在 stale / unchecked / 403 态绝不报稳定可达或可正常打开', () => {
    const staleDecision: SiteDecision = {
      ...baseDecision,
      health: {
        ...baseDecision.health,
        freshness: 'stale',
        lastCheckedAt: NOW_MS - 20 * 86_400_000,
      },
    }
    const trend = trendDisplay(staleDecision.health)
    expect(trend).not.toContain('稳定可达')
    expect(trend).toContain('已过期')

    const staleFaq = buildDecisionFaq(staleDecision, { title: '示例站' })
    expect(staleFaq[1]!.a).toContain('已过期')
    expect(staleFaq[1]!.a).not.toContain('可正常打开')
    const ldStr = JSON.stringify(faqPageJsonLd(staleFaq))
    expect(ldStr).not.toContain('aggregateRating')
    expect(ldStr).toContain('已过期')

    const botFaq = buildDecisionFaq(
      { ...baseDecision, health: { ...baseDecision.health, httpStatus: 403 } },
      { title: '示例站' },
    )
    expect(botFaq[1]!.a).not.toContain('可正常打开')
    expect(botFaq[1]!.a).toMatch(/反爬|访问限制/)

    const uncheckedFaq = buildDecisionFaq(
      { ...baseDecision, health: { ...baseDecision.health, lastCheckedAt: null, freshness: 'unchecked' } },
      { title: '示例站' },
    )
    expect(uncheckedFaq[1]!.a).toContain('尚未巡检')
  })

  it('toolFactRows 与 verifiedFactMetaSuffix 对缺失/非法日历日期 verifiedAt 纵深降级', () => {
    const rows = toolFactRows({
      level: 'basic',
      fields: [
        { field: 'freeQuota', status: 'verified', value: '100/day', verifiedAt: '2026-02-31', sourceUrl: 'https://example.com', note: null, stale: false },
        { field: 'startingPrice', status: 'verified', value: { amountMinor: 900, currency: 'USD', period: 'month' }, verifiedAt: null, sourceUrl: 'https://example.com', note: null, stale: false },
      ],
    })
    expect(rows[0]!.verified).toBe(false)
    expect(rows[0]!.valueText).toBe('待核验')
    expect(rows[1]!.verified).toBe(false)
    expect(rows[1]!.valueText).toBe('待核验')

    expect(
      verifiedFactMetaSuffix([
        { field: 'freeQuota', status: 'verified', value: '100/day', verifiedAt: '2026-02-31', stale: false },
        { field: 'cnAvailability', status: 'verified', value: 'direct', verifiedAt: null, stale: false },
      ]),
    ).toBe('')
  })

  it('popularityDisplay 对 sourceKind=manual 不冒充纯五源合成', () => {
    const d = popularityDisplay({
      tier: 'T3_top10k',
      bandLabel: '全球网站排名 Top 1万 档',
      dataDate: '2026-12-24',
      stale: false,
      basis: 'public_rank_composite',
      sourceKind: 'manual',
    } as SiteDecision['popularity'])
    expect(d!.sub).toContain('人工校核')
    expect(d!.sub).not.toContain('五源合成')
  })
})

describe('单38 标签推导防误标与详情链路一致性', () => {
  it('deriveClientDecisionFallback 不以裸免费/裸订阅/开箱即用误推免费/付费/免登录', () => {
    const bare = deriveClientDecisionFallback({
      id: 't1',
      title: 'Acme Pro',
      url: 'https://acme.example.com',
      description: '提供免费咨询，无付费墙介绍，开箱即用支持 RSS 订阅',
      tags: [],
      categoryId: 'ai',
      trendScore: 0,
    })
    expect(bare.pricing).toBe('unknown')
    expect(bare.noLogin).toBe(false)
    expect(bare.cnDirect).toBe(false)

    const trial = deriveClientDecisionFallback({
      id: 't2',
      title: 'Acme Trial',
      url: 'https://trial.example.com',
      description: '提供免费试用',
      tags: [],
      categoryId: 'ai',
      trendScore: 0,
    })
    expect(trial.pricing).toBe('freemium')
  })

  it('详情壳下发 serverNowMs、主展板巡检胶囊对齐过期降级、similar 移除「认证平替」', () => {
    const pageSrc = readOverlay('src/app/site/[id]/page.tsx')
    expect(pageSrc).toContain('serverNowMs={serverNowMs}')

    const detailSrc = readOverlay('src/components/site-detail-view.tsx')
    expect(detailSrc).toContain("initialDecision?.health.freshness === 'stale'")
    expect(detailSrc).toContain('已过期')

    const simSrc = readOverlay('src/components/similar-sites-explorer.tsx')
    expect(simSrc).not.toContain('认证平替')
  })
})
