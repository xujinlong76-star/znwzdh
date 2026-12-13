import type { Metadata } from 'next'
import { cacheLife, cacheTag } from 'next/cache'
import { Container } from '@/components/ui/container'
import { Footer } from '@/components/footer'
import { hubGet } from '@/lib/server/hub'
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import type { HubTag } from '@/lib/navhub-api'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { TagCloud, type TagCloudInitialSummary } from '@/components/tag-cloud'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { HUB_KEYWORDS } from '@/lib/seo/keywords'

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
  const description = '按热门主题标签探索全站收录网站：覆盖开源自托管、免费好用、AI 写作绘画、效率办公、设计素材与开发者工具等数百个细分主题，快速发现同领域实用站点。'
  return {
    title: '标签总览',
    description: description,
    keywords: HUB_KEYWORDS.tagsIndex,
    alternates: { canonical: '/tags' },
    ...(await pageShareMetadata({
      url: '/tags',
      title: '标签总览',
      description,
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
 * `/api/tags` 不支持 limit（apps/api/src/routes/tags.ts 只读 minCount/group，
 * 客户端传的 limit=100 被静默忽略），这里同样不带 limit。
 * hubGet 失败返回 null → 交给客户端岛做降级提示 + 重试（不阻塞渲染）。
 *
 * revalidate=60：标签集合变更频率低（后台改标签不会秒级生效），
 * 但它是爬虫面页面——60s Data Cache 让重复抓取不再打穿中枢（Phase 6a）。
 * 后台改标签后最多 60s 体现在页面，与首页同档。
 *
 * metadata 在本页导出（2026-10-21 从 layout 迁来，见上方说明）——
 * route-titles 测试按 page→layout 顺序找标题来源，仍然命中本页。
 */
interface TagsInitialPayload {
  /** 首屏直出的核心主题标签（count >= 2，覆盖全部可点 <Link> 内链；长尾单站标签按需由客户端拉取） */
  coreTags: HubTag[]
  /** 服务端用全量标签算出的精准统计，避免首屏削减长尾对象后顶部数字失真 */
  summary: TagCloudInitialSummary
}

async function loadTags(): Promise<TagsInitialPayload | null> {
  // Cache Components：页面顶层直接 await hubGet 属未缓存数据，预渲染直接报错
  // （2026-12-07 CI 镜像构建实测 /tags prerender 失败）；取数收进 'use cache'
  // 一档（60s + 中枢标签），与 sites 目录 loadSitesPage 同形。
  // 性能优化（2026-12-13）：原全量把 ~1,616 条 count=1 长尾单站对象塞进 RSC Flight 致页面 938KB；
  // 默认首屏只渲染 count>=2 的核心主题（100% 保留全部可索引 <Link>），长尾单站改为切 Tab/搜索时按需拉取。
  'use cache'
  cacheLife({ stale: 30, revalidate: 60, expire: 600 })
  cacheTag(HUB_CACHE_TAG)
  const allTags = await hubGet<HubTag[]>('/api/tags?minCount=1', 60)
  if (!allTags) return null
  const coreTags: HubTag[] = []
  let singleTags = 0
  let coveredSites = 0
  for (const t of allTags) {
    const c = Number.isFinite(t.count) ? t.count : 0
    coveredSites += c
    if (c >= 2) coreTags.push(t)
    else singleTags++
  }
  return {
    coreTags,
    summary: {
      totalTags: allTags.length,
      singleTags,
      coveredSites,
    },
  }
}

export default async function TagsPage() {
  const loaded = await loadTags()
  return (
    <Container as="main" id="main-content">
      <div className="py-4 sm:py-8 space-y-5 sm:space-y-6">
        <Breadcrumbs
          items={[
            { label: '首页', path: '/' },
            { label: '标签云', path: '/tags' },
          ]}
        />
        <TagCloud initialTags={loaded ? loaded.coreTags : null} initialSummary={loaded?.summary} />
      </div>
      <Footer />
    </Container>
  )
}
