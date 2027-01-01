import type { MetadataRoute } from 'next'
import { cacheLife, cacheTag } from 'next/cache'
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import { hubGet } from '@/lib/server/hub'
import { MIN_SITES_FOR_CATEGORY_INDEX, MIN_SITES_FOR_TAG_INDEX } from '@/lib/seo/thresholds'
import { descendantSiteCounts } from '@/lib/seo/category-totals'
import {
  SITEMAP_DEADLINE_MS,
  createLastGoodStore,
  raceSitemapDeadline,
  sitemapGraceMs,
  sitemapRequestTimeoutMs,
} from '@/lib/seo/sitemap-deadline'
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
 * - 附属族单族失败容错、真实空库是合法状态；但 tags+categories
 *   双核心同时失败且站点非空是中枢降级形态（2026-12-24 线上实测
 *   sitemap 只剩 2,670 loc、附属族全缺），同样抛错保旧快照，
 *   不缓存残缺清单（#1499 守卫，分片改造后移植至此）。
 */

const PAGE_SIZE = 100
/** 单次 sitemap 最多收录 5000 个插件，防止异常数据把响应拖到超时 */
const MAX_PAGES = 50
/** 站点分页上限：20 × 1000 = 20000 条，超出属于异常数据，避免无限循环 */
const SITE_LIMIT = 1000
const MAX_SITE_PAGES = 20
/**
 * sitemap 取数预算（2026-12-24 合流 main 的 deadline 修复）：整份生成共用
 * 一个 deadline（18s），不用固定单请求超时。旧「30s + 站点页重试一次」
 * 单页最坏 60.25s，公网冷生成 60s 超时 000/0B；现在六路取数（含串行
 * 分页/分批）共吃同一截止时刻、冷路径不重试，超时/失败先回进程内
 * last-good 旧清单（见 lib/seo/sitemap-deadline.ts），无旧清单才快失败。
 */
async function hubGetWithinDeadline<T>(path: string, deadlineAt: number): Promise<T | null> {
  const timeoutMs = sitemapRequestTimeoutMs(deadlineAt, Date.now())
  // 预算耗尽直接放弃：hubGet 传 0 是「关闭超时」，透传会把 deadline 击穿。
  if (timeoutMs <= 0) return null
  return hubGet<T>(path, 0, timeoutMs)
}

/**
 * 插件列表直连中枢，不再通过公开域名自取 /api/hub/plugins：
 * 自取依赖对外 origin 与 route 转发，且 origin 解析失败时整份 sitemap 直接为空。
 */
async function loadPublishedPlugins(deadlineAt: number): Promise<SitemapPluginRef[]> {
  const rows: SitemapPluginRef[] = []
  let fetched = 0
  let knownTotal: number | null = null

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const offset = page * PAGE_SIZE
    const body = await hubGetWithinDeadline<{ items?: unknown; total?: unknown }>(
      `/api/plugins?limit=${PAGE_SIZE}&offset=${offset}&sort=updated`,
      deadlineAt,
    )
    // 与 loadActiveSites 同纪律：已取到部分后中途失败/畸形不是「列表
    // 结束」，返回前缀会把残缺清单进缓存并覆盖 last-good。抛错走
    // last-good/503；第一页就失败维持附属族空容错，不扩大爆炸半径。
    if (!body || !Array.isArray(body.items)) {
      if (fetched > 0) {
        throw new Error('sitemap: 插件分页中途取数失败，不提交残缺快照')
      }
      break
    }

    const items = body.items
    fetched += items.length
    if (typeof body.total === 'number' && Number.isFinite(body.total) && body.total >= 0) {
      knownTotal = body.total
    }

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

    // total 缺失/非数字按未知处理：翻到真实短页为止（仍受 MAX_PAGES
    // 上限），不得用 fetched 冒充 total 在首个满页提前结束。
    if (items.length < PAGE_SIZE) {
      if (knownTotal !== null && fetched < knownTotal) {
        throw new Error('sitemap: 插件分页短页与 total 矛盾，不提交残缺快照')
      }
      break
    }
    if (knownTotal !== null && fetched >= knownTotal) break
  }

  return rows
}

/**
 * 站点分页并发取（每页 1000、4 路并发）：真实短页才标志列表结束，
 * 短页之前的失败不能当作结束，否则只缓存前缀。
 */
const SITE_BATCH = 4

async function fetchSitePage(offset: number, deadlineAt: number): Promise<SiteRef[] | null> {
  const path = `/api/sites?status=active&limit=${SITE_LIMIT}&offset=${offset}&view=sitemap`
  return hubGetWithinDeadline<SiteRef[]>(path, deadlineAt)
}

/** 任一必需页缺失或响应形状无效返回 null；与真实空列表 [] 严格分开。 */
async function loadActiveSites(deadlineAt: number): Promise<SiteRef[] | null> {
  const first = await fetchSitePage(0, deadlineAt)
  if (!Array.isArray(first) || first.length > SITE_LIMIT) return null
  if (first.length === 0) return []
  if (first.length < SITE_LIMIT) return first

  const out: SiteRef[] = [...first]
  let offset = SITE_LIMIT

  while (offset < SITE_LIMIT * MAX_SITE_PAGES) {
    const batch = await Promise.all(
      Array.from({ length: Math.min(SITE_BATCH, MAX_SITE_PAGES - offset / SITE_LIMIT) }, (_, i) =>
        fetchSitePage(offset + i * SITE_LIMIT, deadlineAt),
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
async function buildSitemapShardsCached(origin: string): Promise<ShardGroup[]> {
  'use cache'
  cacheLife({ stale: 300, revalidate: 300, expire: 3600 })
  cacheTag(HUB_CACHE_TAG)

  const deadlineAt = Date.now() + SITEMAP_DEADLINE_MS
  const [plugins, sites, tagsRaw, categoriesRaw, collectionsRaw, scenePayload] = await Promise.all([
    loadPublishedPlugins(deadlineAt),
    loadActiveSites(deadlineAt),
    hubGetWithinDeadline<TagRef[]>('/api/tags?view=cloud', deadlineAt),
    hubGetWithinDeadline<CategoryRef[]>('/api/categories', deadlineAt),
    hubGetWithinDeadline<CollectionRef[]>('/api/collections', deadlineAt),
    hubGetWithinDeadline<{ scenes?: SceneRef[] }>('/api/scenes', deadlineAt),
  ])

  // 无中枢的构建允许静态占位（只进 core 片）；运行期不能用缺失的站点
  // 快照替换好版本，抛错让路由回 503。
  if (sites === null) {
    if (process.env.NEXT_PHASE === 'phase-production-build') {
      return assembleShards([{ name: 'core', entries: staticEntries(origin) }])
    }
    throw new Error('sitemap: 活跃站点清单不完整，不提交本次快照')
  }

  // 双核心附属族同时失败（null=取数失败、非数组=畸形响应）且站点非空：
  // 站点挂在分类树上、标签与站点同源，两族不可能合法地同时不存在——
  // 这是中枢降级，不是空库。抛错让 'use cache' 不缓存残缺清单，
  // wrapper 回 last-good 旧快照继续服务（无旧快照则路由 503），
  // 不把缺了分类/标签整族的残缺清单当「完整版」喂爬虫。
  // 单族失败仍走下方容错；站点为空（真实空库/构建占位）不触发。
  if (
    sites.length > 0 &&
    !Array.isArray(tagsRaw) &&
    !Array.isArray(categoriesRaw) &&
    process.env.NEXT_PHASE !== 'phase-production-build'
  ) {
    throw new Error('sitemap: tags/categories 双核心取数失败，不提交残缺快照')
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

/**
 * 进程内 last-good 快照（按 origin）：上一份成功生成的子片清单。
 * 'use cache' 重建超时/抛错先回旧清单，不让爬虫吃 60s 挂死或 503；
 * 底层生成继续后台填充缓存自愈。重启后快照丢失则按 deadline 快失败。
 */
const lastGoodShards = createLastGoodStore<ShardGroup[]>()

/**
 * 同 origin 在途生成单飞（S1）：宽限模式下请求提前返回旧快照，
 * 若每请求各触发一次重建，爬虫并发会把生成打爆；不依赖
 * 'use cache' 是否自带单飞（未证实），这里显式复用同一 promise，
 * 结算后删除。后台回填同样挂在生成 promise 上：宽限返回的请求
 * 不等生成完成，只在「等到完成」时更新快照会让快照永不刷新、
 * age 跌出 1h 新鲜窗口退回 19s，自愈链断裂——成功即回填
 * （构建期除外，沿用原判断），与请求是否等到无关。
 */
const inFlightShards = new Map<string, Promise<ShardGroup[]>>()

function startShardGeneration(origin: string): Promise<ShardGroup[]> {
  const existing = inFlightShards.get(origin)
  if (existing) return existing
  const generation = buildSitemapShardsCached(origin)
  inFlightShards.set(origin, generation)
  generation.then(
    (value) => {
      if (process.env.NEXT_PHASE !== 'phase-production-build') {
        lastGoodShards.set(origin, value)
      }
    },
    () => {
      // 生成失败不回填、不吞错：等待方各自走 last-good/抛错路径，
      // 这里只防无人等待时变成 unhandled rejection。
    },
  )
  const cleanup = () => {
    if (inFlightShards.get(origin) === generation) inFlightShards.delete(origin)
  }
  generation.then(cleanup, cleanup)
  return generation
}

export async function buildSitemapShards(origin: string): Promise<ShardGroup[]> {
  const snapshot = lastGoodShards.getWithAge(origin)
  try {
    const outcome = await raceSitemapDeadline(
      startShardGeneration(origin),
      sitemapGraceMs(snapshot?.ageMs ?? null),
    )
    if (outcome.status === 'timeout') {
      const stale = snapshot?.entries ?? lastGoodShards.get(origin)
      if (stale) return stale
      throw new Error(`sitemap: 生成超过 ${SITEMAP_DEADLINE_MS}ms deadline 且无 last-good 快照`)
    }
    return outcome.value
  } catch (error) {
    const stale = snapshot?.entries ?? lastGoodShards.get(origin)
    if (stale) return stale
    throw error
  }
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
