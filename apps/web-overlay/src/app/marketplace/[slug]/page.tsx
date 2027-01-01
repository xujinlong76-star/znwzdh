import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

// A-03 v2：阻塞渲染（instant=false）让元数据与跳转在首字节前定型；
// 真 404 状态码由 proxy 存在性闸承担（lib/detail-gate.ts），页面级
// notFound() 只作 noindex 兜底。connection() 已证伪并禁用（会把路由
// 打回 PPR resume 流式壳，静态壳先刷 200）。
export const instant = false
import { safeDecodeParam } from '@/lib/server/route-params'
import { loadPluginDetail } from '@/lib/server/plugin-detail'
import { hubGet } from '@/lib/server/hub'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { ogImageUrl } from '@/lib/seo/og-text'
import PluginDetailView from './plugin-detail-view'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import { softwareApplicationLd } from '@/lib/seo/json-ld'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { JsonLd } from '@/components/json-ld'
import { clampMetaTitle } from '@/lib/seo/meta-title'

/**
 * 插件详情服务端入口。
 *
 * 两件事必须留在服务端：
 * 1. 存在性判定：API 确认 404 才 notFound()；中枢失败继续降级渲染，
 *    否则一次抖动会把整批插件页误伤成 404。
 * 2. 首屏与 metadata：名称/描述/canonical 进 SSR HTML，客户端视图只负责
 *    安装、星标、评论等交互；它仍会静默刷新一次以补齐 identity 相关状态。
 *
 * og/twitter 走 pageShareMetadata 工厂：Next 的 metadata 合并里子层
 * `openGraph` 对象**整体替换**根布局同名字段——裸 `openGraph: { url }`
 * 会让 165 个插件页丢失 og:image/type/site_name/locale（运行时审计实测）。
 *
 * 预览通道在 `./preview/page.tsx`，不在这里读 `searchParams`：一旦
 * page/generateMetadata 签名里出现 searchParams，Next 就把整条路由当成逐请求
 * 渲染，`revalidate` 形同虚设（`/category/{slug}` 的分页也因同一约束拆成了 `/p/{n}`）。
 * 旧的 `?preview=1` 链接由 next.config 的 redirects 兜到 `/preview`。
 */

// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

/** 动态段要进入按需 ISR，必须有 generateStaticParams；空数组 = 全部首次请求时生成 */
export async function generateStaticParams() {
  // Cache Components 下 generateStaticParams 返回空数组会报错：取到数据时返回 1 个真实参数预渲染，未列路径仍请求时生成；取不到数据时返回哨兵参数（页面对不存在的条目走 notFound，预渲染出一份 404 壳供构建校验）。
  const body = await hubGet<{ items?: Array<{ slug?: string }> }>('/api/plugins?limit=1', 3600)
  const first = body?.items?.find((p) => p?.slug)
  return [{ slug: first?.slug ?? '__cc-prerender__' }]
}

/**
 * 插件详情页元信息：标题含插件名；取数失败给通用兜底，不抛 404。
 *
 * 数据来源：loadPluginDetail（按 slug 取插件详情）。
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>
}): Promise<Metadata> {

  const { slug } = await params
  const safeSlug = safeDecodeParam(slug)
  if (!safeSlug) notFound()

  const probe = await loadPluginDetail(safeSlug)
  // P2-7：这里不得 notFound()。generateMetadata 里抛 notFound 会把整个
  // 文档渲染一起 abort——实测 curl 只拿到 dev 错误模板
  //（<template data-next-error-message="NEXT_HTTP_ERROR_FALLBACK;404">），
  // 404 文案进不了 SSR HTML。真 404 状态码由 proxy 存在性闸承担
  // （lib/detail-gate.ts，渲染前判定），页面渲染体的 notFound() 只作
  // 闸放行后的兜底（'miss' 时抛，见下），这里只给一份通用元信息兜底：404 响应本身
  // 不会被收录，标题无所谓；'failed' 同款兜底，不编造插件名。
  if (probe.status !== 'ok') {
    const canonical = `/marketplace/${encodeURIComponent(safeSlug)}`
    return {
      title: '插件详情与安装',
      // noindex,follow 同 site/[id] 先例：'failed' 降级壳会被当正常 ISR
      // 快照缓存，通用标题空页不得收录；'miss' 由存在性闸给真 404，
      // 此标记无害。正常快照覆盖回来后 noindex 一起消失。
      description: '查看插件声明式清单明细、实时预览与一键安装',
      // noindex, follow 与 site/[id] 降级分支同口径：'failed' 时这份通用标题
      // 薄壳会被 ISR 当正常快照落盘，本族又进 sitemap——不盖章，爬虫在缓存
      // 窗口内拿到的是可索引空页；下一周期正常快照覆盖，章随之消失。
      // 'miss' 的真 404 由 proxy 闸承担，带章无害。
      robots: 'noindex, follow',
      alternates: { canonical },
      ...(await pageShareMetadata({
        url: canonical,
        title: '插件详情与安装',
        description: '查看插件声明式清单明细、实时预览与一键安装',
      })),
    }
  }

  const canonical = `/marketplace/${encodeURIComponent(safeSlug)}`
  const plugin = probe.data.plugin
  const title = clampMetaTitle(`「${plugin.name}」· 插件市场`)
  const description = (plugin.description || '查看插件声明式清单明细、实时预览与一键安装').slice(0, 160)
  return {
    title,
    description,
    alternates: { canonical },
    ...(await pageShareMetadata({
      url: canonical,
      title,
      description,
      // 本路由有 opengraph-image.tsx，但 Next 的优先级是 Metadata API 覆盖文件
      // 约定——不显式写 imageUrl，og:image 会退回工厂默认的 /og-default.png，
      // 动态卡变成永远没人请求的死路由（2026-10-22 实测）。
      imageUrl: ogImageUrl(canonical),
      imageAlt: `${plugin.name} · 58q8插件市场`,
    })),
  }
}

/**
 * 插件详情服务端页：miss 时 404，其余交 PluginDetailView 渲染。
 *
 * 数据来源：loadPluginDetail（按 slug 取插件详情）。
 */
export default async function PluginDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>
}) {

  const { slug } = await params
  const safeSlug = safeDecodeParam(slug)
  if (!safeSlug) notFound()

  const probe = await loadPluginDetail(safeSlug)
  if (probe.status === 'miss') notFound()

  // 面包屑 + SoftwareApplication JSON-LD 只在详情页渲染（原 layout
  // 同时包裹 noindex 的 preview 子路由且无法区分，LD 会漏进预览通道）。
  // 'failed' 降级壳 metadata 为 noindex,follow：可见面包屑照常，
  // jsonLd 与 SoftwareApplication 一并关掉，与 generateMetadata 的
  // 可收录条件（probe.status === 'ok'）同源。
  const indexable = probe.status === 'ok'
  const origin = configuredSiteOrigin()
  const plugin = indexable ? probe.data.plugin : null
  return (
    <>
      <Breadcrumbs
        jsonLd={indexable}
        items={[
          { label: '首页', path: '/' },
          { label: '插件市场', path: '/marketplace' },
          ...(plugin
            ? [{ label: plugin.name.slice(0, 60), path: `/marketplace/${encodeURIComponent(safeSlug)}` }]
            : []),
        ]}
      />
      {origin && plugin ? (
        <JsonLd
          data={softwareApplicationLd(origin, {
            slug: safeSlug,
            name: plugin.name.slice(0, 60),
            description: (plugin.description || '58q8插件市场：声明式插件，一键安装即用。').slice(0, 160),
          })}
        />
      ) : null}
      <PluginDetailView
        slug={safeSlug}
        initialPlugin={indexable ? probe.data.plugin : null}
        initialSummary={indexable ? probe.data.summary : null}
      />
    </>
  )
}
