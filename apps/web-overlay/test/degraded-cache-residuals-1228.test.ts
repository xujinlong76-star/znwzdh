import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8')

/**
 * 降级缓存族残留守卫（2026-12-28 fixall 深挖）：
 * 空结果/残缺体是降级产物，不得进 public 长缓存——
 * /api/similar suggestions 空 items 曾无条件 public 120s+SWR；
 * /api/favicon(-im) 丢弃 readBodyLimited 的 truncated，
 * 截断/空图标曾以 public max-age=86400 钉死一天。
 */
describe('降级产物不进 public 缓存（similar/favicon 残留）', () => {
  it('similar suggestions 空 items 回 no-store，非空才 public', () => {
    const src = read('src/app/api/similar/route.ts')
    expect(src).toContain('data.items.length > 0')
    expect(src).toContain("'no-store'")
  })

  it.each(['src/app/api/favicon/route.ts', 'src/app/api/favicon-im/route.ts'])(
    '%s 截断/空体回 502 no-store，不发 public 长缓存',
    (rel) => {
      const src = read(rel)
      expect(src).toContain('const { bytes, truncated } = await readBodyLimited')
      expect(src).toContain('if (truncated || bytes.length === 0)')
      expect(src).toContain("'Cache-Control': 'no-store'")
    },
  )

  it.each(['src/app/api/favicon/route.ts', 'src/app/api/favicon-im/route.ts'])(
    '%s 接入共用出站预算，超限回 429/503 且 finally 释放',
    (rel) => {
      const src = read(rel)
      expect(src).toContain('acquireFaviconBudget(req.headers)')
      expect(src).toContain("denial === 'rate_limited'")
      expect(src).toContain('status: 429')
      expect(src).toContain('releaseFaviconBudget()')
    },
  )

  it('favicon 双端点共用同一 StreamBudget 桶（防切换端点绕过）', () => {
    const src = read('src/lib/favicon-host.ts')
    expect(src).toContain('new StreamBudget({')
    expect(src).toContain('maxPerWindow: 300')
    expect(src).toContain('export function acquireFaviconBudget')
  })
})
