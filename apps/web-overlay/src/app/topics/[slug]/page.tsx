import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { cacheLife, cacheTag } from 'next/cache'
import { ArrowRight, ExternalLink, HelpCircle, LayoutGrid, Scale, Sparkles } from 'lucide-react'
import { Container } from '@/components/ui/container'
import { Footer } from '@/components/footer'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { JsonLd } from '@/components/json-ld'
import { SiteFavicon } from '@/components/site-favicon'
import { SiteOutboundLink } from '@/components/site-outbound-link'
import { LONGTAIL_TOPICS, getRelatedTopics, getTopicBySlug } from '@/lib/longtail-topics'
import {
  resolveTopicEntries,
  topicCanonicalPath,
  topicChineseLabel,
  topicFaqJsonLd,
  topicItemListJsonLd,
  topicMetaDescription,
  topicMetaTitle,
  topicPricingLabel,
  topicRegistrationLabel,
  topicSimilarHref,
} from '@/lib/longtail-topics-types'
import { similarTopicHref } from '@/lib/similar-helpers'
import { directSubLinks } from '@/lib/site-sub-links'
import { hubGet } from '@/lib/server/hub'
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { safeHref } from '@/lib/safe-url'
import { cn } from '@/lib/utils'
import type { SiteAction } from '@/types/navigation'

export const instant = false

export async function generateStaticParams() {
  return LONGTAIL_TOPICS.map((t) => ({ slug: t.slug }))
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>
}): Promise<Metadata> {
  const { slug } = await params
  const topic = getTopicBySlug(decodeURIComponent(slug))
  if (!topic) notFound()
  const title = topicMetaTitle(topic)
  const description = topicMetaDescription(topic)
  const canonical = topicCanonicalPath(topic.slug)
  return {
    title,
    description,
    alternates: { canonical },
    ...(await pageShareMetadata({ url: canonical, title, description })),
  }
}

function pricingBadgeClass(pricing: string) {
  if (pricing === 'free' || pricing === 'official') return 'border-success/40 bg-success/10 text-success-foreground'
  if (pricing === 'freemium') return 'border-primary/30 bg-primary/5 text-primary'
  return 'border-border/70 bg-muted/50 text-muted-foreground'
}

/** 一次缓存拉取全部 broken 站点 ID（slim 视图，上限 1000），供专题卡片抑制 /similar/ 404 死链；失败 fail-open 返回空集。 */
async function loadBrokenSiteIds(): Promise<string[]> {
  'use cache'
  cacheLife({ stale: 30, revalidate: 60, expire: 600 })
  cacheTag(HUB_CACHE_TAG)
  const rows = await hubGet<Array<{ id?: string }>>(
    '/api/sites?status=broken&limit=1000&view=sitemap',
    0,
    2_000,
  )
  if (!Array.isArray(rows)) return []
  return rows
    .map((r) => r?.id)
    .filter((id): id is string => typeof id === 'string' && id.length > 0)
}

/** 缓存拉取专题内各站的官方直达子站（actions）；单站失败 fail-open 忽略，不阻断专题页渲染。 */
async function loadTopicSubLinks(
  entries: readonly [string, string][],
): Promise<Array<[string, SiteAction[]]>> {
  'use cache'
  cacheLife({ stale: 30, revalidate: 60, expire: 600 })
  cacheTag(HUB_CACHE_TAG)
  const pairs = await Promise.all(
    entries.map(async ([id, href]): Promise<[string, SiteAction[]] | null> => {
      const site = await hubGet<{ actions?: SiteAction[] }>(
        '/api/sites/' + encodeURIComponent(href),
        0,
        2_000,
      )
      const subs = directSubLinks(site?.actions).slice(0, 4)
      return subs.length > 0 ? [id, subs] : null
    }),
  )
  return pairs.filter((p): p is [string, SiteAction[]] => p !== null)
}

export default async function LongtailTopicDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>
}) {
  const { slug } = await params
  const topic = getTopicBySlug(decodeURIComponent(slug))
  if (!topic) notFound()

  const baseResolved = resolveTopicEntries(topic)
  if (baseResolved.length === 0) notFound()

  const [brokenIds, subLinkPairs] = await Promise.all([
    loadBrokenSiteIds(),
    loadTopicSubLinks(baseResolved.map((item) => [item.site.id, item.site.href] as const)),
  ])
  const brokenSiteIds = new Set(brokenIds)
  const resolved = resolveTopicEntries(topic, new Map(subLinkPairs))
  const related = getRelatedTopics(topic)
  const origin = configuredSiteOrigin()
  const canonical = topicCanonicalPath(topic.slug)
  const externalRel = 'noopener noreferrer'

  return (
    <Container as="main" id="main-content">
      <JsonLd data={topicFaqJsonLd(topic)} />
      {origin ? <JsonLd data={topicItemListJsonLd(origin, topic, resolved)} /> : null}

      <div className="py-6 sm:py-10 max-w-5xl mx-auto space-y-8">
        <Breadcrumbs
          items={[
            { label: '首页', path: '/' },
            { label: '任务专题', path: '/topics' },
            { label: topic.query, path: canonical },
          ]}
        />

        {/* 首段结论 + SSR 锚点直跳 */}
        <header
          id="summary"
          className="border border-border/70 border-l-2 border-l-primary bg-card p-5 sm:p-7 shadow-2xs space-y-4 scroll-mt-20"
        >
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1 border border-border/70 bg-muted/40 px-2 py-0.5 font-medium text-foreground">
              <Sparkles className="w-3.5 h-3.5 text-primary" aria-hidden />
              <span>{topic.group}</span>
            </span>
            <span className="font-mono">收录 {resolved.length} 个站内真实入口</span>
            <Link href="/category" className="text-primary hover:underline">
              {topic.categoryHint ?? '全部工具分类'}
            </Link>
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-foreground">
            {topic.query}（{resolved.length} 个真实入口）
          </h1>
          <p className="text-sm sm:text-base leading-relaxed text-foreground">
            {topic.verdict}
          </p>
          {topic.disclaimer ? (
            <p className="text-xs leading-relaxed text-muted-foreground border-t border-border/50 pt-2.5">
              说明：{topic.disclaimer}
            </p>
          ) : null}

          <nav aria-label="本页锚点" className="flex flex-wrap gap-2 pt-1 text-xs">
            {[
              ['entries', `精选入口 (${resolved.length})`],
              ['compare', '对比表'],
              ['faq', '常见问题 (3)'],
              ['related-topics', '相关专题'],
            ].map(([anchorId, label]) => (
              <a
                key={anchorId}
                href={`#${anchorId}`}
                className="inline-flex min-h-11 sm:min-h-8 items-center border border-border/70 bg-background px-3 py-1 font-medium text-foreground hover:border-primary hover:text-primary"
              >
                {label}
              </a>
            ))}
          </nav>
        </header>

        {/* 5–10 真实入口卡片 */}
        <section id="entries" aria-labelledby="entries-heading" className="space-y-4 scroll-mt-20">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="entries-heading" className="flex items-center gap-2 text-base font-bold text-foreground">
              <LayoutGrid className="w-4 h-4 text-primary" aria-hidden />
              <span>精选入口（{resolved.length} 个，按任务推荐序）</span>
            </h2>
            <span className="text-xs text-muted-foreground">点击图标或站名可直达官网或站内详情</span>
          </div>

          <ol className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {resolved.map((item, idx) => {
              const simHref = topicSimilarHref(item.site.id, item.site.href, brokenSiteIds, similarTopicHref)
              return (
                <li
                  key={item.site.id}
                  className="flex flex-col justify-between gap-3 border border-border/70 bg-card p-4 shadow-2xs transition-colors hover:border-primary/50 min-w-0"
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <div
                      data-site-icon-frame=""
                      className="h-11 w-11 shrink-0 rounded-none border border-border/60 bg-muted/50 p-1.5 flex items-center justify-center overflow-hidden"
                    >
                      <SiteFavicon
                        title={item.site.title}
                        url={item.site.href}
                        icon={item.site.icon}
                        className="w-full h-full object-contain rounded-none"
                      />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex items-baseline justify-between gap-2">
                        <h3 className="text-sm font-bold text-foreground truncate">
                          <span className="mr-1.5 font-mono text-xs text-muted-foreground">{idx + 1}.</span>
                          <Link href={item.detailHref} className="hover:text-primary hover:underline">
                            {item.site.title}
                          </Link>
                        </h3>
                        <span className="shrink-0 text-[11px] text-muted-foreground">{item.site.categoryTitle}</span>
                      </div>
                      <p className="text-xs leading-relaxed text-foreground">{item.bestFor}</p>
                      <div className="flex flex-wrap gap-1.5 text-[11px]">
                        <span className={cn('border px-1.5 py-0.5 font-medium', pricingBadgeClass(item.pricing))}>
                          {topicPricingLabel(item.pricing)}
                        </span>
                        <span className="border border-border/70 bg-muted/40 px-1.5 py-0.5 text-muted-foreground">
                          {topicChineseLabel(item.chinese)}
                        </span>
                        <span className="border border-border/70 bg-muted/40 px-1.5 py-0.5 text-muted-foreground">
                          {topicRegistrationLabel(item.registration)}
                        </span>
                      </div>
                      {item.note ? (
                        <p className="text-[11px] text-muted-foreground leading-snug">备注：{item.note}</p>
                      ) : null}
                    </div>
                  </div>

                  {/* 子站直达（命中生态数据时自动展示） */}
                  {item.subLinks.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1.5 border-t border-border/40 pt-2 text-[11px]">
                      <span className="text-muted-foreground">官方子站：</span>
                      {item.subLinks.map((sl) => (
                        <SiteOutboundLink
                          key={sl.id}
                          siteId={item.site.id}
                          href={safeHref(sl.urlTemplate)}
                          title={`${item.site.title} - ${sl.label}`}
                          icon={item.site.icon}
                          rel={externalRel}
                          className="border border-border/60 bg-muted/30 px-1.5 py-0.5 text-foreground hover:border-primary hover:text-primary"
                        >
                          {sl.label}
                        </SiteOutboundLink>
                      ))}
                    </div>
                  ) : null}

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-2.5 text-xs">
                    <div className="flex flex-wrap items-center gap-3">
                      <Link
                        href={item.detailHref}
                        className="inline-flex min-h-11 sm:min-h-8 items-center text-primary hover:underline font-medium"
                      >
                        站内详情
                      </Link>
                      {simHref ? (
                        <Link
                          href={simHref}
                          className="inline-flex min-h-11 sm:min-h-8 items-center text-muted-foreground hover:text-primary hover:underline"
                        >
                          同类平替
                        </Link>
                      ) : null}
                    </div>
                    <SiteOutboundLink
                      siteId={item.site.id}
                      href={safeHref(item.site.href)}
                      title={item.site.title}
                      icon={item.site.icon}
                      rel={externalRel}
                      className="inline-flex min-h-11 sm:min-h-8 items-center gap-1 border border-border/70 bg-background px-3 py-1 font-medium text-foreground hover:border-primary hover:text-primary"
                    >
                      <span>直达官网</span>
                      <ExternalLink className="w-3.5 h-3.5" aria-hidden />
                    </SiteOutboundLink>
                  </div>
                </li>
              )
            })}
          </ol>
        </section>

        {/* 语义对比表（移动端横向滚动防整页溢出） */}
        <section id="compare" aria-labelledby="compare-heading" className="space-y-3 scroll-mt-20">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="compare-heading" className="flex items-center gap-2 text-base font-bold text-foreground">
              <Scale className="w-4 h-4 text-primary" aria-hidden />
              <span>{topic.query}横向对比表</span>
            </h2>
            <span className="text-[11px] text-muted-foreground sm:hidden">左右滑动查看完整对比 →</span>
          </div>
          <div className="overflow-x-auto border border-border/70 bg-card shadow-2xs">
            <table className="w-full min-w-[760px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-border/70 bg-muted/40 text-muted-foreground">
                  <th scope="col" className="px-3 py-2.5 font-semibold text-foreground">工具名称</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold text-foreground">费用模式</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold text-foreground">中文支持</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold text-foreground">注册/登录</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold text-foreground">适用场景</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold text-foreground">详情</th>
                </tr>
              </thead>
              <tbody>
                {resolved.map((item) => (
                  <tr key={item.site.id} className="border-b border-border/50 last:border-b-0">
                    <td className="px-3 py-2.5 font-medium text-foreground whitespace-nowrap">
                      <Link href={item.detailHref} className="hover:text-primary hover:underline">
                        {item.site.title}
                      </Link>
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">{topicPricingLabel(item.pricing)}</td>
                    <td className="px-3 py-2.5 whitespace-nowrap">{topicChineseLabel(item.chinese)}</td>
                    <td className="px-3 py-2.5 whitespace-nowrap">{topicRegistrationLabel(item.registration)}</td>
                    <td className="px-3 py-2.5 text-muted-foreground">{item.bestFor}</td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <Link href={item.detailHref} className="text-primary hover:underline">
                        查看
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* FAQ 三问（与 FAQPage JSON-LD 逐字同源） */}
        <section
          id="faq"
          aria-labelledby="faq-heading"
          className="border border-border/70 bg-card p-5 sm:p-6 shadow-2xs space-y-4 scroll-mt-20"
        >
          <h2 id="faq-heading" className="flex items-center gap-2 text-base font-bold text-foreground">
            <HelpCircle className="w-4 h-4 text-primary" aria-hidden />
            <span>常见问题解答</span>
          </h2>
          <dl className="space-y-4">
            {topic.faqs.map((faq) => (
              <div key={faq.q} className="border-t border-border/40 pt-3 first:border-t-0 first:pt-0">
                <dt className="text-sm font-semibold text-foreground">{faq.q}</dt>
                <dd className="mt-1 text-xs sm:text-sm leading-relaxed text-muted-foreground">{faq.a}</dd>
              </div>
            ))}
          </dl>
        </section>

        {/* 相关专题与站内总览内链网 */}
        <section id="related-topics" aria-labelledby="related-heading" className="space-y-3 scroll-mt-20">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="related-heading" className="text-base font-bold text-foreground">
              相关任务专题
            </h2>
            <Link href="/topics" className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
              <span>查看全部 {LONGTAIL_TOPICS.length} 个专题</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden />
            </Link>
          </div>
          {related.length > 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {related.map((rt) => (
                <Link
                  key={rt.slug}
                  href={topicCanonicalPath(rt.slug)}
                  className="group border border-border/70 bg-card p-3.5 shadow-2xs hover:border-primary hover:bg-primary/5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-foreground group-hover:text-primary">{rt.query}</span>
                    <span className="font-mono text-[11px] text-muted-foreground">{rt.entries.length} 站</span>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground line-clamp-2">{rt.verdict}</p>
                </Link>
              ))}
            </div>
          ) : null}
          <div className="flex flex-wrap gap-2 pt-1 text-xs">
            <Link href="/category" className="inline-flex min-h-11 sm:min-h-8 items-center border border-border/70 bg-muted/30 px-3 py-1 hover:border-primary hover:text-primary">
              工具分类总览
            </Link>
            <Link href="/scenes" className="inline-flex min-h-11 sm:min-h-8 items-center border border-border/70 bg-muted/30 px-3 py-1 hover:border-primary hover:text-primary">
              步骤化场景包
            </Link>
            <Link href="/similar" className="inline-flex min-h-11 sm:min-h-8 items-center border border-border/70 bg-muted/30 px-3 py-1 hover:border-primary hover:text-primary">
              找平替工具
            </Link>
          </div>
        </section>
      </div>
      <Footer />
    </Container>
  )
}
