import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * /category 分类总览索引页 ItemList 守卫（2026-12-18，#844 SEO 切片）。
 *
 * 索引页此前只有 BreadcrumbList，详情页（根列子分类、叶列站点）已有 ItemList，
 * 发现链在总览层断一截。本守卫锁四件事：
 * 1. ItemList 只列一级根、与可见 DOM 同源（groups）同序，不列叶子（超上限截断）；
 * 2. slug 走 categoryUrlKey 别名归一、标题走 categoryDisplayName，不直用 root.slug/title；
 * 3. origin 只认 configuredSiteOrigin()（NAVHUB_SITE_URL 口径），禁用 siteOrigin()
 *    ——读 headers() 会把静态路由拖成动态渲染；
 * 4. 降级/空分组不输出空清单；无 aggregateRating 等假字段。
 */

const HERE = dirname(fileURLToPath(import.meta.url))

function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

describe('/category 索引页 ItemList', () => {
  const page = overlayFile('src/app/category/page.tsx')

  it('用现有 helper + 配置口径 origin 输出 ItemList', () => {
    expect(page).toContain("import { JsonLd } from '@/components/json-ld'")
    expect(page).toContain("import { tryConfiguredSiteOrigin } from '@/lib/seo/origin'")
    expect(page).toContain("import { categoryItemListLd } from '@/lib/seo/json-ld'")
    expect(page).toContain('const origin = tryConfiguredSiteOrigin()')
    expect(page).toContain('<JsonLd')
    expect(page).toContain('categoryItemListLd(')
  })

  it('只列一级根：groups 同源、slug/标题走归一 helper', () => {
    expect(page).toContain('groups.map(({ root }) => ({')
    expect(page).toContain('slug: categoryUrlKey(root)')
    expect(page).toContain('title: categoryDisplayName(root, categories ?? [])')
    expect(page).not.toContain('slug: root.slug')
  })

  it('门控：origin 缺失或空分组不输出；禁用 siteOrigin 与假 rating', () => {
    expect(page).toContain('origin && groups.length > 0')
    expect(page).not.toContain('siteOrigin()')
    expect(page).not.toContain('aggregateRating')
  })
})
