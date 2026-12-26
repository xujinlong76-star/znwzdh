import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * /tags 标签总览索引页 ItemList 守卫（2026-12-18，#844 SEO 切片）。
 *
 * 索引页此前无任何 JSON-LD，核心档标签（count>=2）SSR 直出可点内链，
 * 结构身份未声明。本守卫锁四件事：
 * 1. 只列核心档（payload.tags 同源），按 count 降序取前 MAX_ITEM_LIST，
 *    长尾单站标签不进清单、全量不膨胀页面；
 * 2. URL 与可见内链同编码（encodeURIComponent slug），走 absUrl 拼绝对地址；
 * 3. origin 只认 configuredSiteOrigin()（NAVHUB_SITE_URL 口径），禁用
 *    siteOrigin()——读 headers() 会把静态路由拖成动态渲染；
 * 4. 降级/空数据不输出空清单；无 aggregateRating 等假字段。
 */

const HERE = dirname(fileURLToPath(import.meta.url))

function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

describe('/tags 索引页 ItemList', () => {
  const page = overlayFile('src/app/tags/page.tsx')

  it('用配置口径 origin + 既有 absUrl/MAX_ITEM_LIST 输出 ItemList', () => {
    expect(page).toContain("import { JsonLd } from '@/components/json-ld'")
    expect(page).toContain("import { tryConfiguredSiteOrigin } from '@/lib/seo/origin'")
    expect(page).toContain("import { absUrl, MAX_ITEM_LIST } from '@/lib/seo/json-ld'")
    expect(page).toContain('const origin = tryConfiguredSiteOrigin()')
    expect(page).toContain("'@type': 'ItemList'")
  })

  it('只列核心档：payload.tags 同源、count 降序、上限截断', () => {
    expect(page).toContain('[...(payload?.tags ?? [])]')
    expect(page).toContain('.sort((a, b) => b.count - a.count')
    expect(page).toContain('.slice(0, MAX_ITEM_LIST)')
    expect(page).toContain('url: absUrl(origin, `/tags/${encodeURIComponent(tag.slug)}`)')
  })

  it('门控：origin 缺失或空数据不输出；禁用 siteOrigin 与假 rating', () => {
    expect(page).toContain('origin && itemListTags.length > 0')
    expect(page).not.toContain('siteOrigin()')
    expect(page).not.toContain('aggregateRating')
  })
})
