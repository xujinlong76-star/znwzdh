import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 平替 A2 守卫（457 §6 / 402 §5 矩阵，2026-12-24 第467线）：
 * web similar-fallback 本地降级路径同步 core 单源健康门槛
 * （@navhub/core/alternative-gate，禁复制谓词、禁 isHealthySite 凑数）：
 * - dead/broken 池化/打分/截断前剔除，零入选、零 A 级文案、零 topAlternatives 占位；
 * - bot 前置永不进 dead：suspect-bot 保留、tier 按边、usableClaim=false，
 *   A 级对标文案保留但不宣称可用，前端强制状态标注；
 * - usableClaim 仅 active∧0<=age<=7d∧health.ok；pending/archived/未来戳/
 *   stale/unchecked/单次失败保留 usable=false 不剔（快照只含 active，
 *   此行以门槛接入函数 filterAlternativeCandidates 直构夹具覆盖）；
 * - alternative 边 tier=A「对标平替」，无边/suggestions 恒 tier=C「同类站点」；
 * - suggestions similarCount 按门槛后计、topAlternatives 顺延补足；
 * - healthyOnly 与门槛正交不变；中枢透传不剥字段；老中枢缺字段前端
 *   降级不升级宣称（非 A 不写「互为对标」）；不新增百分比宣称。
 */

const { hubGet } = vi.hoisted(() => ({ hubGet: vi.fn() }))
vi.mock('@/lib/server/hub', () => ({ hubGet }))
vi.mock('@/lib/ssrf-guard', () => ({ safeFetch: vi.fn() }))

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.now()

type Health = {
  ok: boolean
  httpStatus: number
  latencyMs: number
  lastCheckedAt: number
  consecutiveFailures: number
  error?: string
}
const freshHealth = (): Health => ({
  ok: true, httpStatus: 200, latencyMs: 100, lastCheckedAt: NOW - DAY, consecutiveFailures: 0,
})
const deadHealth = (): Health => ({
  ok: false, httpStatus: 404, latencyMs: 0, lastCheckedAt: NOW - DAY, consecutiveFailures: 3,
})
const botHealth = (): Health => ({
  ok: false, httpStatus: 503, latencyMs: 0, lastCheckedAt: NOW - DAY, consecutiveFailures: 3,
  error: 'BOT_BLOCKED:403',
})

function mkSite(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    title: `站点${id}`,
    url: `https://${id}-gate.com/`,
    description: '电影电视剧评分与影评社区工具',
    tags: ['影视评分', '影评'],
    categoryId: 'cat-1',
    status: 'active',
    visitCount: 100,
    health: freshHealth(),
    ...extra,
  }
}

const target = mkSite('target')
const deadAlt = mkSite('deadalt', { health: deadHealth(), visitCount: 99999 })
const brokenAlt = mkSite('brokenalt', { status: 'broken', health: deadHealth(), visitCount: 88888 })
const botAlt = mkSite('botalt', { health: botHealth() })
const freshAlt = mkSite('freshalt')
const plainFresh = mkSite('plainfresh')
const stalePlain = mkSite('staleplain', {
  health: { ok: true, httpStatus: 200, latencyMs: 100, lastCheckedAt: NOW - 30 * DAY, consecutiveFailures: 0 },
})

const ALL_SITES = [target, deadAlt, brokenAlt, botAlt, freshAlt, plainFresh, stalePlain]
const RELATIONS = [
  { id: 'r-dead', sourceSiteId: 'target', targetSiteId: 'deadalt', targetTitle: '站点deadalt', targetUrl: deadAlt.url, relationType: 'alternative' },
  { id: 'r-broken', sourceSiteId: 'target', targetSiteId: 'brokenalt', targetTitle: '站点brokenalt', targetUrl: brokenAlt.url, relationType: 'alternative' },
  { id: 'r-bot', sourceSiteId: 'target', targetSiteId: 'botalt', targetTitle: '站点botalt', targetUrl: botAlt.url, relationType: 'alternative' },
  { id: 'r-fresh', sourceSiteId: 'target', targetSiteId: 'freshalt', targetTitle: '站点freshalt', targetUrl: freshAlt.url, relationType: 'alternative' },
]

let directReport: unknown = null
let directSuggestions: unknown = null

function mockHub() {
  hubGet.mockImplementation(async (path: string) => {
    if (path.includes('/similar-insights')) return directReport
    if (path.startsWith('/api/similar/suggestions')) return directSuggestions
    if (path.startsWith('/api/similar/lookup')) return null
    if (path === '/api/categories') return [{ id: 'cat-1', parentId: null, title: '影视评分' }]
    if (path.startsWith('/api/sites?')) {
      const offset = Number(new URL(path, 'https://example.test').searchParams.get('offset'))
      // 快照只取 status=active：broken 不进快照（broken 行由直构夹具覆盖）
      return offset === 0 ? ALL_SITES.filter((s) => s.status === 'active') : []
    }
    if (path.endsWith('/relations')) return { all: RELATIONS }
    if (path.startsWith('/api/rank/similar/')) return null
    if (path.startsWith('/api/sites/')) return target
    return null
  })
}

async function loadFresh() {
  vi.resetModules()
  return import('../src/lib/server/similar-fallback')
}

beforeEach(() => {
  hubGet.mockReset()
  directReport = null
  directSuggestions = null
  mockHub()
})
afterEach(() => vi.restoreAllMocks())

describe('A2 fallback 门槛：目标报告', () => {
  it('dead 档 active 带 alternative 边：不入选、零 A 文案；bot 保留 suspect-bot；fresh usable', async () => {
    const mod = await loadFresh()
    const report = await mod.getSiteSimilarInsightsServer('target', { limit: 24 })
    expect(report).not.toBeNull()
    const ids = report!.items.map((i) => i.site.id)
    expect(ids).not.toContain('deadalt')
    expect(ids).not.toContain('brokenalt')
    const allCopy = JSON.stringify(report!.items)
    expect(allCopy).not.toContain('deadalt')
    // bot 保留：tier=A、healthGate suspect-bot、usableClaim=false、A 文案保留但不宣称可用
    const bot = report!.items.find((i) => i.site.id === 'botalt')
    expect(bot).toBeDefined()
    expect(bot!.tier).toBe('A')
    expect(bot!.claimLabel).toBe('对标平替')
    expect(bot!.healthGate).toMatchObject({ state: 'suspect-bot', usableClaim: false })
    expect(bot!.reasons.join(' ')).toContain('对标平替')
    expect(bot!.matchSummary ?? '').not.toContain('可用')
    // fresh alternative 边：tier=A、usableClaim=true
    const fresh = report!.items.find((i) => i.site.id === 'freshalt')
    expect(fresh!.tier).toBe('A')
    expect(fresh!.healthGate).toMatchObject({ state: 'fresh-accessible', usableClaim: true })
    expect(report!.carryoverUsable).toBe(true)
    // 无边候选恒 tier=C 永不冒充 A
    const plain = report!.items.find((i) => i.site.id === 'plainfresh')
    expect(plain!.tier).toBe('C')
    expect(plain!.claimLabel).toBe('同类站点')
    // stale 保留 usable=false 不剔
    const stale = report!.items.find((i) => i.site.id === 'staleplain')
    expect(stale).toBeDefined()
    expect(stale!.healthGate).toMatchObject({ state: 'stale', usableClaim: false })
    // 不新增百分比宣称字段
    for (const item of report!.items) {
      expect(item).not.toHaveProperty('alternativeScore')
      expect(item.claimLabel ?? '').not.toContain('%')
    }
  })

  it('dead 占池：limit 被后续可用候选填满，召回不缩水', async () => {
    const mod = await loadFresh()
    const report = await mod.getSiteSimilarInsightsServer('target', { limit: 2 })
    expect(report!.items).toHaveLength(2)
    expect(report!.items.map((i) => i.site.id)).not.toContain('deadalt')
  })

  it('healthyOnly 正交不变：默认 bot 保留，healthyOnly=true 时 bot 被既有 isHealthy 语义滤掉', async () => {
    const mod = await loadFresh()
    const def = await mod.getSiteSimilarInsightsServer('target', { limit: 24 })
    expect(def!.items.map((i) => i.site.id)).toContain('botalt')
    const healthy = await mod.getSiteSimilarInsightsServer('target', { limit: 24, healthyOnly: true })
    expect(healthy!.items.map((i) => i.site.id)).not.toContain('botalt')
    expect(healthy!.items.map((i) => i.site.id)).toContain('freshalt')
  })

  it('中枢透传不剥字段：direct 报告 tier/healthGate 原样返回', async () => {
    directReport = {
      matchType: 'exact-site', query: 'target', target: null,
      summary: { totalFound: 1, sameCategoryCount: 1, crossCategoryCount: 0, openSourceCount: 0, healthyCount: 0, sameBrandCount: 0, topSharedTags: [], categories: [], signalMode: 'hybrid-lexical' },
      items: [{ site: botAlt, tier: 'A', claimLabel: '对标平替', healthGate: { state: 'suspect-bot', usableClaim: false, lastCheckedAt: NOW - DAY } }],
      carryoverUsable: false,
    }
    const mod = await loadFresh()
    const report = await mod.getSiteSimilarInsightsServer('target', {})
    expect(report!.items[0]!.tier).toBe('A')
    expect(report!.items[0]!.healthGate).toMatchObject({ state: 'suspect-bot', usableClaim: false })
    expect(report!.carryoverUsable).toBe(false)
  })
})

describe('A2 fallback 门槛：suggestions 降级', () => {
  it('dead peer 不进 topAlternatives、顺延补足 3、similarCount 门槛后计、每条 tier=C', async () => {
    const mod = await loadFresh()
    const res = await mod.getSimilarSuggestionsServer(30)
    const seed = res.items.find((i) => i.id === 'target')
    expect(seed).toBeDefined()
    const altIds = (seed!.topAlternatives ?? []).map((a) => a.id)
    expect(altIds).not.toContain('deadalt')
    expect(altIds).toHaveLength(3)
    // 同类 peer 门槛后：bot/fresh/plain/stale 共 4（dead 剔除、broken 不在快照）
    expect(seed!.similarCount).toBe(4)
    for (const alt of seed!.topAlternatives ?? []) {
      expect(alt.tier).toBe('C')
      expect(alt.claimLabel).toBe('同类站点')
      expect(alt.healthGate).toBeDefined()
      expect(alt).not.toHaveProperty('alternativeScore')
    }
    const botAltRow = (seed!.topAlternatives ?? []).find((a) => a.id === 'botalt')
    if (botAltRow) {
      expect(botAltRow.healthGate).toMatchObject({ state: 'suspect-bot', usableClaim: false })
    }
  })
})

describe('A2 门槛接入函数直构夹具（快照外状态行）', () => {
  it('broken/dead 剔；pending/archived/未来/stale/unchecked/单次失败保留 usable=false；fresh usable=true', async () => {
    const mod = await loadFresh()
    const gate = (mod as Record<string, unknown>).filterAlternativeCandidates as
      | ((sites: unknown[], now: number) => Array<{ site: { id: string }; healthGate: { state: string; usableClaim: boolean } }>)
      | undefined
    expect(typeof gate).toBe('function')
    const rows = gate!(
      [
        mkSite('g-broken', { status: 'broken' }),
        mkSite('g-dead', { health: deadHealth() }),
        mkSite('g-bot', { health: botHealth() }),
        mkSite('g-pending', { status: 'pending' }),
        mkSite('g-archived', { status: 'archived' }),
        mkSite('g-future', { health: { ...freshHealth(), lastCheckedAt: NOW + DAY } }),
        mkSite('g-stale', { health: { ...freshHealth(), lastCheckedAt: NOW - 30 * DAY } }),
        mkSite('g-unchecked', { health: undefined }),
        mkSite('g-singlefail', {
          health: { ok: false, httpStatus: 404, latencyMs: 0, lastCheckedAt: NOW - DAY, consecutiveFailures: 1 },
        }),
        mkSite('g-fresh'),
      ],
      NOW,
    )
    const byId = new Map(rows.map((r) => [r.site.id, r.healthGate]))
    expect(byId.has('g-broken')).toBe(false)
    expect(byId.has('g-dead')).toBe(false)
    expect(byId.get('g-bot')).toMatchObject({ state: 'suspect-bot', usableClaim: false })
    for (const id of ['g-pending', 'g-archived', 'g-future', 'g-stale', 'g-unchecked', 'g-singlefail']) {
      expect(byId.get(id)?.usableClaim, id).toBe(false)
    }
    expect(byId.get('g-fresh')).toMatchObject({ state: 'fresh-accessible', usableClaim: true })
  })
})

describe('A2 前端 tier 渲染衔接（源码守卫）', () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

  it('search-palette：「互为对标」仅 tier=A 渲染，healthGate 状态标注在位', () => {
    const src = read('../src/components/search/search-palette-presentation.tsx')
    expect(src).toContain("tier === 'A'")
    expect(src).toContain('healthGate')
    // 无条件「互为对标」文案不得残留（须经 tier 条件表达式）
    expect(src).not.toMatch(/与 \{rel\.targetTitle\} 互为对标/)
  })

  it('search-results：RelationBand 对标文案按 tier，healthGate 状态标注在位', () => {
    const src = read('../src/app/search/search-results.tsx')
    expect(src).toContain("tier === 'A'")
    expect(src).toContain('healthGate')
    expect(src).not.toMatch(/对标 \{rel\.targetTitle\}/)
  })

  it('similar-hub-client：topAlternatives 按 claimLabel/tier 渲染 + healthGate 状态标注，老字段缺席不升级', () => {
    const src = read('../src/components/similar-hub-client.tsx')
    expect(src).toContain('claimLabel')
    expect(src).toContain('healthGate')
    expect(src).not.toContain('高分平替')
  })
})
