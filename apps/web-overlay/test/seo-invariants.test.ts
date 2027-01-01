import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * SEO 不变式：守住三条容易被静默破坏的规则。
 *
 * 1. 私密页必须页面级 noindex —— 光靠 robots.txt 的 Disallow 不够：爬虫被挡住
 *    就永远读不到 noindex，已进索引的 URL 删不掉。
 * 2. Disallow 与 noindex 的**分工**要保持一致：已允许抓取的私密页不能再被
 *    Disallow，否则第 1 条形同虚设。
 * 3. sitemap 里的站点必须带 status=active —— 不带会返回 1020 条（含 7 条
 *    broken），等于主动提交软 404。
 */

const HERE = dirname(fileURLToPath(import.meta.url))

function overlayRoot(): string {
  const candidates = [resolve(HERE, '..'), resolve(HERE, '..', '..', 'web-overlay')]
  const isOverlayDir = (p: string) => {
    const s = p.replace(/\\/g, '/')
    return s.includes('/web-overlay/') || s.endsWith('/web-overlay')
  }
  const hit = candidates.find((p) => isOverlayDir(p) && existsSync(p))
  if (!hit) throw new Error('无法定位 web-overlay 根目录（候选：' + candidates.join(' | ') + '）')
  return hit
}

const ROOT = overlayRoot()

function appFile(rel: string): string {
  const full = join(ROOT, 'src', 'app', ...rel.split('/'))
  return existsSync(full) ? readFileSync(full, 'utf8') : ''
}

/** 页面级 noindex：这些页面刻意**不**写进 robots.txt 的 Disallow，让爬虫能读到指令 */
const NOINDEX_ROUTES = [
  'favorites/layout.tsx',
  // 2026-12-11 双设置面合并：preferences/layout 已随路由删除，设置页 noindex 由 me/layout 覆盖。
  'me/layout.tsx',
  'marketplace/mine/layout.tsx',
  'marketplace/publish/layout.tsx',
  'marketplace/installed/layout.tsx',
  'marketplace/import/layout.tsx',
  'auth/signin/layout.tsx',
  'custom/page.tsx',
  'import/page.tsx',
  'offline/page.tsx',
  'videos/player/page.tsx',
]

/** 由 robots.txt Disallow 兜底的路径（无站内入口、无需 noindex） */
const DISALLOW_ONLY = ['/admin', '/api/', '/s/']

describe('私密页索引隔离', () => {
  it.each(NOINDEX_ROUTES)('%s 必须声明页面级 noindex', (rel) => {
    expect(appFile(rel)).toContain('index: false')
  })

  it('robots.ts 的 disallow 覆盖后台 / API / 短链 / 工具页', () => {
    const robots = appFile('robots.ts')
    for (const path of DISALLOW_ONLY) {
      expect(robots).toContain(`'${path}'`)
    }
  })

  it('已被 noindex 的私密页不应再被 Disallow（否则指令读不到）', () => {
    const robots = appFile('robots.ts')
    for (const path of ['/favorites', '/me/settings', '/marketplace/mine']) {
      expect(robots).not.toContain(`'${path}'`)
    }
  })

  it('robots.ts 不再输出 Yandex 私有的 Host 指令', () => {
    expect(appFile('robots.ts')).not.toContain('Host:')
  })
})

describe('隐藏类目（未分类）', () => {
  it('分类详情页与深分页都把隐藏类目当 404', () => {
    for (const rel of ['category/[slug]/page.tsx', 'category/[slug]/p/[n]/page.tsx']) {
      expect(appFile(rel)).toContain('isHiddenCategory(data.category)')
    }
  })

  it('站点详情不链接隐藏类目（避免详情页 → 404 类目页）', () => {
    const src = readFileSync(join(ROOT, 'src', 'app', 'site', '[id]', 'page.tsx'), 'utf8')
    expect(src).toContain('!isHiddenCategory(c)')
  })
})

describe('sitemap 取数约束', () => {
  it('站点条目必须带 status=active（否则会混入 broken 站点）', () => {
    expect(readFileSync(join(ROOT, 'src', 'lib', 'seo', 'sitemap-server.ts'), 'utf8')).toContain('status=active')
  })

  it('标签条目走阈值过滤，不提交薄标签', () => {
    const sitemap = readFileSync(join(ROOT, 'src', 'lib', 'seo', 'sitemap-server.ts'), 'utf8')
    // 阈值已按权威树分档：标签用 MIN_SITES_FOR_TAG_INDEX，分类用 MIN_SITES_FOR_CATEGORY_INDEX。
    // 这里钉标签那一路，避免有人为了「sitemap 好看」把它并回分类口径或写死数字。
    expect(sitemap).toContain('MIN_SITES_FOR_TAG_INDEX')
    expect(sitemap).toContain('tagEntries')
  })
})

describe('marketplace 私密四页分享卡 og:url 守卫（#844）', () => {
  // 四页此前只有 title/description/robots，整块继承父层 /marketplace
  // 的 OG（og:url/og:title 都是父页），分享卡与本页不一致。
  // 口径照 #909/#914/#916：经 pageShareMetadata 自指 og:url、robots
  // 仍 noindex,follow、不新增 canonical/alternates。
  const PAGES: Array<[string, string]> = [
    ['marketplace/mine/layout.tsx', '/marketplace/mine'],
    ['marketplace/publish/layout.tsx', '/marketplace/publish'],
    ['marketplace/installed/layout.tsx', '/marketplace/installed'],
    ['marketplace/import/layout.tsx', '/marketplace/import'],
  ]

  it('四页都经工厂补分享卡且 og:url 自指本页', () => {
    for (const [rel, url] of PAGES) {
      const src = appFile(rel)
      expect(src, rel + ' 不存在').not.toBe('')
      expect(src, rel + ' 未接入 pageShareMetadata').toContain('pageShareMetadata({')
      expect(src, rel + ' og:url 未自指 ' + url).toMatch(
        new RegExp("pageShareMetadata\\(\\{ url: ['\"]" + url + "['\"]"),
      )
      expect(src, rel + ' 不应裸写 openGraph 对象').not.toMatch(/^\s*openGraph:\s*\{/m)
    }
  })

  it('四页 robots 仍为 noindex,follow 且不新增 alternates', () => {
    for (const [rel] of PAGES) {
      const src = appFile(rel)
      expect(src, rel + ' robots 口径漂移').toContain(
        'robots: { index: false, follow: true }',
      )
      expect(src, rel + ' 不应新增 alternates').not.toContain('alternates')
    }
  })
})

describe('/search 索引口径（noindex+canonical 与 robots 分面防御配对）', () => {
  // /search 此前不在 NOINDEX_ROUTES 也不在 canonical 清单：noindex 与
  // canonical 靠页面自觉，注释还一度与 robots.ts 互相矛盾（注释称
  // 「刻意不 Disallow」，实际 2026-12-24 分面爬取防御已整段禁抓，
  // DISALLOW 快照由 facet-crawl-defense.test.ts 钉住）。这里把页面侧
  // 三件套锁住，防止任一侧被单方面改掉、口径再次分叉。
  it('search 页声明 noindex,follow 且 canonical 自指 /search', () => {
    const src = appFile('search/page.tsx')
    expect(src).not.toBe('')
    expect(src).toContain('robots: { index: false, follow: true }')
    expect(src).toContain("alternates: { canonical: '/search' }")
  })

  it('search 页注释不再宣称 robots 不 Disallow（与现行口径矛盾的旧说法）', () => {
    expect(appFile('search/page.tsx')).not.toContain('刻意不 Disallow')
  })
})
