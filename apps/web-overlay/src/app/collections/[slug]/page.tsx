import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

// A-03 v2：阻塞渲染（instant=false）让元数据与跳转在首字节前定型；
// 真 404 状态码由 proxy 存在性闸承担（lib/detail-gate.ts），页面级
// notFound() 只作 noindex 兜底。connection() 已证伪并禁用（会把路由
// 打回 PPR resume 流式壳，静态壳先刷 200）。
export const instant = false
import { Container } from '@/components/ui/container'
import { Footer } from '@/components/footer'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { JsonLd } from '@/components/json-ld'
import { cacheLife, cacheTag } from 'next/cache'
import { hubGet, hubGetProbe } from '@/lib/server/hub'
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import { safeDecodeParam } from '@/lib/server/route-params'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import { itemListLd } from '@/lib/seo/json-ld'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { ogImageUrl } from '@/lib/seo/og-text'
import { collectionMetaDescription } from '@/lib/seo/site-description'
import type { HubCollection, HubCollectionDetailSite } from '@/lib/navhub-api/collections'
import CollectionDetailView from './collection-detail-view'
import { projectCollectionSiteCards } from '@/lib/collection-site-card'
import { clampMetaTitle } from '@/lib/seo/meta-title'

/**
 * 精选专题详情页（服务端取数 + 客户端岛）。
 *
 * 为什么服务端化：站点卡片的 `/site/{id}` 内链要进 SSR HTML，改版前整页
 * useEffect 取数，爬虫首轮只看到骨架屏。服务端探活顺带解决了 metadata 的
 * 归属：原先由 layout 代劳，现在 page 自己就能导出 generateMetadata。
 *
 * 真 404：`hubGetProbe` 把「API 确认不存在（404）」与「取数失败」分开——
 * 只有确认下架才 notFound()；中枢挂了用通用元数据降级，客户端岛负责提示
 * 与重试。用 hubGet 折叠两者会把一次抖动误伤成 404。
 *
 * revalidate=60：与中枢侧专题接口的 maxAge 对齐；专题页是爬虫面，
 * 缓存让重复抓取不再每次打穿 hub。
 */

// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

/** 动态段要进入按需 ISR，必须存在 generateStaticParams；空数组 = 全部运行时生成 */
export async function generateStaticParams() {
  // Cache Components 下 generateStaticParams 返回空数组会报错：取到数据时返回 1 个真实参数预渲染，未列路径仍请求时生成；取不到数据时返回哨兵参数（页面对不存在的条目走 notFound，预渲染出一份 404 壳供构建校验）。
  const collections = await hubGet<Array<{ slug: string }>>('/api/collections', 3600)
  const first = collections?.find((c) => c?.slug)
  return [{ slug: first?.slug ?? '__cc-prerender__' }]
}

type CollectionDetail = { collection: HubCollection; sites: HubCollectionDetailSite[] }

/** generateMetadata 与页面共用；失败不进 'use cache'，外层当次降级 */
async function loadCollection(slug: string) {
  try {
    return await loadCollectionCached(slug)
  } catch {
    return { status: 'failed' as const }
  }
}

async function loadCollectionCached(slug: string) {
  'use cache'
  cacheLife({ stale: 30, revalidate: 60, expire: 600 })
  cacheTag(HUB_CACHE_TAG)
  const probe = await hubGetProbe<CollectionDetail>('/api/collections/' + encodeURIComponent(slug), 60)
  // revalidate 必须 >0：同 site/[id]——'use cache' 内探针 fetch 不进 Data Cache
  // 会被 Cache Components 判为运行时数据，预渲染被拦。
  if (probe.status !== 'failed') return probe
  // 中枢冷启动/瞬时抖动会让首探失败：降级壳没有 h1/JSON-LD，会被 ISR
  // 收录契约判红（CI 实测）。隔 300ms 重试一次，仍失败才走降级——真故障时
  // 降级语义不变。重试同样走 revalidate=60：失败的探针不会进 Data Cache，
  // 本次仍是实时读；用 0 会把整页钉成运行时数据（与 site/[id] 的 loadSite
  // 同款），'use cache' 失效。
  await new Promise((resolve) => setTimeout(resolve, 300))
  const retryProbe = await hubGetProbe<CollectionDetail>('/api/collections/' + encodeURIComponent(slug), 60)
  // 重试仍失败时抛错旁路 'use cache'，杜绝失败空壳被锁死 60s/600s；ok 与确认 miss 照常缓存。
  if (retryProbe.status === 'failed') throw new Error('collection-probe-failed')
  return retryProbe
}

/**
 * 合集详情页元数据：404 判定放 metadata 管线，中枢失败时用通用标题降级。
 */
export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {

  const { slug } = await params
  const safeSlug = safeDecodeParam(slug)
  if (!safeSlug) notFound()
  const probe = await loadCollection(safeSlug)
  // 真 404 状态码由 proxy 存在性闸承担（lib/detail-gate.ts）；这里的
  // notFound() 是闸放行后的兜底（Googlebot 阻塞元数据下仍可达真 404）
  if (probe.status === 'miss') notFound()
  const canonical = `/collections/${encodeURIComponent(safeSlug)}`
  if (probe.status === 'failed') {
    // 降级：不编造合集名，用通用标题（与改版前一致）。
    // noindex, follow 与 site/[id] 降级分支同口径：中枢抖动时这份通用标题
    // 薄壳会被 ISR 当正常快照落盘，本族又进 sitemap——不盖章，爬虫在缓存
    // 窗口内拿到的是可索引空页；下一 revalidate 周期正常快照覆盖，章随之消失。
    return {
      title: '合集详情',
      description: '该合集收录的站点',
      robots: 'noindex, follow',
      alternates: { canonical },
      ...(await pageShareMetadata({
        url: canonical,
        title: '合集详情',
        description: '该合集收录的站点',
      })),
    }
  }
  const col = probe.data.collection
  // 空合集（sites 全量清单为空）是薄壳：索引页已明示「空专题不上公开
  // 列表、不给空壳详情页背书」，详情页同口径 noindex,follow——外链/内链
  // 直达也不进索引；补站后下一 revalidate 周期标记自动消失。
  const isEmptyCollection = (probe.data.sites ?? []).length === 0
  // 短描述保留原句并补真实收录数/代表站点，超长截 160（#1215）
  const description = collectionMetaDescription({
    title: col.title,
    rawDescription: col.description,
    total: (probe.data.sites ?? []).length,
    topSiteTitles: (probe.data.sites ?? []).slice(0, 3).map((s) => s.title),
  })
  return {
    title: clampMetaTitle(col.title),
    description,
    ...(isEmptyCollection ? { robots: { index: false, follow: true } } : {}),
    alternates: { canonical },
    ...(await pageShareMetadata({
      url: canonical,
      title: clampMetaTitle(col.title),
      description,
      imageUrl: ogImageUrl(canonical),
      imageAlt: `${col.title} · 58q8专题`,
    })),
  }
}

/**
 * 合集详情页：面包屑、结构化数据与详情视图。
 * 数据来自 /api/collections/:slug。
 */
export default async function CollectionDetailPage({ params }: { params: Promise<{ slug: string }> }) {

  const { slug } = await params
  const safeSlug = safeDecodeParam(slug)
  if (!safeSlug) notFound()
  const probe = await loadCollection(safeSlug)
  if (probe.status === 'miss') notFound()

  const ok = probe.status === 'ok'
  const collection = ok ? probe.data.collection : null
  const sites = ok ? (probe.data.sites ?? []) : []
  const origin = configuredSiteOrigin()
  const name = collection?.title ?? safeSlug

  return (
    <Container as="main" id="main-content">
      <div className="py-4 sm:py-8 space-y-5 sm:space-y-6">
        <Breadcrumbs
          jsonLd={ok}
          items={[
            { label: '首页', path: '/' },
            { label: '合集', path: '/collections' },
            { label: name, path: `/collections/${encodeURIComponent(safeSlug)}` },
          ]}
        />
        {origin && ok ? (
          <JsonLd
            data={itemListLd(
              origin,
              sites.map((site) => ({ id: site.id, title: site.title })),
              `「${name}」站点`,
            )}
          />
        ) : null}
        <CollectionDetailView slug={safeSlug} initialCollection={collection} initialSites={projectCollectionSiteCards(sites)} />
      </div>
      <Footer />
    </Container>
  )
}
