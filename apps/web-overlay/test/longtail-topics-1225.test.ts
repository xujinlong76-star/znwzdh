import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const REPO = fileURLToPath(new URL('../../..', import.meta.url))
const NAV_PATH = resolve(REPO, 'apps/web-overlay/src/navsphere/content/navigation.json')
const OVERLAY = resolve(REPO, 'apps/web-overlay/src')

function loadNavSiteMap() {
  const nav = JSON.parse(readFileSync(NAV_PATH, 'utf8'))
  const map = new Map<string, { id: string; title: string; href: string; icon?: string; description?: string; enabled?: boolean }>()
  const walk = (items: unknown[]) => {
    for (const raw of items ?? []) {
      const it = raw as { id?: string; title?: string; href?: string; icon?: string; description?: string; enabled?: boolean; items?: unknown[]; subCategories?: unknown[] }
      if (it && typeof it.href === 'string' && it.href && it.enabled !== false && it.id) {
        map.set(it.id, it as { id: string; title: string; href: string; icon?: string; description?: string; enabled?: boolean })
      }
      if (Array.isArray(it?.items)) walk(it.items)
      if (Array.isArray(it?.subCategories)) walk(it.subCategories)
    }
  }
  walk(nav.navigationItems ?? [])
  return map
}

const REQUIRED_BATCH1_SLUGS = [
  'free-bg-remover',
  'free-ai-writing',
  'paper-writing-sites',
  'track-express',
  'drama-recommendations',
]

describe('阶段1+2 长尾任务专题模板与首批20专题守卫', () => {
  it('路由与模块文件就位：/topics、/topics/[slug]、longtail-topics 数据与模板模块', () => {
    expect(existsSync(resolve(OVERLAY, 'lib/longtail-topics-types.ts'))).toBe(true)
    expect(existsSync(resolve(OVERLAY, 'lib/longtail-topics-batch1.ts'))).toBe(true)
    expect(existsSync(resolve(OVERLAY, 'lib/longtail-topics-batch2.ts'))).toBe(true)
    expect(existsSync(resolve(OVERLAY, 'lib/longtail-topics.ts'))).toBe(true)
    expect(existsSync(resolve(OVERLAY, 'app/topics/page.tsx'))).toBe(true)
    expect(existsSync(resolve(OVERLAY, 'app/topics/[slug]/page.tsx'))).toBe(true)
  })

  it('扩至 20 专题且含全部首批 5 专题；每专题 5–10 条且 siteId 全数真实存在于 navigation.json（零编造）', async () => {
    const mod = await import('../src/lib/longtail-topics')
    const navMap = loadNavSiteMap()
    expect(mod.LONGTAIL_TOPICS).toHaveLength(20)
    const slugs = new Set<string>(mod.LONGTAIL_TOPICS.map((t: { slug: string }) => t.slug))
    expect(slugs.size).toBe(20)
    for (const reqSlug of REQUIRED_BATCH1_SLUGS) {
      expect(slugs.has(reqSlug), `缺少首批专题 ${reqSlug}`).toBe(true)
    }
    for (const topic of mod.LONGTAIL_TOPICS) {
      expect(topic.slug, topic.slug).toMatch(/^[a-z0-9-]+$/)
      expect(topic.entries.length, `${topic.slug} 入口数 5–10`).toBeGreaterThanOrEqual(5)
      expect(topic.entries.length, `${topic.slug} 入口数 5–10`).toBeLessThanOrEqual(10)
      expect(topic.faqs, `${topic.slug} FAQ 固定 3 问`).toHaveLength(3)
      const seen = new Set<string>()
      for (const entry of topic.entries) {
        expect(seen.has(entry.siteId), `${topic.slug} 重复 siteId ${entry.siteId}`).toBe(false)
        seen.add(entry.siteId)
        expect(navMap.has(entry.siteId), `${topic.slug} siteId=${entry.siteId} 不在 navigation.json`).toBe(true)
        expect(['free', 'freemium', 'paid', 'official', 'unknown']).toContain(entry.pricing)
        expect(['yes', 'partial', 'no', 'unknown']).toContain(entry.chinese)
        expect(['no', 'yes', 'unknown']).toContain(entry.registration)
        expect(entry.bestFor.trim().length, `${topic.slug}:${entry.siteId} bestFor`).toBeGreaterThanOrEqual(4)
      }
      expect(topic.verdict.length, `${topic.slug} 首段结论非空`).toBeGreaterThanOrEqual(20)
      expect(topic.verdict.length, `${topic.slug} 首段结论简炼`).toBeLessThanOrEqual(140)
    }
  })

  it('零孤儿内链网与面包屑：relatedSlugs 全合法、20 专题全有入链、详情页含 Breadcrumbs/锚点/对比表/FAQ', async () => {
    const mod = await import('../src/lib/longtail-topics')
    const slugSet = new Set(mod.LONGTAIL_TOPICS.map((t: { slug: string }) => t.slug))
    const inDegree = new Map<string, number>()
    for (const s of slugSet) inDegree.set(s, 0)
    for (const topic of mod.LONGTAIL_TOPICS) {
      expect(topic.relatedSlugs.length, `${topic.slug} 至少 2 个相关专题`).toBeGreaterThanOrEqual(2)
      for (const rs of topic.relatedSlugs) {
        expect(slugSet.has(rs), `${topic.slug} 死链 relatedSlug=${rs}`).toBe(true)
        expect(rs, `${topic.slug} 不得自链`).not.toBe(topic.slug)
        inDegree.set(rs, (inDegree.get(rs) ?? 0) + 1)
      }
    }
    for (const [s, deg] of inDegree) {
      expect(deg, `孤儿专题 ${s} 入链数为 0`).toBeGreaterThanOrEqual(1)
    }
    const detailSrc = readFileSync(resolve(OVERLAY, 'app/topics/[slug]/page.tsx'), 'utf8')
    const indexSrc = readFileSync(resolve(OVERLAY, 'app/topics/page.tsx'), 'utf8')
    expect(detailSrc).toContain('<Breadcrumbs')
    expect(indexSrc).toContain('<Breadcrumbs')
    for (const anchor of ['id="summary"', 'id="entries"', 'id="compare"', 'id="faq"', 'id="related-topics"']) {
      expect(detailSrc, anchor).toContain(anchor)
    }
    expect(detailSrc).toContain('<table')
    expect(detailSrc).toContain('topicFaqJsonLd')
    expect(detailSrc).toContain('similarTopicHref')
    expect(detailSrc).not.toContain('aggregateRating')
  })

  it('TDK 守卫：20 专题 title 唯一且含搜索句+数量+58q8（≤60）；description 唯一（≤160）；canonical 自指', async () => {
    const mod = await import('../src/lib/longtail-topics')
    const typesMod = await import('../src/lib/longtail-topics-types')
    const titles = new Set<string>()
    const descs = new Set<string>()
    for (const topic of mod.LONGTAIL_TOPICS) {
      const title = typesMod.topicMetaTitle(topic)
      const desc = typesMod.topicMetaDescription(topic)
      expect(title, topic.slug).toContain(topic.query)
      expect(title, topic.slug).toContain(String(topic.entries.length))
      expect(title, topic.slug).toContain('58q8')
      expect(title.length, `${topic.slug} title=${title}`).toBeLessThanOrEqual(60)
      expect(titles.has(title), `重复 title: ${title}`).toBe(false)
      titles.add(title)
      expect(desc.length, `${topic.slug} desc`).toBeGreaterThanOrEqual(30)
      expect(desc.length, `${topic.slug} desc`).toBeLessThanOrEqual(160)
      expect(descs.has(desc), `重复 desc: ${desc}`).toBe(false)
      descs.add(desc)
      expect(typesMod.topicCanonicalPath(topic.slug)).toBe(`/topics/${topic.slug}`)
      const faqLd = JSON.stringify(typesMod.topicFaqJsonLd(topic))
      expect(faqLd).not.toContain('aggregateRating')
    }
  })

  it('sitemap 子片登记：topicEntries 产出 /topics + 全部 20 专题且不写假 lastmod', async () => {
    const mod = await import('../src/lib/longtail-topics')
    const sitemapMod = await import('../src/lib/seo/sitemap-entries')
    const serverSrc = readFileSync(resolve(OVERLAY, 'lib/seo/sitemap-server.ts'), 'utf8')
    const footerSrc = readFileSync(resolve(OVERLAY, 'components/footer.tsx'), 'utf8')
    const entries = sitemapMod.topicEntries(
      'https://www.58q8.com',
      mod.LONGTAIL_TOPICS.map((t: { slug: string }) => t.slug),
    )
    expect(entries[0]?.url).toBe('https://www.58q8.com/topics')
    expect(entries).toHaveLength(21)
    for (const e of entries) {
      expect(e.lastModified).toBeUndefined()
    }
    expect(serverSrc).toContain("name: 'topics'")
    expect(serverSrc).toMatch(/topicEntries\(\s*origin\b/)
    expect(footerSrc).toContain('href="/topics"')
  })
})
