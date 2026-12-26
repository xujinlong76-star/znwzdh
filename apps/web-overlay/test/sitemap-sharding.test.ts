import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  MAX_SHARD_ENTRIES,
  assembleShards,
  groupSiteEntries,
  shardLastmod,
  sitemapIndexXml,
  sitemapShardXml,
  type ShardGroup,
} from '../src/lib/seo/sitemap-shards'
import { siteEntries, staticEntries, type CategoryRef, type SiteRef } from '../src/lib/seo/sitemap-entries'

/**
 * sitemap 分片守卫（2026-12-24 PR-A，落地包
 * verify-logs/cloud10-1224/sitemap-land/REPORT.md）。
 * 真实旧错：主 sitemap 单文件全量 ~7.5k 条/964KB、MetadataRoute 给不了
 * s-maxage、冷生成六路打 1 CPU 中枢曾间歇 500。分片后必须证明：
 * 并集与旧单文件条目集等价（无重复无丢失）、单片 ≤1000、index 片级
 * lastmod=片内真实 max、缓存头钉住、robots 登记不变、旧 app/sitemap.ts
 * 已删（防双入口抢 /sitemap.xml）。
 */

const HERE = dirname(fileURLToPath(import.meta.url))
const OVERLAY = resolve(HERE, '..')
const read = (rel: string) => readFileSync(resolve(OVERLAY, rel), 'utf8')
const ORIGIN = 'https://example.test'

const categories: CategoryRef[] = [
  { id: 'root-ai', slug: 'ai-tools', parentId: null },
  { id: 'leaf-chat', slug: 'ai-chat', parentId: 'root-ai' },
  { id: 'root-life', slug: 'life', parentId: null },
]

const sites: SiteRef[] = [
  { id: 'a', slug: 'alpha', categoryId: 'leaf-chat', updatedAt: 1_700_000_000 },
  { id: 'b', slug: 'beta', categoryId: 'root-life', updatedAt: 0, createdAt: 1_600_000_000 },
  { id: 'c', slug: 'gamma', categoryId: 'missing-cat', updatedAt: null },
  { id: 'a', slug: 'alpha-dup', categoryId: 'root-life', updatedAt: 1_800_000_000 },
  { id: 'd', slug: 'delta', categoryId: 'leaf-chat', enabled: false },
]

describe('sitemap 分片：站点按一级分类根分组', () => {
  it('叶子归到根、未知分类归 uncategorized、全局去重与停用过滤与旧 siteEntries 同口径', () => {
    const groups = groupSiteEntries(ORIGIN, sites, categories)
    const byName = new Map(groups.map((g) => [g.name, g.entries.map((e) => e.url)]))
    expect(byName.get('sites-ai-tools')).toEqual([`${ORIGIN}/site/alpha`])
    expect(byName.get('sites-life')).toEqual([`${ORIGIN}/site/beta`])
    expect(byName.get('sites-uncategorized')).toEqual([`${ORIGIN}/site/gamma`])
    const union = groups.flatMap((g) => g.entries.map((e) => e.url)).sort()
    expect(union).toEqual(siteEntries(ORIGIN, sites).map((e) => e.url).sort())
  })

  it('parentId 成环不栈溢出，落 uncategorized', () => {
    const cyclic: CategoryRef[] = [
      { id: 'x', slug: 'x', parentId: 'y' },
      { id: 'y', slug: 'y', parentId: 'x' },
    ]
    const groups = groupSiteEntries(ORIGIN, [{ id: 's', slug: 's', categoryId: 'x' }], cyclic)
    expect(groups).toHaveLength(1)
    expect(groups[0]!.entries).toHaveLength(1)
  })
})

describe('sitemap 分片：单片上限与并集等价', () => {
  it('超 1000 条的族哈希分桶，每片 ≤1000 且并集无重复无丢失', () => {
    const big: ShardGroup = {
      name: 'sites-ai-tools',
      entries: Array.from({ length: 2500 }, (_, i) => ({
        url: `${ORIGIN}/site/s${i}`,
        lastModified: new Date(1_700_000_000_000 + i * 1000),
      })),
    }
    const shards = assembleShards([{ name: 'core', entries: staticEntries(ORIGIN) }, big])
    for (const shard of shards) expect(shard.entries.length).toBeLessThanOrEqual(MAX_SHARD_ENTRIES)
    const urls = shards.flatMap((s) => s.entries.map((e) => e.url))
    expect(new Set(urls).size).toBe(urls.length)
    expect(urls.sort()).toEqual(
      [...staticEntries(ORIGIN).map((e) => e.url), ...big.entries.map((e) => e.url)].sort(),
    )
    expect(shards.filter((s) => s.name.startsWith('sites-ai-tools'))).toHaveLength(3)
  })

  it('空族不产片；片内按 URL 稳定排序', () => {
    const shards = assembleShards([
      { name: 'taxonomy', entries: [] },
      {
        name: 'core',
        entries: [{ url: `${ORIGIN}/b` }, { url: `${ORIGIN}/a` }],
      },
    ])
    expect(shards.map((s) => s.name)).toEqual(['core'])
    expect(shards[0]!.entries.map((e) => e.url)).toEqual([`${ORIGIN}/a`, `${ORIGIN}/b`])
  })

  it('分桶后缀撞另一族基名时片名全局唯一，基名保留、并集无丢失', () => {
    // 根 ai 超限分桶产 sites-ai-1，与根 ai-1 的基名撞名；改名前 index
    // 重复 loc、子片路由 find 首个匹配致第二片整片不可达。
    const mk = (prefix: string, n: number): ShardGroup['entries'] =>
      Array.from({ length: n }, (_, i) => ({ url: `${ORIGIN}/site/${prefix}-${i}` }))
    const groups: ShardGroup[] = [
      { name: 'sites-ai', entries: mk('ai', MAX_SHARD_ENTRIES + 1) },
      { name: 'sites-ai-1', entries: mk('ai1', 1) },
      { name: 'sites-ai-1-x2', entries: mk('ai1x2', 1) },
    ]
    const shards = assembleShards(groups)
    const names = shards.map((s) => s.name)
    expect(new Set(names).size).toBe(names.length)
    expect(shards.find((s) => s.name === 'sites-ai-1')!.entries[0]!.url).toBe(
      `${ORIGIN}/site/ai1-0`,
    )
    expect(shards.flatMap((s) => s.entries.map((e) => e.url)).sort()).toEqual(
      groups.flatMap((g) => g.entries.map((e) => e.url)).sort(),
    )
    const locs = [...sitemapIndexXml(ORIGIN, shards).matchAll(/<loc>([^<]+)<\/loc>/g)].map(
      (m) => m[1],
    )
    expect(new Set(locs).size).toBe(locs.length)
    // 重复基名同样唯一；无撞名时命名不变
    const dup = assembleShards([
      { name: 'core', entries: mk('c', 2) },
      { name: 'core', entries: mk('d', 2) },
    ])
    expect(new Set(dup.map((s) => s.name)).size).toBe(dup.length)
    expect(
      assembleShards([{ name: 'sites-ai', entries: mk('ai', MAX_SHARD_ENTRIES + 1) }]).map(
        (s) => s.name,
      ),
    ).toEqual(['sites-ai-1', 'sites-ai-2'])
  })
})

describe('sitemap 分片：index 与子片 XML', () => {
  const shards = assembleShards([
    {
      name: 'core',
      entries: [{ url: `${ORIGIN}/`, lastModified: new Date('2026-12-20T00:00:00Z') }],
    },
    {
      name: 'sites-life',
      entries: [
        { url: `${ORIGIN}/site/beta`, lastModified: new Date('2026-12-22T00:00:00Z') },
        { url: `${ORIGIN}/site/no-date` },
      ],
    },
    { name: 'plugins', entries: [{ url: `${ORIGIN}/marketplace/x?a=1&b=2` }] },
  ])

  it('片级 lastmod=片内真实 max，全无日期则省略，绝不写生成时刻', () => {
    expect(shardLastmod(shards[1]!.entries)?.toISOString()).toBe('2026-12-22T00:00:00.000Z')
    expect(shardLastmod(shards[2]!.entries)).toBeNull()
    const index = sitemapIndexXml(ORIGIN, shards)
    expect(index).toContain('<sitemapindex')
    expect(index).toContain(`<loc>${ORIGIN}/sitemap/core.xml</loc>`)
    expect(index).toContain('<lastmod>2026-12-22T00:00:00.000Z</lastmod>')
    // plugins 片无真实日期：其 sitemap 块内不得出现 lastmod
    const pluginsBlock = index.split('/sitemap/plugins.xml</loc>')[1]!.split('</sitemap>')[0]!
    expect(pluginsBlock).not.toContain('<lastmod>')
  })

  it('子片 urlset 转义 & 且只写 loc+lastmod', () => {
    const xml = sitemapShardXml(shards[2]!)
    expect(xml).toContain('<urlset')
    expect(xml).toContain('a=1&amp;b=2')
    expect(xml).not.toContain('<lastmod>')
    expect(xml).not.toContain('changefreq')
    expect(xml).not.toContain('priority')
  })
})

describe('sitemap 分片：路由与缓存头接线', () => {
  it('旧 app/sitemap.ts 已删，index 占 /sitemap.xml、子片走 /sitemap/[shard]', () => {
    expect(existsSync(resolve(OVERLAY, 'src/app/sitemap.ts'))).toBe(false)
    expect(existsSync(resolve(OVERLAY, 'src/app/sitemap.xml/route.ts'))).toBe(true)
    expect(existsSync(resolve(OVERLAY, 'src/app/sitemap/[shard]/route.ts'))).toBe(true)
  })

  it('index s-maxage=300；子片 sites/plugins 3600、core/taxonomy 300（类目 404 同频）', () => {
    const index = read('src/app/sitemap.xml/route.ts')
    expect(index).toContain('s-maxage=300')
    const shard = read('src/app/sitemap/[shard]/route.ts')
    expect(shard).toContain('s-maxage=3600')
    expect(shard).toContain('s-maxage=300')
    expect(shard).toContain('stale-while-revalidate=86400')
    // 超限分桶片 core-1/taxonomy-1 仍属 300s 族：漏 core- 前缀会让
    // core 分桶片落 3600 长缓存、持续提交已 404 的类目死链。
    expect(shard).toContain("startsWith('core-')")
    expect(shard).toContain("startsWith('taxonomy-')")
  })

  it('origin 只认配置、取数失败 503、非法片 404（视频先例同纪律）', () => {
    for (const rel of ['src/app/sitemap.xml/route.ts', 'src/app/sitemap/[shard]/route.ts']) {
      const src = read(rel)
      expect(src, rel).toContain('configuredSiteOrigin')
      expect(src, rel).toContain('503')
      expect(src, rel).not.toContain('siteOrigin()')
    }
    expect(read('src/app/sitemap/[shard]/route.ts')).toContain('404')
  })

  it('robots 登记不变：仍只 /sitemap.xml + /videos/sitemap.xml', () => {
    const robots = read('src/app/robots.ts')
    expect(robots).toContain('/sitemap.xml')
    expect(robots).toContain('/videos/sitemap.xml')
    expect(robots).not.toContain('/sitemap/core')
  })
})
