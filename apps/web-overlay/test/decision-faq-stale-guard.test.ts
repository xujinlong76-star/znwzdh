/**
 * W467 守卫测试：决策 FAQ 的「核验事实后缀」只接已核验且未过期（stale=false）字段。
 *
 * 背景（战略轮次27/30）：buildDecisionFaq 会把 verified 事实拼进价格答案的
 * 「本站已核验（…据官网）：…」后缀；但 toolFactRows 对 stale=true 的行仍返回
 * valueText（"USD 15/月 起"）。唯一把过期事实挡在 FAQ 之外的门控是
 * verifiedFact() 里的 `row.verified && !row.stale`。该门控一旦被删/放宽，
 * 过期价格会被当作现价展示给用户——这是信任红线，必须有守卫。
 *
 * 覆盖：
 * ① stale=true 的已核验价格不进 FAQ 答案（无「本站已核验」、无过期 valueText）；
 * ② 同一事实 stale=false 时正常进入，带日期与值；
 * ③ pending 事实不冒充核验结论；
 * ④ stale 价格 + fresh 免费额度并存时，只展示 fresh 项、不展示 stale 值；
 * ⑤ overlay 事实源结构门控 `!row.stale` 在位（防结构删除后行为测试被绕过）。
 *
 * 断言以语义不变量为准，不钉整段文案字面量。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  buildDecisionFaq,
  type SiteDecision,
  type SiteToolFacts,
} from '../src/lib/site-decision'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlaySource(rel: string): string {
  const direct = resolve(HERE, '..', rel)
  if (existsSync(direct)) return readFileSync(direct, 'utf8')
  const mirrored = resolve(HERE, '..', '..', 'web-overlay', rel)
  if (existsSync(mirrored)) return readFileSync(mirrored, 'utf8')
  throw new Error(`overlay source not found: ${rel}`)
}

const base: SiteDecision = {
  pricing: { value: 'freemium', label: '免费增值' },
  categoryRank: null,
  favoritesCount: 0,
  health: { ok: null, httpStatus: null, latencyMs: null, lastCheckedAt: null, checks: 0, okRate: null, trend: null },
  screenshotKey: null,
  visitCount: 0,
}

function facts(fields: SiteToolFacts['fields']): SiteToolFacts {
  return { level: 'basic', fields }
}

const stalePrice = {
  field: 'startingPrice',
  status: 'verified' as const,
  value: { amountMinor: 1500, currency: 'USD', period: 'month', basis: '旧价' },
  verifiedAt: '2026-11-01',
  sourceUrl: 'https://example.com/pricing',
  note: null,
  stale: true,
}

const freshPrice = { ...stalePrice, stale: false, verifiedAt: '2026-12-16' }

const freshFree = {
  field: 'freeQuota',
  status: 'verified' as const,
  value: '每月 100 积分',
  verifiedAt: '2026-12-16',
  sourceUrl: 'https://example.com/free',
  note: null,
  stale: false,
}

const pendingPrice = {
  field: 'startingPrice',
  status: 'pending' as const,
  value: null,
  verifiedAt: null,
  sourceUrl: null,
  note: '官网未公布',
  stale: false,
}

function priceAnswer(d: SiteDecision): string {
  const faq = buildDecisionFaq(d, { title: '示例站' })
  const price = faq.find((f) => f.q.includes('收费'))
  expect(price, '收费问存在').toBeTruthy()
  return price!.a
}

describe('W467 决策 FAQ 核验事实后缀：只接未过期已核验证据', () => {
  it('① stale=true 的已核验价格不进 FAQ 答案', () => {
    const a = priceAnswer({ ...base, toolFacts: facts([stalePrice]) })
    expect(a).not.toContain('本站已核验')
    expect(a).not.toContain('USD 15/月 起')
    expect(a).not.toContain('2026-11-01')
  })

  it('② 同一事实 stale=false 时正常进入，带核验日期与值', () => {
    const a = priceAnswer({ ...base, toolFacts: facts([freshPrice]) })
    expect(a).toContain('本站已核验')
    expect(a).toContain('2026-12-16')
    expect(a).toContain('USD 15/月 起')
  })

  it('③ pending 事实不冒充核验结论', () => {
    const a = priceAnswer({ ...base, toolFacts: facts([pendingPrice]) })
    expect(a).not.toContain('本站已核验')
    expect(a).not.toContain('待核验）')
  })

  it('④ stale 价格 + fresh 免费额度并存时只展示 fresh 项', () => {
    const a = priceAnswer({ ...base, toolFacts: facts([stalePrice, freshFree]) })
    expect(a).toContain('免费额度：每月 100 积分')
    expect(a).not.toContain('USD 15/月 起')
    expect(a).not.toContain('2026-11-01')
  })

  it('⑤ 事实源结构门控 !row.stale 在位', () => {
    const src = overlaySource('src/lib/site-decision.ts')
    const marker = 'const verifiedFact = (field: string) =>'
    const at = src.indexOf(marker)
    expect(at, 'verifiedFact 锚点存在').toBeGreaterThanOrEqual(0)
    const block = src.slice(at, at + 400)
    expect(block).toContain('row.verified')
    expect(block).toContain('!row.stale')
  })
})
