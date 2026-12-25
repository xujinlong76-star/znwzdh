import type { MetadataRoute } from 'next'
import { categoryUrlKey } from './category-url'
import { siteEntries, type CategoryRef, type SiteRef } from './sitemap-entries'

/**
 * 主 sitemap 分片纯函数（2026-12-24 PR-A，照视频 sitemap 2026-12-23 先例）。
 *
 * 旧错：单文件全量 ~7.5k 条/964KB，MetadataRoute 给不了 s-maxage，
 * 冷生成六路并行打 1 CPU 中枢曾间歇 500/0B。分片后 /sitemap.xml 是
 * index，子片 /sitemap/{name}.xml 每片 ≤1000 条：
 * - core：静态+similar+cn-direct（枢纽族，变化最频、体积最小）
 * - sites-{rootSlug}：站点详情按一级分类根分组，某类批量更新只有该片
 *   lastmod 动，爬虫增量抓取；不按字母（分布偏斜且与更新无关）
 * - taxonomy：标签+分类+合集+场景
 * - plugins：插件+作者
 * 超上限的族按 URL 哈希分桶 {name}-{n}（插入新条目不整体挪片），
 * 哈希偏斜致单桶超限时再顺序切分，硬上限不破。
 * 条目集与旧单文件严格等价：分片只是切分与序列化层，不增删条目。
 */

export const MAX_SHARD_ENTRIES = 1000

export interface ShardGroup {
  name: string
  entries: MetadataRoute.Sitemap
}

/** 片名只许小写字母/数字/连字符：根 slug 含其他字符时收敛，防路径注入。 */
function sanitizeShardPart(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return cleaned || 'uncategorized'
}

/**
 * 站点按一级分类根分组。去重/停用过滤与 siteEntries 同口径且全局先行
 * （重复 id 跨组也只留首条，与旧单文件一致）；分类未知/成环落
 * sites-uncategorized，绝不丢条目。
 */
export function groupSiteEntries(
  origin: string,
  sites: SiteRef[],
  categories: CategoryRef[],
): ShardGroup[] {
  const byId = new Map<string, CategoryRef>()
  for (const c of categories ?? []) {
    if (c && typeof c.id === 'string' && c.id) byId.set(c.id, c)
  }
  const rootNameOf = (site: SiteRef): string => {
    let node = byId.get(site.categoryId ?? '') ?? byId.get(site.subCategoryId ?? '')
    if (!node) return 'sites-uncategorized'
    const seen = new Set<string>()
    while (node.parentId && byId.has(node.parentId)) {
      if (seen.has(node.id)) return 'sites-uncategorized'
      seen.add(node.id)
      node = byId.get(node.parentId)!
    }
    return `sites-${sanitizeShardPart(categoryUrlKey(node))}`
  }

  const seenIds = new Set<string>()
  const grouped = new Map<string, SiteRef[]>()
  for (const site of sites ?? []) {
    const id = typeof site?.id === 'string' ? site.id.trim() : ''
    if (!id || site?.enabled === false || seenIds.has(id)) continue
    seenIds.add(id)
    const name = rootNameOf(site)
    const bucket = grouped.get(name)
    if (bucket) bucket.push(site)
    else grouped.set(name, [site])
  }
  return [...grouped.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, rows]) => ({ name, entries: siteEntries(origin, rows) }))
}

/** FNV-1a：分桶只求稳定分布，不求密码学强度。 */
function hashUrl(url: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < url.length; i += 1) {
    h ^= url.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

function chunkGroup(group: ShardGroup): ShardGroup[] {
  const sorted = [...group.entries].sort((a, b) => a.url.localeCompare(b.url))
  if (sorted.length <= MAX_SHARD_ENTRIES) return [{ name: group.name, entries: sorted }]
  const bucketCount = Math.ceil(sorted.length / MAX_SHARD_ENTRIES)
  const buckets: MetadataRoute.Sitemap[] = Array.from({ length: bucketCount }, () => [])
  for (const entry of sorted) buckets[hashUrl(entry.url) % bucketCount]!.push(entry)
  const out: ShardGroup[] = []
  buckets.forEach((bucket, i) => {
    // 哈希偏斜兜底：单桶超限顺序切分，硬上限优先于桶稳定性。
    for (let j = 0; j < bucket.length; j += MAX_SHARD_ENTRIES) {
      const part = bucket.slice(j, j + MAX_SHARD_ENTRIES)
      const suffix = j === 0 ? `${i + 1}` : `${i + 1}-${j / MAX_SHARD_ENTRIES + 1}`
      out.push({ name: `${group.name}-${suffix}`, entries: part })
    }
  })
  return out
}

/** 族组 → 子片清单：空族不产片，每片 ≤MAX，片内 URL 字典序稳定。 */
export function assembleShards(groups: ShardGroup[]): ShardGroup[] {
  return groups.filter((g) => g.entries.length > 0).flatMap(chunkGroup)
}

/** 片级 lastmod=片内真实最大值；全无真实日期返回 null（省略，绝不造假）。 */
export function shardLastmod(entries: MetadataRoute.Sitemap): Date | null {
  let max: Date | null = null
  for (const entry of entries) {
    const raw = entry.lastModified
    const date = raw instanceof Date ? raw : raw ? new Date(raw) : null
    if (date && !Number.isNaN(date.getTime()) && (!max || date > max)) max = date
  }
  return max
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

export function sitemapIndexXml(origin: string, shards: ShardGroup[]): string {
  const base = origin.replace(/\/+$/, '')
  let xml = '<?xml version="1.0" encoding="UTF-8"?>\n'
  xml += '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
  for (const shard of shards) {
    xml += '  <sitemap>\n'
    xml += `    <loc>${escapeXml(`${base}/sitemap/${shard.name}.xml`)}</loc>\n`
    const lastmod = shardLastmod(shard.entries)
    if (lastmod) xml += `    <lastmod>${lastmod.toISOString()}</lastmod>\n`
    xml += '  </sitemap>\n'
  }
  xml += '</sitemapindex>\n'
  return xml
}

export function sitemapShardXml(shard: ShardGroup): string {
  const hasAlternates = shard.entries.some(
    (entry) => entry.alternates?.languages && Object.keys(entry.alternates.languages).length > 0,
  )
  let xml = '<?xml version="1.0" encoding="UTF-8"?>\n'
  xml += hasAlternates
    ? '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n'
    : '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
  for (const entry of shard.entries) {
    xml += '  <url>\n'
    xml += `    <loc>${escapeXml(entry.url)}</loc>\n`
    const raw = entry.lastModified
    const date = raw instanceof Date ? raw : raw ? new Date(raw) : null
    if (date && !Number.isNaN(date.getTime())) {
      xml += `    <lastmod>${date.toISOString()}</lastmod>\n`
    }
    const langs = entry.alternates?.languages
    if (langs) {
      const seen = new Set<string>()
      for (const [hreflang, href] of Object.entries(langs)) {
        if (!hreflang || typeof href !== 'string' || !href) continue
        const key = `${hreflang}:${href}`
        if (seen.has(key)) continue
        seen.add(key)
        xml += `    <xhtml:link rel="alternate" hreflang="${escapeXml(hreflang)}" href="${escapeXml(href)}" />\n`
      }
    }
    xml += '  </url>\n'
  }
  xml += '</urlset>\n'
  return xml
}
