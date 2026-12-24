import type { MetadataRoute } from 'next'
import { cacheLife, cacheTag } from 'next/cache'
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import { siteOrigin } from '@/lib/seo/origin'
import { hubGet } from '@/lib/server/hub'
import { MIN_SITES_FOR_CATEGORY_INDEX, MIN_SITES_FOR_TAG_INDEX } from '@/lib/seo/thresholds'
import { descendantSiteCounts } from '@/lib/seo/category-totals'
import {
  SITEMAP_DEADLINE_MS,
  createLastGoodStore,
  raceSitemapDeadline,
  sitemapRequestTimeoutMs,
} from '@/lib/seo/sitemap-deadline'
import { pluginSitemapEntries, authorSitemapEntries, type SitemapPluginRef } from '@/lib/plugins/sitemap'
import { selectCnDirect } from '@/lib/cn-direct'
import { CHANGELOG_DAYS } from './changelog/changelog-data'
import {
  categoryEntries,
  cnDirectEntries,
  collectionEntries,
  countCategorySites,
  maxTimestamp,
  sceneEntries,
  similarEntries,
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
 * 活跃站点是主清单：任何必需站点页取数失败，都拒绝缓存不完整快照；
 * 构建期尚无预览中枢时保留静态占位。运行期再验证失败让旧的好快照继续服务
 * （若没有可用旧快照，让错误可见，不能返回一张表面正常却缺掉大部分链接的地图）。
 * 其他附属族保留原有容错，真实空库仍是合法状态。
 */

// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

const PAGE_SIZE = 100
/** 单次 sitemap 最多收录 5000 个插件，防止异常数据把响应拖到超时 */
const MAX_PAGES = 50
/** 站点分页上限：20 × 1000 = 20000 条，超出属于异常数据，避免无限循环 */
const SITE_LIMIT = 1000
const MAX_SITE_PAGES = 20
/**
 * sitemap 取数预算：整份生成共用一个 deadline（18s），不用固定单请求超时。
 * 2026-12-23 生产回归先把单请求超时 10s 放到 30s + 站点页重试一次，消除了
 * 间歇 500，却让单页最坏时长变成 30 + 0.25 + 30 = 60.25s；2026-12-24 公网
 * 实测冷生成 60s 超时 000/0B（整份缓冲、零字节），对爬虫比快失败更差。
 * 现在六路取数（含串行分页/分批）共吃同一截止时刻：每次请求超时被剩余
 * 预算封顶、冷路径不重试；超时/失败先回进程内 last-good 旧清单（见
 * lib/seo/sitemap-deadline.ts），无旧清单才快失败，绝不挂过 deadline。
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

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const offset = page * PAGE_SIZE
    const body = await hubGetWithinDeadline<{ items?: unknown; total?: unknown }>(
      `/api/plugins?limit=${PAGE_SIZE}&offset=${offset}&sort=updated`,
      deadlineAt,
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
 * 站点页取数：只打一次、吃剩余预算，冷路径不重试。
 * 旧「30s + 重试一次」单页最坏 60.25s 是 2026-12-24 公网超时的直接成因；
 * 瞬时抖动改由 last-good 兜底 + 下一轮缓存再验证吸收。
 */
async function fetchSitePage(offset: number, deadlineAt: number): Promise<SiteRef[] | null> {
  const path = `/api/sites?status=active&limit=${SITE_LIMIT}&offset=${offset}&view=sitemap`
  return hubGetWithinDeadline<SiteRef[]>(path, deadlineAt)
}

/**
 * 任一必需页缺失或响应形状无效返回 null；与真实空列表 [] 严格分开。
 */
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
 * 进程内 last-good 快照：上一份成功生成的整份清单（按 origin）。
 * 'use cache' 过期/硬失效后的同步重建若超时或抛错，先回旧清单 200，
 * 不让爬虫吃 60s 挂死或 500；底层生成继续在后台填充缓存自愈。
 * 容器重启后快照丢失（持久化快照是后续步），届时无兜底、按 deadline 快失败。
 */
const lastGoodSitemap = createLastGoodStore<MetadataRoute.Sitemap>()

/**
 * 全站 sitemap：静态页 + 站点/标签/分类/合集/场景/插件/作者。
 *
 * 数据来源：六路并行取数（插件、站点、标签、分类、合集、场景）；
 * 必需的活跃站点清单失败时抛错，不缓存不完整快照。
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  // origin 在缓存作用域外解析：siteOrigin 的请求头兜底会读 headers()，
  // 'use cache' 内不允许读运行时数据；origin 作为参数进缓存键。
  const origin = await siteOrigin()
  if (!origin) return []
  try {
    // 外层硬闸 = deadline + 1s 组装宽限（仍 ≤20s）：取数预算已在
    // buildSitemap 内按同一 deadline 封顶，这里兜住单飞孤儿/序列化等
    // 预算外挂死。超时不取消底层生成，它成功后仍会刷新 'use cache'。
    const outcome = await raceSitemapDeadline(buildSitemap(origin), SITEMAP_DEADLINE_MS + 1_000)
    if (outcome.status === 'timeout') {
      const stale = lastGoodSitemap.get(origin)
      if (stale) return stale
      throw new Error(`sitemap: 生成超过 ${SITEMAP_DEADLINE_MS}ms deadline 且无 last-good 快照`)
    }
    // 构建期静态占位不入快照，防它冒充运行期好清单。
    if (process.env.NEXT_PHASE !== 'phase-production-build') {
      lastGoodSitemap.set(origin, outcome.value)
    }
    return outcome.value
  } catch (error) {
    const stale = lastGoodSitemap.get(origin)
    if (stale) return stale
    throw error
  }
}

/**
 * Cache Components 形态：整份清单一个 'use cache' 条目，300s 后台刷新
 * （与迁移前 ISR revalidate=300 同频）。内部 hubGet 不再叠 fetch Data Cache
 * （传 0），单层缓存避免双轨不一致；写侧 revalidateTag(HUB_CACHE_TAG) 仍可
 * 主动失效。站点清单失败时抛错，避免用缺条目的快照替换上次的好版本。
 */
async function buildSitemap(origin: string): Promise<MetadataRoute.Sitemap> {
  'use cache'
  cacheLife({ stale: 300, revalidate: 300, expire: 3600 })
  cacheTag(HUB_CACHE_TAG)

  // 六路共用同一截止时刻：串行分页/分批也吃同一预算，总时长不叠加。
  const deadlineAt = Date.now() + SITEMAP_DEADLINE_MS
  // 站点库存是关键源；附属族仍按原口径容错。
  const [plugins, sites, tagsRaw, categoriesRaw, collectionsRaw, scenePayload] = await Promise.all([
    loadPublishedPlugins(deadlineAt),
    loadActiveSites(deadlineAt),
    hubGetWithinDeadline<TagRef[]>('/api/tags?view=cloud', deadlineAt),
    hubGetWithinDeadline<CategoryRef[]>('/api/categories', deadlineAt),
    hubGetWithinDeadline<CollectionRef[]>('/api/collections', deadlineAt),
    hubGetWithinDeadline<{ scenes?: SceneRef[] }>('/api/scenes', deadlineAt),
  ])

  // 无中枢的构建允许静态占位；运行期不能用缺失的站点快照替换好版本。
  if (sites === null) {
    if (process.env.NEXT_PHASE === 'phase-production-build') return staticEntries(origin)
    throw new Error('sitemap: 活跃站点清单不完整，不提交本次快照')
  }

  // 附属族形状守卫：上游若回错误对象（非数组）按空族容错，绝不让
  // (tags ?? []).map 这类调用把整份 sitemap 抛成 500（站点清单才是关键源）。
  const tags = Array.isArray(tagsRaw) ? tagsRaw : []
  const categories = Array.isArray(categoriesRaw) ? categoriesRaw : []
  const collections = Array.isArray(collectionsRaw) ? collectionsRaw : []
  const scenes = Array.isArray(scenePayload?.scenes) ? scenePayload.scenes : []

  // 枢纽页 lastmod 只取成员真实更新的最大值（live 2026-12-23：静态族整族缺
  // lastmod）；无真实来源的静态页（/about /privacy /terms /hot /brief /drama
  // /graph /videos /similar）不给，绝不拿生成时刻造假。/changelog 用数据源
  // 最新真实日期。
  const siteTs = maxTimestamp(sites.flatMap((s) => [s?.updatedAt, s?.createdAt]))
  const pluginTs = maxTimestamp(plugins.flatMap((p) => [p?.updatedAt, p?.publishedAt]))
  const hubLastModified: Record<string, number | string | null> = {
    '/': siteTs,
    '/sites': siteTs,
    '/category': maxTimestamp([
      ...categories.map((c) => c?.updatedAt),
      siteTs,
    ]),
    '/tags': maxTimestamp(tags.map((t) => t?.updatedAt)),
    '/collections': maxTimestamp(collections.map((c) => c?.updatedAt)),
    '/scenes': maxTimestamp(scenes.map((s) => s?.updatedAt)),
    '/marketplace': pluginTs,
    '/marketplace/categories': pluginTs,
    '/changelog': CHANGELOG_DAYS[0]?.date ?? null,
  }

  return [
    ...staticEntries(origin, hubLastModified),
    // 平替详情页精选种子：恢复线上已提交的 5 条 /similar/{domain}，
    // 不扩围批量提交（口径见 sitemap-entries.ts SIMILAR_SEED_DOMAINS）。
    ...similarEntries(origin),
    ...siteEntries(origin, sites),
    ...tagEntries(origin, tags, MIN_SITES_FOR_TAG_INDEX),
    // 根页也要进 sitemap：新树里它是一级导航入口，站点数来自子树聚合。
    // 直接把 countCategorySites 的原始计数喂进去，18 个根会全被门槛挡掉。
    ...categoryEntries(
      origin,
      categories,
      descendantSiteCounts(categories, countCategorySites(sites)),
      MIN_SITES_FOR_CATEGORY_INDEX,
    ),
    ...collectionEntries(origin, collections),
    ...sceneEntries(origin, scenes),
    ...pluginSitemapEntries(origin, plugins),
    ...authorSitemapEntries(origin, plugins),
    // 国内直连承接页条件收录：证据达门槛才提交，降级时与页面 noindex 同频摘除。
    ...cnDirectEntries(origin, selectCnDirect()),
  ]
}
