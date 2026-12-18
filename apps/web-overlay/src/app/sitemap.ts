import type { MetadataRoute } from 'next'
import { cacheLife, cacheTag } from 'next/cache'
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import { siteOrigin } from '@/lib/seo/origin'
import { hubGet } from '@/lib/server/hub'
import { MIN_SITES_FOR_CATEGORY_INDEX, MIN_SITES_FOR_TAG_INDEX } from '@/lib/seo/thresholds'
import { descendantSiteCounts } from '@/lib/seo/category-totals'
import { failedSitemapSources, siteBatchOutcome } from '@/lib/seo/sitemap-failure'
import { pluginSitemapEntries, authorSitemapEntries, type SitemapPluginRef } from '@/lib/plugins/sitemap'
import { selectCnDirect } from '@/lib/cn-direct'
import {
  categoryEntries,
  cnDirectEntries,
  collectionEntries,
  curatedGrowthEntries,
  countCategorySites,
  sceneEntries,
  siteEntries,
  staticEntries,
  tagEntries,
  type CategoryRef,
  type CollectionRef,
  type SceneRef,
  type SiteRef,
  type TagRef,
} from '@/lib/seo/sitemap-entries'

/**
 * 全站 sitemap：静态页 + 站点 + 达标标签 + 达标分类 + 合集 + 已上架插件。
 *
 * 与上一版的三处差异：
 * 1. 站点必须带 `status=active` —— 不带时会返回 1020 条（含 7 条 broken），
 *    等于主动把 7 个软 404 提交给搜索引擎；
 * 2. 标签走 `/api/tags` 的 `count` 并按 `MIN_SITES_FOR_TAG_INDEX`（3）过滤——count 是
 *    **存活站点数**（2026-10-21 修了 listTagsWithCounts 的软删除计数污染后，
 *    数量随数据集浮动：当前 dev 库只有「大模型」1 条达标；站点集恢复后分层
 *    自动回填，无写死名单）；
 * 3. `force-dynamic` 改为 `revalidate = 300` —— 前提是 `siteOrigin()` 先读到
 *    环境变量，否则仍会退化成动态渲染（属可接受降级）。
 *    为什么不是 3600：健康巡检会把 active 站标成 broken，而类目详情页按
 *    active 计数直接 404；整份清单缓存 1 小时，就会持续提交已 404 的类目 URL。
 *    站点列表的取数 TTL 同样收到 300s，保证「条目」与「计数」同频（仍有
 *    300s 窗口，但已从小时级降到分钟级）。
 *
 * 4. 取数失败即抛错（2026-11-11 全线失败起，2026-12-18 扩到任一路）：
 *    实测教训：中枢抖动期生成的降级版会被缓存 300s，爬虫在窗口内抓到
 *    会以为消失的那族页面不存在；而生成抛错时 SWR 继续供上次的好版本并
 *    后台重试，严格优于把降级版钉死。旧判据只在四路内容数据全部失败时
 *    抛，任一路单独失败时整族 URL 静默消失（站点路失败还会连带分类计数
 *    全 0、分类页被门槛过滤，一次失败丢两族）；插件/场景路更无失败信号。
 *    现判据：六路（站点/标签/分类/合集/场景/插件）任一返回失败信号
 *    （null）即抛；空数组是合法空数据（首部署空库）照常输出。分页中途
 *    失败同样判整路失败，不再当正常结束静默截断。
 */

// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

const PAGE_SIZE = 100
/** 单次 sitemap 最多收录 5000 个插件，防止异常数据把响应拖到超时 */
const MAX_PAGES = 50
/** 站点分页上限：20 × 1000 = 20000 条，超出属于异常数据，避免无限循环 */
const SITE_LIMIT = 1000
const MAX_SITE_PAGES = 20

/**
 * 插件列表直连中枢，不再通过公开域名自取 /api/hub/plugins：
 * 自取依赖对外 origin 与 route 转发，且 origin 解析失败时整份 sitemap 直接为空。
 */
/** 返回 null 表示取数失败，与「取到空数组」严格区分（文件头第 4 条）。 */
async function loadPublishedPlugins(): Promise<SitemapPluginRef[] | null> {
  const rows: SitemapPluginRef[] = []
  let fetched = 0

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const offset = page * PAGE_SIZE
    const body = await hubGet<{ items?: unknown; total?: unknown }>(
      `/api/plugins?limit=${PAGE_SIZE}&offset=${offset}&sort=updated`,
      0,
    )
    if (!body) return null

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
 * 站点分页：**并发取**，不再逐页串行。
 *
 * 实测（2026-10-22，4765 个存活站点）：串行 10 页（每页 500）首访 9.85s、
 * 缓存命中仍要 0.43s —— 缓存住的是中枢响应，省不掉的是一条条 await 的往返。
 * 改成每页 1000（`/api/sites` 的 limit 上限）后只需 5 页，再按 4 路并发取，
 * 首屏与缓存命中的往返次数都明显下降。
 *
 * 真实短页才标志列表结束：忽略该页后已并发发出的推测请求。
 * 短页之前的失败不能当作结束，否则只缓存前缀。请求数严格受 MAX_SITE_PAGES 限制。
 */
const SITE_BATCH = 4

/**
 * 返回 null 表示**取数失败**（首page 或分页中途任一页失败），与「取到
 * 空数组」（库里真没站点）严格区分（文件头第 4 条）。
 */
async function loadActiveSites(): Promise<SiteRef[] | null> {
  const first = await hubGet<SiteRef[]>(
    `/api/sites?status=active&limit=${SITE_LIMIT}&offset=0&view=sitemap`,
    0,
  )
  if (!Array.isArray(first) || first.length > SITE_LIMIT) return null
  if (first.length === 0) return []
  if (first.length < SITE_LIMIT) return first

  const out: SiteRef[] = [...first]
  let offset = SITE_LIMIT

  while (offset < SITE_LIMIT * MAX_SITE_PAGES) {
    const batch = await Promise.all(
      Array.from({ length: Math.min(SITE_BATCH, MAX_SITE_PAGES - offset / SITE_LIMIT) }, (_, i) =>
        hubGet<SiteRef[]>(
          `/api/sites?status=active&limit=${SITE_LIMIT}&offset=${offset + i * SITE_LIMIT}&view=sitemap`,
          0,
        ),
      ),
    )

    const outcome = siteBatchOutcome(batch, SITE_LIMIT)
    if (outcome.failed) return null
    out.push(...outcome.rows)
    if (outcome.done) break
    offset += SITE_LIMIT * SITE_BATCH
  }

  return out
}

/**
 * 全站 sitemap：静态页 + 站点/标签/分类/合集/场景/插件/作者。
 *
 * 数据来源：六路并行取数（插件、站点、标签、分类、合集、场景）；
 * 任一路取数失败时抛错，保留上次生成的好版本。
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  // origin 在缓存作用域外解析：siteOrigin 的请求头兜底会读 headers()，
  // 'use cache' 内不允许读运行时数据；origin 作为参数进缓存键。
  const origin = await siteOrigin()
  if (!origin) return []
  return buildSitemap(origin)
}

/**
 * Cache Components 形态：整份清单一个 'use cache' 条目，300s 后台刷新
 * （与迁移前 ISR revalidate=300 同频）。内部 hubGet 不再叠 fetch Data Cache
 * （传 0），单层缓存避免双轨不一致；写侧 revalidateTag(HUB_CACHE_TAG) 仍可
 * 主动失效。任一路失败时抛错：填充失败不入缓存，旧条目继续供数（文件头
 * 第 4 条的防降级语义在 SWR 下保持）。
 */
async function buildSitemap(origin: string): Promise<MetadataRoute.Sitemap> {
  'use cache'
  cacheLife({ stale: 300, revalidate: 300, expire: 3600 })
  cacheTag(HUB_CACHE_TAG)

  // 并行取六路数据；任何一路失败都返回 null（空数组是合法空数据）。
  const [plugins, sites, tags, categories, collections, scenePayload] = await Promise.all([
    loadPublishedPlugins(),
    loadActiveSites(),
    hubGet<TagRef[]>('/api/tags?view=cloud', 0),
    hubGet<CategoryRef[]>('/api/categories', 0),
    hubGet<CollectionRef[]>('/api/collections', 0),
    hubGet<{ scenes?: SceneRef[] }>('/api/scenes', 0),
  ])

  // 任一路取数失败：抛错让 SWR 保留上次的好版本（文件头第 4 条），
  // 不把缺族的降级清单缓存下来冒充全站地图。
  // 例外：生产构建期预渲染没有「上次的好版本」，抛错会直接杀掉整个
  // build（round19 ISR 抽查实证：CI 自建预览时中枢未就绪）。构建期
  // 先产出静态页清单占位，cacheLife 300s 后运行时后台刷新自愈补全。
  const failed = failedSitemapSources({
    sites,
    tags,
    categories,
    collections,
    scenes: scenePayload,
    plugins,
  })
  if (failed.length > 0) {
    if (process.env.NEXT_PHASE === 'phase-production-build') {
      return staticEntries(origin)
    }
    throw new Error(`sitemap: 数据源取数失败（${failed.join(', ')}），保留上次生成的版本`)
  }

  return [
    ...staticEntries(origin),
    ...curatedGrowthEntries(origin),
    ...siteEntries(origin, sites ?? []),
    ...tagEntries(origin, tags ?? [], MIN_SITES_FOR_TAG_INDEX),
    // 根页也要进 sitemap：新树里它是一级导航入口，站点数来自子树聚合。
    // 直接把 countCategorySites 的原始计数喂进去，18 个根会全被门槛挡掉。
    ...categoryEntries(
      origin,
      categories ?? [],
      descendantSiteCounts(categories ?? [], countCategorySites(sites)),
      MIN_SITES_FOR_CATEGORY_INDEX,
    ),
    ...collectionEntries(origin, collections ?? []),
    ...sceneEntries(origin, scenePayload?.scenes ?? []),
    ...pluginSitemapEntries(origin, plugins ?? []),
    ...authorSitemapEntries(origin, plugins ?? []),
  ]
}
