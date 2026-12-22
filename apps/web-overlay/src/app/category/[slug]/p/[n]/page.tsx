import type { Metadata } from 'next'
import { notFound, permanentRedirect } from 'next/navigation'

// A-03 v2：阻塞渲染（instant=false）让元数据与跳转在首字节前定型；
// 真 404 状态码由 proxy 存在性闸承担（lib/detail-gate.ts），页面级
// notFound() 只作 noindex 兜底。connection() 已证伪并禁用（会把路由
// 打回 PPR resume 流式壳，静态壳先刷 200）。
export const instant = false
import { safeDecodeParam } from '@/lib/server/route-params'
import { pageShareMetadata, loadCurrentYear } from '@/lib/seo/metadata'
import { ogImageUrl } from '@/lib/seo/og-text'
import { categoryAliasRedirect, categoryHref, isHiddenCategory } from '@/lib/seo/category-url'
import { categoryPageHasSites, categoryPageOffsetIsReachable } from '@/lib/seo/category-pagination'
import { parsePageSegment } from '@/lib/seo/page-segment'
import { loadCategories } from '@/lib/server/categories'
import { categoryMetaTitle } from '@/lib/seo/site-description'
import {
  CategoryBoard,
  PAGE_SIZE,
  categoryPageName,
  categoryPageTotal,
  categoryPageUrlKey,
  loadCategoryPage,
} from '../../category-board'

/**
 * 分类 hub 第 2 页起（`/category/{slug}/p/{n}`，服务端页面）。
 *
 * 从 `?page=N` 拆出来只有一个原因：这条路由带 `revalidate` +
 * `generateStaticParams`，签名里出现 `searchParams` 会让未预渲染的 slug 在按需
 * 生成时直接抛 `DYNAMIC_SERVER_USAGE`（生产构建实测 500）。取数与视图跟第 1 页
 * 共用 `../../category-board.tsx`，这里只负责页码的解析、归一与索引口径。
 *
 * 索引口径（方案 §3.1 / §4）：
 * - `n === 1` 永久回指 `/category/{slug}`，同一内容不留两个 URL；
 * - 页 ≥2 `noindex, follow` + canonical 自指（不回指第 1 页），
 *   否则第 2 页的站点永远不会被单独收录；
 * - 中枢失败（degraded）时同样 noindex（2026-12-17 修正，#844）：本页
 *   正常态本就 noindex，降级时去掉 noindex 不是「防降档」而是把空壳
 *   分页在故障期新放进索引，与本口径及 JSON-LD 的 p≥2 不可索引矛盾。
 */

// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

/** 动态段要进入按需 ISR，必须有 generateStaticParams；空数组 = 全部首次请求时生成 */
export async function generateStaticParams() {
  // Cache Components 下 generateStaticParams 返回空数组会报错：取到数据时返回 1 个真实参数预渲染，未列路径仍请求时生成；取不到数据时返回哨兵参数（页面对不存在的条目走 notFound，预渲染出一份 404 壳供构建校验）。
  const categories = await loadCategories(3600)
  const first = categories?.find((c) => c?.slug)
  return [{ slug: first?.slug ?? '__cc-prerender__', n: '2' }]
}

type PageProps = {
  params: Promise<{ slug: string; n: string }>
}

// 解析深分页参数并取数：页码越界、分类不存在或无站点时 404
async function resolve(ref: string, n: number) {
  const safeRef = safeDecodeParam(ref)
  if (!safeRef) notFound()
  // 深页码先过「请求本身成不成立」这道闸：中枢 /api/search 浏览模式 offset
  // 上限是 10000，PAGE_SIZE=60 时第 168 页起一定被 zod 挡成 400，hubGet 再
  // 把 4xx 归为 null。这种页不是「上游抖动」，是根本不存在的页 —— 无论计数
  // 取不取得到都必须 404，否则 /p/168、/p/9999 会渲染成可被索引的 200 空页。
  if (!categoryPageOffsetIsReachable(n, PAGE_SIZE)) notFound()
  const data = await loadCategoryPage(safeRef, n)
  // 分类不存在 / 已停用 / 这一页没有站点：与第 1 页同一口径
  if (data.categories !== null && (!data.category || !data.qualifies)) notFound()
  // 隐藏类目（未分类）没有公开详情页，深分页同样 404
  if (data.category && isHiddenCategory(data.category)) notFound()
  // 中枢抖动时 qualifies 被放宽为 true（避免一次上游故障把整批分页打成 404），
  // 但任意大页码会撞上 /api/search 浏览 offset 上限（10000）被 zod 400，
  // hubGet 把 4xx 也归为 null，于是 /p/168、/p/9999 会渲染 200 空页且可被索引。
  // 计数可用时按「总页数 + 中枢 offset 上限」判界：超出范围的页码是真 404，不是降级。
  if (data.degraded && data.category && data.counts) {
    const total = data.counts.get(data.category.id) ?? 0
    if (!categoryPageHasSites(n, total, PAGE_SIZE)) notFound()
  }
  return { safeRef, data }
}

/**
 * 分类深分页元数据：第 n 页标题与描述，分页 noindex。
 * 卡片仍用第 1 页 OG 图。
 */
export async function generateMetadata({ params }: PageProps): Promise<Metadata> {

  const { slug, n: rawN } = await params
  const n = parsePageSegment(rawN)
  if (n === null) notFound()
  const { safeRef, data } = await resolve(slug, n)

  const name = categoryPageName(data)
  const urlKey = categoryPageUrlKey(data, safeRef)
  // n === 1 由页面永久回指裸 URL，元信息不替它留一个可索引副本
  const canonical = categoryHref(urlKey, n)
  const title = `${categoryMetaTitle(name, categoryPageTotal(data), await loadCurrentYear())}（第 ${n} 页）`
  const description = `「${name}」分类站点列表第 ${n} 页，可进入详情查看简介、标签与同类推荐。`

  return {
    title,
    description,
    alternates: { canonical },
    ...(await pageShareMetadata({
      url: canonical,
      title,
      description,
      // 卡片仍用第 1 页的动态 OG 图：这里没有 `p/{n}/opengraph-image`，
      // 指过去就是 404，而分页本身 noindex，不需要独立配图。
      ...(data.degraded
        ? {}
        : {
            imageUrl: ogImageUrl(categoryHref(urlKey, 1)),
            imageAlt: `「${name}」分类 · 58q8`,
          }),
    })),
    robots: { index: false, follow: true },
  }
}

/**
 * 分类深分页页：第 1 页与 uuid 入参永久跳规范 URL。
 * 数据来自 loadCategoryPage。
 */
export default async function CategoryPageDetail({ params }: PageProps) {

  const { slug, n: rawN } = await params
  const n = parsePageSegment(rawN)
  if (n === null) notFound()
  const { safeRef, data } = await resolve(slug, n)

  const urlKey = categoryPageUrlKey(data, safeRef)
  // 别名入参（uuid 形、reg-* id 形）/ 第 1 页都归一到规范形态，
  // 顺带把权重交给第 1 页，不留双 200 重复页（2026-12-12 深测）
  const aliasTarget = categoryAliasRedirect(safeRef, data.category, n)
  if (n === 1 || aliasTarget) {
    permanentRedirect(aliasTarget ?? categoryHref(urlKey, n))
  }

  return <CategoryBoard requested={n} urlKey={urlKey} name={categoryPageName(data)} data={data} />
}
