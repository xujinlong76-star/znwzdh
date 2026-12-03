import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { loadSearchPage } from '@/lib/server/search'
import {
  normalizeSearchCategory,
  normalizeSearchFacets,
  normalizeSearchPage,
  normalizeSearchQuery,
  normalizeSearchTag,
  overLimitSearchPage,
  searchHref,
} from '@/lib/search-page'
import { hubGet } from '@/lib/server/hub'
import { categoryDisplayName, loadCategories, type HubCategory } from '@/lib/server/categories'
import type { FacetGroup } from '@/components/search-facet-bar'
import { readSiteSettings } from '@/lib/site-config-source'
import { externalLinkRelAttr } from '@/lib/site-settings'
import type { HubSite } from '@/lib/navhub-api'
import { QUIZ_RULES } from '@/lib/find-site-quiz'
import { SearchResults, type FindSiteQuizContext } from './search-results'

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
export const dynamic = 'force-dynamic'

interface SearchPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

export async function generateMetadata({ searchParams }: SearchPageProps): Promise<Metadata> {
  const sp = await searchParams
  const q = normalizeSearchQuery(sp.q)
  const tag = normalizeSearchTag(sp.tag)
  const category = normalizeSearchCategory(sp.category)
  // U-183：纯分类页的标题/描述也要看得见作用域（否则退回通用「搜索站点」）。
  // loadCategories 带 3600s 服务端缓存，与分类页/站点页同口径；仅 category 非空时调用。
  const categoryName = category
    ? resolveCategoryName(category, await loadCategories(3600))
    : null
  // 查询词进标题前先截断：不把用户输入的长串原样铺到浏览器标签/分享卡里
  const title = q
    ? `搜索：${q.slice(0, 40)}`
    : tag
      ? `标签：${tag.slice(0, 40)}`
      : category
        ? `分类：${(categoryName ?? category).slice(0, 40)}`
        : '搜索站点'
  const description = q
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
  }
}

export default async function SearchPage({ searchParams }: SearchPageProps) {
  const sp = await searchParams
  const q = normalizeSearchQuery(sp.q)
  const page = normalizeSearchPage(sp.page)
  const tag = normalizeSearchTag(sp.tag)
  const category = normalizeSearchCategory(sp.category)
  const facets = normalizeSearchFacets(sp)
  // nocorrect=1：纠正横幅「不是这个？搜原来的」回退——原样透传给中枢，
  // 关掉自动纠正，只走 didYouMean 建议。
  const nocorrect = sp.nocorrect === '1' || (Array.isArray(sp.nocorrect) && sp.nocorrect[0] === '1')
  // U-189：超限页码服务端 redirect 到归一化 URL，地址栏与内容不再脱节。
  // 目标页码恒为 searchMaxPage()，是不动点，最多一跳（见 lib/search-page.ts 的 overLimitSearchPage 注释）。
  const overLimit = overLimitSearchPage(sp.page)
  if (overLimit !== null) {
    redirect(searchHref({ q, page: overLimit, tag, category, facets, nocorrect }))
  }
  const hasFilter = q || tag || category || Object.keys(facets).length > 0
  // P20 找站问卷 v1：问卷跳转带 quiz=free-novel（W1 计划 §3.3 定稿参数名，
  // 与 W4 的 quizResultHref / QUIZ_SCENE_ID 一致），page.tsx 据此组装 quiz
  // prop 交给 SearchResults 渲染横幅。W4 文件已落盘（本轮复核，见下）。
  const quizParam = sp.quiz === 'free-novel' || (Array.isArray(sp.quiz) && sp.quiz[0] === 'free-novel')
  // 隐藏成本行只接 freemium/paid 注记：规则表 hiddenCosts 是 5 站映射注记，
  // 现阶段 5 条全为 free（番茄/七猫/Gutenberg/Archive/Open Library），按任务
  // 口径 free 站不渲染该行，故当前为空；Tier B 分层补 freemium 条目后自动接通。
  // Q2/Q3 答案不进 URL（W4：结果页客户端二次过滤），ruleIds/emptyReason
  // 服务端无法还原，暂为空；Q2 空态原因待客户端过滤接通后由调用方传入。
  // 注意：W4 的 QUIZ_PRICING_PROVENANCE 常量含「核实于」，与任务口径（日期一律
  // 写「记录更新于」）冲突，横幅不用该常量，见 search-results.tsx 的 QuizBanner。
  const quiz: FindSiteQuizContext | undefined = quizParam
    ? {
        ruleIds: [],
        hiddenCosts: QUIZ_RULES.hiddenCosts
          .filter((entry) => entry.pricing === 'freemium' || entry.pricing === 'paid')
          .map((entry) => ({ siteId: entry.siteId, label: entry.label, detail: entry.detail })),
        emptyReason: null,
      }
    : undefined

  const [{ result, failed, unavailable, plugins }, facetGroups, trending, categories, hotwordsData] = await Promise.all([
    hasFilter
      ? loadSearchPage(q, page, tag, { category, facets, nocorrect })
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
    hasFilter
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
      facetGroups={facetGroups?.facets ?? null}
      result={result}
      failed={failed}
      unavailable={unavailable}
      plugins={plugins}
      recommended={recommended}
      hotwords={hotwordsData?.hotwords ?? []}
      externalRel={externalRel}
      quiz={quiz}
    />
  )
}
