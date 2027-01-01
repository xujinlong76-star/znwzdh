import type { Metadata } from 'next'
import { Container } from '@/components/ui/container'
import { Footer } from '@/components/footer'
import { cacheLife, cacheTag } from 'next/cache'
import { hubGet } from '@/lib/server/hub'
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import { homeCacheLife } from '@/lib/server/home-cache-life'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { JsonLd } from '@/components/json-ld'
import { collectionItemListLd } from '@/lib/seo/json-ld'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { CollectionBoard } from '@/components/collection-board'
import type { HubCollection } from '@/lib/navhub-api/collections'

/**
 * 精选专题列表页（服务端取数 + 客户端岛渲染）。
 *
 * 为什么服务端化（Batch D，2026-10-21）：合集卡片的 `/collections/{slug}`
 * 内链必须进 **SSR HTML**。改版前整页是客户端组件、useEffect 取数，
 * link-graph 实测 4 个合集详情页 100% 孤岛（索引页的链接爬虫看不见）。
 * 现在服务端取数经 props 下发给 CollectionBoard 岛，首帧渲染即 SSR。
 *
 * revalidate=60：合集是低频变更的人工策划内容，爬虫面走 Data Cache
 * （与 /tags 家族同档，Phase 6a 口径）。hubGet 失败返回 null →
 * 交给客户端岛自动重取 + 降级提示（不阻塞渲染）。
 *
 * 面包屑用服务端 Breadcrumbs（带 BreadcrumbList JSON-LD）：本页已是
 * 服务端组件，不再需要客户端版 Trail——JSON-LD 与可见足迹同源进 SSR。
 */
/**
 * 合集列表元信息：标题/描述/canonical 与 layout 同口径（layout 的
 * title.template 给本页字符串标题追加站点名，与原 default 渲染一致），
 * 只多一件事——取不到或无合集时页面是降级壳，noindex,follow 不收录
 * 空壳（与 /brief、/scenes 同口径）。条件 robots 只能放 page 级：
 * 放 layout 会级联到 /collections/[slug] 详情页。
 */
export async function generateMetadata(): Promise<Metadata> {
  const cols = await loadCollections()
  return {
    title: '合集',
    description: '按主题整理的站点合集',
    alternates: { canonical: '/collections' },
    ...(!cols || cols.length === 0 ? { robots: { index: false, follow: true } } : {}),
    ...(await pageShareMetadata({
      url: '/collections',
      title: '合集',
      description: '按主题整理的站点合集',
    })),
  }
}

async function loadCollections(): Promise<HubCollection[] | null> {
  'use cache'
  cacheTag(HUB_CACHE_TAG)
  const cols = await hubGet<HubCollection[]>('/api/collections', 0)
  // 失败结果短命（与首页 homeCacheLife 同口径），不把 noindex 降级壳长缓存。
  cacheLife(homeCacheLife(cols === null))
  return cols
}

export default async function CollectionsPage() {
  const cols = await loadCollections()
  // ItemList 的绝对 URL 只认配置口径 origin（NAVHUB_SITE_URL，生产为 www）；
  // 缺失时不输出，不读请求头取 origin——那会把静态路由拖成动态渲染。
  const origin = configuredSiteOrigin()
  // 只列可见集：空专题（siteCount 明确为 0）不上公开列表（collection-board
  // 同口径），ItemList 不给空壳详情页背书；siteCount 未知保留，防旧接口误杀。
  const visibleCols = (cols ?? []).filter((c) => c.siteCount !== 0)
  return (
    <Container as="main" id="main-content">
      <div className="py-4 sm:py-8 space-y-5 sm:space-y-6">
        {/* 降级/无合集态 metadata 为 noindex：可见面包屑保留，BreadcrumbList
            同步关闭（与 generateMetadata 同一判定，不给空壳背书） */}
        <Breadcrumbs
          jsonLd={Boolean(cols && cols.length > 0)}
          items={[
            { label: '首页', path: '/' },
            { label: '合集', path: '/collections' },
          ]}
        />
        {origin && visibleCols.length > 0 ? (
          <JsonLd
            data={collectionItemListLd(
              origin,
              visibleCols.map((c) => ({ slug: c.slug, title: c.title })),
              '合集',
            )}
          />
        ) : null}
        <CollectionBoard initialCollections={cols} />
      </div>
      <Footer />
    </Container>
  )
}
