import { cache } from 'react'
import { cacheLife, cacheTag } from 'next/cache'
import { VideoContentLazy } from './video-content-lazy'
import { Metadata } from 'next/types'
import { ScrollToTop } from '@/components/ScrollToTop'
import { getProcessedData } from '@/lib/data-loader'
import { getFileContent } from '@/lib/github'
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import { loadVideoCatalog } from '@/lib/video-catalog-read'
import { applyVideoTotalCounts, countVisibleVideos } from '@/lib/video-count'
import { withSignedVideoIcons } from '@/lib/media-proxy'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import { breadcrumbLd, collectionPageLd } from '@/lib/seo/json-ld'
import { JsonLd } from '@/components/json-ld'
import type { NavigationData } from '@/types/navigation'

/**
 * NavHub 改动：数据改为从中枢异步读取（原为 import 构建期静态 JSON），
 * 使视频导航内容与站点配置都来自数据库；中枢不可用时回退到构建期基线。
 *
 * 为什么从 `force-dynamic` 改成 ISR（revalidate = 60）：
 *   - `getFileContent` 的读链路本来就带 Next Data Cache（`revalidateFromEnv`，默认 60s），
 *     `force-dynamic` 把这一层缓存整个废掉 —— 每个请求都要打一次中枢，
 *     而读到的东西最多只差 60 秒；
 *   - `/hot` 早就用的是 `revalidate = 60`，同类页面（内容由后台策划、`noindex`）
 *     没有理由一半 ISR 一半动态；
 *   - 元信息不会「固化在构建产物里」：`generateMetadata` 在每次再生成时都会重跑。
 *
 * 注意：这里的 60 与 `NAVHUB_STORAGE_REVALIDATE_S` 的默认值对齐。若把该环境变量
 * 设为 0（关掉数据缓存、要求后台改完立刻可见），页面仍会有 60s 的 ISR 窗口 ——
 * Next 要求 `revalidate` 是静态字面量，无法读环境变量。
 */
// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

const SITE_PATH = 'src/navsphere/content/site.json'

/**
 * `generateMetadata` 与页面组件各调一次，用 React 的 `cache` 合并成**同一请求内一次读取**。
 * （Data Cache 命中时本来也不贵，但两条链路各自 await 会让首字节多等一轮微任务调度，
 * 且一旦适配器冷却降级，重复调用就是双倍失败重试。）
 *
 * 视频目录走 loadVideoCatalog（分片读）：videos.json 本体 7MB+ 超 Data Cache
 * 上限、只能 no-store 实时读，曾让本页 ISR 名存实亡；中枢写后派生的分类
 * 分片每片 ≤457KB 可正常进缓存，分片不可用时该模块自动回落整包读。
 */
async function loadVideosPageData() {
  'use cache'
  cacheLife({ stale: 30, revalidate: 60, expire: 600 })
  cacheTag(HUB_CACHE_TAG)
  const [catalog, siteRaw] = await Promise.all([
    loadVideoCatalog(),
    getFileContent(SITE_PATH),
  ])
  const videosRaw = catalog.data
  const processed = getProcessedData(videosRaw as never, siteRaw as never)
  // 性能优化（2026-12-13）：
  //   1. 先算精准 totalCount 并切片每组前 6 部，再只对首屏几百条做 HMAC 图标签名，
  //      避免对全库 5,578 条视频逐条跑加密签名后丢弃 90%；同时经 'use cache' 60s 跨请求缓存。
  //   2. 切片长度与客户端 INITIAL_VISIBLE_PER_SUBCAT（=6）对齐：此前 SSR 发 10 条
  //      而首屏只渲染 6 条，多出的 4 条 × 每个分组既进 SSR HTML 又进 RSC 载荷，
  //      属于纯浪费（2026-12-13 实测 /videos 812KB，其中卡片 HTML 370KB + RSC 353KB）。
  //      用户点「展开全部」时才走 loadCategory 按 categoryId 拉整类，功能不受影响。
  const INITIAL_ITEMS_PER_GROUP = 6
  const counted = applyVideoTotalCounts(processed.navigationData)
  const sliced: NavigationData = {
    ...counted,
    navigationItems: counted.navigationItems.map(category => ({
      ...category,
      items: (category.items || []).slice(0, INITIAL_ITEMS_PER_GROUP),
      subCategories: (category.subCategories || []).map(sub => ({
        ...sub,
        items: (sub.items || []).slice(0, INITIAL_ITEMS_PER_GROUP),
      })),
    })),
  }
  return {
    siteData: processed.siteData,
    initialNavigationData: withSignedVideoIcons(sliced),
  }
}

const getData = cache(async () => loadVideosPageData())

// 视频教程中心页元信息：可索引（库里是真实内容，2026-10-31 改判）。
export async function generateMetadata(): Promise<Metadata> {
  const { siteData, initialNavigationData: navigationData } = await getData()
  // 空目录/降级壳不收录（#844，承接 /brief、/scenes 与 #873 列表页口径）：
  // 目录读空时页面只剩空壳，无条件 index:true 会把薄页喂给索引；有真实
  // 可见视频才 index:true。计数走 countVisibleVideos 全站唯一可见口径，
  // 与页面 totalCount 同源，不另算一套。
  const hasVideos = countVisibleVideos(navigationData.navigationItems ?? []) > 0

  return {
    // 只写页面名：根 layout 的 title.template 会统一追加站点名
    title: '视频教程中心',
    // 点击行为是站内播放页播放或无播放配置时直达原站；弹窗版播放器已删除（F-15）
    description: '按分类浏览收录的视频教程与精品课程，支持站内播放页播放或直达原站观看',
    alternates: { canonical: '/videos' },
    // 收录口径（2026-10-28 复核 + 2026-10-31 改判）：
    //   库里是**真实内容**——video_categories 12 个类目（带 harvest_policy）、
    //   video_items 5578 条（含 platform / external_id / duration_sec / quality_score）。
    //   原先判据「内容是占位、链接指向第三方视频站」都不成立，故改判为可索引；
    //   sitemap 静态清单（lib/seo/sitemap-entries.ts 的 STATIC_PATHS）与本行的
    //   robots 必须同口径，两边都已改，不留「一边 sitemap 一边 noindex」的打架状态。
    robots: { index: hasVideos, follow: true },
    ...(await pageShareMetadata({
      url: '/videos',
      title: '视频教程中心',
      description: '按分类浏览收录的视频教程与精品课程，支持站内播放页播放或直达原站观看',
    })),
    keywords: 'AI视频教程,编程教程,技术课程,B站教程,开发者视频,山羊胡导航',
    icons: {
      icon: siteData.appearance.favicon,
    },
  }
}

/**
 * 视频教程中心服务端页：首屏每子方向只下发前 10 部精选视频。
 *
 * 数据来源：getData（视频导航树 + 站点配置）。
 */
export default async function VideosPage() {
  const { initialNavigationData, siteData } = await getData()
  const origin = configuredSiteOrigin()

  // ItemList JSON-LD（2026-12-18，#844 SEO 切片）：索引页此前无任何
  // 结构化数据，视频详情的发现链在总览层断一截。只列首屏可见集
  // （initialNavigationData，每组前 10）展平去重后的条目，helper 内
  // 再按详情页 robots 口径过滤 indexable=false/broken/disabled 并截 50。
  // origin 只认 configuredSiteOrigin()（NAVHUB_SITE_URL 口径），禁用
  // 读 headers 的 siteOrigin 防静态路由变动态；origin 缺失或可见集
  // 为空不输出，绝不落 helper 的假域默认值。
  const origin = configuredSiteOrigin()
  const seenVideoIds = new Set<string>()
  const visibleVideos = initialNavigationData.navigationItems
    .flatMap(category => [
      ...(category.items || []),
      ...(category.subCategories || []).flatMap(sub => sub.items || []),
    ])
    .filter(item => {
      if (!item.id || seenVideoIds.has(item.id)) return false
      seenVideoIds.add(item.id)
      return true
    })

  return (
    <>
      {origin ? (
        <JsonLd
          data={[
            breadcrumbLd(origin, [
              { label: '首页', path: '/' },
              { label: '视频教程中心', path: '/videos' },
            ]),
            collectionPageLd(origin, {
              name: '视频教程中心',
              path: '/videos',
              description: '按分类浏览收录的视频教程与精品课程，支持站内播放页播放或直达原站观看',
            }),
          ]}
        />
      ) : null}
      <VideoContentLazy navigationData={initialNavigationData} siteData={siteData} />
      <ScrollToTop />
    </>
  )
}
