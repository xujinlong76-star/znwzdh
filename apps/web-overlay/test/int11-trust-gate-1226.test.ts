/**
 * int11 返修 · 信任门 / 失效站 / 禁 aggregateRating / 删 .br 死产出守卫（2026-12-26）。
 *
 * 覆盖四件事（SSR 行为 + 源码/静态产出红线）：
 *  1. 无真证据不显示徽标/评分：decision=null 或空 trustBadges/toolFacts/popularity 时
 *     不渲染信任徽标、样本门、官网核验、全网知名度或假评分；
 *  2. 来源标注 + 样本门：<3 条新鲜核验事实时必显「样本不足」，>=3 条显「核验充分」，
 *     「官网核验」只出现在已核验且有官方 sourceUrl 的字段；
 *  3. 全链路禁 aggregateRating（详情决策卡 + 长尾任务专题）且失效站必显「已失效」+「平替」
 *     （平替未证实存活时不谎称「仍可正常使用」）；
 *  4. 静态 .br 预压缩死产出已移除（precompress-static.mjs 不再产 .br）。
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SiteDecisionKit } from '../src/components/site-decision-kit'
import { brokenSiteNotice, isDetailDeadLink } from '../src/lib/dead-link'
import { siteHealthState } from '../src/lib/site-health'
import { similarTopicHref } from '../src/lib/similar-helpers'
import type { SiteDecision } from '../src/lib/site-decision'
import type { HubSite } from '../src/lib/navhub-api/types'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..', '..')
const readRepo = (rel: string) => readFileSync(resolve(REPO_ROOT, rel), 'utf8')

const baseSite: HubSite = {
  id: 'site-trust-guard-1',
  url: 'https://example.com',
  title: '示例工具',
  description: '测试站点',
  categoryId: 'cat-1',
  subCategoryId: null,
  status: 'active',
  tags: ['效率'],
  facets: {},
  sort: 1,
  weight: 1,
  trendScore: 0,
  enabled: true,
  createdAt: 1700000000000,
  updatedAt: 1700000000000,
} as unknown as HubSite

const baseDecision: SiteDecision = {
  pricing: null,
  categoryRank: null,
  favoritesCount: 0,
  health: {
    ok: null,
    httpStatus: null,
    latencyMs: null,
    lastCheckedAt: null,
    checks: 0,
    okRate: null,
    trend: null,
  },
  screenshotKey: null,
  visitCount: 0,
  toolFacts: null,
  popularity: null,
  trustBadges: [],
}

describe('int11 信任门守卫（无真证据不凑数 / 来源与样本门）', () => {
  it('无真证据时（decision=null 或空字段）：不显示信任徽标、样本门、官网核验或假评分', () => {
    const htmlNull = renderToString(
      createElement(SiteDecisionKit, {
        site: baseSite,
        decision: null,
        categoryTitle: '效率工具',
        alternatives: [],
      }),
    )
    expect(htmlNull).not.toContain('aria-label="信任徽标"')
    expect(htmlNull).not.toContain('data-testid="fact-sample-gate"')
    expect(htmlNull).not.toContain('官网核验')
    expect(htmlNull).not.toContain('全网知名度')
    expect(htmlNull).not.toMatch(/aggregateRating|\d\.\d\s*分|5\s*星/)

    const htmlEmpty = renderToString(
      createElement(SiteDecisionKit, {
        site: baseSite,
        decision: baseDecision,
        categoryTitle: '效率工具',
        alternatives: [],
      }),
    )
    expect(htmlEmpty).not.toContain('aria-label="信任徽标"')
    expect(htmlEmpty).not.toContain('data-testid="fact-sample-gate"')
    expect(htmlEmpty).not.toContain('官网核验')
    expect(htmlEmpty).not.toContain('全网知名度')
    expect(htmlEmpty).not.toMatch(/aggregateRating|\d\.\d\s*分|5\s*星/)
  })

  it('新鲜核验 < 3 条时显示「样本不足」且「官网核验」仅标在有官方 sourceUrl 的已核验项', () => {
    const html = renderToString(
      createElement(SiteDecisionKit, {
        site: baseSite,
        decision: {
          ...baseDecision,
          toolFacts: {
            level: 'basic',
            fields: [
              { field: 'freeQuota', status: 'verified', value: '每日 10 次', verifiedAt: '2026-12-20', sourceUrl: 'https://example.com/pricing', note: null, stale: false },
              { field: 'chineseSupport', status: 'verified', value: '支持中文', verifiedAt: '2026-12-20', sourceUrl: 'https://example.com/docs', note: null, stale: false },
              { field: 'commercialUse', status: 'verified', value: 'paid_only', verifiedAt: '2026-11-01', sourceUrl: null, note: null, stale: true },
              { field: 'cnAvailability', status: 'pending', value: null, verifiedAt: null, sourceUrl: null, note: null, stale: false },
            ],
          },
        },
        categoryTitle: '效率工具',
        alternatives: [],
      }),
    )
    expect(html).toContain('data-testid="fact-sample-gate"')
    expect(html).toContain('样本不足 · 已核 2/4')
    expect(html).toContain('官网核验')
    expect(html).toContain('待核验')
    expect(html).toContain('已过期，待复核')
    expect(html).not.toContain('核验充分')
    expect(html).not.toContain('aggregateRating')
    // 恰好只有 2 条有 sourceUrl 的已核验项带「官网核验」徽标
    expect(html.match(/border-border\/60 bg-muted\/30 px-1 py-0 text-\[10px\] text-muted-foreground">官网核验</g) ?? []).toHaveLength(2)
  })

  it('新鲜核验 >= 3 条时显示「核验充分」', () => {
    const html = renderToString(
      createElement(SiteDecisionKit, {
        site: baseSite,
        decision: {
          ...baseDecision,
          toolFacts: {
            level: 'deep',
            fields: [
              { field: 'freeQuota', status: 'verified', value: '每日 10 次', verifiedAt: '2026-12-20', sourceUrl: 'https://example.com/pricing', note: null, stale: false },
              { field: 'chineseSupport', status: 'verified', value: '支持中文', verifiedAt: '2026-12-20', sourceUrl: 'https://example.com/docs', note: null, stale: false },
              { field: 'commercialUse', status: 'verified', value: 'allowed', verifiedAt: '2026-12-20', sourceUrl: 'https://example.com/terms', note: null, stale: false },
            ],
          },
        },
        categoryTitle: '效率工具',
        alternatives: [],
      }),
    )
    expect(html).toContain('核验充分 · 3/3')
    expect(html).not.toContain('样本不足')
    expect(html).not.toContain('aggregateRating')
  })
})

describe('int11 失效站 + 平替口径与禁用 aggregateRating / 静态 .br 死产出', () => {
  it('失效站必判 dead/broken，输出「该站点已失效」并附平替说明（未证实存活时不谎称仍可正常使用）', () => {
    const deadState = siteHealthState({ ok: false, httpStatus: 404, consecutiveFailures: 3, lastCheckedAt: Date.now() })
    expect(isDetailDeadLink({ status: 'broken', healthState: deadState })).toBe(true)

    const noticeWithUnverifiedAlt = brokenSiteNotice({
      status: 'broken',
      health: { ok: false, httpStatus: 404, lastCheckedAt: Date.now() },
      hasAlternatives: true,
      alternativesUsable: false,
    })
    expect(noticeWithUnverifiedAlt?.headline).toBe('该站点已失效')
    expect(noticeWithUnverifiedAlt?.summary).toContain('已失效')
    expect(noticeWithUnverifiedAlt?.summary).toContain('平替')
    expect(noticeWithUnverifiedAlt?.summary).not.toContain('可用平替')
    expect(noticeWithUnverifiedAlt?.carryover).not.toContain('仍可正常使用')

    const noticeWithVerifiedAlt = brokenSiteNotice({
      status: 'broken',
      health: { ok: false, httpStatus: 404, lastCheckedAt: Date.now() },
      hasAlternatives: true,
      alternativesUsable: true,
    })
    expect(noticeWithVerifiedAlt?.summary).toContain('可用平替')
  })

  it('决策卡与长尾专题零 aggregateRating；precompress-static.mjs 不再产出 .br 死文件', () => {
    for (const rel of [
      'apps/web-overlay/src/components/site-decision-kit.tsx',
      'apps/web-overlay/src/lib/site-decision.ts',
      'apps/web-overlay/src/lib/longtail-topics-types.ts',
      'apps/web-overlay/src/app/topics/page.tsx',
      'apps/web-overlay/src/app/topics/[slug]/page.tsx',
    ]) {
      expect(readRepo(rel), `${rel} 不应含 aggregateRating`).not.toContain('aggregateRating')
    }

    const precompress = readRepo('scripts/precompress-static.mjs')
    expect(precompress).not.toContain('brotliCompressSync')
    expect(precompress).not.toContain('.br')
  })

  it('长尾专题对 status=broken 站点不发 /similar/<domain> 死链（先红后绿）', async () => {
    const types = await import('../src/lib/longtail-topics-types')
    const fn = (types as Record<string, unknown>).topicSimilarHref as
      | ((siteId: string, href: string, brokenIds: ReadonlySet<string>, toHref: (u: string) => string | null) => string | null)
      | undefined
    expect(typeof fn).toBe('function')
    const broken = new Set(['nav-1a13a4784907'])
    expect(fn!('nav-1a13a4784907', 'https://www.photoroom.com/', broken, similarTopicHref)).toBeNull()
    expect(fn!('nav-913f742a0d26', 'https://www.remove.bg/', broken, similarTopicHref)).toBe('/similar/remove.bg')

    const topicPageSrc = readRepo('apps/web-overlay/src/app/topics/[slug]/page.tsx')
    expect(topicPageSrc).toContain('topicSimilarHref(')
    expect(topicPageSrc).toContain('/api/sites?status=broken&limit=1000&view=sitemap')

    // 边界与路由状态守卫回归：overlay 不得直引 @navhub/core，/topics 必须有局部 error.tsx
    const typesSrc = readRepo('apps/web-overlay/src/lib/longtail-topics-types.ts')
    expect(typesSrc).not.toContain('@navhub/core')
    expect(topicPageSrc).toContain('loadTopicSubLinks(')
    expect(existsSync(resolve(REPO_ROOT, 'apps/web-overlay/src/app/topics/error.tsx'))).toBe(true)
  })

  it('详情页对非 active 站点（broken/pending/archived）不发 /similar/<domain> 死链', () => {
    const detailSrc = readRepo('apps/web-overlay/src/components/site-detail-view.tsx')
    const anchor = 'const similarHref ='
    const idx = detailSrc.indexOf(anchor)
    expect(idx, '未找到 similarHref 绑定锚点').toBeGreaterThanOrEqual(0)
    const stmt = detailSrc.slice(idx, detailSrc.indexOf('\n', idx))
    expect(stmt, 'similarHref 必须调用 similarTopicHref(site.url)').toContain('similarTopicHref(site.url)')
    expect(stmt, 'similarHref 必须对非 active 状态返回 null 防真 404').toMatch(/site\.status\s*!==\s*'active'|site\.status\s*===\s*'active'/)
    expect(stmt).toContain('null')
  })

  it('E2 证据哈希守卫：README 索引与 SSR JSON 的字节数/SHA-256 精确一致且文本证据无 CRLF（对齐 Git LF blob）', () => {
    const evDir = resolve(REPO_ROOT, 'deliverables/qa/int11-evidence-1226')
    const readme = readFileSync(resolve(evDir, 'README.md'), 'utf8')
    const rows = [...readme.matchAll(/^\|\s*`([^`]+)`\s*\|\s*([\d,]+)\s*\|\s*`([0-9a-f]{16})`\s*\|$/gm)]
    expect(rows.length, 'README 证据索引表不应为空').toBeGreaterThanOrEqual(24)
    for (const [, file, sizeStr, expHash] of rows) {
      const fullPath = resolve(evDir, file!)
      expect(existsSync(fullPath), `缺少证据文件 ${file}`).toBe(true)
      const buf = readFileSync(fullPath)
      if (/\.(md|json|txt|xml)$/i.test(file!)) {
        expect(buf.includes(Buffer.from('\r\n')), `${file} 含 CRLF，会导致 Git LF blob SHA-256 失配`).toBe(false)
      }
      const expSize = Number(sizeStr!.replace(/,/g, ''))
      const actHash = createHash('sha256').update(buf).digest('hex').slice(0, 16)
      expect(buf.length, `${file} 字节数不符`).toBe(expSize)
      expect(actHash, `${file} SHA-256 前 16 位不符`).toBe(expHash)
    }
    const ssrJson = JSON.parse(readFileSync(resolve(evDir, 'web-ssr-and-screenshots.json'), 'utf8')) as {
      screenshots?: Array<{ file: string; sha256: string }>
    }
    expect(ssrJson.screenshots?.length ?? 0).toBeGreaterThanOrEqual(16)
    for (const s of ssrJson.screenshots ?? []) {
      const buf = readFileSync(resolve(evDir, s.file))
      const actHash = createHash('sha256').update(buf).digest('hex').slice(0, 16)
      expect(actHash, `SSR JSON 截图哈希不符：${s.file}`).toBe(s.sha256)
    }
  })
})
