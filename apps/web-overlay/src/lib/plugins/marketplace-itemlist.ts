/**
 * 插件市场主列表页的 ItemList JSON-LD。
 *
 * 主列表页此前零结构化数据：详情页有 SoftwareApplication、作者页有
 * ProfilePage + ItemList、分类枢纽页有 BreadcrumbList，唯独可索引的
 * /marketplace 默认视图对爬虫只是正文链接，没有结构化清单身份。
 * 这里单独成文件，不进 lib/seo/json-ld.ts（该文件正被多个未合并 PR
 * 占用，避免同文件冲突；合并后可再归并），口径镜像 author-itemlist。
 *
 * 口径：
 * - 只列 published：非 published 详情走 /preview 且 noindex，把它喂进
 *   ItemList 等于给爬虫一条不该收录的 URL。
 * - 保留字 slug 不列：categories/author/import/installed/mine/publish
 *   是 /marketplace 下的静态段，slug 撞上时详情 URL 会被静态路由遮蔽，
 *   与插件 sitemap 的保留字过滤同一口径（#925）。
 * - 上限 24：与岛内首屏可见卡片数（visibleCount=24）同源同序，
 *   清单不列 DOM 中隐藏的卡片；其余详情页由 SSR 内链与 sitemap 兜底。
 * - 空集返回 null：调用方不输出空 ItemList。
 * - 不写 rating/star：站内评价样本小且人工处罚风险高（json-ld 红线 2）。
 */

const RESERVED_SLUGS = new Set([
  'categories',
  'author',
  'import',
  'installed',
  'mine',
  'publish',
])

/** 单页上限：对齐岛内首屏可见卡片数，防载荷膨胀且与可见 DOM 同源 */
const MAX_MARKETPLACE_ITEMS = 24

export interface MarketplaceItemListEntry {
  slug?: string | null
  name?: string | null
  description?: string | null
  status?: string | null
}

export function marketplaceItemListLd(
  origin: string,
  items: MarketplaceItemListEntry[],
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
    if (picked.length >= MAX_MARKETPLACE_ITEMS) break
  }
  if (picked.length === 0) return null
  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: '插件市场',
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
