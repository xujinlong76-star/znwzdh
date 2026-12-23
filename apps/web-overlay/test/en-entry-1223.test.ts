import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { STATIC_PATHS } from '../src/lib/seo/sitemap-entries'
import { LLMS_ENTRIES } from '../src/lib/seo/llms-txt'

/**
 * 英文入口守卫（INT 波次，2026-12-23）：/en 此前公网 404。
 * 手册口径：英文只走无尾斜杠 /en；未真译内容不冒充英文详情，
 * 入口页如实说明目录主体为中文并链回真实中文分区。
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, '..', 'src', 'app')
const read = (p: string) => fs.readFileSync(path.join(APP_DIR, p), 'utf8')

describe('/en 英文入口', () => {
  it('路由存在且为英文内容（非中文页复制）', () => {
    const src = read('en/page.tsx')
    expect(src).toContain('58q8')
    expect(src).toMatch(/English|directory/i)
    expect(src).not.toMatch(/山羊胡|NavSphere/)
  })

  it('canonical 自指 /en + hreflang 双向（zh-CN 首页 / en 本页 / x-default）', () => {
    const en = read('en/page.tsx')
    expect(en).toContain("canonical: '/en'")
    expect(en).toContain("'zh-CN': '/'")
    expect(en).toContain("en: '/en'")
    const home = read('page.tsx')
    expect(home).toContain("'zh-CN': '/'")
    expect(home).toContain("en: '/en'")
  })

  it('og:locale 英文口径 + /en JSON-LD inLanguage=en', () => {
    const en = read('en/page.tsx')
    expect(en).toContain("locale: 'en_US'")
    expect(en).toContain('webPageLd')
    expect(en).toContain("inLanguage: 'en'")
    const meta = fs.readFileSync(
      path.resolve(HERE, '..', 'src', 'lib', 'seo', 'metadata.ts'),
      'utf8',
    )
    expect(meta).toContain('input.locale')
  })

  it('首页 canonical 绝对地址带尾斜杠（与 sitemap 口径一致）', () => {
    const home = read('page.tsx')
    expect(home).toContain('configuredSiteOrigin()}/`')
  })

  it('只链真实分区，不链不存在的英文详情', () => {
    const src = read('en/page.tsx')
    const hrefs = [
      ...[...src.matchAll(/href="(\/[^"]*)"/g)].map((m) => m[1]),
      ...[...src.matchAll(/href: '(\/[^']*)'/g)].map((m) => m[1]),
    ]
    expect(hrefs.length).toBeGreaterThan(3)
    for (const href of hrefs) {
      const parts = href.split('/').filter(Boolean)
      const exists =
        parts.length === 0 ||
        fs.existsSync(path.join(APP_DIR, ...parts, 'page.tsx'))
      expect(exists, `${href} 无对应 page`).toBe(true)
    }
    expect(src).not.toContain('/en/site')
  })

  it('sitemap 与 llms.txt 登记 /en，页脚有 English 入链', () => {
    expect(STATIC_PATHS).toContain('/en')
    expect(LLMS_ENTRIES.map((e) => e.path)).toContain('/en')
    const footer = fs.readFileSync(
      path.resolve(HERE, '..', 'src', 'components', 'footer.tsx'),
      'utf8',
    )
    expect(footer).toContain('href="/en"')
  })
})
