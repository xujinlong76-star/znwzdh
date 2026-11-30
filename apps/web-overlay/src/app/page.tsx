import { NavigationContent } from "@/components/navigation-content";
import { HomePluginSpotlight } from "@/components/home-plugin-spotlight";
import { normalizeCardDisplayMode, type CanonicalCardDisplayMode } from "@/lib/modular/card-display-modes";
import { computeHomeTodayBadge } from "@/lib/home-today-summary";
import { hubGet } from "@/lib/server/hub";
import type { HubPluginItem } from "@/lib/navhub-api";
import { Metadata } from "next/types";
import { collectDramaSites, countCategorySites } from "@/lib/drama-sites";
import { getFirstDramaPoster } from "@/lib/server/cinema-media";
import type { CinemaInitialData } from "@/components/home-drama-cinema";
import { configuredSiteOrigin } from "@/lib/seo/origin";
import { webSiteLd, organizationLd } from "@/lib/seo/json-ld";
import { JsonLd } from "@/components/json-ld";
import { pageShareMetadata } from "@/lib/seo/metadata";
import {
  getData,
  getHomeSeo,
  homeCardsPerGroup,
  homeInitialSsrCategories,
  loadDirectoryLinks,
} from "@/lib/server/home-data";

/**
 * ISR：60 秒再验证（2026-10-21 从 force-dynamic 改来）。
 *
 * 为什么改：首页每个请求都同步读一次中枢，Googlebot 抓一次就是一次全量
 * 读取，标签云/目录页的爬虫突发还会放大成并发读。现在读请求本身带
 * `next: { revalidate: 60 }` 进 Data Cache（storage-adapter.ts 的
 * HttpAdapterOptions.revalidateS），路由配 revalidate 即 ISR：缓存期内
 * 本地渲染秒回，过期后 Next 先吐旧页面再后台再生，没有请求阻塞在枢纽上。
 *
 * 代价（知情交易）：后台改导航后最多 60s 全站可见（NAVHUB_STORAGE_REVALIDATE_S
 * 可调，置 0 退回实时读）。导航是人工策划内容，变更以天计，这个延迟换
 * 爬虫预算与中枢负载划算。sitemap 用 3600 是同一模式更激进的档位。
 *
 * 仍会动态渲染的一种可接受降级：中枢开启鉴权（带 Authorization 的 fetch 不进缓存）。
 * origin 走 configuredSiteOrigin()（只读环境变量），所以未注入 NAVHUB_SITE_URL 时首页
 * 仍然是预渲染的，代价只是这份 WebSite/Organization JSON-LD 不输出、分享图地址落回
 * localhost；配上变量后一个 revalidate 周期自愈。
 */
export const revalidate = 60;

/**
 * 历史包袱（保留备查）：这里曾经是 force-dynamic，原因是构建期预渲染会把
 * <title> 固化（库里已改标题，产物里还是构建时的回退值）。ISR 解决了同
 * 一类问题的正确姿势——元信息随 60s 再验证更新，既不固化也不用每请求
 * 打穿中枢。若哪天标题又出现「改了不变」，先查 ISR 再验证是否在跑，
 * 而不是把 revalidate 改回 force-dynamic。
 */

function searchEngineVerification(): Metadata['verification'] | undefined {
  const google = process.env.GOOGLE_SITE_VERIFICATION?.trim();
  const bing = process.env.BING_SITE_VERIFICATION?.trim();
  const baidu = process.env.BAIDU_SITE_VERIFICATION?.trim();
  const so360 = process.env.SITE_VERIFICATION_360?.trim();
  const sogou = process.env.SOGOU_SITE_VERIFICATION?.trim();

  const other: Record<string, string> = {};
  if (bing) other["msvalidate.01"] = bing;
  if (baidu) other["baidu-site-verification"] = baidu;
  if (so360) other["360-site-verification"] = so360;
  if (sogou) other["sogou_site_verification"] = sogou;

  const verification: NonNullable<Metadata['verification']> = {};
  if (google) verification.google = google;
  if (Object.keys(other).length > 0) verification.other = other;
  return Object.keys(verification).length > 0 ? verification : undefined;
}

export async function generateMetadata(): Promise<Metadata> {
  const { siteData } = await getData();
  const verification = searchEngineVerification();
  // title/description 走搜索口径合成（见 getHomeSeo）：后台原文案是品牌自述，
  // 直接当 <title> 会让全站权重最高的页面没有任何搜索词。
  const seo = await getHomeSeo();

  return {
    title: { absolute: seo.title },
    description: seo.description,
    // canonical 只写相对路径，交给 metadataBase 解析成绝对地址；
    // RSS 用 alternates.types 声明，聚合器与浏览器扩展据此自动发现 feed
    alternates: {
      canonical: '/',
      types: { 'application/rss+xml': '/feed.xml' },
    },
    // 页面级 share 元信息必须整体走 helper：裸写 openGraph 会把根布局的
    // type/siteName/locale/images 整体顶掉（Next 不深合并）
    ...(await pageShareMetadata({
      url: '/',
      title: seo.title,
      description: seo.description,
    })),
    keywords: siteData.basic.keywords,
    icons: {
      icon: siteData.appearance.favicon,
    },
    ...(verification ? { verification } : {}),
  };
}

/**
 * 展示模式的 Zero-CLS SSR 由「中间件 Cookie 重写 + /vm/[mode] 预渲染变体」实现：
 * `src/proxy.ts` 在 `/` 读取 `nav_view_mode` Cookie，命中非 standard 合法模式时
 * 透明重写到对应 `/vm/[mode]` 变体（构建期已按 revalidate=60 预渲染）；未命中则落
 * 本页 standard 变体。两条路径都不读 cookies()——首页得以保持 ISR（revalidate=60
 * 生效、不落 ƒ），Zero-CLS 与 ISR 契约（check-isr-routes.mjs 的 `/` 必须 ●）共存。
 */
export default async function HomePage({ params }: { params?: Promise<{ mode?: string }> }) {
  // WebSite 结构化数据：全站唯一入口页挂一份即可。
  // SearchAction 已接入：/search 结果页上线且 ?q= 端点经 2026-11-11 生产实测
  // 可达、结果真实（红线 1 的前置条件消失，见 lib/seo/json-ld.ts 文件头）。
  // 不写 aggregateRating（没有评价体系）。
  // origin 只读配置：首页带 revalidate，一旦回退到 headers() 就会在构建期落成 ƒ、
  // 60s 缓存静默作废（缺配置的正确降级是「这份 JSON-LD 不输出」，地址保持相对）。
  const origin = configuredSiteOrigin();
  const seo = await getHomeSeo();
  // 导航数据与目录带互不依赖：串行 await 等于在白送一个中枢往返的 TTFB，
  // 而首页是爬虫面第一入口（getData 内部已并行，loadDirectoryLinks 内部也已并行）。
  // 影院首张海报的读取同样独立，并进同一批（升级第 1 条：LCP）。
  // 展示模式：中间件已按 Cookie 把请求重写到 /vm/[mode] 变体（见文件头注释），
  // 这里把路由参数归一化为规范模式；直接命中本页（/）即 standard 变体。
  const initialCardDisplayMode: CanonicalCardDisplayMode = normalizeCardDisplayMode(
    (await params)?.mode,
  );
  const [{ navigationData, siteData, degraded }, directoryLinks, cinemaPoster, featuredRes] = await Promise.all([
    getData(),
    loadDirectoryLinks(),
    getFirstDramaPoster(),
    // P2-12：首页插件精选区（与市场页同款取数口径：featured + sort=featured + limit=6）。
    // 取不到（中枢抖动）返回 null，精选区只留入口、不编假插件名。
    hubGet<{ items: HubPluginItem[]; total: number }>('/api/plugins?featured=true&sort=featured&limit=6', 60),
  ]);
  // 影院区首屏初始数据（升级第 1 条）：服务端用同一份导航数据算好榜单与横幅
  // 站数，随 RSC 一起下发，影院组件就不再请求 /api/home/navigation；首张海报
  // （读不到时为 null，组件自动退化为客户端 fetch 兜底）直接进 SSR HTML。
  const navigationItems = navigationData?.navigationItems;
  const cinemaInitial: CinemaInitialData = {
    poster: cinemaPoster,
    dramaSites: Array.isArray(navigationItems) ? collectDramaSites(navigationItems) : [],
    aiToolsCount: Array.isArray(navigationItems)
      ? countCategorySites(navigationItems, "reg-ai-tools", "AI 工具")
      : null,
    navStatus: Array.isArray(navigationItems) ? "done" : "failed",
  };

  const todayBadge = computeHomeTodayBadge();

  return (
    <>
      {/* 插件精选区（M-01 要求「首页有可见区块」）2026-11-25 位置调整：从内容之前
          移到内容之后。实测它占首屏 桌面 174px / 移动 324px（38%），把第一张站卡挤到
          y=653；精选是「发现型」内容，排在找站结果之后更符合任务顺序。可见性不变。 */}
      <NavigationContent
        navigationData={navigationData}
        siteData={siteData}
        directoryLinks={directoryLinks}
        cardsPerGroup={homeCardsPerGroup()}
        initialCategoryLimit={homeInitialSsrCategories()}
        initialCardDisplayMode={initialCardDisplayMode}
        cinemaInitial={cinemaInitial}
        pluginItems={featuredRes ? featuredRes.items : null}
        pluginSpotlight={<HomePluginSpotlight items={featuredRes ? featuredRes.items : null} />}
        todayBadge={todayBadge}
        degradedCatalog={degraded}
      />
      {origin ? (
        <>
          <JsonLd
            data={webSiteLd(
              origin,
              siteData.basic.title,
              seo.description,
              `${origin.replace(/\/+$/, "")}/search?q={search_term_string}`,
            )}
          />
          <JsonLd
            data={organizationLd(origin, siteData.basic.title, '/icons/icon-512.png', seo.description)}
          />
        </>
      ) : null}
    </>
  );
}