import type { Metadata } from 'next'
import { cookies } from 'next/headers'
import { loadSearchPage } from '@/lib/server/search'
import { loadCategories } from '@/lib/server/categories'
import {
  normalizeSearchCategory,
  normalizeSearchFacets,
  normalizeSearchPage,
  normalizeSearchQuery,
  normalizeSearchTag,
} from '@/lib/search-page'
import { hubGet } from '@/lib/server/hub'
import type { FacetGroup } from '@/components/search-facet-bar'
import { readSiteSettings } from '@/lib/site-config-source'
import { externalLinkRelAttr } from '@/lib/site-settings'
import type { HubSite } from '@/lib/navhub-api'
import { SearchResults } from './search-results'

type RankHit = { site: HubSite }

/**
 * 全站搜索结果页（可分享 / 可回退的 URL 状态）。
 *
 * 背景：搜索此前只有客户端浮层（SearchPalette），结果不可分享、不可回退；
 * /me/history 的「再次搜索」链到 `/?q=`，没有任何页面消费这个参数。
 * 这一页把 q/page 放进 URL，服务端直出结果，浮层与历史页都指向这里。
 *
 * 索引口径：搜索结果一律 noindex,follow（与 /marketplace 筛选视图同口径）。
 * 结果随查询词与数据随时变化，收进索引只会制造重复且很快过期的页面；
 * follow 保留，让结果行里的 /site/{id} 详情页仍有内链权重。
 * 页面**不进 sitemap**，robots.txt 也**刻意不 Disallow**——禁抓会让爬虫
 * 读不到这里的 noindex。
 */
export const dynamic = 'force-dynamic'

interface SearchPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

export async function generateMetadata({ searchParams }: SearchPageProps): Promise<Metadata> {
  const sp = await searchParams
  const q = normalizeSearchQuery(sp.q)
  const tag = normalizeSearchTag(sp.tag)
  // 查询词进标题前先截断：不把用户输入的长串原样铺到浏览器标签/分享卡里
  const title = q
    ? `搜索：${q.slice(0, 40)}`
    : tag
      ? `标签：${tag.slice(0, 40)}`
      : '搜索站点'
  const description = q
    ? `站内检索“${q.slice(0, 60)}”的匹配站点${tag ? `，限标签「${tag.slice(0, 40)}」` : ''}，支持中文、拼音与语义检索。`
    : tag
      ? `浏览标签「${tag.slice(0, 40)}」下的全部收录站点。`
      : '按关键词检索站内收录的全部站点，支持中文、拼音与语义检索。'

  // 显式写 `title:` / `description:`（不用对象简写）：
  // test/route-titles.test.ts 靠正则识别标题来源，简写会被判定成「这个路由没有标题」。
  return {
    title: title,
    description: description,
    robots: { index: false, follow: true },
    // 自指 canonical 收敛 q/page/tag 参数变体：noindex 已挡住收录，
    // canonical 进一步保证抓取预算不被同页不同参数的 URL 分裂。
    alternates: { canonical: '/search' },
  }
}

export default async function SearchPage({ searchParams }: SearchPageProps) {
  const sp = await searchParams
  const q = normalizeSearchQuery(sp.q)
  const page = normalizeSearchPage(sp.page)
  const tag = normalizeSearchTag(sp.tag)
  const category = normalizeSearchCategory(sp.category)
  const facets = normalizeSearchFacets(sp)
  // 本机搜索历史开关：服务端直出读不到 localStorage，读同步 cookie；
  // 没 cookie 时不传，服务端按云端设置/默认值处理。
  const historyCookie = (await cookies()).get('navhub_search_history')?.value
  const searchHistoryEnabled =
    historyCookie === '0' ? false : historyCookie === '1' ? true : undefined
  const hasFilter = q || tag || category || Object.keys(facets).length > 0

  // /api/facets 的作用域参数：查询词 + 标签 + 分类（A2：缺 q 时分面是全库数）
  const facetParams = new URLSearchParams()
  if (q) facetParams.set('q', q)
  if (tag) facetParams.set('tag', tag)
  if (category) facetParams.set('categoryId', category)
  const facetQuery = facetParams.size > 0 ? `?${facetParams.toString()}` : ''

  const [{ result, failed, unavailable }, facetGroups, trending, categories] = await Promise.all([
    hasFilter
      ? loadSearchPage(q, page, tag, { category, facets, searchHistoryEnabled })
      : Promise.resolve({ result: null, failed: false, unavailable: [] }),
    // 分面分布按当前作用域统计：分类内只统计该分类，避免给出「点了一定空」的选项。
    // A2：查询词/标签也一并传过去，分面计数取查询交集而非全库数（q=AI 时「开源」
    // 曾显示全库 484 条，与结果总数对不上）。
    // 取数失败返回 null → 整块不渲染，不阻塞结果。
    hubGet<{ facets?: FacetGroup[] }>(
      '/api/facets' + facetQuery,
      60,
    ),
    // 零结果救援的「为你推荐」：与 /hot 页同一榜单（/api/rank/trending，60s 缓存）。
    // 只在有筛选条件时取——空搜索页不渲染零结果区，取了也是浪费一次中枢往返；
    // 取数失败（null）时推荐区整块不渲染，零结果页退回原有出口。
    hasFilter
      ? hubGet<{ hits: RankHit[] }>('/api/rank/trending?limit=6', 60)
      : Promise.resolve(null),
    // 页头范围 chip 要显示分类中文名而不是 slug：类目表与分类页同一来源，
    // 60s 缓存；取不到时视图回落到 slug 原值，不阻塞结果。
    category ? loadCategories(60) : Promise.resolve(null),
  ])
  const categoryTitle = category
    ? (categories?.find((c) => c.slug === category || c.id === category)?.title ?? null)
    : null
  const recommended = (trending?.hits ?? [])
    .map((h) => h.site)
    .filter((s): s is HubSite => Boolean(s))
  // 外链权重策略与首页卡片同源（站点级设置，缺省 nofollow）；readSiteSettings 有进程内缓存。
  const externalRel = externalLinkRelAttr((await readSiteSettings()).navigation.externalLinkRel)

  return (
    <SearchResults
      q={q}
      page={page}
      tag={tag}
      category={category}
      categoryTitle={categoryTitle}
      facets={facets}
      facetGroups={facetGroups?.facets ?? null}
      result={result}
      failed={failed}
      unavailable={unavailable}
      recommended={recommended}
      externalRel={externalRel}
    />
  )
}
