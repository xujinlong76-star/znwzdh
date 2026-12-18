/**
 * 作者页插件列表的 ItemList JSON-LD。
 *
 * 作者页此前只有 ProfilePage：插件列表对爬虫只是正文链接，没有结构化
 * 清单身份。这里单独成文件，不进 lib/seo/json-ld.ts（该文件正被多个
 * 未合并 PR 占用，避免同文件冲突；合并后可再归并）。
 *
 * 口径：
 * - 只列 published：非 published 详情走 /preview 且 noindex，把它喂进
 *   ItemList 等于给爬虫一条不该收录的 URL。
 * - 保留字 slug 不列：categories/author/import/installed/mine/publish
 *   是 /marketplace 下的静态段，slug 撞上时详情 URL 会被静态路由遮蔽，
 *   与插件 sitemap 的保留字过滤同一口径（#925）。
 * - 空集返回 null：调用方不输出空 ItemList。
 */

const RESERVED_SLUGS = new Set([
  'categories',
  'author',
  'import',
  'installed',
  'mine',
  'publish',
])

/** 单页上限：作者接口 limit=100，结构化清单截一半防载荷膨胀 */
const MAX_AUTHOR_ITEMS = 50

export interface AuthorItemListEntry {
  slug?: string | null
  name?: string | null
  description?: string | null
  status?: string | null
}

export function authorItemListLd(
  origin: string,
  authorName: string,
  items: AuthorItemListEntry[],
): Record<string, unknown> | null {
  const base = (origin ?? '').replace(/\/+$/, '')
  if (!base) return null
  const seen = new Set<string>()
  const picked: Array<{ slug: string; name: string; description: string }> = []
  for (const item of items ?? []) {
    const slug = (item?.slug ?? '').trim()
    const name = (item?.name ?? '').trim()
    if (!slug || slug.length > 200 || !name) continue
    if (item?.status && item.status !== 'published') continue
    if (RESERVED_SLUGS.has(slug.toLowerCase())) continue
    if (seen.has(slug)) continue
    seen.add(slug)
    picked.push({
      slug,
      name: name.slice(0, 120),
      description: (item?.description ?? '').trim().slice(0, 300),
    })
    if (picked.length >= MAX_AUTHOR_ITEMS) break
  }
  if (picked.length === 0) return null
  const author = (authorName ?? '').trim()
  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: author ? `「${author}」发布的插件` : '作者发布的插件',
    numberOfItems: picked.length,
    itemListElement: picked.map((p, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: p.name,
      url: `${base}/marketplace/${encodeURIComponent(p.slug)}`,
      ...(p.description ? { description: p.description } : {}),
    })),
  }
}
