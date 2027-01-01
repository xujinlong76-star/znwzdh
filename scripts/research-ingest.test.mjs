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

const aliveSample = (n, dead = 0, waf = 0) => [
  ...Array.from({ length: n }, () => ({ status: 'alive' })),
  ...Array.from({ length: dead }, () => ({ status: 'dead' })),
  ...Array.from({ length: waf }, () => ({ status: 'waf' })),
]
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
    const r = evaluateIngestGate({ pack: { id: 'x' }, rows: rowsOf(100), sample: aliveSample(5) })
    expect(r.ok).toBe(false)
    expect(r.failures.join()).toContain('抽审')
  })
  it('验活率 <85% 不过，WAF 不进分母', () => {
    const bad = evaluateIngestGate({ pack: { id: 'x' }, rows: rowsOf(40), sample: aliveSample(20, 10) })
    expect(bad.ok).toBe(false)
    const okWaf = evaluateIngestGate({
      pack: { id: 'x' },
      rows: rowsOf(40),
      sample: aliveSample(27, 3, 10),
    })
    expect(okWaf.ok).toBe(true)
  })
  it('大包 unknown 0% 疑强填不过，复核标记后过', () => {
    const filled = rowsOf(120, { free: 'yes' })
    const r = evaluateIngestGate({ pack: { id: 'x' }, rows: filled, sample: aliveSample(30) })
    expect(r.ok).toBe(false)
    expect(r.failures.join()).toContain('强填')
    const reviewed = evaluateIngestGate({
      pack: { id: 'x', unknownZeroReviewed: true },
      rows: filled,
      sample: aliveSample(30),
    })
    expect(reviewed.ok).toBe(true)
  })
  it('假评分禁用词混入不过', () => {
    const rows = rowsOf(40, { note: 'aggregateRating 4.9' })
    const r = evaluateIngestGate({ pack: { id: 'x' }, rows, sample: aliveSample(30) })
    expect(r.ok).toBe(false)
    expect(r.failures.join()).toContain('禁用词')
  })
  it('全绿包通过且报告去重数', () => {
    const rows = [...rowsOf(40), { url: 'https://www.s0.example.com/', free: 'unknown' }]
    const r = evaluateIngestGate({ pack: { id: 'x' }, rows, sample: aliveSample(30) })
    expect(r.ok).toBe(true)
    expect(r.duplicates).toBe(1)
    expect(r.kept).toBe(40)
  })
})

describe('登记表 scripts/research-ingest-registry.json', () => {
  const registry = JSON.parse(
    readFileSync(new URL('../scripts/research-ingest-registry.json', import.meta.url), 'utf8'),
  )
  it('结构合法：id 唯一、状态枚举、未入库包逐包写明差什么', () => {
    expect(validateRegistry(registry)).toEqual([])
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
})
