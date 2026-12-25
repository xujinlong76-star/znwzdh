import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  dedupeRows,
  evaluateIngestGate,
  normalizeHost,
  validateRegistry,
} from './lib/research-ingest.mjs'

/**
 * Gemini/千问研究包入库闸门守卫（2026-12-25 William 令：研发成果必须实际用上）。
 * 锁四类静默坏法：无原文/未抽审就入库、自报验活冒充抽审、跨批重复入库、
 * unknown 强填（大包 0% unknown）与假评分词混入。登记表逐包写明差什么，
 * 闸门全绿才许生成入库数据文件。
 */
describe('normalizeHost', () => {
  it('归一 www/大小写/尾斜杠/协议', () => {
    expect(normalizeHost('https://WWW.Example.COM/')).toBe('example.com')
    expect(normalizeHost('example.com/path?q=1')).toBe('example.com')
    expect(normalizeHost('  https://sub.example.com:443/a ')).toBe('sub.example.com')
    expect(normalizeHost('')).toBe('')
    expect(normalizeHost('[invalid URL]')).toBe('')
  })
})

describe('dedupeRows（跨批/对 main 去重）', () => {
  it('同 host 不同写法只留首条，已有 host 全剔', () => {
    const rows = [
      { url: 'https://www.a.com/' },
      { url: 'https://a.com/x' },
      { url: 'https://b.com/' },
      { url: 'https://c.com/' },
    ]
    const { kept, duplicates } = dedupeRows(rows, ['c.com'])
    expect(kept.map((r) => r.url)).toEqual(['https://www.a.com/', 'https://b.com/'])
    expect(duplicates).toHaveLength(2)
  })
})

// 样本必须绑定原文行 host（5297 探针修复）：按 s{i}.example.com 顺序对应 rowsOf
const aliveSample = (n, dead = 0, waf = 0) => {
  let i = 0
  const mk = (status, c) =>
    Array.from({ length: c }, () => ({ status, url: `https://s${i++}.example.com/` }))
  return [...mk('alive', n), ...mk('dead', dead), ...mk('waf', waf)]
}
const rowsOf = (n, extra = {}) =>
  Array.from({ length: n }, (_, i) => ({ url: `https://s${i}.example.com/`, free: 'unknown', ...extra }))

describe('evaluateIngestGate', () => {
  it('无原文行（未取回）直接不过', () => {
    const r = evaluateIngestGate({ pack: { id: 'x' }, rows: [], sample: [] })
    expect(r.ok).toBe(false)
    expect(r.failures.join()).toContain('原文')
  })
  it('行数与登记不闭合不过', () => {
    const r = evaluateIngestGate({
      pack: { id: 'x', expectedRows: 10 },
      rows: rowsOf(9),
      sample: aliveSample(9),
    })
    expect(r.ok).toBe(false)
    expect(r.failures.join()).toContain('闭合')
  })
  it('抽审样本不足 30（大包）不过，自报验活不算', () => {
    const r = evaluateIngestGate({ pack: { id: 'x', expectedRows: 100 }, rows: rowsOf(100), sample: aliveSample(5) })
    expect(r.ok).toBe(false)
    expect(r.failures.join()).toContain('抽审')
  })
  it('验活率 <85% 不过，WAF 不进分母', () => {
    const bad = evaluateIngestGate({ pack: { id: 'x', expectedRows: 40 }, rows: rowsOf(40), sample: aliveSample(20, 10) })
    expect(bad.ok).toBe(false)
    const okWaf = evaluateIngestGate({
      pack: { id: 'x', expectedRows: 40 },
      rows: rowsOf(40),
      sample: aliveSample(27, 3, 10),
    })
    expect(okWaf.ok).toBe(true)
  })
  it('大包 unknown 0% 疑强填不过，复核标记后过', () => {
    const filled = rowsOf(120, { free: 'yes' })
    const r = evaluateIngestGate({ pack: { id: 'x', expectedRows: 120 }, rows: filled, sample: aliveSample(30) })
    expect(r.ok).toBe(false)
    expect(r.failures.join()).toContain('强填')
    const reviewed = evaluateIngestGate({
      pack: { id: 'x', expectedRows: 120, unknownZeroReviewed: true },
      rows: filled,
      sample: aliveSample(30),
    })
    expect(reviewed.ok).toBe(true)
  })
  it('假评分禁用词混入不过', () => {
    const rows = rowsOf(40, { note: 'aggregateRating 4.9' })
    const r = evaluateIngestGate({ pack: { id: 'x', expectedRows: 40 }, rows, sample: aliveSample(30) })
    expect(r.ok).toBe(false)
    expect(r.failures.join()).toContain('禁用词')
  })
  it('全绿包通过；重复 host 拦截不过（5297：去重不能只报告）', () => {
    const clean = evaluateIngestGate({
      pack: { id: 'x', expectedRows: 40 },
      rows: rowsOf(40),
      sample: aliveSample(30),
    })
    expect(clean.ok).toBe(true)
    expect(clean.duplicates).toBe(0)
    const rows = [...rowsOf(40), { url: 'https://www.s0.example.com/', free: 'unknown' }]
    const r = evaluateIngestGate({
      pack: { id: 'x', expectedRows: 41 },
      rows,
      sample: aliveSample(30),
    })
    expect(r.ok).toBe(false)
    expect(r.duplicates).toBe(1)
    expect(r.kept).toBe(40)
    expect(r.failures.join()).toContain('重复 host')
  })
  it('5297探针：样本不绑定行/样本host不在原文/WAF凑数 均不过', () => {
    const rows = rowsOf(40)
    const unbound = evaluateIngestGate({
      pack: { id: 'x', expectedRows: 40 },
      rows,
      sample: [{ status: 'alive' }, ...Array.from({ length: 29 }, () => ({ status: 'waf' }))],
    })
    expect(unbound.ok).toBe(false)
    expect(unbound.failures.join()).toContain('未绑定')
    const wafInflated = evaluateIngestGate({
      pack: { id: 'x', expectedRows: 40 },
      rows,
      sample: aliveSample(1, 0, 29),
    })
    expect(wafInflated.ok).toBe(false)
    expect(wafInflated.failures.join()).toContain('结论不足')
    const outside = evaluateIngestGate({
      pack: { id: 'x', expectedRows: 40 },
      rows,
      sample: Array.from({ length: 30 }, (_, i) => ({
        status: 'alive',
        url: `https://other${i}.example.com/`,
      })),
    })
    expect(outside.ok).toBe(false)
  })
  it('5297探针：无 host 行与同 host 批量行均不过', () => {
    const noHost = evaluateIngestGate({
      pack: { id: 'x', expectedRows: 40 },
      rows: Array.from({ length: 40 }, (_, i) => ({ name: `n${i}`, free: 'unknown' })),
      sample: aliveSample(30),
    })
    expect(noHost.ok).toBe(false)
    expect(noHost.noHost).toBe(40)
    const sameHost = evaluateIngestGate({
      pack: { id: 'x', expectedRows: 40 },
      rows: Array.from({ length: 40 }, () => ({
        url: 'https://same.example.com/',
        free: 'unknown',
      })),
      sample: aliveSample(30),
    })
    expect(sameHost.ok).toBe(false)
    expect(sameHost.duplicates).toBe(39)
  })
  it('无 expectedRows 且无豁免理由不过；unknown 大小写/空格变体计数', () => {
    const noClosure = evaluateIngestGate({
      pack: { id: 'x' },
      rows: rowsOf(40),
      sample: aliveSample(30),
    })
    expect(noClosure.ok).toBe(false)
    expect(noClosure.failures.join()).toContain('闭合判据缺失')
    const variant = evaluateIngestGate({
      pack: { id: 'x', expectedRows: 120 },
      rows: rowsOf(120, { free: ' UNKNOWN ' }),
      sample: aliveSample(30),
    })
    expect(variant.ok).toBe(true)
  })
  it('5340小洞：纯空格 exempt/missing 不算明示（trim 校验）', () => {
    const ws = evaluateIngestGate({
      pack: { id: 'x', expectedRowsExempt: '   ' },
      rows: rowsOf(40),
      sample: aliveSample(30),
    })
    expect(ws.ok).toBe(false)
    expect(ws.failures.join()).toContain('闭合判据缺失')
    const real = evaluateIngestGate({
      pack: { id: 'x', expectedRowsExempt: ' 原文行数未对账，豁免闭合 ' },
      rows: rowsOf(40),
      sample: aliveSample(30),
    })
    expect(real.ok).toBe(true)
    const probs = validateRegistry({
      packs: [
        {
          id: 'a',
          status: 'pending-audit',
          source: 'gemini',
          title: 't',
          missing: '  ',
          expectedRowsExempt: '\t\n',
        },
      ],
    })
    expect(probs.join()).toContain('未写明差什么')
    expect(probs.join()).toContain('豁免理由')
  })
})

describe('登记表 scripts/research-ingest-registry.json', () => {
  const registry = JSON.parse(
    readFileSync(new URL('../scripts/research-ingest-registry.json', import.meta.url), 'utf8'),
  )
  it('结构合法：id 唯一、状态枚举、未入库包逐包写明差什么', () => {
    expect(validateRegistry(registry)).toEqual([])
  })
  it('5297登记尾句错位已修：尾句与本包主题一致、无未对账转述数字', () => {
    const byId = Object.fromEntries(registry.packs.map((p) => [p.id, p]))
    expect(byId['gemini-onboarding-112'].missing).not.toContain('价格')
    expect(byId['gemini-ai-tools-221'].missing).not.toContain('办公')
    expect(byId['gemini-shopping-185'].missing).not.toContain('娱乐')
    expect(byId['gemini-finance-163'].missing).not.toContain('挂号')
    expect(byId['gemini-gov-192'].missing).not.toContain('58.85')
    expect(byId['gemini-elder-88'].missing).not.toContain('58.85')
    for (const p of registry.packs) {
      expect(p.expectedRows ?? p.expectedRowsExempt).toBeTruthy()
    }
  })
  it('Gemini 与千问成果都在册且无一冒充已入库', () => {
    const sources = new Set(registry.packs.map((p) => p.source))
    expect(sources.has('gemini')).toBe(true)
    expect(sources.has('qianwen')).toBe(true)
    expect(registry.packs.length).toBeGreaterThanOrEqual(30)
    for (const p of registry.packs) {
      if (p.status !== 'ingested') expect(p.missing?.length).toBeGreaterThan(0)
    }
  })
  it('接线守卫：source 枚举外与 ingestedFile 不存在均报（5297 残余）', () => {
    const base = {
      id: 'x', source: 'gemini', title: 't', expectedRows: 1,
      status: 'pending-retrieval', missing: 'm',
    }
    expect(validateRegistry({ packs: [{ ...base, source: 'unknown-agent' }] }).length).toBeGreaterThan(0)
    expect(
      validateRegistry(
        { packs: [{ ...base, status: 'ingested', ingestedFile: 'nope/missing.json' }] },
        { exists: () => false },
      ).length,
    ).toBeGreaterThan(0)
    expect(validateRegistry({ packs: [base] }, { exists: () => false })).toEqual([])
  })
})
