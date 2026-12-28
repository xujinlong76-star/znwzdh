import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

// A-03 v2：阻塞渲染（instant=false）让元数据与跳转在首字节前定型；
// 真 404 状态码由 proxy 存在性闸承担（lib/detail-gate.ts），页面级
// notFound() 只作 noindex 兜底。connection() 已证伪并禁用（会把路由
// 打回 PPR resume 流式壳，静态壳先刷 200）。
export const instant = false
import { ExternalLink, Link2, RefreshCw } from 'lucide-react'
import { Container } from '@/components/ui/container'
import { Footer } from '@/components/footer'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { JsonLd } from '@/components/json-ld'
import { SiteFavicon } from '@/components/site-favicon'
import { EmptyState } from '@/components/ui/empty-state'
import { cacheLife, cacheTag } from 'next/cache'
import { hubGetProbe } from '@/lib/server/hub'
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import { homeCacheLife } from '@/lib/server/home-cache-life'
import { safeDecodeParam } from '@/lib/server/route-params'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import { itemListLd } from '@/lib/seo/json-ld'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { ogImageUrl } from '@/lib/seo/og-text'
import { clampMetaDescription } from '@/lib/seo/site-description'
import { safeHref } from '@/lib/safe-url'
import { SiteOutboundLink } from '@/components/site-outbound-link'
import type { PublicPageDetail } from '@/lib/public-pages'
import PublicPageCopyLink from './public-page-copy-link'
import { clampMetaTitle } from '@/lib/seo/meta-title'

/**
 * 公开导航页（/pub/{slug}，服务端渲染 + 按需 ISR，Batch 3 第 6 项）。
 *
 * 一句话痛点：用户把一套导航整理好了，想发给别人直接打开一个不用登录的
 * 只读导航页；/pack 只是发一次的快照（hash、无 SEO、不能下线），合集与场景
 * 又都是站方精选、用户发不进去。
 *
 * 内容是 live 引用：发布时只存「哪个收藏文件夹」，读时按 owner + folder 现算
 * 收藏——发布后收藏增删自动跟随，页上明说「内容随发布者收藏更新」。
 * 只展示仍存在且 active 的站（broken/停用/已删不进公开页，与合集详情同口径）；
 * 公开读绝不返回 owner 身份；收藏备注（note）是私人内容，绝不返回、绝不渲染。
 *
 * 404 纪律与合集/场景页一致：只有中枢明确回 404（不存在或已下线）才
 * notFound()；中枢不可达是降级渲染（通用元数据 + 说明壳），不把抖动误伤成 404。
 * revalidate=60 与中枢公开页接口的 maxAge 对齐。
 *
 * 没有 loading.tsx：与合集详情同一条软 404 回归锁——骨架屏边界会先流式刷
 * 200，generateMetadata 里的 notFound() 就改不了状态码（见
 * test/route-state-coverage.test.ts 里 pub/[slug] 的豁免理由）。
 */

// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

/** 动态段要进入按需 ISR，必须存在 generateStaticParams；空数组 = 全部运行时生成 */
export async function generateStaticParams() {
  // Cache Components 下 generateStaticParams 返回空数组会报错：取到数据时返回 1 个真实参数预渲染，未列路径仍请求时生成；取不到数据时返回哨兵参数（页面对不存在的条目走 notFound，预渲染出一份 404 壳供构建校验）。公开分享无列表接口，直接用哨兵参数。
  return [{ slug: '__cc-prerender__' }]
}

// 公开导航页 canonical 路径（slug 编码）。
function pubCanonical(slug: string): string {
  return `/pub/${encodeURIComponent(slug)}`
}

// 取公开导航页详情（中枢 /api/public-pages/<slug>，60s 缓存）。
async function loadPublicPage(slug: string) {
  'use cache'
  cacheTag(HUB_CACHE_TAG)
  const probe = await hubGetProbe<PublicPageDetail>('/api/public-pages/' + encodeURIComponent(slug), 60)
  // 失败结果短命（与首页 homeCacheLife 同口径）：failed 探针的 noindex
  // 降级壳被 30/60/600 长缓存时，中枢恢复后爬虫仍抓到不可索引空壳。
  cacheLife(homeCacheLife(probe.status === 'failed'))
  return probe
  // revalidate 必须 >0：同 site/[id]——'use cache' 内探针 fetch 不进 Data Cache
  // 会被 Cache Components 判为运行时数据，预渲染被拦。
}

/**
 * 公开导航页元信息：标题与描述取自分享页本身，失败给通用兜底。
 *
 * 数据来源：loadPublicPage；404 判定放 metadata 管线（渲染体抛 notFound 会被 error 边界吞成 200）。
 */
export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {

  const { slug } = await params
  const safeSlug = safeDecodeParam(slug)
  if (!safeSlug) notFound()
  const probe = await loadPublicPage(safeSlug)
  // 真 404 状态码由 proxy 存在性闸承担（lib/detail-gate.ts）；这里的
  // notFound() 是闸放行后的兜底（Googlebot 阻塞元数据下仍可达真 404）
  if (probe.status === 'miss') notFound()
  const canonical = pubCanonical(safeSlug)
  if (probe.status === 'failed') {
    // 降级：不编造标题与条数，用通用标题（与合集详情页一致）；
    // 降级壳 noindex,follow，与详情页降级口径统一（#869），恢复后自动可索引。
    return {
      title: '公开导航页',
      description: '别人分享的导航页：不用登录就能看的只读站点清单。',
      alternates: { canonical },
      robots: { index: false, follow: true },
      ...(await pageShareMetadata({
        url: canonical,
        title: '公开导航页',
        description: '别人分享的导航页：不用登录就能看的只读站点清单。',
      })),
    }
  }
  const page = probe.data.page
  const count = probe.data.items.length
  // 发布者自填 description 直用无上限：统一 160 截断 + 纯空白退回真实条数合成。
  const description = clampMetaDescription(
    page.description,
    `「${page.title}」收录了 ${count} 个站点，不用登录就能看，按发布者整理顺序排列。`,
  )
  return {
    title: clampMetaTitle(page.title),
    description,
    alternates: { canonical },
    // ok 态空清单（站点事后下架/删除，实时解析为 0 条）与 failed 降级壳
    // 同口径 noindex,follow：只剩标题的薄页不得收录，条目恢复后自动消失。
    ...(count === 0 ? { robots: { index: false, follow: true } } : {}),
    ...(await pageShareMetadata({
      url: canonical,
      title: clampMetaTitle(page.title),
      description,
      imageUrl: ogImageUrl(canonical),
      imageAlt: `${page.title} · 公开导航页`,
    })),
  }
}

/**
 * 公开导航页服务端页：只读展示他人分享的站点清单，无需登录。
 *
 * 数据来源：loadPublicPage；miss 时 404，失败时给可重试的空态。
 */
export default async function PublicPage({ params }: { params: Promise<{ slug: string }> }) {

  const { slug } = await params
  const safeSlug = safeDecodeParam(slug)
  if (!safeSlug) notFound()
  const probe = await loadPublicPage(safeSlug)
  if (probe.status === 'miss') notFound()

  const ok = probe.status === 'ok'
  const page = ok ? probe.data.page : null
  const items = ok ? probe.data.items : []
  const origin = configuredSiteOrigin()
  const name = page?.title ?? '公开导航页'
  const canonical = pubCanonical(safeSlug)

  return (
    <Container as="main" id="main-content">
      <div className="py-4 sm:py-8 space-y-5 sm:space-y-6">
        <Breadcrumbs
          jsonLd={ok}
          items={[
            { label: '首页', path: '/' },
            { label: name, path: canonical },
          ]}
        />
        {origin && ok ? (
          <JsonLd
            data={itemListLd(
              origin,
              items.map((item) => ({ id: item.siteId, title: item.title })),
              `「${name}」站点`,
            )}
          />
        ) : null}
        {!ok ? (
          <EmptyState
            icon={<RefreshCw className="w-6 h-6 text-primary" aria-hidden />}
            title="公开页暂时打不开"
            description="中枢暂时不可达，页面内容没能加载出来。请稍后刷新重试——这不是该公开页被下线了。"
          />
        ) : (
          <>
            <header className="space-y-2">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <h1 className="text-2xl font-bold">{page?.title}</h1>
                  {page?.description ? <p className="text-muted-foreground">{page.description}</p> : null}
                  <p className="text-sm text-muted-foreground flex items-center gap-1.5">
                    <RefreshCw className="size-3.5" aria-hidden />
                    公开的只读导航页 · 共 {items.length} 个站点 · 内容随发布者收藏更新
                  </p>
                </div>
                <PublicPageCopyLink slug={safeSlug} />
              </div>
            </header>
            {items.length === 0 ? (
              <EmptyState
                icon={<Link2 className="w-6 h-6 text-primary" aria-hidden />}
                title="这里暂时没有可看的站点"
                description="发布者收藏夹里的站点都已失效或被移出，等发布者更新收藏后再来看看。"
              />
            ) : (
              <ul className="space-y-2">
                {items.map((item) => {
                  const href = safeHref(item.url)
                  return (
                    <li key={item.siteId} className="rounded-lg border bg-card">
                      <SiteOutboundLink siteId={item.siteId} title={item.title} href={href} className="flex min-h-11 items-center gap-3 px-3 py-2.5" rel="noreferrer noopener">
                        <SiteFavicon url={item.url} title={item.title} />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5 font-medium">
                            <span className="truncate">{item.title}</span>
                            <ExternalLink className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                          </span>
                          {item.description ? (
                            <span className="block truncate text-sm text-muted-foreground">{item.description}</span>
                          ) : null}
                        </span>
                        <Link2 className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                      </SiteOutboundLink>
                    </li>
                  )
                })}
              </ul>
            )}
          </>
        )}
      </div>
      <Footer />
    </Container>
  )
}
