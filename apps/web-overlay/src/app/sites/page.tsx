import type { Metadata } from 'next'
import { connection } from 'next/server'
import { redirect } from 'next/navigation'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { normalizeSearchQuery } from '@/lib/search-page'
import { sitesPageDescription, sitesPageHref, sitesPageTitle, SitesDirectory, loadSitesPage } from './sites-directory'

/**
 * 全站站点目录第 1 页（`/sites`）。
 *
 * 为什么要有这一页：改版前 1013 个 `/site/{id}` 详情页**没有任何站内入链**
 * （首页卡片全是外链、页脚没有 `/site/`），点击深度是 ∞，等于 99.4% 的内容页是孤岛。
 * 这一页是成本最低的孤岛解法：一个页面、17 个分页、首页一条入口，
 * 就把全部详情页的点击深度降到 2，且首页卡片一张都不用改。
 *
 * 第 2 页起在 `./p/[n]/page.tsx`，取数与视图都在 `./sites-directory.tsx`。
 * 索引口径（页 1 可索引 / 页 ≥2 noindex,follow + 自指 canonical）写在那两个文件里。
 */

// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。
//
// A-01 续（2026-12-11 生产构建两轮实测）：loadSitesPageCached 取数失败
// 时抛错（失败不进缓存），而预渲染会把 'use cache' 内的抛错记为路由
// 预渲染失败——CI 构建不起中枢，/sites 预渲染直接红。instant=false
// 单独不足以阻止本页预渲染（build7 实测仍红：静态路由无 runtime data
// 访问时照常预渲染），须 connection() 把本页标为逐请求动态：构建期不
// 预渲染，运行时数据仍走 60s Data Cache，中枢故障时当次降级且不落
// 缓存。本页恒 200、无 notFound，不受 A-03 v2 的 connection() 禁令影响
//（禁令针对详情页的 PPR resume 流式壳）。
export const instant = false

// 站点目录首页元信息（第 1 页标题与描述）。
export async function generateMetadata(): Promise<Metadata> {
  // 与页面同源取数（connection() 先行，同 p/[n] metadata 先例，构建期
  // 不预渲染取数）：取数失败或目录为空时页面只剩空壳，下发
  // noindex,follow——与 /brief、/scenes、/videos 及 #873 列表页降级
  // 口径一致，不拿空壳冒充完整目录进索引（本页在 sitemap 静态清单内）。
  // truncated 但非空仍是真实目录内容，保持可索引。恢复后标记自动消失。
  await connection()
  const data = await loadSitesPage()
  const degraded = data.failed || data.all.length === 0
  const canonical = sitesPageHref(1)
  const title = sitesPageTitle(1)
  const description = sitesPageDescription(1)

  // 显式写 `title:` / `description:`（不用对象简写）：
  // test/route-titles.test.ts 靠正则识别标题来源，简写会被判定成「这个路由没有标题」。
  return {
    title: title,
    description: description,
    alternates: { canonical },
    // og:url 与 canonical 同值
    ...(await pageShareMetadata({ url: canonical, title, description })),
    ...(degraded ? { robots: { index: false, follow: true } } : {}),
  }
}

/**
 * 站点目录首页服务端页：渲染第 1 页。
 *
 * 数据来源：loadSitesPage（全量目录）。
 */
export default async function SitesDirectoryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  // FIX-QUEUE #6：/sites?q= 此前直接忽略搜索词，用户带词进来看到全量
  // 目录以为搜过了。带词一律去任务搜索页（零结果有多引擎出口），
  // 无词才渲染目录第 1 页，索引口径不变。
  const q = normalizeSearchQuery((await searchParams).q)
  if (q) redirect(`/search?q=${encodeURIComponent(q)}`)
  // 页面级动态 opt-in（见文件头 A-01 续注释）：构建期不预渲染本页，
  // 避免取数失败的抛错把无中枢环境的生产构建打红。
  await connection()
  const data = await loadSitesPage()
  return <SitesDirectory requested={1} data={data} />
}
