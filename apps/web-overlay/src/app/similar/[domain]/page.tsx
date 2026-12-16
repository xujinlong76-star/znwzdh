import { Suspense } from 'react'
import type { Metadata } from 'next'
import { cacheLife, cacheTag } from 'next/cache'
import { Container } from '@/components/ui/container'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { Footer } from '@/components/footer'
import { JsonLd } from '@/components/json-ld'
import { SimilarHubClient } from '@/components/similar-hub-client'
import { lookupSimilarSitesServer } from '@/lib/server/similar-fallback'
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import Link from 'next/link'
import { pageShareMetadata, loadCurrentYear } from '@/lib/seo/metadata'
import { configuredSiteOrigin } from '@/lib/seo/origin'

// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（use cache + hub Data Cache）。

/** 动态段要进入按需 ISR，必须存在 generateStaticParams；哨兵参数预渲染出一份空报告壳供构建校验，未列域名仍请求时生成 */
export async function generateStaticParams() {
  return [{ domain: '__cc-prerender__' }]
}

/** generateMetadata 与页面共用；原 revalidate=3600 的页面级 ISR 语义由 cacheLife 承担 */
async function loadSimilarReport(domain: string, limit: number) {
  'use cache'
  cacheLife({ stale: 300, revalidate: 3600, expire: 86400 })
  cacheTag(HUB_CACHE_TAG)
  return lookupSimilarSitesServer(domain, { limit })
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
  const [report, year] = await Promise.all([
    decoded ? loadSimilarReport(decoded, 24) : Promise.resolve(null),
    loadCurrentYear(),
  ])
  const displayName = report?.target?.site.title ?? decoded
  const count = report?.items.length ?? 0

  const title =
    count > 0
      ? `${displayName}平替推荐：${year} 最好的 ${count} 款替代工具对比（附免费方案）`
      : `与 ${displayName} 最相似的网站与平替推荐`
  const topNames = (report?.items ?? [])
    .slice(0, 4)
    .map((i) => i.site.title)
    .join('、')
  const description = topNames
    ? `基于 5 维白盒相似度算法，精选与「${displayName}」最相似的替代网站，包括 ${topNames} 等 ${count} 个高分平替，支持国内直连、开源免费筛选与即时横评对比。`
    : `基于标签特异性、语义内容、分类亲缘、产品定位与图谱受众 5 大维度，为你推荐与「${displayName}」最相似的网站与平替方案。`

  const canonical = `/similar/${encodeURIComponent(decoded)}`
  const isIndexable = Boolean(
    report &&
      report.target &&
      report.matchType !== 'topic-discovery' &&
      report.items.length >= 8 &&
      !(report.target.displayTarget ?? '').includes('/'),
  )
  return {
    title,
    description,
    alternates: { canonical },
    ...(!isIndexable ? { robots: { index: false, follow: true } } : {}),
    ...(await pageShareMetadata({ title, description, url: canonical })),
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
  const [report, origin, year] = await Promise.all([
    decoded ? loadSimilarReport(decoded, 36) : Promise.resolve(null),
    Promise.resolve(configuredSiteOrigin()),
    loadCurrentYear(),
  ])

  const displayName = report?.target?.site.title ?? decoded
  const totalMatches = report?.items.length ?? 0
  const topItems = (report?.items ?? []).slice(0, 10)
  const cnDirectItems = (report?.items ?? []).filter((i) => i.decision?.cnDirect)
  const openOrFreeItems = (report?.items ?? []).filter(
    (i) => i.isOpenSource || i.decision?.pricing === 'free' || i.decision?.pricing === 'open-source',
  )
  const cnOrFreeNames = topItems
    .filter((i) => i.decision?.cnDirect || i.isOpenSource || i.decision?.pricing === 'free')
    .slice(0, 4)
    .map((i) => i.site.title)
  const topVsCandidates = topItems.slice(0, 3)

  const itemListLd =
    origin && topItems.length > 0
      ? {
          '@context': 'https://schema.org',
          '@type': 'ItemList',
          name: `与 ${displayName} 最相似的网站与平替排行榜`,
          url: `${origin}/similar/${encodeURIComponent(decoded)}`,
          numberOfItems: topItems.length,
          itemListElement: topItems.map((item, idx) => ({
            '@type': 'ListItem',
            position: idx + 1,
            name: item.site.title,
            url: `${origin}/site/${encodeURIComponent(item.site.id)}`,
            description: item.site.description ?? item.matchSummary ?? undefined,
          })),
        }
      : null

  const faqLd =
    origin && topItems.length > 0
      ? {
          '@context': 'https://schema.org',
          '@type': 'FAQPage',
          mainEntity: [
            {
              '@type': 'Question',
              name: `与 ${displayName} 最相似的替代网站有哪些？`,
              acceptedAnswer: {
                '@type': 'Answer',
                text: `根据标签特异性、语义内容、分类亲缘、产品定位与图谱受众 5 维综合评分，与 ${displayName} 最相似的站点包括 ${topItems
                  .slice(0, 5)
                  .map((i) => `${i.site.title}（相似度 ${i.similarityPercent}%）`)
                  .join('、')}。`,
              },
            },
            ...(cnOrFreeNames.length > 0
              ? [
                  {
                    '@type': 'Question',
                    name: `有没有免费、开源或国内直连的 ${displayName} 平替？`,
                    acceptedAnswer: {
                      '@type': 'Answer',
                      text: `在当前推荐列表中，你可以优先关注 ${cnOrFreeNames.join('、')}，并可在页面内一键勾选「国内直连」「免费/开源」进行精准过滤与横评对比。`,
                    },
                  },
                ]
              : []),
          ],
        }
      : null

  return (
    <Container as="main" id="main-content">
      {itemListLd ? <JsonLd data={itemListLd} /> : null}
      {faqLd ? <JsonLd data={faqLd} /> : null}
      <div className="py-6 sm:py-10 max-w-5xl mx-auto space-y-6">
        <Breadcrumbs
          items={[
            { label: '首页', path: '/' },
            { label: '相似网站发现', path: '/similar' },
            { label: `${displayName} 相似站`, path: `/similar/${encodeURIComponent(decoded)}` },
          ]}
        />
        {report && totalMatches > 0 && (
          <section
            aria-label="一句话选型建议"
            className="rounded-2xl border border-border/70 bg-card/85 px-4 py-3.5 text-xs text-foreground leading-relaxed space-y-2"
          >
            <p>
              <strong className="font-semibold">一句话选型建议（{year} 站内实测）：</strong>
              共为「{displayName}」匹配到 <strong>{totalMatches}</strong> 个高相关替代方案，其中{' '}
              <strong>{cnDirectItems.length}</strong> 款支持国内直连、
              <strong>{openOrFreeItems.length}</strong> 款开源或完全免费；最接近的选择包括{' '}
              {topVsCandidates.map((item, idx) => (
                <span key={item.site.id}>
                  {idx > 0 ? '、' : ''}
                  <Link
                    href={`/site/${encodeURIComponent(item.site.id)}`}
                    className="text-primary hover:underline font-medium"
                  >
                    {item.site.title}
                  </Link>
                  （{item.similarityPercent}%）
                </span>
              ))}
              。
            </p>
            {report.target?.site.id && topVsCandidates.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-muted-foreground">双品直达横评：</span>
                {topVsCandidates.slice(0, 2).map((item) => (
                  <Link
                    key={`vs-${item.site.id}`}
                    href={`/vs/${encodeURIComponent(report.target!.site.id)}-vs-${encodeURIComponent(item.site.id)}`}
                    className="inline-flex items-center rounded-full border border-border/70 bg-background px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground hover:border-primary/40 hover:text-primary transition-colors"
                  >
                    {displayName} vs {item.site.title}
                  </Link>
                ))}
              </div>
            )}
          </section>
        )}
        <Suspense
          fallback={
            <div className="h-64 rounded-3xl border border-border/70 bg-card/50 animate-pulse" />
          }
        >
          <SimilarHubClient initialQuery={decoded} initialReport={report} />
        </Suspense>
      </div>
      <Footer />
    </Container>
  )
}
