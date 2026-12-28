import { Suspense } from 'react'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

// 阻塞渲染（instant=false）让元数据在首字节前定型；真 404 状态码由
// proxy 存在性闸承担（lib/detail-gate.ts 的 similar 判定），页面级
// notFound() 只作闸放行后的兜底（与 category/collections 同口径）。
export const instant = false
import { cacheLife, cacheTag } from 'next/cache'
import { Container } from '@/components/ui/container'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { Footer } from '@/components/footer'
import { JsonLd } from '@/components/json-ld'
import { SimilarHubClient } from '@/components/similar-hub-client'
import { projectSimilarReport } from '@/lib/similar-report-card'
import { lookupSimilarSitesServer } from '@/lib/server/similar-fallback'
import { homeCacheLife } from '@/lib/server/home-cache-life'
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { clampMetaTitle } from '@/lib/seo/meta-title'
import { ogImageUrl } from '@/lib/seo/og-text'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import { canonicalSimilarDomainParam } from '@/lib/similar-helpers'
import { clampMetaDescription } from '@/lib/seo/site-description'
import { siteDetailPath } from '@/lib/seo/site-url'

// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（use cache + hub Data Cache）。

/** 动态段要进入按需 ISR，必须存在 generateStaticParams；哨兵参数零命中走 notFound，预渲染出一份 404 壳供构建校验（不 500），未列域名仍请求时生成 */
export async function generateStaticParams() {
  return [{ domain: '__cc-prerender__' }]
}

/** generateMetadata 与页面共用；原 revalidate=3600 的页面级 ISR 语义由 cacheLife 承担 */
async function loadSimilarReport(domain: string, limit: number) {
  'use cache'
  cacheTag(HUB_CACHE_TAG)
  const report = await lookupSimilarSitesServer(domain, { limit })
  // 空报告（无 target / 零命中）多为中枢抖动时本地快照为空的降级产物：
  // 合法零命中已由 proxy gateSimilar 以 60s 判定缓存在页面外拦截，
  // 走到这里的空报告若按 3600s 长缓存，中枢恢复后该域名平替页仍持续
  // notFound 约 1 小时。降级结果短命（homeCacheLife 失败档 5/5/30，
  // 与首页/枢纽页同口径），有效报告保持 300/3600/86400 不变。
  const valid = Boolean(report?.target) && (report?.items.length ?? 0) > 0
  cacheLife(valid ? { stale: 300, revalidate: 3600, expire: 86400 } : homeCacheLife(true))
  return report
}

// 解码域名路由参数：解码失败用原值，截断到 120 字符。
function decodeDomainParam(raw: string): string {
  try {
    return decodeURIComponent(raw).trim().slice(0, 120)
  } catch {
    return raw.trim().slice(0, 120)
  }
}

/**
 * 相似网站页元信息：标题含目标站名与命中数。
 *
 * 数据来源：lookupSimilarSitesServer（5 维白盒相似度）。
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ domain: string }>
}): Promise<Metadata> {
  const { domain } = await params
  const decoded = decodeDomainParam(domain)
  const report = decoded ? await loadSimilarReport(decoded, 24) : null
  // 零命中或目标站不在库（无报告/target=null 的 topic-discovery 泛化命中/空结果/哨兵参数）是假实体：任意域名都能拼出这个
  // URL，旧口径只 noindex 仍回 200 薄壳且标题照常生成「平替推荐」，
  // 是无限软 404 空间。真状态码由 proxy 闸承担，这里同口径 notFound
  // 兜底；有真实命中保持可索引。
  if (!report || !report.target || report.items.length === 0) notFound()
  const displayName = report.target?.site.title ?? decoded
  const count = report.items.length

  const title = clampMetaTitle(
    count > 0
      ? `${displayName} 类似网站与平替推荐（Top ${count}）`
      : `与 ${displayName} 最相似的网站与平替推荐`,
  )
  const topNames = (report?.items ?? [])
    .slice(0, 4)
    .map((i) => i.site.title)
    .join('、')
  // 合成文案含目标站名+4 个平替名，长标题叠加可超 160：统一截断收口。
  const description = clampMetaDescription(
    topNames
      ? `基于 5 维白盒相似度算法，精选与「${displayName}」最相似的替代网站，包括 ${topNames} 等 ${count} 个高分平替，支持国内直连、开源免费筛选与即时横评对比。`
      : `基于标签特异性、语义内容、分类亲缘、产品定位与图谱受众 5 大维度，为你推荐与「${displayName}」最相似的网站与平替方案。`,
  )

  // canonical 走归一化键：大小写/www/协议/尾斜杠变体收敛到同一 URL，不各自自指
  const canonical = `/similar/${encodeURIComponent(canonicalSimilarDomainParam(decoded))}`
  return {
    title,
    description,
    alternates: { canonical },
    // 零命中已在上方 notFound，不再需要 noindex 薄壳标记；走到这里
    // 必有真实命中，保持可索引。
    ...(await pageShareMetadata({
      title,
      description,
      url: canonical,
      // 逐页分享卡（同目录 opengraph-image.tsx）：只在有真实命中时指图，
      // 零命中已 notFound 不会走到这里，count>0 守卫保留防假命中数。
      ...(count > 0
        ? { imageUrl: ogImageUrl(canonical), imageAlt: `${displayName} 平替推荐 · 58q8` }
        : {}),
    })),
  }
}

/**
 * 相似网站服务端页：与某域名最相似的站点与平替排行。
 *
 * 数据来源：lookupSimilarSitesServer（Top 36）+ siteOrigin。
 */
export default async function SimilarDomainPage({
  params,
}: {
  params: Promise<{ domain: string }>
}) {
  const { domain } = await params
  const decoded = decodeDomainParam(domain)
  const [report, origin] = await Promise.all([
    decoded ? loadSimilarReport(decoded, 36) : Promise.resolve(null),
    Promise.resolve(configuredSiteOrigin()),
  ])

  // 与 generateMetadata、proxy 闸同口径：零命中或 target=null 真 404，不渲染薄壳；
  // 在库域名保留平替排行。
  // 哨兵 __cc-prerender__ 在此预渲染 404 壳，构建不 500。
  if (!report || !report.target || report.items.length === 0) notFound()

  const displayName = report.target?.site.title ?? decoded
  const topItems = report.items.slice(0, 10)

  const itemListLd =
    origin && topItems.length > 0
      ? {
          '@context': 'https://schema.org',
          '@type': 'ItemList',
          name: `与 ${displayName} 最相似的网站与平替排行榜`,
          url: `${origin}/similar/${encodeURIComponent(canonicalSimilarDomainParam(decoded))}`,
          numberOfItems: topItems.length,
          itemListElement: topItems.map((item, idx) => ({
            '@type': 'ListItem',
            position: idx + 1,
            name: item.site.title,
            url: `${origin}${siteDetailPath(item.site)}`,
            description: item.site.description ?? item.matchSummary ?? undefined,
          })),
        }
      : null


  return (
    <Container as="main" id="main-content">
      {itemListLd ? <JsonLd data={itemListLd} /> : null}
      <div className="py-6 sm:py-10 max-w-5xl mx-auto space-y-6">
        <Breadcrumbs
          items={[
            { label: '首页', path: '/' },
            { label: '相似网站发现', path: '/similar' },
            { label: `${displayName} 相似站`, path: `/similar/${encodeURIComponent(canonicalSimilarDomainParam(decoded))}` },
          ]}
        />
        <Suspense
          fallback={
            <div className="h-64 rounded-3xl border border-border/70 bg-card/50 animate-pulse" />
          }
        >
          <SimilarHubClient
            initialQuery={decoded}
            initialReport={projectSimilarReport(report)}
            heading={`${displayName} 类似网站与平替推荐`}
          />
        </Suspense>
      </div>
      <Footer />
    </Container>
  )
}
