import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { organizationLd, webSiteLd } from '../src/lib/seo/json-ld'

/**
 * /en JSON-LD 守卫（SEO 审计 2026-12-24）：中文首页有 WebSite+Organization，
 * 英文入口此前零结构化数据。等价口径：同一 Organization 实体（同 @id），
 * WebSite 指向 /en 且 inLanguage=en，描述与页面 metadata 同源英文文案；
 * 不编造 sameAs/评分/地址。origin 未配置时与首页一致整份不输出。
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))
const enSrc = fs.readFileSync(path.resolve(HERE, '..', 'src', 'app', 'en', 'page.tsx'), 'utf8')
const ORIGIN = 'https://www.58q8.com'

describe('/en JSON-LD', () => {
  it('webSiteLd 英文变体：url/@id 指 /en、inLanguage=en、publisher 同组织实体', () => {
    const ld = webSiteLd(ORIGIN, '58q8', 'English description.', null, {
      path: '/en',
      inLanguage: 'en',
    })
    expect(ld['@type']).toBe('WebSite')
    expect(ld.url).toBe(`${ORIGIN}/en`)
    expect(ld['@id']).toBe(`${ORIGIN}/en#website`)
    expect(ld.inLanguage).toBe('en')
    expect(ld.description).toBe('English description.')
    expect(ld.publisher).toEqual({ '@id': `${ORIGIN}/#organization` })
    expect(ld).not.toHaveProperty('aggregateRating')
  })

  it('webSiteLd 默认中文口径不变（首页回归）', () => {
    const ld = webSiteLd(ORIGIN, '58q8', '中文描述。')
    expect(ld.url).toBe(`${ORIGIN}/`)
    expect(ld['@id']).toBe(`${ORIGIN}/#website`)
    expect(ld.inLanguage).toBe('zh-CN')
  })

  it('Organization 同一实体：@id 与中文首页一致，不编造字段', () => {
    const ld = organizationLd(ORIGIN, '58q8', '/icons/icon-512.png', 'English description.')
    expect(ld['@id']).toBe(`${ORIGIN}/#organization`)
    expect(ld.url).toBe(`${ORIGIN}/`)
    expect(ld.logo).toBe(`${ORIGIN}/icons/icon-512.png`)
    expect(ld).not.toHaveProperty('sameAs')
    expect(ld).not.toHaveProperty('aggregateRating')
    expect(ld).not.toHaveProperty('address')
  })

  it('/en 页实际挂载两份 JSON-LD，origin 只读配置、缺失整份不输出', () => {
    expect(enSrc).toContain('tryConfiguredSiteOrigin()')
    expect(enSrc).toContain('webSiteLd(')
    expect(enSrc).toContain('organizationLd(')
    expect(enSrc).toContain("inLanguage: 'en'")
    expect(enSrc).toContain("path: '/en'")
    expect(enSrc).toMatch(/origin \? \(/)
    expect(enSrc).not.toContain('aggregateRating')
  })
})
