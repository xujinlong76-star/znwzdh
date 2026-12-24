import type { Metadata } from 'next'
import { cacheLife, cacheTag } from 'next/cache'
import { Container } from '@/components/ui/container'
import { Footer } from '@/components/footer'
import { hubGet } from '@/lib/server/hub'
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import { homeCacheLife } from '@/lib/server/home-cache-life'
import { buildTagCloudPayload, type TagCloudPayload } from '@/lib/tag-cloud-payload'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { TagCloud } from '@/components/tag-cloud'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { JsonLd } from '@/components/json-ld'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import { absUrl, MAX_ITEM_LIST } from '@/lib/seo/json-ld'

/**
 * 标题与描述（2026-10-21 从 layout 迁来）。
 *
 * 为什么迁：根 layout 的 title.template 向孙级传递时，会被中间层的
 * 字符串 title 截断——本页的标题原先写在 `layout.tsx`，导致全部
 * 369 个 `/tags/[slug]` 页的 <title> 没有品牌后缀。放到 page 级
 * 后模板贯通（与 /sites、/site/[id] 同构）。
 *
 * og/twitter 走 pageShareMetadata 工厂：裸 `openGraph: { url }` 会整体
 * 替换根层默认值，运行时审计实测丢了 og:image/type/site_name/locale。
 */
export async function generateMetadata(): Promise<Metadata> {
  // 与页面同取数（'use cache' 同档共享）：取不到或无标签时页面是降级壳，
  // noindex,follow 不收录空壳（与 /brief、/scenes 同口径）。
  const payload = await loadTags()
  return {
    title: '标签总览',
    description: '按标签浏览全部站点，找到同一主题下的其它资源',
    alternates: { canonical: '/tags' },
    ...(!payload || payload.tags.length === 0
      ? { robots: { index: false, follow: true } }
      : {}),
    ...(await pageShareMetadata({
      url: '/tags',
      title: '标签总览',
      description: '按标签浏览全部站点，找到同一主题下的其它资源',
    })),
  }
}

/**
 * 标签云页（服务端取数 + 客户端岛渲染）。
 *
 * 为什么服务端化：标签链接必须进 **SSR HTML**。改版前整页是客户端组件，
 * useEffect 才取数，爬虫首轮与 link-graph.mjs（SSR 口径）看到的只有骨架屏
 * ——369 条标签内链对抓取等于不存在。现在服务端取数经 props 下发给
 * TagCloud 岛，首帧渲染即 SSR。
 *
 * 取数走 view=cloud 瘦身视图（只回 name/slug/count），且只把核心档
 * （count>=2）行下发首屏、长尾只带聚合统计——全量 2,646 条全字段
 * 488,925 B 原样进 flight 是 /tags 体积大头（见 lib/tag-cloud-payload）。
 * 长尾行在用户切档时由客户端按需取。
 * hubGet 失败返回 null → 交给客户端岛做降级提示 + 重试（不阻塞渲染）。
 *
 * revalidate=60：标签集合变更频率低（后台改标签不会秒级生效），
 * 但它是爬虫面页面——60s Data Cache 让重复抓取不再打穿中枢（Phase 6a）。
 * 后台改标签后最多 60s 体现在页面，与首页同档。
 *
 * metadata 在本页导出（2026-10-21 从 layout 迁来，见上方说明）——
 * route-titles 测试按 page→layout 顺序找标题来源，仍然命中本页。
 */
async function loadTags(): Promise<TagCloudPayload | null> {
  // Cache Components：页面顶层直接 await hubGet 属未缓存数据，预渲染直接报错
  // （2026-12-07 CI 镜像构建实测 /tags prerender 失败）；取数收进 'use cache'
  // 一档（60s + 中枢标签），与 sites 目录 loadSitesPage 同形。
  'use cache'
  cacheTag(HUB_CACHE_TAG)
  const tags = await hubGet<unknown>('/api/tags?minCount=1&view=cloud', 60)
  // 200 但形状不对（部署版本错位/中枢改壳）按取数失败处理，交给客户端岛
  // 降级重试；把对象直接塞给 TagCloud 会在 SSR 首帧 .filter 抛错整页崩。
  const payload = buildTagCloudPayload(tags)
  // 失败结果短命（与首页 homeCacheLife 同口径）：null 长缓存会把 noindex
  // 降级壳钉住分钟级（2026-12-24 线上冷访 55KB noindex、热访恢复实测）。
  cacheLife(homeCacheLife(payload === null))
  return payload
}

export default async function TagsPage() {
  const payload = await loadTags()
  // ItemList 的绝对 URL 只认配置口径 origin（NAVHUB_SITE_URL，生产为 www）；
  // 缺失时不输出，不读请求头取 origin——那会把静态路由拖成动态渲染。
  const origin = configuredSiteOrigin()
  // 只列核心档（count>=2，与 SSR 可见内链同源）按引用站点数降序取前
  // MAX_ITEM_LIST：长尾单站标签不进清单（其详情页本就弱索引），全量列
  // 会让 JSON-LD 膨胀成页面体积大头；降级/空数据时不输出空清单。
  const itemListTags = [...(payload?.tags ?? [])]
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, MAX_ITEM_LIST)
  return (
    <Container as="main" id="main-content">
      <div className="py-4 sm:py-8 space-y-5 sm:space-y-6">
        {/* 降级/空标签态 metadata 为 noindex：可见面包屑保留，BreadcrumbList
            同步关闭（与 generateMetadata 同一判定，不给空壳背书） */}
        <Breadcrumbs
          jsonLd={Boolean(payload && payload.tags.length > 0)}
          items={[
            { label: '首页', path: '/' },
            { label: '标签云', path: '/tags' },
          ]}
        />
        {origin && itemListTags.length > 0 ? (
          <JsonLd
            data={{
              '@context': 'https://schema.org',
              '@type': 'ItemList',
              name: '标签总览',
              numberOfItems: itemListTags.length,
              itemListElement: itemListTags.map((tag, i) => ({
                '@type': 'ListItem',
                position: i + 1,
                name: tag.name,
                url: absUrl(origin, `/tags/${encodeURIComponent(tag.slug)}`),
              })),
            }}
          />
        ) : null}
        <TagCloud initialTags={payload?.tags ?? null} initialSummary={payload?.summary ?? null} />
      </div>
      <Footer />
    </Container>
  )
}
