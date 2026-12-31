import type { Metadata } from 'next'
import { notFound, permanentRedirect } from 'next/navigation'

// A-03 v2：阻塞渲染（instant=false）让元数据与跳转在首字节前定型；
// 真 404 状态码由 proxy 存在性闸承担（lib/detail-gate.ts），页面级
// notFound() 只作 noindex 兜底。connection() 已证伪并禁用（会把路由
// 打回 PPR resume 流式壳，静态壳先刷 200）。
export const instant = false
import { cacheLife, cacheTag } from 'next/cache'
import { hubGetProbe } from '@/lib/server/hub'
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import { hubGet, hubGetWithRetry } from '@/lib/server/hub'
import { safeDecodeParam } from '@/lib/server/route-params'
import { SiteDetailView } from '@/components/site-detail-view'
import { loadSiteDecision } from '@/lib/server/site-decision'
import { loadSiteRelations } from '@/lib/server/site-relations'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { siteDetailWebPageLd, subLinksItemListLd, type Crumb } from '@/lib/seo/json-ld'
import {
  directSubLinks,
  resolveSubLinkTemplate,
  sortSubLinks,
  SUB_LINK_TEMPLATE_TITLES,
} from '@/lib/site-sub-links'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import { JsonLd } from '@/components/json-ld'
import { loadNowMs, pageShareMetadata } from '@/lib/seo/metadata'
import { ogImageUrl } from '@/lib/seo/og-text'
import { siteMetaDescription } from '@/lib/seo/site-description'
import { brokenSiteNotice } from '@/lib/dead-link'
import { MIN_SITES_FOR_CATEGORY_INDEX } from '@/lib/seo/thresholds'
import { descendantSiteCounts } from '@/lib/seo/category-totals'
import { categoryUrlKey, isHiddenCategory } from '@/lib/seo/category-url'
import type { HubSite } from '@/lib/navhub-api/types';
import {
  categoryDisplayName,
  loadActiveCategoryCounts,
  loadCategories,
  loadCategorySites,
  mergeRelatedCandidates,
  type HubCategory,
} from '@/lib/server/categories'
import { clampMetaTitle } from '@/lib/seo/meta-title'
import { siteDetailKey, siteDetailPath } from '@/lib/seo/site-url'

/**
 * 站点详情页服务端壳：存在性判定 + 首屏数据 + 页面级元信息。
 *
 * 软 404（2026-10-21）：只有 hubGetProbe 返回 'miss'（中枢 API 确认 404）
 * 才 notFound()；'failed'（网络/中枢抖动）必须降级正常渲染，绝不把上游
 * 故障误判成 404。判定留在 page 渲染体——layout 级 notFound 实测会被回退
 * 成 200（见 docs/seo 7.7 的生产实测）。
 *
 * 实测铁律：**本路由不能有 loading.tsx**。有骨架屏边界时 Next 会先流式
 * 刷出 HTTP 200 壳，之后 notFound() 再抛也改不了状态码。岛内自带骨架屏
 * （SiteDetailView 的 loading 态），加载体验不受影响。
 *
 * SEO（2026-10-21 补）：此前标题/描述由 layout 静态给出，1013 个详情页
 * 共享「站点详情」；正文也因为客户端取数不进 SSR HTML，`<h1>` 为 0。
 * 现在 page 产出每站独立 title/description/canonical，并把首屏站点数据
 * 下发给岛——h1 与正文直出，同时首屏少一次客户端往返。
 */

/**
 * ISR（2026-10-22）：详情页此前每个请求都要重新渲染，并重复向中枢取
 * 「详情 + 同分类 + 分类表 + 计数」四路数据。页面与 fetch 同为 60s，
 * 让 HTML 也进增量缓存：首请求生成，后续 60s 内直接命中，重复抓取
 * 不再打穿中枢。notFound() 的 404 同样随缓存过期，站点删除后最多
 * 多存活一个窗口，与下方软 404 判定口径一致。
 *
 * 本路由不能加 loading.tsx（见头部说明）——ISR 也不例外：骨架屏边界
 * 会让 404 变成流式 200。
 */
// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

/**
 * Next 16 的硬性前提：动态段只有在存在 `generateStaticParams`（哪怕返回
 * 空数组）或 `dynamic = 'force-static'` 时，运行时生成的结果才会进 ISR。
 * 只写 `revalidate` 实测仍是逐请求渲染（Cache-Control: no-store）。
 *
 * 空数组 = 构建期不预生成任何详情页，首个请求按需生成并缓存；站点数量
 * 千级且持续增删，全量列举既拖慢构建又会把新站漏成动态页。
 */
export async function generateStaticParams() {
  // Cache Components 下 generateStaticParams 返回空数组会报错：取到数据时返回 1 个真实参数预渲染，未列路径仍请求时生成；取不到数据时返回哨兵参数（页面对不存在的条目走 notFound，预渲染出一份 404 壳供构建校验）。
  const sites = await hubGet<Array<{ id: string; slug?: string | null }>>('/api/sites?status=active&limit=1', 3600)
  const first = sites?.find((s) => s?.id)
  return [{ id: first ? siteDetailKey(first) : '__cc-prerender__' }]
}

const RELATED_LIMIT = 6

class CacheBypassError<T> extends Error {
  readonly fallback: T
  constructor(message: string, fallback: T) {
    super(message)
    this.fallback = fallback
  }
}

/**
 * 取单个站点详情（60s 缓存），附带安全解码后的 id。
 * 失败态（failed / 非法 id）不进 'use cache'，由外层 catch 当次降级。
 *
 * @param id 路由 id
 * @returns 安全 id 与中枢探测结果（ok/miss/failed）
 */
async function loadSite(id: string) {
  try {
    return await loadSiteCached(id)
  } catch {
    return { safeId: safeDecodeParam(id), probe: { status: 'failed' as const } }
  }
}

async function loadSiteCached(id: string) {
  'use cache'
  cacheLife({ stale: 30, revalidate: 60, expire: 600 })
  cacheTag(HUB_CACHE_TAG)
  const safeId = safeDecodeParam(id)
  if (!safeId) throw new Error('site-invalid-id')
  // revalidate 必须 >0：与 loadPluginDetailCached 同款——'use cache' 内探针 fetch
  // 不进 Data Cache 会被 Cache Components 判为运行时数据，整页永不进 ISR 缓存
  // （线上抽查 no-store）。60s 与外层 cacheLife 一致。
  const probe = await hubGetProbe<HubSite>('/api/sites/' + encodeURIComponent(safeId), 60)
  // 这里**不要**试图用 `connection()` 把降级渲染标成不可缓存。
  // 实测（2026-10-23，无 origin 产物 + 中枢不可达）：本路由按需生成时
  // `await connection()` 直接抛 DYNAMIC_SERVER_USAGE → HTTP 500，
  // 和「缺 NAVHUB_SITE_URL 时读 headers()」是同一个失败形态，比坏快照更糟
  // （降级壳至少是 200，且带 noindex，见 generateMetadata 的 failed 分支）。
  // 探针失败时抛错旁路 'use cache'，避免失败态被锁死 60s/600s；ok 与确认 miss 照常缓存。
  if (probe.status === 'failed') throw new Error('site-probe-failed')
  return { safeId, probe }
}

/** 「同分类」区块的取数来源：本分类 → 父分类子树 → 全站兜底 */
export type RelatedScope = 'similar' | 'category' | 'parent' | 'more'

/**
 * 同分类 / 同类目 / 兜底站点与分类入口（服务端取数，进 SSR HTML）。
 *
 * 为什么只信 `counts`：分类页对 < 门槛的分类直接 404，详情页若按 API 返回的
 * 站点数链接，薄分类会变成一条站内死链。counts 取数失败（null）时宁可不链，也不赌。
 * 计数走 `descendantSiteCounts`：站点归属的类目在新树里是叶子（自身计数就够），
 * 但存量数据里还有一批直接挂在一级根上的站点，原始计数读它们是 0，
 * 分类页（按子树展开取站点）却明显可达——口径不一致会让详情页少一条内链。
 *
 * 三级兜底（2026-10-23）：分类只有当前站点 1 条时，同分类区块会整体消失，
 * HTML 里一条 `/site/` 内链都不剩（seo-audit 的「站点详情缺少相关 /site/ 内链」
 * 命中的正是这 9 个页）。父分类子树能覆盖其中 7 个；剩下 2 个（父分类也只有
 * 自己）退回全站清单，保证任何详情页都有可爬的下一层。兜底只补内链，
 * 「浏览全部」入口仍按分类门槛门控——薄分类页是 404。
 */
/**
 * 基于共享标签发现相似站点（优选相关性最高的站点推荐）。
 */
async function loadSimilarSitesByTags(siteId: string): Promise<HubSite[]> {
  const sites = await hubGet<HubSite[]>(`/api/sites/${encodeURIComponent(siteId)}/similar?limit=${RELATED_LIMIT}`, 300)
  if (!Array.isArray(sites)) return []
  return sites.filter((s): s is HubSite => s !== null && s.id !== siteId && s.status === 'active')
}

// 取同分类相关站点：排除自身与非活跃站，截断到 RELATED_LIMIT。
async function loadRelatedFromCategory(categoryId: string, excludeId: string): Promise<HubSite[]> {
  const res = await loadCategorySites(categoryId, RELATED_LIMIT + 1, 0, 300)
  // search 结果保持中枢相关度排序；只做自站/非活跃过滤与截断
  return (res?.hits ?? [])
    .map((h) => h.site)
    .filter((s): s is HubSite => s !== null && s.id !== excludeId && s.status === 'active')
    .slice(0, RELATED_LIMIT)
}

/**
 * 全站兜底清单。用 /api/sites（不是 search）：没有查询词时 search 的相关度
 * 排序没有意义，而 /api/sites 的 sort/weight 顺序稳定，同一份快照可缓存。
 * 返回 null 表示上游取数失败（供 loadSiteContextCached 识别并旁路缓存）。
 */
async function loadFallbackSites(excludeId: string): Promise<HubSite[] | null> {
  const sites = await hubGet<HubSite[]>(`/api/sites?status=active&limit=${RELATED_LIMIT + 4}`, 300)
  if (!Array.isArray(sites)) return null
  return sites
    .filter((s) => s !== null && s.id !== excludeId && s.status === 'active')
    .slice(0, RELATED_LIMIT)
}

type SiteContextData = {
  related: HubSite[]
  category: { id: string; slug: string; title: string } | null
  canLinkCategory: boolean
  categoryCount: number
  relatedScope: RelatedScope
  relatedLabel: string | null
  relatedCategory: { slug: string; title: string; count: number } | null
}

function emptySiteContext(): SiteContextData {
  return {
    related: [],
    category: null,
    canLinkCategory: false,
    categoryCount: 0,
    relatedScope: 'more',
    relatedLabel: null,
    relatedCategory: null,
  }
}

/**
 * 加载站点详情上下文：相关站点、分类、分类计数与相关范围。
 * 上游取数失败时旁路 'use cache'，外层当次返回已拿到的降级对象。
 *
 * @param site 当前站点
 * @returns 相关站点列表、分类信息与相关范围标签
 */
async function loadSiteContext(site: HubSite): Promise<SiteContextData> {
  try {
    return await loadSiteContextCached(site)
  } catch (err) {
    if (err instanceof CacheBypassError) return err.fallback as SiteContextData
    return emptySiteContext()
  }
}

async function loadSiteContextCached(site: HubSite): Promise<SiteContextData> {
  'use cache'
  cacheLife({ stale: 30, revalidate: 60, expire: 600 })
  cacheTag(HUB_CACHE_TAG)
  const categoryId = (site.categoryId ?? '').trim()
  const empty = emptySiteContext()
  if (!categoryId) {
    // 未分类站点没有分类可展开，直接走全站兜底，否则这里会是内链死胡同
    const fallbackSites = await loadFallbackSites(site.id)
    if (fallbackSites === null) {
      throw new CacheBypassError('site-context-fallback-failed', empty)
    }
    return { ...empty, related: fallbackSites }
  }

  const [similarSites, res, categories, rawCounts] = await Promise.all([
    loadSimilarSitesByTags(site.id),
    loadCategorySites(categoryId, RELATED_LIMIT + 1, 0, 300),
    loadCategories(3600),
    loadActiveCategoryCounts(60),
  ])
  const counts = descendantSiteCounts(categories ?? [], rawCounts)
  // 隐藏类目（未分类）没有公开详情页：站点详情不能链过去，否则就是一条 404 内链
  const category =
    categories?.find(
      (c) => c.id === categoryId && c.enabled !== false && !isHiddenCategory(c),
    ) ?? null
  const categoryCount = counts?.get(categoryId) ?? 0
  const canLinkCategory = Boolean(category) && counts !== null && categoryCount >= MIN_SITES_FOR_CATEGORY_INDEX
  const defaultCategoryLabel = category && categories ? categoryDisplayName(category, categories) : null
  let relatedCategory = canLinkCategory && category && defaultCategoryLabel
    ? { slug: categoryUrlKey(category), title: defaultCategoryLabel, count: categoryCount }
    : null

  let finalRelated: HubSite[] = []
  let relatedScope: RelatedScope = 'category'
  let relatedLabel: string | null = defaultCategoryLabel

  // 同分类优先排满，共享标签相似只补位（2026-12-12 手机端复测：标签多为
  // 「AI」宽标签，整表优先会把视频工具混进对话助手的同类推荐）。
  const fromCat = (res?.hits ?? [])
    .map((h) => h.site)
    .filter((s): s is HubSite => s !== null && s.id !== site.id && s.status === 'active')
  finalRelated = mergeRelatedCandidates(site.id, fromCat, similarSites, RELATED_LIMIT)
  if (fromCat.length > 0) {
    relatedScope = 'category'
    relatedLabel = defaultCategoryLabel
  } else if (finalRelated.length > 0) {
    relatedScope = 'similar'
    relatedLabel = '基于主题标签'
  }

  if (finalRelated.length === 0 && category?.parentId && categories) {
    const parent =
      categories.find((c) => c.id === category.parentId && c.enabled !== false && !isHiddenCategory(c)) ?? null
    if (parent) {
      finalRelated = await loadRelatedFromCategory(parent.id, site.id)
      relatedScope = 'parent'
      relatedLabel = categoryDisplayName(parent, categories)
      const parentCount = counts?.get(parent.id) ?? 0
      relatedCategory =
        counts !== null && parentCount >= MIN_SITES_FOR_CATEGORY_INDEX
          ? { slug: categoryUrlKey(parent), title: relatedLabel, count: parentCount }
          : null
    }
  }

  let fallbackFailed = false
  if (finalRelated.length === 0) {
    const fallbackSites = await loadFallbackSites(site.id)
    if (fallbackSites === null) {
      fallbackFailed = true
      finalRelated = []
    } else {
      finalRelated = fallbackSites
    }
    relatedScope = 'more'
    relatedLabel = null
    relatedCategory = null
  }

  const result: SiteContextData = {
    related: finalRelated,
    category:
      category && categories
        ? { id: category.id, slug: categoryUrlKey(category), title: categoryDisplayName(category, categories) }
        : null,
    canLinkCategory,
    categoryCount,
    relatedScope,
    relatedLabel,
    relatedCategory,
  }
  // 任一核心上游失败时抛错旁路 'use cache'（携带已拿到的降级对象），避免空内链/缺失分类被锁 60s/600s
  if (categories === null || res === null || rawCounts === null || fallbackFailed) {
    throw new CacheBypassError('site-context-degraded', result)
  }
  return result
}

/**
 * 标题后缀用的分类名（纯函数：分类表由调用方并发取好，不再串行等第二个 RTT）。
 *
 * 取不到（无分类 / 分类被停用 / 分类表降级）一律返回 null，调用方退回「站点详情」，
 * 绝不编造分类名。
 */
function categoryNameOf(categories: HubCategory[] | null | undefined, categoryId: string | null | undefined): string | null {
  const id = (categoryId ?? '').trim()
  if (!id || !categories) return null
  const category = categories.find((c) => c.id === id && c.enabled !== false)
  return category ? categoryDisplayName(category, categories) : null
}

type SiteMetadataData = {
  site: HubSite | null
  categories: HubCategory[] | null
  decision: Awaited<ReturnType<typeof loadSiteDecision>>
}

/**
 * 元数据取数（'use cache' 一档）：generateMetadata 在 Cache Components 的
 * __cc-prerender__ 校验里不能直接碰未缓存取数——哪怕底层是 Data Cache
 * fetch，隔着普通 async 函数也会被判运行时数据（构建实测退出）。
 * 与 loadCurrentYear/readSiteSettings 同口径：把整段取数包进 'use cache'，
 * 元数据链只 await 缓存函数。300s 与正文 similar 读同档，分类表 3600s
 * 在缓存键内由各自的 Data Cache 条目承担。
 * 失败（!site）时内层抛错旁路缓存，外层 catch 当次返回降级对象，避免 noindex 空壳锁死 1 小时。
 */
async function loadSiteMetadataData(safeId: string): Promise<SiteMetadataData> {
  try {
    return await loadSiteMetadataDataCached(safeId)
  } catch (err) {
    if (err instanceof CacheBypassError) return err.fallback as SiteMetadataData
    return { site: null, categories: null, decision: null }
  }
}

async function loadSiteMetadataDataCached(safeId: string): Promise<SiteMetadataData> {
  'use cache'
  cacheLife({ stale: 30, revalidate: 300, expire: 3600 })
  cacheTag(HUB_CACHE_TAG)
  const [site, categories, decision] = await Promise.all([
    // 全测实证：元数据取数单次失败即泛化标题「站点详情」而正文正常；重试一次再降级。
    hubGetWithRetry<HubSite>('/api/sites/' + encodeURIComponent(safeId), 300),
    loadCategories(3600),
    // 核验事实进摘要（轮次27）：与正文 decision 同源；失败回 null，摘要回退原文案。
    loadSiteDecision(safeId).catch(() => { /* 核验事实取数失败可吞：摘要回退原文案，不阻塞元数据 */ return null }),
  ])
  if (!site) {
    throw new CacheBypassError('site-metadata-missing', { site, categories, decision })
  }
  return { site, categories, decision }
}

/**
 * 站点详情页元信息：标题后缀用分类名（关键词 + 消歧）。
 *
 * 数据来源：loadSite + loadCategories；取数失败给 noindex 降级壳。
 */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {

  const { id } = await params
  const safeId = safeDecodeParam(id)
  if (!safeId) notFound()
  // 元数据专用读（与页面体的 loadSite 分工）：
  // loadSite 的 'use cache' + 探针（revalidate=0）组合在 Cache Components 的
  // __cc-prerender__ 校验里被判为「generateMetadata 里有未缓存/运行时数据」，
  // 整条构建退出（docker/E2E/分片 build 步实测）。元数据只需要标题级字段，
  // 改走 hubGet 的 Data Cache 读（300s，与同页 similar 读同档）；miss 与
  // failed 在元数据层同形（都拿不到站点名），统一走下面的降级分支——
  // 真 404 的状态码由 proxy 存在性闸承担（lib/detail-gate.ts），页面体
  // 探针判定 notFound() 只作闸放行后的兜底。
  // 站点与分类表并发取：分类表是全站共享的长缓存（3600s），先等站点再等它，
  // 等于在缓存刚过期那一刻给每个详情页快照多压一个往返。
  const { site, categories, decision } = await loadSiteMetadataData(safeId)

  const canonical = site ? siteDetailPath(site) : `/site/${encodeURIComponent(safeId)}`
  if (!site) {
    // 降级：不编造站点名，保留通用标题与 canonical。
    //
    // `noindex, follow` 是这一份快照唯一的自我标记：中枢抖动时，降级壳会被
    // 当作正常 ISR 快照落盘（实测一轮全量审计里 997 个详情页有 551 个是这样，
    // `x-nextjs-cache: HIT` 续 60s），而它带的是全站共用的「站点详情」标题、
    // 正文靠客户端补——爬虫在这 60s 里拿到的是一个可索引的空页。
    // 缓存本身没法按需绕过（见 loadSite 里 connection() 的实测结论），
    // 所以改为给坏快照盖章：不收录、但仍顺着内链走，一个 revalidate 周期后
    // 正常快照覆盖回来，`noindex` 一起消失。
    const title = '站点详情'
    const description = '官网入口、一句话简介与所属分类'
    return {
      title,
      description,
      robots: 'noindex, follow',
      alternates: { canonical },
      ...(await pageShareMetadata({ url: canonical, title, description })),
    }
  }

  /**
   * 标题后缀用**分类名**而不是「站点详情」。
   *
   * 两个理由：
   * 1. 关键词：`Cursor · AI 编程助手` 比 `Cursor · 站点详情` 多一个可排名词，
   *    而「站点详情」是全站 4000+ 页共用的零信息后缀；
   * 2. 消歧：生产种子去重后仍有 71 组「同标题、不同 URL」的站点
   *    （ChatGPT / Cursor 这类官网迁移到新域名的历史条目），
   *    后缀若固定不变，两条详情页的 <title> 会完全一样，互相蚕食。
   *
   * 取不到分类时退回原后缀，绝不编造分类名。
   */
  const categoryName = categoryNameOf(categories, site.categoryId)
  // broken 口径已拍板（2026-12-23）：保留收录、不加 noindex，靠平替承接；
  // 代价是标题/摘要必须明示已失效，搜索结果里不能把死站装成活站。
  const brokenNotice = brokenSiteNotice({ status: site.status, health: site.health })
  const title = clampMetaTitle(
    brokenNotice
      ? `【已失效】${site.title} · ${categoryName ?? '站点详情'}`
      : `${site.title} · ${categoryName ?? '站点详情'}`,
  )
  // metadata 层不加载平替/同类关系，拿不到实际存在性：summary 落无承接档，
  // 不在摘要里宣称「可用平替」（横幅层按实际存在性分级，见 site-detail-view）。
  // broken 前缀经 options 进函数内拼装：扩写整槽丢弃截断保前缀与本义句
  // 完整，页面不再 slice 硬切（2026-12-24 description 扩写规格）。
  const description = siteMetaDescription(site, categoryName, decision?.toolFacts?.fields, {
    brokenSummary: brokenNotice ? brokenNotice.summary : null,
  })
  // 收录口径与 sitemap 同源（sitemap 只收 status=active）：pending 未审核、
  // archived 已归档的详情页此前成功分支不看 status，外链/内链直达即可被
  // 索引，与 sitemap/相关站点（只链 active）口径不一致。两态补
  // noindex,follow，状态回到 active 后标记自动消失。broken 按上行拍板
  // 保留 index，不进此谓词。
  const isNonIndexableStatus = site.status === 'pending' || site.status === 'archived'
  return {
    title,
    description,
    // 百度仍读 keywords meta（Google 忽略）：只放真实字段（站名/分类/标签），
    // 不堆砌、不写「免费/下载」等未核验词。
    keywords: [site.title, categoryName, ...(site.tags ?? []).slice(0, 5)]
      .map((k) => (k ?? '').trim())
      .filter(Boolean)
      .join(','),
    ...(isNonIndexableStatus ? { robots: { index: false, follow: true } } : {}),
    alternates: { canonical },
    ...(await pageShareMetadata({
      url: canonical,
      title,
      description,
      imageUrl: ogImageUrl(canonical),
      imageAlt: `${site.title} · 58q8站点详情`,
    })),
  }
}

/**
 * 站点详情服务端页：官网入口、简介、分类与相关站点。
 *
 * 数据来源：loadSite + loadSiteContext；id 变更时永久重定向到规范 id。
 */
/**
 * 收录天数（Cache Components）：天数按日变化，'use cache' 1 小时一档
 * 足够准；时钟只在填充时读，详情页预渲染不触碰 Date.now()。
 */
async function loadArchivedForDays(createdAt: number | null): Promise<number | null> {
  'use cache'
  cacheLife({ stale: 3600, revalidate: 3600, expire: 86400 })
  if (typeof createdAt !== 'number' || !Number.isFinite(createdAt) || createdAt <= 0) return null
  const days = Math.floor((Date.now() - createdAt) / 86_400_000)
  return days >= 0 ? days : null
}

export default async function SiteDetailPage({ params }: { params: Promise<{ id: string }> }) {

  const { id } = await params
  const { safeId, probe } = await loadSite(id)
  if (!safeId) notFound()
  if (probe.status === 'miss') notFound()
  // 规范形态 /site/{slug}：旧 UUID、合并别名 id、大小写变体一律单跳 301 到 slug；
  // slug 缺失（回填前过渡行）退回 id 形态，与 canonical 同口径，不产生跳转环。
  if (probe.status === 'ok' && probe.data.id) {
    const canonicalKey = siteDetailKey(probe.data)
    if (canonicalKey !== safeId) permanentRedirect(siteDetailPath(probe.data))
  }

  const site = probe.status === 'ok' ? probe.data : null
  // 决策数据与站点上下文并发取：失败回 null，详情页照常渲染、格子明说取不到
  const [context, decision, relations] = await Promise.all([
    site
      ? loadSiteContext(site)
      : Promise.resolve({
          related: [],
          category: null,
          canLinkCategory: false,
          categoryCount: 0,
          relatedScope: 'more' as RelatedScope,
          relatedLabel: null,
          relatedCategory: null,
        }),
    site ? loadSiteDecision(site.id) : Promise.resolve(null),
    // 关系网络（平替/生态）服务端预载：平替区进 SSR HTML，可被索引与引用；
    // 失败回 null，客户端回退原 useEffect 拉取，不把抖动说成无关系
    site ? loadSiteRelations(site.id) : Promise.resolve(null),
  ])

  const sitePath = site ? siteDetailPath(site) : `/site/${encodeURIComponent(safeId)}`
  const crumbs: Crumb[] = [
    { label: '首页', path: '/' },
    { label: '全部站点', path: '/sites' },
    // 薄分类不链（分类页会 404）；分类取数失败时同样不链
    ...(context.category && context.canLinkCategory
      ? [{ label: context.category.title, path: `/category/${encodeURIComponent(context.category.slug)}` }]
      : []),
    { label: site?.title ?? '站点详情', path: sitePath },
  ]

  // WebPage JSON-LD（#844）：页面实体 + 真实 datePublished/dateModified，
  // 与 sitemap lastModified 同源（site.updatedAt）。origin 只走
  // configuredSiteOrigin（与 Breadcrumbs 同口径，缺配置不输出，
  // 绝不读 headers 把详情页拖出 ISR）；取数失败（site=null）不输出，
  // 降级壳是 noindex，给它盖结构化数据只会污染索引信号。
  const origin = configuredSiteOrigin()
  // JSON-LD description 与 meta 同口径传 brokenSummary（2026-12-24 复核
  // 存量不一致同批小修）：broken 站结构化数据摘要同样明示已失效。
  const ldBrokenNotice = site
    ? brokenSiteNotice({ status: site.status, health: site.health })
    : null
  // 日期守卫时钟：'use cache' 注入，预渲染不直读 Date.now()（#901 ISR 红）
  const serverNowMs = await loadNowMs()
  const webPageLd =
    site && origin
      ? siteDetailWebPageLd(origin, {
          id: site.id,
          slug: site.slug,
          title: site.title,
          url: site.url,
          description: siteMetaDescription(site, context.category?.title ?? null, decision?.toolFacts?.fields, {
            brokenSummary: ldBrokenNotice ? ldBrokenNotice.summary : null,
          }),
          createdAt: site.createdAt,
          updatedAt: site.updatedAt,
        }, serverNowMs)
      : null

  // key 按站点重置：同路由客户端切站时 React 保留组件 state，
  // 无 key 会把上一站正文/收藏/健康串到下一站。
  // 子站快捷入口 ItemList：与可见区块同源同序（同一份 actions 过滤+排序），
  // 无子站不输出；降级壳（site=null）不输出，同 webPageLd 口径。
  const subLinks = site ? sortSubLinks(directSubLinks(site.actions)) : []
  const subLinksLd =
    site && subLinks.length > 0
      ? subLinksItemListLd(
          `${site.title} ${SUB_LINK_TEMPLATE_TITLES[resolveSubLinkTemplate({ siteUrl: site.url, categoryTitle: context.category?.title ?? null, tags: site.tags, links: subLinks })]}`,
          subLinks,
        )
      : null

  return (
    <>
      {webPageLd ? <JsonLd data={webPageLd} /> : null}
      {subLinksLd ? <JsonLd data={subLinksLd} /> : null}
      <SiteDetailView
        key={site?.id ?? safeId}
        id={site?.id ?? safeId}
        initialSite={site}
        initialDecision={decision}
        initialRelations={relations}
        initialRelated={context.related}
        category={context.category}
        canLinkCategory={context.canLinkCategory}
        categoryCount={context.categoryCount}
        relatedScope={context.relatedScope}
        relatedLabel={context.relatedLabel}
        relatedCategory={context.relatedCategory}
        breadcrumb={<Breadcrumbs items={crumbs} jsonLd={Boolean(site)} />}
        archivedForDays={await loadArchivedForDays(site?.createdAt ?? null)}
      />
    </>
  )
}
