import { cache } from 'react'
import { VideoContentLazy } from './video-content-lazy'
import { Metadata } from 'next/types'
import { ScrollToTop } from '@/components/ScrollToTop'
import { getProcessedData } from '@/lib/data-loader'
import { getFileContent } from '@/lib/github'
import { loadVideoCatalog } from '@/lib/video-catalog-read'
import { applyVideoTotalCounts, countVisibleVideos } from '@/lib/video-count'
import { projectCardCategory } from '@/lib/video-card-projection'
import { withSignedVideoIcons } from '@/lib/media-proxy'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { JsonLd } from '@/components/json-ld'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { Container } from '@/components/ui/container'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import { generateVideoItemListSchema } from '@/lib/video-seo'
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
const getData = cache(async () => {
  const [catalog, siteRaw] = await Promise.all([
    loadVideoCatalog(),
    getFileContent(SITE_PATH),
  ])
  const videosRaw = catalog.data
  const processed = getProcessedData(videosRaw as never, siteRaw as never)
  // 图片代理签名在服务端算好下发：客户端自己签会把 node:crypto 垫片打进首屏包
  return { ...processed, navigationData: withSignedVideoIcons(processed.navigationData) }
})

// 视频教程中心页元信息：可索引（库里是真实内容，2026-10-31 改判）。
export async function generateMetadata(): Promise<Metadata> {
  const { siteData, navigationData } = await getData()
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
    keywords: 'Bilibili, YouTube, Videos',
    icons: {
      icon: siteData.appearance.favicon,
    },
  }
}

/**
 * 视频教程中心服务端页：首屏每子方向只下发前 6 部精选视频（卡片投影）。
 *
 * 数据来源：getData（视频导航树 + 站点配置）。
 */
export default async function VideosPage() {
  const { navigationData, siteData } = await getData()

  // 首屏瘦身（2026-12-27 A 方案）：保留全量分类树结构与精准 totalCount，
  // 每（子）分类只下发前 6 部——与客户端 INITIAL_VISIBLE_PER_SUBCAT=6
  // 对齐，首屏实际只渲染前 2 分类 × 每组 6 张，展开子分类走
  // loadCategory→/api/videos?view=card 按需拉全量，不丢功能（view=card
  // 失败时展开只剩 6 条，现有 error 重试条兜底）。
  // 条目再过 view=card 同款卡片投影（lib/video-card-projection，与
  // /api/videos 共用单一白名单）：此前全字段下发，公网实测 /videos
  // 1,706,087B、单份 RSC flight ~640KB/~394 条（旧注释「~220KB」已
  // 随分类增长过期）；切片 10→6 + 投影后条目 ~236、单份 flight 目标
  // 200KB 量级，验收以部署后公网复测 ≤1.05MB 为准（守卫见
  // test/video-card-on-demand.test.ts 体积预算）。
  // totalCount 走 lib/video-count 的可见口径（58q8 ③）：与 /api/videos
  // 响应头、客户端概览计数同源，先补计数再切片再投影，总数不漂移。
  // 签名顺序：getData 已 withSignedVideoIcons 生成 mediaProxyIconUrl，
  // 投影在签名之后，白名单保留该字段，封面不破图。
  const counted = applyVideoTotalCounts(navigationData)
  const slicedCategories = counted.navigationItems.map(category => ({
    ...category,
    items: (category.items || []).slice(0, 6),
    subCategories: (category.subCategories || []).map(sub => ({
      ...sub,
      items: (sub.items || []).slice(0, 6),
    })),
  }))

  // ItemList JSON-LD（2026-12-18，#844 SEO 切片）：索引页此前无任何
  // 结构化数据，视频详情的发现链在总览层断一截。只列首屏可见集
  // （slicedCategories，每组前 6）展平去重后的条目，helper 内
  // 再按详情页 robots 口径过滤 indexable=false/broken/disabled 并截 50。
  // 顺序红线：visibleVideos 必须在投影之前从切片构建——投影丢
  // indexable/healthStatus，helper 靠它们过滤；投影只作用于下方
  // 传给 VideoContentLazy 的 prop。
  // origin 只认 configuredSiteOrigin()（NAVHUB_SITE_URL 口径），禁用
  // 读 headers 的 siteOrigin 防静态路由变动态；origin 缺失或可见集
  // 为空不输出，绝不落 helper 的假域默认值。
  const origin = configuredSiteOrigin()
  const seenVideoIds = new Set<string>()
  const visibleVideos = slicedCategories
    .flatMap(category => [
      ...(category.items || []),
      ...(category.subCategories || []).flatMap(sub => sub.items || []),
    ])
    .filter(item => {
      if (!item.id || seenVideoIds.has(item.id)) return false
      seenVideoIds.add(item.id)
      return true
    })

  const initialNavigationData: NavigationData = {
    ...counted,
    navigationItems: slicedCategories.map(projectCardCategory),
  }

  return (
    <>
      {origin && visibleVideos.length > 0 ? (
        <JsonLd data={generateVideoItemListSchema(visibleVideos, origin, '视频教程中心')} />
      ) : null}
      {/* 面包屑（#844，2026-12-24）：本页此前只有 ItemList、无可见面包屑
          与 BreadcrumbList，枢纽层足迹断档（/drama、/sites 等同级枢纽
          均有）。服务端 Breadcrumbs 同源出可见 DOM + JSON-LD，照
          /drama 同形包裹。
          jsonLd 必须跟着可见集走（复核项）：Breadcrumbs 的默认值是
          `jsonLd = true`，只按 origin 降级；而本页 generateMetadata 用
          countVisibleVideos > 0 决定 robots.index，目录读空时页面是
          noindex 薄页，此时再输出 BreadcrumbList 就是给不进索引的页面喂
          结构化数据（与 /sites 分页 ≥2、/tags 空态同口径）。所以这里显式
          传和 ItemList 同一判据（visibleVideos），两层 LD 同生同灭；
          可见面包屑本身照常渲染，空目录也给用户留导航。 */}
      <Container className="pt-4 sm:pt-6">
        <Breadcrumbs
          items={[
            { label: '首页', path: '/' },
            { label: '视频教程中心', path: '/videos' },
          ]}
          jsonLd={visibleVideos.length > 0}
        />
      </Container>
      <VideoContentLazy navigationData={initialNavigationData} siteData={siteData} />
      <ScrollToTop />
    </>
  )
}
