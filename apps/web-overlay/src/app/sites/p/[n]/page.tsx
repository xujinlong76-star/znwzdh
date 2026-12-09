import type { Metadata } from 'next'
import { notFound, permanentRedirect } from 'next/navigation'
import { pageShareMetadata } from '@/lib/seo/metadata'
import {
  SitesDirectory,
  loadSitesPage,
  sitesNormalizedPage,
  sitesPageDescription,
  sitesPageHref,
  sitesPageTitle,
} from '../../sites-directory'

/**
 * 站点目录第 2 页起（`/sites/p/{n}`）。
 *
 * 形态与约束同 `/category/{slug}/p/{n}`：这条路由带 `revalidate`，签名里一旦出现
 * `searchParams`，按需生成阶段就会抛 `DYNAMIC_SERVER_USAGE`（生产构建实测 500），
 * 所以分页只能走路径段；旧形态 `?page=N`（N≥2）由 `next.config.js` 308 到这里。
 *
 * 索引口径：页 ≥2 一律 `noindex, follow`（`follow` 不能关，否则 `/site/{id}`
 * 详情页的权重传递断在这），canonical 自指当前页（回指第 1 页会让 2..N 页
 * 整批被判重复内容丢弃）。
 */

// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

/** 动态段要进入按需 ISR，必须有 generateStaticParams；空数组 = 全部首次请求时生成 */
export async function generateStaticParams() {
  // Cache Components 下空数组报错：页码 '2' 是真实形态参数，预渲染它即可；
  // 其余页码请求时生成（与迁移前「全部首次请求生成」等价）。
  return [{ n: '2' }]
}

type PageProps = {
  params: Promise<{ n: string }>
}

// 解析分页段：仅接受正整数，否则返回 null（走 404）。
function parsePageSegment(raw: string | undefined): number | null {
  const value = (raw ?? '').trim()
  if (!/^[1-9][0-9]*$/.test(value)) return null
  const n = Number.parseInt(value, 10)
  return Number.isSafeInteger(n) ? n : null
}

/**
 * 站点目录分页元信息：canonical 永远指向最终留 200 的 URL。
 *
 * 数据来源：loadSitesPage（全量目录）；分页不收录。
 */
export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { n } = await params
  const requested = parsePageSegment(n)
  if (requested === null) notFound()
  const data = await loadSitesPage()
  // 与页面本体同一条归一规则：canonical 永远指向最终会留下 200 的那个 URL
  const page = sitesNormalizedPage(requested, data.totalPages)
  const canonical = sitesPageHref(page)
  const title = sitesPageTitle(page)
  const description = sitesPageDescription(page)

  return {
    title: title,
    description: description,
    alternates: { canonical },
    ...(await pageShareMetadata({ url: canonical, title, description })),
    robots: { index: false, follow: true },
  }
}

/**
 * 站点目录分页服务端页：第 1 页与超末页永久重定向到归一 URL。
 *
 * 数据来源：loadSitesPage（全量目录）。
 */
export default async function SitesDirectoryPaged({ params }: PageProps) {
  const { n } = await params
  const requested = parsePageSegment(n)
  if (requested === null) notFound()
  const data = await loadSitesPage()

  // 第 1 页只有一个 URL：`/sites/p/1` 与 `/sites` 并存会分散权重，
  // 归一函数对 n=1 是恒等的，所以这一条必须单独拦。
  if (requested === 1) permanentRedirect(sitesPageHref(1))
  // 超出末页不留 200，否则会生成一批不存在的分页 URL（软 404）
  const current = sitesNormalizedPage(requested, data.totalPages)
  if (current !== requested) permanentRedirect(sitesPageHref(current))

  return <SitesDirectory requested={current} data={data} />
}
