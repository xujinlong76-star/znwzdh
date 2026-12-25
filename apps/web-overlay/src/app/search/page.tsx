import { Suspense } from 'react'
import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { loadSearchPage } from '@/lib/server/search'
import {
  filterSearchFacetGroups,
  normalizeSearchCategory,
  normalizeSearchFacets,
  normalizeSearchLang,
  normalizeSearchPage,
  normalizeSearchQuery,
  normalizeSearchRegion,
  normalizeSearchTag,
  overLimitSearchPage,
  searchHref,
} from '@/lib/search-page'
import { hubGet } from '@/lib/server/hub'
import { categoryDisplayName, loadCategories, type HubCategory } from '@/lib/server/categories'
import type { FacetGroup } from '@/components/search-facet-bar'
import { readSiteSettings } from '@/lib/site-config-source'
import { externalLinkRelAttr } from '@/lib/site-settings'
import { pageShareMetadata } from '@/lib/seo/metadata'
import type { HubSite } from '@/lib/navhub-api/types';
import { SearchResults } from './search-results'

type RankHit = { site: HubSite }

/**
 * U-183：分类 slug/id → 中文展示名。按 id 或 slug 在类目表里匹配，命中则
 * 用 categoryDisplayName（同名标题带「父 · 子」消歧）；未命中或取数失败
 * （categories 为 null）退回 slug 原样，不阻塞渲染。
 */
function resolveCategoryName(category: string, categories: HubCategory[] | null): string {
  const hit = categories?.find((c) => c.id === category || c.slug === category)
  return hit && categories ? categoryDisplayName(hit, categories) : category
}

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
// Cache Components：段级 dynamic 已移除，未缓存数据本就于请求时运行。

interface SearchPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

/**
 * 搜索页元信息：标题与描述按查询词 / 标签 / 分类合成（截断防长串）。
 *
 * 数据来源：URL 参数 + loadCategories（分类中文名）；搜索结果页不收录。
 */
export async function generateMetadata({ searchParams }: SearchPageProps): Promise<Metadata> {
  const sp = await searchParams
  const q = normalizeSearchQuery(sp.q)
  const tag = normalizeSearchTag(sp.tag)
  const category = normalizeSearchCategory(sp.category)
  // U-183：纯分类页的标题/描述也要看得见作用域（否则退回通用「搜索站点」）。
  // loadCategories 带 3600s 服务端缓存，与分类页/站点页同口径；仅 category 非空时调用。
  const lang = normalizeSearchLang(sp.lang)
  const isEn = lang === 'en'
  const categoryName = category
    ? resolveCategoryName(category, await loadCategories(3600))
    : null
  // 查询词进标题前先截断：不把用户输入的长串原样铺到浏览器标签/分享卡里
  const title = isEn
    ? q
      ? `Search: ${q.slice(0, 40)}`
      : tag
        ? `Tag: ${tag.slice(0, 40)}`
        : category
          ? `Category: ${(categoryName ?? category).slice(0, 40)}`
          : 'International Search'
    : q
      ? `搜索：${q.slice(0, 40)}`
      : tag
        ? `标签：${tag.slice(0, 40)}`
        : category
          ? `分类：${(categoryName ?? category).slice(0, 40)}`
          : '搜索站点'
  const description = isEn
    ? q
      ? `International-priority search results for "${q.slice(0, 60)}" across listed sites.`
      : tag
        ? `Browse listed sites tagged "${tag.slice(0, 40)}" with international priority.`
        : category
          ? `Browse listed sites in "${(categoryName ?? category).slice(0, 40)}" with international priority.`
          : 'Search listed websites with international and English priority.'
    : q
      ? `站内检索“${q.slice(0, 60)}”的匹配站点${tag ? `，限标签「${tag.slice(0, 40)}」` : ''}，支持中文、拼音与语义检索。`
      : tag
        ? `浏览标签「${tag.slice(0, 40)}」下的全部收录站点。`
        : category
          ? `浏览分类「${(categoryName ?? category).slice(0, 40)}」下的全部收录站点。`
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
    // 分享卡（#844）：此前无 openGraph/twitter，根 layout OG 无 url，
    // 分享卡缺 og:url、查询词标题进不了卡。经工厂补齐同源
    // title/description；og:url 归一 '/search' 与 canonical 同口径，
    // 不把 q/tag/category 参数变体分裂成多个分享归因地址。
    ...(await pageShareMetadata({
      url: '/search',
      title,
      description,
      ...(isEn ? { locale: 'en_US' } : {}),
    })),
  }
}

/**
 * 搜索服务端页：解析查询参数，并行取结果、分面、热榜与热词。
 *
 * 数据来源：loadSearchPage（检索）+ /api/facets + /api/rank/trending + /api/search/hotwords。
 */
export default function SearchPage({ searchParams }: SearchPageProps) {
  return (
    <Suspense fallback={null}>
      <SearchBody searchParams={searchParams} />
    </Suspense>
  )
}

async function SearchBody({ searchParams }: SearchPageProps) {
  const sp = await searchParams
  const q = normalizeSearchQuery(sp.q)
  const page = normalizeSearchPage(sp.page)
  const tag = normalizeSearchTag(sp.tag)
  const category = normalizeSearchCategory(sp.category)
  const facets = normalizeSearchFacets(sp)
  const rawRegion = normalizeSearchRegion(sp.region)
  const rawLang = normalizeSearchLang(sp.lang)
  // INT-09 中英试点默认：未显式传参时默认中文国内优先（CN+zh）；
  // /en 入口或显式 lang=en 时默认全球国际优先（GLOBAL+en）。
  const effectiveLang: 'zh' | 'en' = rawLang ?? 'zh'
  const effectiveRegion: string = rawRegion ?? (effectiveLang === 'en' ? 'GLOBAL' : 'CN')
  // nocorrect=1：纠正横幅「不是这个？搜原来的」回退——原样透传给中枢，
  // 关掉自动纠正，只走 didYouMean 建议。
  const nocorrect = sp.nocorrect === '1' || (Array.isArray(sp.nocorrect) && sp.nocorrect[0] === '1')
  // U-189：超限页码服务端 redirect 到归一化 URL，地址栏与内容不再脱节。
  // 目标页码恒为 searchMaxPage()，是不动点，最多一跳（见 lib/search-page.ts 的 overLimitSearchPage 注释）。
  const overLimit = overLimitSearchPage(sp.page)
  if (overLimit !== null) {
    redirect(searchHref({ q, page: overLimit, tag, category, facets, nocorrect, region: rawRegion, lang: rawLang }))
  }
  const hasFilter = Boolean(q || tag || category || Object.keys(facets).length > 0 || rawLang === 'en')
  // 分面爬取防御小步 4①：原始 URL 带 f_ 参数、归一化后却无任何有效筛选
  // （全是未知轴/未知值被白名单丢弃）且无 q/tag/category 时短路——不打
  // /api/search 主检索、也不取热词，直出真实空态（result=null，不伪造
  // 命中）；捏造组合 URL 由此折叠成同一廉价空态。无参正常浏览（取热词）
  // 与合法筛选行为不变，q/tag/category 在场时不短路。分面分布仍取
  // （60s Data Cache）保留分面栏供用户改选合法筛选。
  const facetShortCircuit =
    !hasFilter && Object.keys(sp).some((key) => key.startsWith('f_'))

  const [{ result, failed, unavailable, plugins }, facetGroups, trending, categories, hotwordsData] = await Promise.all([
    hasFilter
      ? loadSearchPage(q, page, tag, { category, facets, nocorrect, region: effectiveRegion, lang: effectiveLang })
      : Promise.resolve({ result: null, failed: false, unavailable: [], plugins: null }),
    // 分面分布按当前作用域统计：分类内只统计该分类，避免给出「点了一定空」的选项。
    // 取数失败返回 null → 整块不渲染，不阻塞结果。
    hubGet<{ facets?: FacetGroup[] }>(
      '/api/facets' + (category ? '?categoryId=' + encodeURIComponent(category) : ''),
      60,
    ),
    // 零结果救援的「今日热榜」：与 /hot 页同一榜单（/api/rank/trending，60s 缓存）。
    // 只在有筛选条件时取——空搜索页不渲染零结果区，取了也是浪费一次中枢往返；
    // 取数失败（null）时推荐区整块不渲染，零结果页退回原有出口。
    hasFilter
      ? hubGet<{ hits: RankHit[] }>('/api/rank/trending?limit=6', 60)
      : Promise.resolve(null),
    // U-183：分类中文名与上面三路并行取（仅 category 非空时调用，3600s 缓存）。
    category ? loadCategories(3600) : Promise.resolve(null),
    // W4-0622-1 收尾③：空搜索页的热词 chips（GET /api/search/hotwords，60s 缓存，
    // 与零结果页 popular 同口径）。只在无筛选时取——有筛选的页不渲染空态，
    // 取了也是浪费一次中枢往返；取数失败（null）时热词区整块不渲染。
    // 小步 4① 短路态（捏造 f_ 参数）同样不取：空态不带热词 chips。
    hasFilter || facetShortCircuit
      ? Promise.resolve(null)
      : hubGet<{ hotwords?: string[] }>('/api/search/hotwords', 60),
  ])
  const categoryName = category ? resolveCategoryName(category, categories) : null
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
      categoryName={categoryName}
      facets={facets}
      // 数据层按参数白名单过滤非受控轴/值：渲染出的可点选项点选后必生效，
      // 不留死点击（/api/facets 会推出非受控候选与动态扩展轴）。
      facetGroups={filterSearchFacetGroups(facetGroups?.facets ?? null)}
      result={result}
      failed={failed}
      unavailable={unavailable}
      plugins={plugins}
      recommended={recommended}
      hotwords={hotwordsData?.hotwords ?? []}
      externalRel={externalRel}
      region={effectiveRegion}
      lang={effectiveLang}
    />
  )
}
