import type { Metadata } from 'next'
import { notFound, permanentRedirect } from 'next/navigation'
import { safeDecodeParam } from '@/lib/server/route-params'
import { pageShareMetadata, loadCurrentYear } from '@/lib/seo/metadata'
import { ogImageUrl } from '@/lib/seo/og-text'
import { categoryHref, isCategoryUuidRef, isHiddenCategory } from '@/lib/seo/category-url'
import { categoryMetaDescription, categoryMetaTitle } from '@/lib/seo/site-description'
import { categoryKeywords } from '@/lib/seo/keywords'
import {
  CategoryBoard,
  categoryPageName,
  categoryPageTotal,
  categoryPageUrlKey,
  loadCategoryPage,
} from './category-board'

/**
 * 分类 hub 第 1 页（`/category/{slug}`，服务端页面）。
 *
 * 目标：达标分类各自接住一批 `/site/{id}` 内链，把首页 → 分类 → 站点
 * 的点击深度压到 3 层内；列表标题必须是 SSR HTML（不是客户端 useEffect）。
 *
 * URL 标识是 `categories.slug`（全局唯一，人类可读）：`/category/{slug}`。
 * 旧形态 `/category/{uuid}` 是已发出的外链与已收录 URL，因此**不返回 404**，
 * 而是 301 到 slug 形态，把权重一次性交出去。
 *
 * 第 2 页起在 `./p/[n]/page.tsx`：分页此前挂在 `?page=N`，而这条路由带
 * `revalidate` + `generateStaticParams`，签名里只要出现 `searchParams`，未预渲染
 * 的 slug 走按需生成时会直接抛 `DYNAMIC_SERVER_USAGE`（生产构建实测 500）。
 * 取数与视图都在 `./category-board.tsx`。
 *
 * 索引口径（方案 §3.1 / §4）：
 * - 聚合站点 < MIN_SITES_FOR_CATEGORY_INDEX 的分类直接 404，不生成 noindex 空页；
 * - 第 1 页默认可索引并进 sitemap；页 ≥2 保留但 `noindex,follow`，canonical 自指；
 * - 中枢失败时不 404、不 noindex：降级渲染，等上游恢复。
 */

// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

type PageProps = {
  params: Promise<{ slug: string }>
}

/**
 * 构建期预渲染**达标**分类（slug 形态）。
 *
 * 只预渲染站点数达标的类目：薄类目页会 notFound()，预渲染它等于把一份
 * 静态 404 缓存 60 秒以上，白给爬虫一次死链。
 * 取数失败返回空数组：`dynamicParams` 默认 true，未预渲染的 slug 仍会按需
 * 渲染并缓存，所以构建时中枢没起来只是少了预渲染，不是丢页面。
 */
export async function generateStaticParams() {
  // 临时恢复措施（2026-12-11）：中枢 /api/search 对部分类目响应 50-120s，
  // 达标类目全量预渲染触发 'use cache' 预渲染超时，next build 失败、Web 无法启动。
  // 构建期只预渲染哨兵参数：dynamicParams 默认 true，未预渲染 slug 请求时生成并
  // 缓存，页面不丢失；中枢搜索性能修复后恢复达标类目预渲染（原逻辑见 git 历史）。
  return [{ slug: '__cc-prerender__' }]
}

/**
 * 分类详情页元数据：标题含真实站点数与年份，描述由分类字段合成。
 */
export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params
  const safeRef = safeDecodeParam(slug)
  if (!safeRef) notFound()

  const data = await loadCategoryPage(safeRef, 1)
  // 分类不存在 / 已停用 / 站点数不达标：与页面的 404 口径一致
  if (data.categories !== null && (!data.category || !data.qualifies)) notFound()
  // 「未分类」是归类失败的兜底桶，不提供公开详情页；站点详情也不会链过来。
  if (data.category && isHiddenCategory(data.category)) notFound()

  const name = categoryPageName(data)
  // canonical 永远写解析后的形态：uuid 入参会被页面 301，元信息不能跟着留旧 URL
  const canonical = categoryHref(data.category ?? safeRef, 1)
  // title/description 的搜索口径在 lib/seo/site-description.ts 统一合成：
  // 旧模板「「X」工具与服务」对非工具分类是错位描述，且分类自带短描述
  // （十余字）撑不起摘要——合成规则与站点详情同源，只用真实字段。
  // title 数字=categoryPageTotal 实算真值、年份=运行时当前年（双口径裁定）
  const title = categoryMetaTitle(name, categoryPageTotal(data), await loadCurrentYear())
  const childNames =
    data.category && data.categories
      ? data.categories
          .filter((c) => c.parentId === data.category!.id && c.enabled !== false)
          .map((c) => c.title)
      : []
  const description = categoryMetaDescription({
    name,
    rawDescription: data.category?.description,
    total: categoryPageTotal(data),
    childNames,
    topSiteTitles: data.sites.map((s) => s.title),
  })

  return {
    title,
    description,
    keywords: categoryKeywords({
      name,
      childNames,
      topSiteTitles: data.sites.map((s) => s.title),
    }),
    alternates: { canonical },
    ...(await pageShareMetadata({
      url: canonical,
      title,
      description,
      // 降级时不指动态卡：分类表/计数没取到，卡片只能出通用构图
      ...(data.degraded ? {} : { imageUrl: ogImageUrl(canonical), imageAlt: `「${name}」分类 · 山羊胡` }),
    })),
  }
}

/**
 * 分类详情页：首屏站点列表。
 * uuid 入参永久跳 slug 形态。
 */
export default async function CategoryDetailPage({ params }: PageProps) {
  const { slug } = await params
  const safeRef = safeDecodeParam(slug)
  if (!safeRef) notFound()

  const data = await loadCategoryPage(safeRef, 1)
  if (data.categories !== null && (!data.category || !data.qualifies)) notFound()
  if (data.category && isHiddenCategory(data.category)) notFound()

  const urlKey = categoryPageUrlKey(data, safeRef)
  // `/category/{uuid}` 是已发出的外链：永久跳到 slug 形态，把权重一次性交出去
  if (isCategoryUuidRef(safeRef) && urlKey !== safeRef) permanentRedirect(categoryHref(urlKey, 1))

  return <CategoryBoard requested={1} urlKey={urlKey} name={categoryPageName(data)} data={data} />
}
