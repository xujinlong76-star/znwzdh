import type { Metadata } from 'next'
import { notFound, permanentRedirect } from 'next/navigation'
import { connection } from 'next/server'

// A-03 v2：阻塞渲染（instant=false）让元数据与跳转在首字节前定型；
// 真 404 状态码由 proxy 存在性闸承担（lib/detail-gate.ts），页面级
// notFound() 只作 noindex 兜底。
//
// 本页是 connection() 禁令的唯一例外：本页唯一的 404 情形是页码语法
// 非法，proxy 在渲染前已拦截回真 404，页面级流式壳冲不掉它；而
// generateStaticParams 预渲染 p/2 会执行 loadSitesPage，'use cache'
// 内的取数抛错（A-01 失败不进缓存）在无中枢的 CI 构建期被记为预渲染
// 失败（build8 实测）。connection() 把本页标为逐请求动态跳过预渲染，
// 运行时数据仍走 60s Data Cache；归一 308 在此形态下实测可达
//（matrix1：/sites/p/1 → 308）。
export const instant = false
import { pageShareMetadata } from '@/lib/seo/metadata'
import { parsePageSegment } from '@/lib/seo/page-segment'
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

/**
 * 站点目录分页元信息：canonical 永远指向最终留 200 的 URL。
 *
 * 数据来源：loadSitesPage（全量目录）；分页不收录。
 */
export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  // 逐请求动态（见文件头例外说明）：预渲染期不执行目录取数
  await connection()

  const { n } = await params
  const requested = parsePageSegment(n)
  if (requested === null) notFound()
  const data = await loadSitesPage()
  // 与页面本体同一条归一规则：canonical 永远指向最终会留下 200 的那个 URL
  const normalized = sitesNormalizedPage(requested, data.totalPages)
  // 降级期 totalPages 不可信：canonical 自指请求页，不把深分页权重
  // 误并到第 1 页（与页面本体禁 308 同一规则，审计 D-1）
  const page = data.failed || data.truncated ? requested : normalized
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
  // 逐请求动态（见文件头例外说明）：预渲染期不执行目录取数
  await connection()

  const { n } = await params
  const requested = parsePageSegment(n)
  if (requested === null) notFound()
  const data = await loadSitesPage()

  // 第 1 页只有一个 URL：`/sites/p/1` 与 `/sites` 并存会分散权重，
  // 归一函数对 n=1 是恒等的，所以这一条必须单独拦。
  if (requested === 1) permanentRedirect(sitesPageHref(1))
  // 超出末页不留 200，否则会生成一批不存在的分页 URL（软 404）。
  // 但取数失败/截断时 totalPages 是降级值（失败=1）：此时发 308 永久
  // 重定向会把真实存在的深分页永久送回第 1 页，浏览器/搜索引擎长期
  // 缓存、故障恢复也不回（全站审计 2026-12-28 D-1）。降级期只渲染
  // 带失败提示的目录壳（noindex），确证超末页才 308。
  const current = sitesNormalizedPage(requested, data.totalPages)
  if (current !== requested && !data.failed && !data.truncated) {
    permanentRedirect(sitesPageHref(current))
  }

  return <SitesDirectory requested={current} data={data} />
}
