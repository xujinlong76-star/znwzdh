/**
 * 今日简报 D 单守卫（199 派单包 D = 139 §3.5 缺口4）：SEO 描述源名/条数动态化。
 *
 * 改前 page.tsx:58/:88 硬编码「微博/百度/头条/抖音/B站/知乎」，扩源
 * （126 C 单国内 13 源）后描述必与实际载荷漂移。本守卫锁定：
 *  - 描述源名集由载荷生成：fixture 增一源/减一源，描述随之变化；
 *  - 条数 = 真实计数（hotPicks/newSites/hotlist items 实算长度）；
 *  - page.tsx 与描述合成层无硬编码源名串残留；
 *  - 空/过期 noindex 与 canonical 现状保持；/en 无简报页不输出
 *    指向不存在页的 hreflang；结构化数据禁 aggregateRating。
 * 知乎 summary 不展口径不破（描述只含源名与计数）。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  briefHotlistMetaDescription,
  briefMetaDescription,
} from '../src/lib/seo/site-description'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')
const page = read('src/app/brief/page.tsx')
const metadata = page.slice(
  page.indexOf('export async function generateMetadata'),
  page.indexOf('function HotRow'),
)

describe('D 单：简报描述源名/条数随载荷动态生成', () => {
  it('增一源：新源名进描述，条数=真实计数', () => {
    const base = briefMetaDescription({
      hotPicks: 12,
      newSites: 8,
      sourceNames: ['微博', '百度'],
    })
    const grown = briefMetaDescription({
      hotPicks: 17,
      newSites: 8,
      sourceNames: ['微博', '百度', '虎嗅'],
    })
    expect(base).toContain('微博/百度')
    expect(base).not.toContain('虎嗅')
    expect(base).toContain('12 条')
    expect(grown).toContain('微博/百度/虎嗅')
    expect(grown).toContain('17 条')
    expect(grown).toContain('8 个站点')
    expect(grown).not.toBe(base)
  })

  it('减一源：被减源名不残留，重复源名去重保序', () => {
    const shrunk = briefMetaDescription({
      hotPicks: 5,
      newSites: 0,
      sourceNames: ['百度', '百度', '  '],
    })
    expect(shrunk).toContain('（百度）')
    expect(shrunk).not.toContain('微博')
    expect(shrunk).toContain('5 条')
  })

  it('无源名时不编造源名单（诚实降级为无括号文案）', () => {
    const desc = briefMetaDescription({ hotPicks: 3, newSites: 0 })
    expect(desc).toContain('3 条')
    expect(desc).not.toContain('（')
    expect(desc).not.toContain('微博')
  })

  it('源数过多时截断展示并报真实源总数，不硬切半句', () => {
    const names = Array.from({ length: 14 }, (_, i) => `源${i + 1}`)
    const desc = briefMetaDescription({ hotPicks: 40, newSites: 0, sourceNames: names })
    expect(desc).toContain('源1')
    expect(desc).toContain('等 14 个源')
    expect(desc).not.toContain('源14')
    expect(desc.length).toBeLessThanOrEqual(160)
  })

  it('热榜分支：源名集与总条数均由载荷生成，增减源随之变化', () => {
    const a = briefHotlistMetaDescription({ sourceNames: ['微博', '知乎'], totalItems: 57 })
    const b = briefHotlistMetaDescription({
      sourceNames: ['微博', '知乎', 'Hacker News'],
      totalItems: 87,
    })
    expect(a).toContain('全网热榜（微博/知乎）每小时更新，当前共 57 条')
    expect(b).toContain('微博/知乎/Hacker News')
    expect(b).toContain('当前共 87 条')
    expect(a).not.toContain('Hacker News')
  })

  it('page metadata 从载荷取源名：精选取 sourceName、热榜只取有条目的源', () => {
    expect(metadata).toContain('brief.hotPicks.map((pick) => pick.sourceName)')
    expect(metadata).toMatch(/\.filter\(\(source\) => source\.items\.length > 0\)/)
    expect(metadata).toContain('briefHotlistMetaDescription')
  })

  it('无硬编码源名串残留（page 全文 + 描述合成层）', () => {
    expect(page).not.toContain('微博/百度/头条/抖音/B站/知乎')
    const seo = read('src/lib/seo/site-description.ts')
    const briefSection = seo.slice(seo.indexOf('export function briefMetaDescription'))
    expect(briefSection).not.toContain('微博')
    expect(briefSection).not.toContain('知乎')
  })

  it('canonical/noindex 现状保持，不输出 /en hreflang、无 aggregateRating', () => {
    expect(metadata).toContain("alternates: { canonical: '/brief' }")
    expect(metadata).toMatch(/robots:\s*\{\s*index:\s*false,\s*follow:\s*true\s*\}/)
    expect(page).not.toContain('aggregateRating')
    expect(page).not.toContain('/en/brief')
    expect(metadata).not.toContain('languages')
  })
})
