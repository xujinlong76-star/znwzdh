import type { MetadataRoute } from 'next'
import { cacheLife, cacheTag } from 'next/cache'
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import { hubGet } from '@/lib/server/hub'
import { MIN_SITES_FOR_CATEGORY_INDEX, MIN_SITES_FOR_TAG_INDEX } from '@/lib/seo/thresholds'
import { descendantSiteCounts } from '@/lib/seo/category-totals'
import { pluginSitemapEntries, authorSitemapEntries, type SitemapPluginRef } from '@/lib/plugins/sitemap'
import { selectCnDirect } from '@/lib/cn-direct'
import { CHANGELOG_DAYS } from '@/app/changelog/changelog-data'
import {
  categoryEntries,
  cnDirectEntries,
  collectionEntries,
  countCategorySites,
  maxTimestamp,
  sceneEntries,
  similarEntries,
  staticEntries,
  tagEntries,
  type CategoryRef,
  type CollectionRef,
  type SceneRef,
  type SiteRef,
  type TagRef,
} from '@/lib/seo/sitemap-entries'
import {
  assembleShards,
  groupSiteEntries,
  sitemapIndexXml,
  sitemapShardXml,
  type ShardGroup,
} from '@/lib/seo/sitemap-shards'

/**
 * 主 sitemap 生成层（2026-12-24 分片改造 PR-A，照视频 sitemap 先例）：
 * /sitemap.xml 输出 sitemap index，子片 /sitemap/{name}.xml 每片 ≤1000 条
 * （core / sites-{rootSlug} / taxonomy / plugins，分片键与等价守卫见
 * lib/seo/sitemap-shards.ts 与 test/sitemap-sharding.test.ts）。
 * index 与子片共用同一取数路径，生成进 'use cache'（300s 后台刷新，
 * 与迁移前 ISR revalidate=300 同频：健康巡检标 broken 后类目页按 active
 * 计数 404，清单缓存太久会持续提交已 404 的类目 URL）；origin 由路由在
 * 缓存外解析后以参数传入，请求头不进缓存作用域。
 *
 * 取数口径与旧单文件逐字一致：
 * - 站点必须带 status=active（不带会把 broken 软 404 提交给搜索引擎）；
 * - 标签按 MIN_SITES_FOR_TAG_INDEX 过滤，分类根用 descendantSiteCounts
 *   后代聚合（站点只挂叶子，原始计数根恒为 0）；
 * - 活跃站点是主清单：任一必需站点页取数失败抛错，不缓存不完整快照，
 *   路由回 503 让旧片靠 SWR 继续服务；构建期无中枢保留静态占位；
 * - 附属族容错，真实空库是合法状态。
 */

const PAGE_SIZE = 100
/** 单次 sitemap 最多收录 5000 个插件，防止异常数据把响应拖到超时 */
const MAX_PAGES = 50
/** 站点分页上限：20 × 1000 = 20000 条，超出属于异常数据，避免无限循环 */
const SITE_LIMIT = 1000
const MAX_SITE_PAGES = 20
/**
 * sitemap 取数超时：不用 hubGet 页面默认 10s。
 * 2026-12-23 生产回归：冷缓存生成时站点页（limit=1000，单页公网实测
 * 5–11s）与标签/分类/合集/场景/插件六路并行打慢中枢（API 容器 1 CPU），
 * 任一必需页超 10s 即判清单不完整抛错，/sitemap.xml 间歇 500/0B。
 * sitemap 是爬虫面后台生成、整份有 'use cache' 兜底，等 30s 远好过
 * 整份 500；站点页再重试一次吸收瞬时超时。
 */
const SITEMAP_HUB_TIMEOUT_MS = 30_000

/**
 * 插件列表直连中枢，不再通过公开域名自取 /api/hub/plugins：
 * 自取依赖对外 origin 与 route 转发，且 origin 解析失败时整份 sitemap 直接为空。
 */
async function loadPublishedPlugins(): Promise<SitemapPluginRef[]> {
  const rows: SitemapPluginRef[] = []
  let fetched = 0

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const offset = page * PAGE_SIZE
    const body = await hubGet<{ items?: unknown; total?: unknown }>(
      `/api/plugins?limit=${PAGE_SIZE}&offset=${offset}&sort=updated`,
      0,
      SITEMAP_HUB_TIMEOUT_MS,
    )
    if (!body) break

    const items = Array.isArray(body.items) ? body.items : []
    fetched += items.length

    for (const item of items) {
      if (!item || typeof item !== 'object') continue
      const record = item as { slug?: unknown; ownerKey?: unknown; updatedAt?: unknown; publishedAt?: unknown }
      rows.push({
        slug: typeof record.slug === 'string' ? record.slug : '',
        ownerKey: typeof record.ownerKey === 'string' ? record.ownerKey : null,
        updatedAt: typeof record.updatedAt === 'number' ? record.updatedAt : null,
        publishedAt: typeof record.publishedAt === 'number' ? record.publishedAt : null,
      })
    }

    const total = typeof body.total === 'number' ? body.total : fetched
    if (items.length < PAGE_SIZE || fetched >= total) break
  }

  return rows
}

/**
 * 站点分页并发取（每页 1000、4 路并发）：真实短页才标志列表结束，
 * 短页之前的失败不能当作结束，否则只缓存前缀。
 */
const SITE_BATCH = 4

async function fetchSitePage(offset: number): Promise<SiteRef[] | null> {
  const path = `/api/sites?status=active&limit=${SITE_LIMIT}&offset=${offset}&view=sitemap`
  const first = await hubGet<SiteRef[]>(path, 0, SITEMAP_HUB_TIMEOUT_MS)
  if (first !== null) return first
  await new Promise((resolve) => setTimeout(resolve, 250))
  return hubGet<SiteRef[]>(path, 0, SITEMAP_HUB_TIMEOUT_MS)
}

/** 任一必需页缺失或响应形状无效返回 null；与真实空列表 [] 严格分开。 */
async function loadActiveSites(): Promise<SiteRef[] | null> {
  const first = await fetchSitePage(0)
  if (!Array.isArray(first) || first.length > SITE_LIMIT) return null
  if (first.length === 0) return []
  if (first.length < SITE_LIMIT) return first

  const out: SiteRef[] = [...first]
  let offset = SITE_LIMIT

  while (offset < SITE_LIMIT * MAX_SITE_PAGES) {
    const batch = await Promise.all(
      Array.from({ length: Math.min(SITE_BATCH, MAX_SITE_PAGES - offset / SITE_LIMIT) }, (_, i) =>
        fetchSitePage(offset + i * SITE_LIMIT),
      ),
    )

    let done = false
    for (const rows of batch) {
      if (!Array.isArray(rows) || rows.length > SITE_LIMIT) return null
      out.push(...rows)
      if (rows.length < SITE_LIMIT) {
        done = true
        break
      }
    }
    if (done) break
    offset += SITE_LIMIT * SITE_BATCH
  }

  return out
}

/**
 * 全站 sitemap 子片清单：core + sites-{root} + taxonomy + plugins。
 * 条目集与旧单文件等价（守卫 test/sitemap-sharding.test.ts 并集断言）。
 */
export async function buildSitemapShards(origin: string): Promise<ShardGroup[]> {
  'use cache'
  cacheLife({ stale: 300, revalidate: 300, expire: 3600 })
  cacheTag(HUB_CACHE_TAG)

  const [plugins, sites, tagsRaw, categoriesRaw, collectionsRaw, scenePayload] = await Promise.all([
    loadPublishedPlugins(),
    loadActiveSites(),
    hubGet<TagRef[]>('/api/tags?view=cloud', 0, SITEMAP_HUB_TIMEOUT_MS),
    hubGet<CategoryRef[]>('/api/categories', 0, SITEMAP_HUB_TIMEOUT_MS),
    hubGet<CollectionRef[]>('/api/collections', 0, SITEMAP_HUB_TIMEOUT_MS),
    hubGet<{ scenes?: SceneRef[] }>('/api/scenes', 0, SITEMAP_HUB_TIMEOUT_MS),
  ])

  // 无中枢的构建允许静态占位（只进 core 片）；运行期不能用缺失的站点
  // 快照替换好版本，抛错让路由回 503。
  if (sites === null) {
    if (process.env.NEXT_PHASE === 'phase-production-build') {
      return assembleShards([{ name: 'core', entries: staticEntries(origin) }])
    }
    throw new Error('sitemap: 活跃站点清单不完整，不提交本次快照')
  }

  const tags = Array.isArray(tagsRaw) ? tagsRaw : []
  const categories = Array.isArray(categoriesRaw) ? categoriesRaw : []
  const collections = Array.isArray(collectionsRaw) ? collectionsRaw : []
  const scenes = Array.isArray(scenePayload?.scenes) ? scenePayload.scenes : []

  // 枢纽页 lastmod 只取成员真实更新的最大值；无真实来源的静态页不给，
  // 绝不拿生成时刻造假。/changelog 用数据源最新真实日期。
  const siteTs = maxTimestamp(sites.flatMap((s) => [s?.updatedAt, s?.createdAt]))
  const pluginTs = maxTimestamp(plugins.flatMap((p) => [p?.updatedAt, p?.publishedAt]))
  const hubLastModified: Record<string, number | string | null> = {
    '/': siteTs,
    '/sites': siteTs,
    '/category': maxTimestamp([...categories.map((c) => c?.updatedAt), siteTs]),
    '/tags': maxTimestamp(tags.map((t) => t?.updatedAt)),
    '/collections': maxTimestamp(collections.map((c) => c?.updatedAt)),
    '/scenes': maxTimestamp(scenes.map((s) => s?.updatedAt)),
    '/marketplace': pluginTs,
    '/marketplace/categories': pluginTs,
    '/changelog': CHANGELOG_DAYS[0]?.date ?? null,
  }

  return assembleShards([
    {
      name: 'core',
      entries: [
        ...staticEntries(origin, hubLastModified),
        // 平替详情页精选种子 5 条，不扩围批量提交（口径见 sitemap-entries）。
        ...similarEntries(origin),
        // 国内直连承接页条件收录：证据达门槛才提交，与页面 noindex 同频。
        ...cnDirectEntries(origin, selectCnDirect()),
      ],
    },
    ...groupSiteEntries(origin, sites, categories),
    {
      name: 'taxonomy',
      entries: [
        ...tagEntries(origin, tags, MIN_SITES_FOR_TAG_INDEX),
        // 根页计数必须是后代聚合，原始计数 18 个根全被门槛挡掉。
        ...categoryEntries(
          origin,
          categories,
          descendantSiteCounts(categories, countCategorySites(sites)),
          MIN_SITES_FOR_CATEGORY_INDEX,
        ),
        ...collectionEntries(origin, collections),
        ...sceneEntries(origin, scenes),
      ],
    },
    {
      name: 'plugins',
      entries: [...pluginSitemapEntries(origin, plugins), ...authorSitemapEntries(origin, plugins)],
    },
  ])
}

/** 扁平条目集（旧单文件等价面，供守卫与内部消费；对外走 index+子片）。 */
export async function buildSitemapEntries(origin: string): Promise<MetadataRoute.Sitemap> {
  const shards = await buildSitemapShards(origin)
  return shards.flatMap((shard) => shard.entries)
}

export async function buildSitemapIndexXml(origin: string): Promise<string> {
  return sitemapIndexXml(origin, await buildSitemapShards(origin))
}

/** 未知片名返回 null（路由回 404，不缓存空片）。 */
export async function buildSitemapShardXml(
  origin: string,
  shardName: string,
): Promise<string | null> {
  const shards = await buildSitemapShards(origin)
  const shard = shards.find((s) => s.name === shardName)
  return shard ? sitemapShardXml(shard) : null
}
