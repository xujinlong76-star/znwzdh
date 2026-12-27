/**
 * 详情页 slug URL 守卫（2026-12-24 SEO slug 化，审计 Critical）。
 *
 * 规范形态 /site/{slug}：sitemap、canonical（JSON-LD/feed 同源）、内链
 * 全部走 slug；旧 /site/{uuid} 由页面 permanentRedirect 单跳到 slug
 * （真实旅程在隔离栈验证，见 verify-logs/seo-slug-1224）。
 * slug 缺失（回填前的过渡行）退回 id，保证不产死链——回填后恒有 slug。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { siteDetailKey, siteDetailPath } from '../src/lib/seo/site-url'
import { siteEntries } from '../src/lib/seo/sitemap-entries'
import { itemListLd, siteDetailWebPageLd } from '../src/lib/seo/json-ld'
import { buildSiteFeedXml } from '../src/lib/seo/feed'
import { processNavigationSubItem } from '../src/lib/data-loader'

const UUID = 'a50eb973-1234-4abc-8def-0123456789ab'
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

describe('siteDetailPath', () => {
  it('有 slug 用 slug，无 slug 退 id', () => {
    expect(siteDetailPath({ id: UUID, slug: 'facebook' })).toBe('/site/facebook')
    expect(siteDetailPath({ id: UUID, slug: null })).toBe(`/site/${UUID}`)
    expect(siteDetailPath({ id: UUID })).toBe(`/site/${UUID}`)
    expect(siteDetailKey({ id: UUID, slug: ' baidu ' })).toBe('baidu')
  })
})

describe('sitemap 站点条目只出 slug', () => {
  it('有 slug 的站点条目不含 UUID', () => {
    const entries = siteEntries('https://www.58q8.com', [
      { id: UUID, slug: 'facebook', updatedAt: 1700000000000 },
      { id: 'b50eb973-1234-4abc-8def-0123456789ab', slug: 'baidu', updatedAt: 1700000000000 },
    ])
    expect(entries.map((e) => e.url)).toEqual([
      'https://www.58q8.com/site/facebook',
      'https://www.58q8.com/site/baidu',
    ])
    expect(entries.some((e) => UUID_RE.test(e.url))).toBe(false)
  })
})

describe('canonical 同源面走 slug', () => {
  it('详情 WebPage JSON-LD 的 url/@id 是 slug 形态', () => {
    const ld = siteDetailWebPageLd('https://www.58q8.com', {
      id: UUID,
      slug: 'facebook',
      title: 'Facebook',
      url: 'https://www.facebook.com/',
    })
    expect(ld.url).toBe('https://www.58q8.com/site/facebook')
    expect(ld['@id']).toBe('https://www.58q8.com/site/facebook#webpage')
  })

  it('ItemList 与 RSS feed 链接是 slug 形态', () => {
    const ld = itemListLd('https://www.58q8.com', [{ id: UUID, slug: 'baidu', title: '百度' }])
    const items = ld.itemListElement as Array<{ url: string }>
    expect(items[0].url).toBe('https://www.58q8.com/site/baidu')

    const xml = buildSiteFeedXml({
      origin: 'https://www.58q8.com',
      title: '58q8',
      sites: [{ id: UUID, slug: 'baidu', title: '百度' }],
    })
    expect(xml).toContain('<link>https://www.58q8.com/site/baidu</link>')
  })
})

describe('导航文档 slug 透传（首页卡片内链）', () => {
  it('processNavigationSubItem 透传 slug，缺省不写', () => {
    const withSlug = processNavigationSubItem({
      id: UUID,
      title: '百度',
      href: 'https://www.baidu.com/',
      enabled: true,
      slug: 'baidu',
    })
    expect(withSlug.slug).toBe('baidu')
    const without = processNavigationSubItem({
      id: UUID,
      title: '百度',
      href: 'https://www.baidu.com/',
      enabled: true,
    })
    expect('slug' in without).toBe(false)
  })
})

/**
 * 内链构造扫描：/site/${...} 只允许出现在 site-url helper 与登记过的
 * 「只有 id、没有 slug 的载荷」处（私有/管理面，靠 301 兜底，非爬虫面）。
 * 新增内链必须走 siteDetailPath，否则这里变红。
 */
const ID_ONLY_ALLOWLIST = new Set([
  // 管理面：举报/统计只有 siteId
  'src/app/admin/site-reports/page.tsx',
  'src/app/admin/stats/page.tsx',
  // 私有面：批注只有 siteId
  'src/app/me/annotations/page.tsx',
  // 收藏预取只有 siteId（客户端私有面）
  'src/lib/route-prefetch.ts',
  // 搜索面板控制器入参只有 siteId（调用方有站点对象时应先解析 slug）
  'src/hooks/use-search-palette-controller.ts',
  // 详情页自身的 canonical/redirect/breadcrumb 构造（slug 归一逻辑本体）
  'src/app/site/[id]/page.tsx',
  // helper 本体与 canonical 构造面（均已走 slug key）
  'src/lib/seo/site-url.ts',
  'src/lib/seo/feed.ts',
  'src/lib/seo/json-ld.ts',
  'src/lib/seo/sitemap-entries.ts',
  // slug 规范重定向目标构造（canonical 本身即 slug，非内链）
  'src/lib/detail-gate.ts',
])

function walk(dir: string, base: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walk(full, base, out)
    else if (/\.(ts|tsx)$/.test(name)) out.push(full.slice(base.length + 1))
  }
  return out
}

describe('内链构造不绕过 siteDetailPath', () => {
  it('src 内无 /site/nav-<hex> 与 /site/<uuid> 字面量（静态数据也须写 slug）', () => {
    // 2026-12-27 首页胶囊/task-intel 目录硬编码旧 nav- id 靠 301 跳 slug，
    // 模板扫描抓不到字面量；此断言在修复前对 136 处命中变红（R7 证伪）。
    const srcDir = join(process.cwd(), 'apps/web-overlay/src')
    const literalRe = /\/site\/(?:nav-[0-9a-f]+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i
    const offenders: string[] = []
    for (const rel of walk(srcDir, join(process.cwd(), 'apps/web-overlay'))) {
      const text = readFileSync(join(process.cwd(), 'apps/web-overlay', rel), 'utf8')
      if (literalRe.test(text)) offenders.push(rel)
    }
    expect(offenders).toEqual([])
  })

  it('src 内 /site/${ 与拼接构造只出现在 helper 与登记的 id-only 处', () => {
    const srcDir = join(process.cwd(), 'apps/web-overlay/src')
    const offenders: string[] = []
    for (const rel of walk(srcDir, join(process.cwd(), 'apps/web-overlay'))) {
      if (ID_ONLY_ALLOWLIST.has(rel)) continue
      const text = readFileSync(join(process.cwd(), 'apps/web-overlay', rel), 'utf8')
      if (text.includes('/site/${') || text.includes('"/site/" +') || text.includes("'/site/' +")) offenders.push(rel)
    }
    expect(offenders).toEqual([])
  })
})
