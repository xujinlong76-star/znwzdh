import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

// A-03 v2：阻塞渲染（instant=false）让元数据与跳转在首字节前定型；
// 真 404 状态码由 proxy 存在性闸承担（lib/detail-gate.ts），页面级
// notFound() 只作 noindex 兜底。connection() 已证伪并禁用（会把路由
// 打回 PPR resume 流式壳，静态壳先刷 200）。
export const instant = false
import { safeDecodeParam } from '@/lib/server/route-params'
import { pageShareMetadata } from '@/lib/seo/metadata'
import PluginDetailView from '../plugin-detail-view'

/** Cache Components 要求动态段至少有一个静态参数作为预渲染种子。 */
export async function generateStaticParams() {
  // 预览页不公开收录；哨兵只用于构建期生成安全的 noindex 壳，真实 slug 仍按请求解析。
  return [{ slug: '__cc-preview-prerender__' }]
}

/**
 * 插件预览通道（作者/管理员）。
 *
 * 详情页 SSR 没有浏览器身份：anonId 存在 localStorage，服务端请求不带
 * `X-Navhub-Anon-Id`，中枢对 pending/rejected/delisted/quarantined 只能返回 404。
 * 因此这里跳过服务端存在性判定，直接交给客户端带身份取数，真正的可见性仍由
 * API 的 owner/admin 门禁决定。
 *
 * 为什么单独一条路由而不是 `?preview=1`：主路由要进按需 ISR，而 `searchParams`
 * 出现在 page/generateMetadata 签名里就会让整条路由退回逐请求渲染。
 *
 * `force-dynamic` 是刻意的：预览看的是自己刚提交的版本，不该命中 60 秒缓存；
 * 这条路由 noindex，不参与收录，缓存收益为零。
 */

// Cache Components：段级 dynamic 已移除，未缓存数据本就于请求时运行。

// 插件预览页元信息：仅作者与管理员可见，禁收录。
export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>
}): Promise<Metadata> {

  const { slug } = await params
  const safeSlug = safeDecodeParam(slug)
  if (!safeSlug) notFound()
  const title = '插件预览'
  const description = '仅作者与管理员可见的插件预览'
  return {
    title,
    description,
    robots: { index: false, follow: false },
    // 分享卡自指 og:url（#844）：此前无 openGraph/twitter，整块继承父层
    // /marketplace 的 OG，og:title 与本页不一致。不写 canonical（noindex
    // 口径）；不传动态图——父段动态图是公开详情图，未上架插件信息不进
    // 分享卡，文案保持通用、不回显插件名。
    ...(await pageShareMetadata({
      url: `/marketplace/${encodeURIComponent(safeSlug)}/preview`,
      title,
      description,
    })),
  }
}

/**
 * 插件预览服务端页：复用详情视图渲染待上架插件。
 *
 * 数据来源：路由 slug（safeDecodeParam 校验）。
 */
export default async function PluginPreviewPage({
  params,
}: {
  params: Promise<{ slug: string }>
}) {

  // 预览必须逐请求实时（原 force-dynamic）：阻塞渲染下直接 await params，
  // 本路由不预渲染、不进任何缓存档；不存在的插件由 proxy 存在性闸先行 404。
  return <PluginPreviewBody params={params} />
}

async function PluginPreviewBody({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const safeSlug = safeDecodeParam(slug)
  if (!safeSlug) notFound()
  return <PluginDetailView slug={safeSlug} />
}
