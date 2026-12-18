import Link from 'next/link'
import { cacheLife, cacheTag } from 'next/cache'
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import { Container } from '@/components/ui/container'
import { Footer } from '@/components/footer'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { JsonLd } from '@/components/json-ld'
import { SiteFavicon } from '@/components/site-favicon'
import { SiteOutboundLink } from '@/components/site-outbound-link'
import { SearchPaletteLazy as SearchPalette } from '@/components/search-palette-lazy'
import { CategorySiteFilterBar } from '@/components/category-site-filter-bar'
import { DramaCategoryBannerLazy } from '@/components/drama-category-banner-lazy'
import { WatchlistAddButtonLazy } from '@/components/watchlist-add-button-lazy'
import { ExternalLink, MonitorPlay, ArrowRight, Layers } from 'lucide-react'
import { isDramaCategoryRef } from '@/lib/drama-sites'
import { TAG_ATTR_SEPARATOR } from '@/lib/category-tag-match'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import { readSiteSettings } from '@/lib/site-config-source'
import { externalLinkRelAttr } from '@/lib/site-settings'
import { categoryItemListLd, itemListLd } from '@/lib/seo/json-ld'
import { MIN_SITES_FOR_CATEGORY_INDEX } from '@/lib/seo/thresholds'
// 契约级补缺（主理人 2026-11-01 23:5x）：WIP 里用了 safeHref 未 import，导致 /category/[slug] 预渲染 ReferenceError；
// 仅补 import，不涉及业务逻辑，未随本会话提交，归并行会话持有。
import { safeHref } from '@/lib/safe-url'
import { descendantSiteCounts } from '@/lib/seo/category-totals'
import { matchCategory, resolveCategoryAliasRef } from '@/lib/seo/category-match'
import { maxReachableCategoryPage } from '@/lib/seo/category-pagination'
import { categoryHref, categoryUrlKey } from '@/lib/seo/category-url'
import { tagSlug } from '@/lib/seo/tag-slug'
import {
  MARKETPLACE_CATEGORIES_PATH,
  resolveRelatedPluginLink,
} from '@/lib/plugins/marketplace-categories'
import type { HubSite } from '@/lib/navhub-api/types';
import { findDocCategoryHitByRef, loadNavigationDoc } from '@/lib/navigation-catalog-read'
import { REGISTRY_BY_SLUG_SNAPSHOT as REGISTRY_BY_SLUG } from '@/lib/category-registry-snapshot'
import type { NavigationItem, NavigationSubItem } from '@/types/navigation'
import {
  categoryAltLabels,
  categoryDisplayName,
  dedupeCategorySites,
  loadActiveCategoryCounts,
  loadCategories,
  loadCategorySites,
  resolveRelatedCategories,
  type HubCategory,
} from '@/lib/server/categories'
import { categoryFaqs, categoryIntroParagraphs } from '@/lib/seo/category-copy'

/**
 * 分类 hub 的服务端取数与主体视图，由 `/category/{slug}`（第 1 页）与
 * `/category/{slug}/p/{n}`（第 2 页起）共用。
 *
 * 为什么分页不再是 `?page=N`（2026-10-22）：这条路由带 `revalidate` +
 * `generateStaticParams`，而签名里只要出现 `searchParams`，未预渲染的 slug
 * 走按需生成时就会抛 `DYNAMIC_SERVER_USAGE` —— 生产构建实测直接 500，
 * 不是「少一层缓存」而是页面没了。改成路径段后两条路由都只依赖 `params`。
 *
 * 同一个模板接两种页（新树：18 根 / 215 叶，站点只挂叶子）：
 * - **叶子页**：本站点列表 + 同父兄弟叶（`SIBLING_LINKS`）；
 * - **根页**：子树站点并集中间页 —— 中枢 search 已按 `categoryWithDescendants`
 *   展开，所以这里不用自己拼子类目；推荐位换成**自己的达标子叶**，
 *   结构化数据也改成列子分类（根页的身份是目录，把站点喂进 ItemList
 *   等于告诉爬虫这页是终点，215 个叶子页反而少一批入口）。
 * 两类页的「存活站点数」一律用 `descendantSiteCounts` 聚合后的值：原始计数按
 * 单个类目 GROUP BY，一级根在原始计数里恒为 0，不聚合就会把每个根判成薄分类。
 */

export const PAGE_SIZE = 60
const MAX_PAGE_LINKS = 5
/** 叶子页的「同 L1 兄弟叶」条数 */
const SIBLING_LINKS = 8
/**
 * 根页列出的子叶条数上限。
 * 不跟 SIBLING_LINKS 共用：兄弟位是「顺带推荐」，子叶是这一页存在的理由，
 * 截到 8 个就等于把 6 个达标子叶藏起来。权威树每根最多 14 叶
 * （packages/core/test/category-registry.test.ts 钉死），这个数就是它。
 */
const CHILD_LINKS = 14
const TAG_LINKS = 5

type CategoryPageData = {
  categories: HubCategory[] | null
  category: HubCategory | null
  res: { hits: Array<{ site: HubSite | null }>; hasMore?: boolean } | null
  sites: HubSite[]
  /**
   * 子树聚合后的存活站点数。**可为 null**：`loadActiveCategoryCounts` 在中枢
   * 不可用时返回 null，此时不能把「取不到」当成「0 个站点」——那会让页面
   * 按薄分类处理（404 / 不渲染分类入口），把一次上游抖动变成错误结论。
   */
  counts: Map<string, number> | null
  degraded: boolean
  qualifies: boolean
}

/** 权威树的展示序：根 sort 1–18、叶 sort 1–14。
 * 0 或缺失是存量脏行，视为「没排过序」沉到末尾，而不是抢到首位。 */
function categorySortRank(c: HubCategory): number {
  return c.sort && c.sort > 0 ? c.sort : Number.MAX_SAFE_INTEGER
}

/**
 * 整包分类节点 → HubCategory（id/slug/title/icon/description/sort 与中枢行同口径，
 * sort 与英文名取权威树，展示层据此排序与显示）。
 */
function docCategoryToHubCategory(
  node: Pick<NavigationItem, 'id' | 'title' | 'description' | 'icon' | 'enabled'>,
  parentId: string | null,
): HubCategory {
  const slug = node.id.replace(/^reg-/, '')
  const reg = REGISTRY_BY_SLUG.get(slug)
  return {
    id: node.id,
    slug,
    title: node.title,
    titleEn: reg?.titleEn ?? null,
    description: node.description ?? null,
    icon: node.icon ?? reg?.icon ?? null,
    enabled: node.enabled !== false,
    sort: reg?.sort,
    parentId,
    altLabels: reg?.legacyTitles?.length ? reg.legacyTitles : null,
  }
}

/** 整包站点 → HubSite（只带分类页渲染用的字段；iconKey 沿用整包的 favicon 直链，SiteFavicon 按绝对 URL 直出）。 */
function docSiteToHubSite(item: NavigationSubItem, leafId: string): HubSite {
  return {
    id: item.hubId || item.id,
    url: item.href,
    title: item.title,
    description: item.description,
    iconKey: item.icon,
    tags: item.tags ?? [],
    categoryId: leafId,
    status: 'active',
  }
}

/**
 * 整包回落：中枢库缺某个策展分类、或中枢版太薄时，用 navigation.json 渲染该分类页。
 *
 * 根因（2026-11-29 实测）：中枢库由种子生成，种子只在建库时跑；权威树
 * 2026-11-11 补进 short-drama 后库里一直没有 reg-short-drama（及其分发叶），
 * 只有两片旧叶还挂在 reg-entertainment 下。/category/* 只读中枢，
 * matchCategory 找不到即 404——与站点数门槛无关（22 站远超 5 站门槛）。
 * 整包是策展事实源，22 站全在里面；回落只在「中枢可达但无此分类」时触发，
 * 中枢不可达时仍走原有降级（degraded），不把「取不到」伪装成「有数据」。
 * 薄叶（<5 站，如分发叶 4 站）仍按门槛 404，不靠回落放行。
 *
 * 太薄也回落：中枢里免费叶只有 2 站（未达 5 站门槛），整包里有 8 站。
 * 根页按整包计数会链向免费叶，若叶页仍走中枢就是一条死链；所以中枢版
 * 未达标时也回落到整包版，根页与叶页的口径一致。
 */
async function loadCategoryPageFromDoc(
  ref: string,
  page: number,
  hubCategories: HubCategory[] | null,
  hubRawCounts: Map<string, number> | null,
): Promise<CategoryPageData | null> {
  const doc = await loadNavigationDoc()
  if (!doc) return null
  const hit = findDocCategoryHitByRef(doc, ref)
  if (!hit) return null
  const { category: docNode, parent: docParent, root: docRoot } = hit
  const isRoot = docParent === null
  // 该页要列的站点：根页列子树全部（每站带其所属叶 id，供筛选条按叶计数），
  // 叶页只列本叶。
  const allSites: HubSite[] = []
  if (isRoot) {
    for (const item of docRoot.items ?? []) {
      if (item.enabled !== false) allSites.push(docSiteToHubSite(item, docRoot.id))
    }
    for (const sub of docRoot.subCategories ?? []) {
      if (sub.enabled === false) continue
      for (const item of sub.items ?? []) {
        if (item.enabled !== false) allSites.push(docSiteToHubSite(item, sub.id))
      }
    }
  } else {
    for (const item of hit.items) {
      if (item.enabled !== false) allSites.push(docSiteToHubSite(item, docNode.id))
    }
  }
  // 同一站挂多个子叶时整包拼列表会重复（呈现层去重，见 dedupeCategorySites）
  const dedupedSites = dedupeCategorySites(allSites)
  if (dedupedSites.length === 0) return null
  // 分页与中枢口径一致：第 1 页看总量是否达标，第 2 页起无站点即 404。
  const start = (page - 1) * PAGE_SIZE
  const sites = dedupedSites.slice(start, start + PAGE_SIZE)
  if (sites.length === 0) return null
  const rootHubCat = docCategoryToHubCategory(docRoot, null)
  const leafHubCats = (docRoot.subCategories ?? [])
    .filter((s) => s.enabled !== false)
    .map((s) => docCategoryToHubCategory(s, docRoot.id))
  // 剔除中枢里同 id 的旧行（两片旧叶还挂在 reg-entertainment 下），避免同一 id
  // 出现两次、descendantSiteCounts 把一叶算到两根下。
  const docIds = new Set([docRoot.id, ...leafHubCats.map((c) => c.id)])
  const categories: HubCategory[] = [
    ...(hubCategories ?? []).filter((c) => !docIds.has(c.id)),
    rootHubCat,
    ...leafHubCats,
  ]
  // 计数：中枢原始计数 + 整包子叶计数，聚合后根 = 子树和（22）。
  const rawCounts = new Map(hubRawCounts ?? [])
  for (const sub of docRoot.subCategories ?? []) {
    if (sub.enabled === false) continue
    rawCounts.set(sub.id, (sub.items ?? []).filter((i) => i.enabled !== false).length)
  }
  const directCount = (docRoot.items ?? []).filter((i) => i.enabled !== false).length
  if (directCount > 0) rawCounts.set(docRoot.id, directCount)
  const counts = descendantSiteCounts(categories, rawCounts)
  const category = isRoot ? rootHubCat : docCategoryToHubCategory(docNode, docRoot.id)
  return {
    categories,
    category,
    res: { hits: sites.map((site) => ({ site })), hasMore: start + PAGE_SIZE < dedupedSites.length },
    sites,
    counts,
    degraded: false,
    qualifies: page === 1 ? dedupedSites.length >= MIN_SITES_FOR_CATEGORY_INDEX : sites.length > 0,
  }
}

/**
 * 加载分类页数据：分类树、当前分类站点分页与子树计数。
 * 并行取数，中枢失败时降级。
 * @param ref 分类引用（slug 或 id）
 * @param page 页码
 * @returns 分类页数据（含是否达标收录门槛）
 */
export async function loadCategoryPage(ref: string, page: number): Promise<CategoryPageData> {
  'use cache'
  cacheLife({ stale: 30, revalidate: 60, expire: 600 })
  cacheTag(HUB_CACHE_TAG)

  const resolvedRef = resolveCategoryAliasRef(ref)
  const [categories, res, rawCounts] = await Promise.all([
    loadCategories(300),
    loadCategorySites(resolvedRef, PAGE_SIZE, (page - 1) * PAGE_SIZE, 60),
    loadActiveCategoryCounts(60),
  ])
  // 门槛判定与展示计数都按子树聚合：原始计数按单个类目 GROUP BY，
  // 站点只挂叶子的新树里每个一级根都是 0。
  const counts = descendantSiteCounts(categories ?? [], rawCounts)
  const category = matchCategory(categories, ref)
  const sites = dedupeCategorySites(
    (res?.hits ?? [])
      .map((h) => h.site)
      .filter((s): s is HubSite => Boolean(s))
      .filter((s) => s.status === 'active'),
  )
  const degraded = res === null
  // 首页看真实数量；第 2 页起只要能取到站点就说明达标（首页 ≥PAGE_SIZE+1 站）
  const qualifies = degraded
    ? true
    : page === 1
      ? sites.length >= MIN_SITES_FOR_CATEGORY_INDEX || Boolean(res?.hasMore)
      : sites.length > 0
  // 中枢可达但无此分类、或中枢版太薄（未达 5 站门槛）而整包有更全的版本：
  // 整包回落（见 loadCategoryPageFromDoc）。中枢不可达（degraded）时不回落——
  // 那是上游抖动，不是分类缺失。整包版仍按门槛判定（<5 站照样 404）。
  if (categories !== null && !degraded && (!category || !qualifies)) {
    const fromDoc = await loadCategoryPageFromDoc(resolvedRef, page, categories, rawCounts)
    if (fromDoc) return fromDoc
  }
  return { categories, category, res, sites, counts, degraded, qualifies }
}

// 取分类页显示名，取不到用“分类”
export function categoryPageName(data: CategoryPageData): string {
  const { category, categories } = data
  return category && categories ? categoryDisplayName(category, categories) : '分类'
}

// 取分类页的 URL key，取不到用入参 ref
export function categoryPageUrlKey(data: CategoryPageData, safeRef: string): string {
  return data.category ? categoryUrlKey(data.category) : safeRef
}

/** 子树聚合后的存活站点数；取不到计数时退回本页实际列出的条数 */
export function categoryPageTotal(data: CategoryPageData): number {
  const { category, counts, sites } = data
  return (category && counts ? counts.get(category.id) : undefined) ?? sites.length
}

/**
 * 分类页主体（服务端组件）：面包屑、站点列表与层级推荐。
 * 数据由 loadCategoryPage 提供。
 */
export async function CategoryBoard({
  requested,
  urlKey,
  name,
  data,
}: {
  requested: number
  urlKey: string
  name: string
  data: CategoryPageData
}) {
  const { categories, category, res, sites, counts, degraded } = data
  const indexable = requested === 1 && !degraded
  const origin = configuredSiteOrigin()
  // 外链权重策略与首页卡片同源（站点级设置，缺省 nofollow）；readSiteSettings 进程内缓存，不额外打中枢。
  const externalRel = externalLinkRelAttr((await readSiteSettings()).navigation.externalLinkRel)
  const isRootPage = Boolean(category && !category.parentId)
  // 父级按外键（`parent_id`，与 `anchor` 同一条信息）找，不按标题找：
  // 库里还有 4 组同名分类，按标题匹配会让「编程 · 语言」的面包屑挂到「自然语言」下。
  const parent =
    category?.parentId && categories ? (categories.find((c) => c.id === category.parentId) ?? null) : null

  // 层级推荐：根页链自己的达标子叶，叶子页链同父兄弟叶；
  // 两种都只链达标分类，避免把用户/爬虫送去 404。
  const related =
    categories && counts && category
      ? categories
          .filter(
            (c) =>
              c.enabled !== false &&
              (isRootPage ? c.parentId === category.id : c.id !== category.id && c.parentId === category.parentId) &&
              (counts.get(c.id) ?? 0) >= MIN_SITES_FOR_CATEGORY_INDEX,
          )
          .sort(
            (a, b) =>
              // 权威树 sort 优先（顺序不随数据漂移），其次站点数，最后标题兜底
              categorySortRank(a) - categorySortRank(b) ||
              (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0) ||
              a.title.localeCompare(b.title, 'zh-CN'),
          )
          .slice(0, isRootPage ? CHILD_LINKS : SIBLING_LINKS)
      : []

  // P16：管理后台 curated 的跨树关联（`relatedCategories`，SKOS:related）
  // 与同义别名（`altLabels`）：此前库里有列、后台能填，但分类页从没消费。
  // 与上面层级推导的「子分类 / 同类分类」是两种信号，分开展示，不合并：
  // 树结构说的是「从属」，这里说的是「相关」。解析口径见
  // lib/server/categories.ts 的 resolveRelatedCategories（只链达标分类，
  // 薄分类页本身 404，链过去是死链）。
  const curatedRelated = resolveRelatedCategories(category, categories, counts)
  const altLabels = categoryAltLabels(category)
  // P2-12：相关插件入口。只映射已验证有命中的搜索词/kind（见
  // lib/plugins/marketplace-categories.ts），映射不到时为 null，调用处只给
  // 通用入口，不把用户送进一个「相关插件 0 个」的搜索页。
  const relatedPlugin = resolveRelatedPluginLink(name)
  // 相关插件入口先过安全闸：href 的唯一构造点是
  // lib/plugins/marketplace-categories.ts 的 marketplaceSearchHref /
  // marketplaceKindHref（`/marketplace` + URLSearchParams 编码后的 q/kind 参数），
  // 拼不出伪协议与站外地址；这里再过一道 safeHref，不安全值落到 '' 时
  // 整个相关插件区不渲染（下面的 relatedPlugin && href 条件）。
  const href = safeHref(relatedPlugin?.href ?? '', '')

  // 高频标签：只取本页站点里出现过的标签，链接到已有标签页
  const tagCounts = new Map<string, number>()
  for (const site of sites) {
    for (const tag of site.tags ?? []) {
      const tagName = tag.trim()
      if (tagName) tagCounts.set(tagName, (tagCounts.get(tagName) ?? 0) + 1)
    }
  }
  const topTags = [...tagCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'))
    .slice(0, TAG_LINKS)

  const isDramaZone = category
    ? isDramaCategoryRef(category.id) || isDramaCategoryRef(category.slug) || isDramaCategoryRef(category.title)
    : isDramaCategoryRef(urlKey)

  const pageSiteCountsByCategory = new Map<string, number>()
  for (const site of sites) {
    if (site.categoryId) {
      pageSiteCountsByCategory.set(site.categoryId, (pageSiteCountsByCategory.get(site.categoryId) ?? 0) + 1)
    }
  }
  const inPageSubcategories =
    isDramaZone && isRootPage && categories && category
      ? categories
          .filter((c) => c.enabled !== false && c.parentId === category.id && (pageSiteCountsByCategory.get(c.id) ?? 0) > 0)
          .sort((a, b) => categorySortRank(a) - categorySortRank(b))
          .map((c) => ({
            id: c.id,
            title: categoryDisplayName(c, categories),
            count: pageSiteCountsByCategory.get(c.id) ?? 0,
          }))
      : []

  const freeDramaCount =
    inPageSubcategories.find((c) => c.id === 'reg-short-drama-free' || c.title.includes('畅看'))?.count ??
    sites.filter((s) => s.tags?.includes('免费')).length
  const platformDramaCount =
    inPageSubcategories.find((c) => c.id === 'reg-short-drama-platform' || c.title.includes('平台'))?.count ??
    Math.max(0, sites.length - freeDramaCount)

  // 只显示「已翻过 + 当前页」的页码：总页数只能从 hasMore 推出来，
  // 向前渲染未来页码会把用户/爬虫送到尚未确认存在的第 N 页（404）。
  const from = Math.max(1, requested - MAX_PAGE_LINKS + 1)

  // 中枢 /api/search 浏览模式 offset 上限 10000 决定了「最深能翻到第几页」（PAGE_SIZE=60 时是 167 页）。
  // 再往后的页码在 `/category/{slug}/p/{n}` 里已被硬挡成 404，所以这里既不能把
  // 「下一页」链过去（等于造一个死链），也要如实告诉用户剩下的站点走哪条路。
  const deepestPage = maxReachableCategoryPage(PAGE_SIZE)
  const totalInCategory = categoryPageTotal(data)
  const hasSitesBeyondDeepestPage = totalInCategory > deepestPage * PAGE_SIZE

  // 分类页正文（2026-12-15）：站点列表之外补「介绍 + FAQ」，消薄内容。
  // 只在第 1 页且非降级时渲染：分页第 2 页起若重复同一段文案会制造重复内容。
  const showSeoCopy = requested === 1 && !degraded && totalInCategory > 0
  const seoCopyInput = {
    name,
    parentName: parent ? categoryDisplayName(parent, categories ?? []) : null,
    total: totalInCategory,
    childNames: isRootPage ? related.map((c) => categoryDisplayName(c, categories ?? [])) : [],
    siblingNames: isRootPage ? [] : related.map((c) => categoryDisplayName(c, categories ?? [])),
    topSiteTitles: sites.slice(0, 3).map((s) => s.title),
    topTags: topTags.map(([tag]) => tag),
  }
  const introParagraphs = showSeoCopy ? categoryIntroParagraphs(seoCopyInput) : []
  const faqs = showSeoCopy ? categoryFaqs(seoCopyInput) : []

  return (
    <>
      <Container as="main" id="main-content">
        {/* 内栏 5xl→6xl（同行设计 P0-7）：列表型页宽屏两侧各约 448px 空白收窄，行卡 2 列行宽 508→约 564px；
            移动端纵距 py-6→py-3、space-y-6→space-y-3（P0-2），sm 起恢复原值。 */}
        <div className="py-3 sm:py-10 max-w-6xl mx-auto space-y-3 sm:space-y-6">
          <Breadcrumbs
            jsonLd={indexable}
            items={[
              { label: '首页', path: '/' },
              { label: '分类总览', path: '/category' },
              // 叶子页插入父级：面包屑就是权威树的 anchor 路径，
              // 同名分类（4 组）靠它才能各自只对应一条规范路径
              ...(parent
                ? [{ label: categoryDisplayName(parent, categories ?? []), path: categoryHref(parent) }]
                : []),
              { label: name, path: categoryHref(urlKey, requested) },
            ]}
          />

          {/* 分类 hero 区（W312 · 设计师 docs/design/category-hero-og-spec-2026-12-02.md §二）：
              三段式「图标 + 分类名/简介 + 统计行」。容器与配色只引用站内既有 token
              （border/card/muted/foreground/muted-foreground），不新造色值。
              统计数字全部来自已算好的真实值，缺数时不写 0（规范 §二 降级口径）。 */}
          <header className="space-y-3 rounded-2xl border border-border bg-card p-5 sm:p-6">
            <div className="flex items-start gap-3">
              <span
                aria-hidden
                className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-border/50 bg-muted/40"
              >
                <Layers className="h-6 w-6 text-muted-foreground" />
              </span>
              <div className="min-w-0 flex-1">
                <h1 className="text-2xl font-bold tracking-tight text-foreground">
                  {name}
                </h1>
                {/* 移动端描述钳 2 行（P0-2 头部预算）：全文在 sm 起完整显示，390 不再被长描述吃掉首屏 */}
                <p className="mt-1 line-clamp-2 text-sm text-muted-foreground sm:line-clamp-none">
                  {degraded
                    ? '分类数据暂时不可用，已降级展示；请稍后刷新重试。'
                    : category?.description ??
                      `本页列出「${name}」分类下的 ${sites.length} 个站点，可进入详情查看简介、标签与同类推荐。`}
                </p>
              </div>
            </div>
            {/* 统计行：三个数字口径各自独立、都取真实值。
                degraded 时不写死 0（规范 §二：写 0 等于留一条确定性的假信息）。 */}
            <dl className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <div className="inline-flex items-center gap-1 rounded-full border border-border/50 bg-muted/30 px-2.5 py-1">
                <dt className="text-muted-foreground">收录</dt>
                <dd className="font-mono font-semibold text-foreground">
                  {degraded ? '暂不可用' : totalInCategory}
                </dd>
                <span className="text-muted-foreground">个站点</span>
              </div>
              {topTags.length > 0 ? (
                <div className="inline-flex items-center gap-1 rounded-full border border-border/50 bg-muted/30 px-2.5 py-1">
                  <dt className="text-muted-foreground">标签</dt>
                  <dd className="font-mono font-semibold text-foreground">{topTags.length}</dd>
                  <span className="text-muted-foreground">个</span>
                </div>
              ) : null}
              {inPageSubcategories.length > 0 ? (
                <div className="inline-flex items-center gap-1 rounded-full border border-border/50 bg-muted/30 px-2.5 py-1">
                  <dt className="text-muted-foreground">子分类</dt>
                  <dd className="font-mono font-semibold text-foreground">{inPageSubcategories.length}</dd>
                  <span className="text-muted-foreground">个</span>
                </div>
              ) : null}
            </dl>
            {altLabels.length > 0 ? (
              <p className="text-xs text-muted-foreground">别名：{altLabels.join('、')}</p>
            ) : null}
            {hasSitesBeyondDeepestPage && !degraded ? (
              // 不说这句，用户翻到最后一页会以为「这个分类就只有这些站点」，
              // 而实际上后面还有——只是翻页机制到不了。给一条能走通的路。
              <p className="text-xs text-amber-700 dark:text-amber-400">
                本分类共收录 {totalInCategory} 个站点，翻页最深只到第 {deepestPage} 页（约 {deepestPage * PAGE_SIZE} 个）。
                想看剩下的，可以用下面的搜索、{isRootPage ? '下面的子分类' : '同组的其他分类'}或
                <Link href="/tags" className="underline underline-offset-2 hover:no-underline">
                  按标签浏览
                </Link>
                。
              </p>
            ) : null}
            {/* 移动端互链轨单行横滑（P0-2）：此前 flex-wrap 在 390 折成两行多占约 20px */}
            <nav aria-label="站内目录" className="flex flex-nowrap items-center gap-3 overflow-x-auto text-xs pt-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [&>a]:shrink-0 [&>a]:whitespace-nowrap sm:flex-wrap sm:overflow-visible">
              <Link href="/category" className="inline-flex min-h-6 items-center py-1 text-primary hover:underline">
                全部分类
              </Link>
              <span className="text-border" aria-hidden>
                ·
              </span>
              <Link href="/sites" className="inline-flex min-h-6 items-center py-1 text-primary hover:underline">
                全部站点目录
              </Link>
              <span className="text-border" aria-hidden>
                ·
              </span>
              <Link href="/tags" className="inline-flex min-h-6 items-center py-1 text-primary hover:underline">
                按标签浏览
              </Link>
              <span className="text-border" aria-hidden>
                ·
              </span>
              <Link href={MARKETPLACE_CATEGORIES_PATH} className="inline-flex min-h-6 items-center py-1 text-primary hover:underline">
                插件分类
              </Link>
              <span className="text-border" aria-hidden>
                ·
              </span>
              <Link href="/scenes" className="inline-flex min-h-6 items-center py-1 text-primary hover:underline">
                场景工作流
              </Link>
              <span className="text-border" aria-hidden>
                ·
              </span>
              <Link href="/similar" className="inline-flex min-h-6 items-center py-1 text-primary hover:underline">
                平替与相似工具
              </Link>
            </nav>
          </header>

          {/* 分类页此前没有任何搜索入口，却在「翻不到更后面」的提示里让用户
              「用页内搜索」——指着一个不存在的控件。这里挂全站搜索面板：
              分类翻页有深度上限，搜索是唯一能真正找到长尾站点的路径。 */}
          <SearchPalette placeholder="没找到想要的？搜索全部站点（中文 / 拼音 / 语义）（按 / 快速搜索）" />

          {origin && indexable ? (
            // 根页的结构化数据列**子分类页**（它是目录，不是终点）；
            // 子叶全被门槛挡住时（存量站点直挂根的脏数据仍能让根达标）退回站点清单，
            // 免得整页只剩一个空 ItemList。
            isRootPage && related.length > 0 ? (
              <JsonLd
                data={categoryItemListLd(
                  origin,
                  related.map((c) => ({
                    slug: categoryUrlKey(c),
                    title: categoryDisplayName(c, categories ?? []),
                  })),
                  `${name}子分类`,
                )}
              />
            ) : (
              <JsonLd
                data={itemListLd(
                  origin,
                  sites.map((site) => ({ id: site.id, title: site.title })),
                  `${name}站点`,
                )}
              />
            )
          ) : null}

          {isDramaZone ? (
            <DramaCategoryBannerLazy
              totalSites={totalInCategory || sites.length}
              freeCount={freeDramaCount}
              platformCount={platformDramaCount}
            />
          ) : (
            /* 跨生态：精选技术视频推荐。移动端紧凑化（P0-2）：单行横排 + 减内边距，
               两张推广卡此前在 390 各占约 118px，是首屏 0 卡的主因之一；桌面保持原样。 */
            <div className="flex items-center justify-between gap-2 p-2.5 sm:gap-3 sm:p-3.5 rounded-xl border border-primary/20 bg-primary/5 text-xs text-foreground">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="hidden p-2 rounded-lg bg-primary/10 text-primary shrink-0 sm:block">
                  <MonitorPlay className="w-4 h-4" />
                </span>
                <div className="min-w-0">
                  <span className="font-semibold text-foreground block text-sm">想系统学习「{name}」？</span>
                  <span className="text-muted-foreground text-xs block truncate">
                    本站技术视频库收录高质量课程与实战，直达相关教学资源
                  </span>
                </div>
              </div>
              <Link
                href={`/videos?q=${encodeURIComponent(name)}`}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground font-medium hover:bg-primary/90 transition-colors shrink-0 text-xs shadow-2xs"
              >
                <span>查看精选视频</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>
          )}

          {/* P2-12：相关插件入口（在站点列表之上，不用拉到底部才看见）。
              relatedPlugin 有值时给一条按分类名映射的市场搜索/kind 链接
              （只映射已验证有命中的词）；无值时只给两个通用入口，不承诺结果数。 */}
          <section
            data-testid="category-related-plugins"
            aria-label="相关插件"
            className="flex flex-row items-center justify-between gap-2 p-2.5 sm:gap-3 sm:p-3.5 rounded-xl border border-primary/20 bg-primary/5 text-xs text-foreground"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="min-w-0">
                <span className="font-semibold text-foreground block text-sm truncate">
                  「{name}」也可以一键安装
                </span>
                <span className="text-muted-foreground text-xs block truncate sm:whitespace-normal">
                  插件市场有声明式网址包、工作台预设与主题扩展，无可执行代码
                </span>
              </span>
            </div>
            {/* 移动端首屏（P0-2）：动作列竖排贴右，卡高 94→~68；sm 起横排 */}
            <div className="flex flex-col items-end gap-1 shrink-0 sm:flex-row sm:flex-wrap sm:items-center sm:gap-3">
              {relatedPlugin && href ? (
                <Link
                  href={href}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground font-medium hover:bg-primary/90 transition-colors text-xs shadow-2xs"
                >
                  <span>在插件市场搜「{relatedPlugin.queryLabel}」</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              ) : null}
              <Link
                href={MARKETPLACE_CATEGORIES_PATH}
                className="text-primary hover:underline"
              >
                按分类浏览插件
              </Link>
            </div>
          </section>

          {/* 根分类专属：子分类快捷直达轨 */}
          {isRootPage && related.length > 0 && (
            <div className="space-y-2 pt-1 pb-1">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-muted-foreground">包含子分类目录 ({related.length})</span>
                <Link href="/category" className="inline-flex min-h-6 items-center py-1 text-xs text-primary hover:underline">查看全部分类</Link>
              </div>
              {/* 移动端子分类轨单行横滑（P0-2）：根分类子分类多时此前折 3–4 行 */}
              <div className="flex flex-nowrap gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [&>a]:shrink-0 [&>a]:whitespace-nowrap sm:flex-wrap sm:overflow-visible sm:pb-0">
                {related.map((sub) => (
                  <Link
                    key={sub.id}
                    href={categoryHref(sub)}
                    className="px-2.5 py-1 rounded-lg border border-border/70 bg-muted/30 text-xs text-foreground hover:bg-primary/10 hover:text-primary hover:border-primary/40 transition-colors flex items-center gap-1.5"
                  >
                    <span>{categoryDisplayName(sub, categories ?? [])}</span>
                    <span className="text-[10px] font-mono text-muted-foreground">
                      ({counts?.get(sub.id) ?? 0})
                    </span>
                  </Link>
                ))}
              </div>
            </div>
          )}

          {/* 分类内即时筛选：totalAcrossPages 是子树聚合计数（与页头
              「本分类共收录 X 个」同一口径）。之前这里传 res.total，但
              /api/search 从不返回 total（core 的 SearchResult 注释明言
              「叫 total 会误导，故用布尔」），恒为 null，FilterBar 里
              「本分类共 X 个，跨页请用全局检索」分支是死代码。 */}
          {sites.length > 0 && (
            <CategorySiteFilterBar
              totalCount={sites.length}
              categoryName={name}
              topTags={topTags}
              categorySlug={category ? categoryUrlKey(category) : null}
              totalAcrossPages={totalInCategory}
              subcategories={inPageSubcategories}
              isDrama={isDramaZone}
            />
          )}

          <ul id="category-sites-list" className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {sites.map((site, siteIndex) => (
              <li
                key={site.id}
                data-site-item=""
                data-index={siteIndex}
                data-trend-score={site.trendScore ?? 0}
                data-visit-count={site.visitCount ?? 0}
                data-category-id={site.categoryId ?? ''}
                data-title={site.title.toLowerCase()}
                data-desc={(site.description || '').toLowerCase()}
                data-url={(site.url || '').toLowerCase()}
                data-tags={(site.tags || []).join(TAG_ATTR_SEPARATOR).toLowerCase()}
              >
                <div className="group relative flex items-center justify-between gap-2 rounded-xl border border-border/70 p-2.5 hover:bg-muted/40 transition-colors">
                  <Link
                    href={`/site/${encodeURIComponent(site.id)}`}
                    prefetch={false}
                    className="flex items-center gap-3 min-w-0 flex-1 py-0.5"
                  >
                    {/* 行卡图标 24→32（同行设计 P0-5）：32×32 圆角 8 muted/40 底，favicon 24px 居中，
                        无图时首字母徽标 14px；行高由文字两行决定，图标盒不撑高行卡 */}
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted/40">
                      <SiteFavicon
                        title={site.title}
                        url={site.url}
                        icon={site.iconKey ?? undefined}
                        className="w-6 h-6 rounded-md object-contain"
                        monogramSizeClassName="text-sm"
                      />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 min-w-0">
                        <span className="text-sm font-medium text-foreground truncate group-hover:text-primary transition-colors">
                          {site.title}
                        </span>
                        {isDramaZone && site.tags?.includes('免费') ? (
                          <span className="shrink-0 px-1.5 py-0.2 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-medium">
                            免费看
                          </span>
                        ) : null}
                      </span>
                      {site.description ? (
                        <span className="block text-xs text-muted-foreground truncate">{site.description}</span>
                      ) : null}
                    </span>
                  </Link>
                  <div className="flex items-center gap-1 shrink-0">
                    {isDramaZone ? (
                      <WatchlistAddButtonLazy
                        platform={{
                          siteId: site.id,
                          title: site.title,
                          href: safeHref(site.url),
                          icon: site.iconKey ?? undefined,
                        }}
                        variant="light"
                      />
                    ) : null}
                    <SiteOutboundLink
                      siteId={site.id}
                      href={safeHref(site.url)}
                      title={site.title}
                      icon={site.iconKey ?? undefined}
                      rel={externalRel}
                      linkTitle={`新窗口直达 ${site.title} 官网`}
                      ariaLabel={`新窗口直达 ${site.title} 官网`}
                      className="p-1.5 rounded-lg text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors shrink-0 cursor-pointer"
                    >
                      <ExternalLink className="w-4 h-4" />
                    </SiteOutboundLink>
                  </div>
                </div>
              </li>
            ))}
          </ul>

          {sites.length === 0 ? (
            <p className="text-sm text-muted-foreground">本页暂无可展示的站点。</p>
          ) : null}

          {(requested > 1 || res?.hasMore) ? (
            <nav id="category-pagination" aria-label="分类分页" className="flex flex-wrap items-center gap-2 pt-2">
              {requested > 1 ? (
                <Link
                  href={categoryHref(urlKey, requested - 1)}
                  prefetch={false}
                  className="px-3 py-1.5 text-xs rounded-md border border-border/70 hover:bg-muted/50"
                >
                  上一页
                </Link>
              ) : null}
              {Array.from({ length: requested - from + 1 }, (_, i) => from + i).map((n) => (
                <Link
                  key={n}
                  href={categoryHref(urlKey, n)}
                  prefetch={false}
                  aria-current={n === requested ? 'page' : undefined}
                  className={
                    n === requested
                      ? 'px-3 py-1.5 text-xs rounded-md border border-primary bg-primary/10 text-primary font-semibold'
                      : 'px-3 py-1.5 text-xs rounded-md border border-border/70 hover:bg-muted/50'
                  }
                >
                  {n}
                </Link>
              ))}
              {res?.hasMore && requested < deepestPage ? (
                <Link
                  href={categoryHref(urlKey, requested + 1)}
                  prefetch={false}
                  className="px-3 py-1.5 text-xs rounded-md border border-border/70 hover:bg-muted/50"
                >
                  下一页
                </Link>
              ) : null}
            </nav>
          ) : null}

          {related.length > 0 ? (
            <section className="pt-2 space-y-2">
              <h2 className="text-sm font-semibold text-foreground">
                {isRootPage ? '子分类' : '同类分类'}
              </h2>
              <div className="flex flex-wrap gap-2">
                {related.map((item) => (
                  <Link
                    key={item.id}
                    href={categoryHref(item)}
                    prefetch={false}
                    className="px-2.5 py-1 rounded-full border border-border/70 text-xs text-muted-foreground hover:text-primary hover:border-primary/40 transition-colors"
                  >
                    {categoryDisplayName(item, categories ?? [])}
                  </Link>
                ))}
              </div>
            </section>
          ) : null}

          {/* P16：管理后台 curated 的相关类目（SKOS:related 跨树关联）。
              与上面层级推导的「子分类 / 同类分类」不同源，分开展示；
              空（没填、被过滤完、中枢抖动）时整段不渲染，不留空标题。 */}
          {curatedRelated.length > 0 ? (
            <section className="pt-2 space-y-2">
              <h2 className="text-sm font-semibold text-foreground">相关类目</h2>
              <div className="flex flex-wrap gap-2">
                {curatedRelated.map((item) => (
                  <Link
                    key={item.id}
                    href={categoryHref(item)}
                    prefetch={false}
                    className="px-2.5 py-1 rounded-full border border-border/70 text-xs text-muted-foreground hover:text-primary hover:border-primary/40 transition-colors"
                  >
                    {categoryDisplayName(item, categories ?? [])}
                  </Link>
                ))}
              </div>
            </section>
          ) : null}

          {topTags.length > 0 ? (
            <section className="pt-2 space-y-2">
              <h2 className="text-sm font-semibold text-foreground">相关标签</h2>
              <div className="flex flex-wrap gap-2">
                {topTags.map(([tag, count]) => (
                  <Link
                    key={tag}
                    href={`/tags/${encodeURIComponent(tagSlug(tag))}`}
                    className="px-2.5 py-1 rounded-full border border-border/70 text-xs text-muted-foreground hover:text-primary hover:border-primary/40 transition-colors"
                  >
                    #{tag} <span className="font-mono">{count}</span>
                  </Link>
                ))}
              </div>
            </section>
          ) : null}

          {/* 分类介绍与 FAQ（2026-12-15 · 同行 SEO 研究落地）：
              目录站分类页的默认形态是「只有站点名列表」，属典型薄内容。
              这里补 2–3 段基于真实数字的介绍 + 3 条 FAQ，全部 SSR 输出。
              不挂 FAQPage 富摘要标记——Google 2026-05-07 已停用，写了也不显示。 */}
          {introParagraphs.length > 0 ? (
            <section aria-labelledby="category-about-title" className="space-y-3 border-t border-border/60 pt-3">
              <h2 id="category-about-title" className="text-sm font-semibold text-foreground">
                关于「{name}」
              </h2>
              <div className="space-y-2 text-sm leading-6 text-muted-foreground">
                {introParagraphs.map((paragraph) => (
                  <p key={paragraph}>{paragraph}</p>
                ))}
              </div>
              {faqs.length > 0 ? (
                <div className="space-y-2">
                  <h3 className="text-sm font-semibold text-foreground">常见问题</h3>
                  {faqs.map((faq) => (
                    <details key={faq.question} className="rounded-lg border border-border/60 px-3 py-2">
                      <summary className="cursor-pointer text-sm font-medium text-foreground">
                        {faq.question}
                      </summary>
                      <p className="mt-1.5 text-sm leading-6 text-muted-foreground">{faq.answer}</p>
                    </details>
                  ))}
                </div>
              ) : null}
            </section>
          ) : null}
        </div>
      </Container>
      <Footer />
    </>
  )
}
