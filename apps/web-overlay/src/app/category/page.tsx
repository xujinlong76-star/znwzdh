import type { Metadata } from 'next'
import { cacheLife, cacheTag } from 'next/cache'
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import { homeCacheLife } from '@/lib/server/home-cache-life'
import { PageShell, PageHeader } from '@/components/page-shell'
import { Footer } from '@/components/footer'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { JsonLd } from '@/components/json-ld'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import { categoryItemListLd } from '@/lib/seo/json-ld'
import { descendantSiteCounts } from '@/lib/seo/category-totals'
import { categoryHref, categoryUrlKey, isHiddenCategory } from '@/lib/seo/category-url'
import { MIN_SITES_FOR_CATEGORY_INDEX } from '@/lib/seo/thresholds'
import {
  categoryDisplayName,
  loadActiveCategoryCounts,
  loadCategories,
  type HubCategory,
} from '@/lib/server/categories'
import {
  CategoryIndexFilterableList,
  type FormattedCategoryGroup,
} from '@/components/category-index-filterable-list'

/**
 * 分类总览：一级根分组 + 子分类列表（方案 P4-4）。
 *
 * 只列「子树存活站点 ≥ MIN_SITES_FOR_CATEGORY_INDEX」的类目——分类详情页对未达标
 * 分类直接 notFound()（方案 §3.1），这里若照单全收会制造成片死链。
 * 计数一律用 `descendantSiteCounts` 聚合后的值：站点只挂叶子，一级根在原始计数里
 * 恒为 0，而根页恰恰是新树的主导航层。
 *
 * 折叠用原生 `<details>`（无 JS，链接照样进 SSR HTML 被爬到）：215 个叶子平铺会把
 * 18 个一级分类挤出首屏；第一个分类默认展开，避免整页只剩一排标题。
 * 顺序按权威树 `sort`，不按站点数降序——总览页每天换位置，用户找不到老入口。
 */

// 300s：本页只负责「哪些类目值得给入口」，而详情页的达标判定按 60s 的
// active 搜索结果执行。整页缓存若拿 3600s，巡检把某类目打到 12 站以下后，
// 总览页会在最长 1 小时内继续链向一个已经 404 的详情页。
// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

/** 权威树展示序：根 sort 1–18、叶 sort 1–14；0/缺失是脏行，沉到末尾而不是抢首位 */
function treeRank(c: HubCategory): number {
  return c.sort && c.sort > 0 ? c.sort : Number.MAX_SAFE_INTEGER
}

interface CategoryGroup {
  root: HubCategory
  rootCount: number
  leaves: Array<{ category: HubCategory; count: number }>
}

// 把分类树按一级根分组，只保留达标（站点数够）的根与子叶
function buildGroups(categories: HubCategory[], counts: Map<string, number>): CategoryGroup[] {
  const leavesByParent = new Map<string, HubCategory[]>()
  for (const c of categories) {
    if (!c.parentId || c.enabled === false) continue
    const bucket = leavesByParent.get(c.parentId)
    if (bucket) bucket.push(c)
    else leavesByParent.set(c.parentId, [c])
  }

  const groups: CategoryGroup[] = []
  for (const root of categories) {
    // 「未分类」是归类失败的兜底桶，不是可浏览入口：列进总览等于承认树有洞
    if (root.parentId || root.enabled === false || isHiddenCategory(root)) continue
    const rootCount = counts.get(root.id) ?? 0
    // 根不达标 ⇒ 它的每个子叶也不达标（子树计数 ≥ 单个子叶），整组一起消失
    if (rootCount < MIN_SITES_FOR_CATEGORY_INDEX) continue
    const leaves = (leavesByParent.get(root.id) ?? [])
      .map((category) => ({ category, count: counts.get(category.id) ?? 0 }))
      .filter((l) => l.count >= MIN_SITES_FOR_CATEGORY_INDEX)
      .sort(
        (a, b) =>
          treeRank(a.category) - treeRank(b.category) ||
          b.count - a.count ||
          a.category.title.localeCompare(b.category.title, 'zh-CN'),
      )
    groups.push({ root, rootCount, leaves })
  }
  return groups.sort((a, b) => treeRank(a.root) - treeRank(b.root) || b.rootCount - a.rootCount)
}

/**
 * 分类总览元数据：仅列收录站点达标的分类。
 */
export async function generateMetadata(): Promise<Metadata> {
  // 与页面同取数（'use cache' 同档共享）：分类/计数取不到或无达标分组时
  // 页面只剩「暂时不可用」空壳，noindex,follow 不收录（与 /brief 同口径）。
  const [categories, rawCounts] = await loadCategoryIndexData()
  const counts = descendantSiteCounts(categories ?? [], rawCounts)
  const hasGroups = Boolean(categories && counts && buildGroups(categories, counts).length > 0)
  const title = '分类总览'
  const description = `按分类浏览全部站点：一级分类分组、子分类可展开。仅列出收录站点不少于 ${MIN_SITES_FOR_CATEGORY_INDEX} 个的分类，避免薄内容空页。`
  return {
    title,
    description,
    alternates: { canonical: '/category' },
    ...(!hasGroups ? { robots: { index: false, follow: true } } : {}),
    ...(await pageShareMetadata({ url: '/category', title, description })),
  }
}

/**
 * 分类总览页：一级分类分组、子分类可展开。
 * 数据来自 loadCategories 与 loadActiveCategoryCounts。
 */
async function loadCategoryIndexData() {
  'use cache'
  // Cache Components 要求预渲染期的上游取数位于显式缓存作用域；
  // 与首页目录带同一缓存档位，并由中枢写操作通过 HUB_CACHE_TAG 失效。
  cacheTag(HUB_CACHE_TAG)
  const data = await Promise.all([loadCategories(300), loadActiveCategoryCounts(60)])
  // 失败结果短命（与首页 homeCacheLife 同口径），不把 noindex 降级壳长缓存。
  cacheLife(homeCacheLife(!data[0] || !data[1]))
  return data
}

export default async function CategoryIndexPage() {
  const [categories, rawCounts] = await loadCategoryIndexData()
  const counts = descendantSiteCounts(categories ?? [], rawCounts)
  const groups = categories && counts ? buildGroups(categories, counts) : []
  const leafTotal = groups.reduce((n, g) => n + g.leaves.length, 0)
  // ItemList 的绝对 URL 只认配置口径 origin（NAVHUB_SITE_URL，生产为 www）；
  // 缺失时不输出，不读请求头取 origin——那会把静态路由拖成动态渲染。
  const origin = configuredSiteOrigin()

  const formattedGroups: FormattedCategoryGroup[] = groups.map(({ root, rootCount, leaves }) => ({
    id: root.id,
    title: categoryDisplayName(root, categories ?? []),
    href: categoryHref(root),
    rootCount,
    leaves: leaves.map(({ category, count }) => ({
      id: category.id,
      title: categoryDisplayName(category, categories ?? []),
      href: categoryHref(category),
      description: category.description ?? null,
      count,
    })),
  }))

  return (
    <>
      <PageShell as="main" id="main-content" width="doc">
        {/* 无达标分组态 metadata 为 noindex：可见面包屑保留，BreadcrumbList
            同步关闭（与 generateMetadata 的 hasGroups 同一判定） */}
        <Breadcrumbs
          jsonLd={groups.length > 0}
          items={[
            { label: '首页', path: '/' },
            { label: '分类总览', path: '/category' },
          ]}
        />
        {origin && groups.length > 0 ? (
          // 总览页的结构身份是目录：ItemList 只列一级根（与可见 DOM 同源同序），
          // 叶子由根页的 ItemList 继续列，形成 /category→根→叶→站点 发现链；
          // 叶子全列会超 MAX_ITEM_LIST 截断失真。降级/空分组时不输出空清单。
          <JsonLd
            data={categoryItemListLd(
              origin,
              groups.map(({ root }) => ({
                slug: categoryUrlKey(root),
                title: categoryDisplayName(root, categories ?? []),
              })),
              '分类总览',
            )}
          />
        ) : null}
        <PageHeader
          title="分类总览"
          description={
            counts
              ? `共 ${groups.length} 个一级分类、${leafTotal} 个子分类收录了 ${MIN_SITES_FOR_CATEGORY_INDEX} 个以上站点。点一级分类进它的聚合页，点子分类看对应站点列表。`
              : '分类数据暂时不可用，请稍后重试。'
          }
          links={[
            { href: '/sites', label: '全部站点目录' },
            { href: '/tags', label: '按标签浏览' },
          ]}
        />

        {formattedGroups.length === 0 ? (
          <p className="text-sm text-muted-foreground">暂无可展示的分类。</p>
        ) : (
          <CategoryIndexFilterableList
            groups={formattedGroups}
            totalLeaves={leafTotal}
          />
        )}
      </PageShell>
      <Footer />
    </>
  )
}
