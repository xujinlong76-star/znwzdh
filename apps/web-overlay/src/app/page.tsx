import { cache, Suspense } from "react";
import { NavigationContent } from "@/components/navigation-content";
import { RouteSkeleton } from "@/components/route-skeleton";
import { normalizeCardDisplayMode, type CanonicalCardDisplayMode } from "@/lib/modular/card-display-modes";
import { cacheLife, cacheTag } from "next/cache";
import { hubGet } from "@/lib/server/hub";
import { homeCacheLife } from "@/lib/server/home-cache-life";
import { HUB_CACHE_TAG } from "@/lib/server/hub-cache";
import type { HubPluginItem } from '@/lib/navhub-api/plugins';
import { Metadata } from "next/types";
import { getProcessedData } from "@/lib/data-loader";
import { buildHomeCategoryIndex, trimInitialCategory, type HomeCategoryIndex } from "@/lib/modular/category-index";
import { collectDramaSites, countCategorySites } from "@/lib/drama-sites";
import { getFirstDramaPoster } from "@/lib/server/cinema-media";
import type { CinemaInitialData } from "@/components/home-drama-cinema";
import { getFileContentFresh } from "@/lib/github";
import { loadNavigationCatalog, repairCatalogWithDoc } from "@/lib/navigation-catalog-read";
import { configuredSiteOrigin } from "@/lib/seo/origin";
import { webSiteLd, organizationLd } from "@/lib/seo/json-ld";
import { JsonLd } from "@/components/json-ld";
import { normalizeBrandName, pageShareMetadata, sanitizeBrandText } from "@/lib/seo/metadata";
import { MIN_SITES_FOR_CATEGORY_INDEX } from "@/lib/seo/thresholds";
import {
  homeMetaDescription,
  homeMetaKeywords,
  SITE_DESCRIPTION_MAX,
} from "@/lib/seo/site-description";
import { descendantSiteCounts, sumCategoryCounts } from "@/lib/seo/category-totals";
import { isCountableSiteItem } from "@/lib/site-counts";
import { categoryUrlKey, isHiddenCategory } from "@/lib/seo/category-url";
import {
  categoryDisplayName,
  loadActiveCategoryCounts,
  loadCategories,
} from "@/lib/server/categories";

/**
 * 从存储层读取首页数据。
 *
 * NavHub 改动点：上游这里直接 import 构建期静态 JSON，改成经由 StorageAdapter 异步读取，
 * 因此首页内容反映的是数据库（中枢）里的真实数据（ISR 60s 再验证，见下方 revalidate）。
 *
 * 注意：JSON 的 import 已移除，路径常量与上游保持一致，便于后续跟进上游更新。
 */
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
// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

/**
 * 历史包袱（保留备查）：这里曾经是 force-dynamic，原因是构建期预渲染会把
 * <title> 固化（库里已改标题，产物里还是构建时的回退值）。ISR 解决了同
 * 一类问题的正确姿势——元信息随 60s 再验证更新，既不固化也不用每请求
 * 打穿中枢。若哪天标题又出现「改了不变」，先查 ISR 再验证是否在跑，
 * 而不是把 revalidate 改回 force-dynamic。
 */

const SITE_PATH = "src/navsphere/content/site.json";

async function loadFeaturedPlugins() {
  'use cache'
  cacheTag(HUB_CACHE_TAG)
  // 精选区是可降级区块（取不到只留入口），却在首页 Promise.all 内阻塞整页
  // SSR：显式 2s 上限，不让它用 hubGet 默认 10s 拖首屏 TTFB。
  const res = await hubGet<{ items: HubPluginItem[]; total: number }>('/api/plugins?featured=true&sort=featured&limit=6', 0, 2_000)
  // 200 但 items 非数组（部署错位/中枢改壳）按取不到降级 null：
  // HomePluginSpotlight 对 items 做 .slice，对象形状会让首页 SSR 整页抛错。
  const result = res && Array.isArray(res.items)
    ? res.items.filter((item) => item && typeof item.id === "string" && typeof item.slug === "string" && typeof item.name === "string" && typeof item.kind === "string")
        .slice(0, 6).map(({ id, slug, name, kind }) => ({ id, slug, name, kind }))
    : null
  // 精选仍按 #955 只下发摘要；取数失败短命，不缓存分钟级空结果。
  cacheLife(homeCacheLife(result === null))
  return result
}

const getData = cache(async () => {
  return loadHomeData()
})

async function loadHomeData() {
  'use cache'
  // revalidate 60 与上方 ISR 60s 契约一致（后台改导航 ≤60s 全站可见）。
  // 写后秒级生效靠写路径的 revalidateTag（/api/hub 代理）与中枢写库
  // 完成后的 /api/revalidate 主动失效；60s 窗口只是无失效时的兜底。
  // 曾被 Cache Components 试点改到 300 致直写收敛超窗（2026-12-09
  // 门槛①复现）；正常结果也勿再缩小——15s 时构建期预渲染会撞动态数据
  // bailout（同轮实证），降级结果单独分档，收敛问题走失效路径解决。
  cacheTag(HUB_CACHE_TAG)
  // U-36：导航改读中枢派生的分片（index + 按分类分片），不再读 2MB 整包；
  // 拼装树在渲染字段上与整包逐字等值（见 navigation-catalog-read.test.ts）。
  // 校验不过时 loadNavigationCatalog 自动回落整包读，永不比现状差；degraded 只在整包读回退构建期基线时才置 true（活数据不挂横幅）。
  // 回滚位：NAVHUB_NAVIGATION_READ_MODE=doc。
  // 分片缺根修复：中枢库种子只在建库时跑，权威树后加的根（如短剧）不会自动
  // 进库、分片里也没有，侧边栏与首页目录会缺它；repairCatalogWithDoc 只在
  // 缺根时读整包补回，齐备时不碰整包。
  // 读中枢走实时链路（fresh）：本函数已有 'use cache' 60 秒一层缓存，
  // 再叠 getFileContent 的 60 秒 Data Cache 会把直写收敛拉到 120 秒以上
  // （2026-12-09 门槛①复现），再生成时读实时值才守得住 60 秒契约。
  const [navigationLoad, siteRaw] = await Promise.all([
    loadNavigationCatalog({ fresh: true }),
    getFileContentFresh(SITE_PATH),
  ]);
  const repaired = await repairCatalogWithDoc(navigationLoad);
  // 降级兜底短命（home-cache-life），正常结果守 30/60/600 契约。
  cacheLife(homeCacheLife(repaired.degraded))
  // F3（SPEC §3.1）：`degraded` 只在这里并入返回对象，不改 data-loader 的返回类型
  // （避免一个布尔值引发下游连锁改签名）；其余 `getData()` 调用点只解构 `siteData`，
  // 多出的字段对它们无影响。
  return { ...getProcessedData(repaired.data as never, siteRaw as never), degraded: repaired.degraded };
}

/**
 * 首页目录带最多展示的分类数（2026-11-07 SEO 扫描上调 8 → 50）。
 *
 * 原值 8 的顾虑是「再多就成了分类总览页的重复」；但一级根实测 19 个，
 * 上限 8 意味着首页 HTML 里 11 个根分类没有任何直链，只能靠 /category 二跳
 * 被发现。目录带是纯文本内链、19 条约几 KB，代价可忽略；保留 50 作安全上界，
 * 防止脏数据把根分类撑成几百条时页面失控。
 */
const DIRECTORY_CATEGORY_LINKS = 50;

/**
 * 首页每组的首屏卡片数（渐进披露，2026-10-26）。
 *
 * 实测（2026-11-07，`node scripts/html-budget.mjs`）：4074KB / 预算 4096KB，
 * SSR 208 张卡。构成：RSC flight 1.87MB（46%，全量数据本就要下发）、class 属性
 * 1.14MB、内联 SVG 591KB。卡片级瘦身（5 个操作按钮复用 shadcn 基类，换成 @apply
 *
 * 2026-11-21 复测（审计 P0-1）：上述 1.87MB 已过期。导航现仅 392 站
 *（minified 约 85KB），dev 实测 flight 234KB、HTML 总量 1,291KB，均远低于
 * P0-1 目标（flight < 500KB）与 4,096KB 预算；全量 392 站 href 均在 flight 内。
 * 因此「首屏只下发已渲染分类、展开全部改按需 fetch」的大改造暂不做——
 * 它要新写按分类分页 API 并重构工作区筛选/场景索引/全站搜索（均依赖整树在手），
 * 还会把「展开全部」从即时揭示降级为带延迟请求。若将来站数膨胀致 flight
 * 接近 500KB，再重提。证据见工作区 p0-1-flight-measurement-2026-11-21.md。
 * 【2026-11-26 已过期并执行：站数涨到 4,824、flight 约 2.3MB，
 * 分片已按本文件末尾的 2026-11-26 说明落地，见 perf/flight-shard-1126。】
 * 短类名约省 0.4MB 未压缩）在 br/gzip 后几乎为零——重复串本来就会被压缩掉，不值得
 * 为此重写卡片交互区。预算仍通过；只剩「减少首屏卡数」这个杠杆，而它会减少内链，
 * 非超预算不动。其余卡片点「展开全部」在客户端即时揭示（数据本来就在 props 里，
 * 展开不发请求、没有加载态）。
 *
 * 2026-11-09 孤儿行治理：保持默认 4，由 CSS 按**真实列数**收敛。
 *
 * 曾把默认值改成 3 来消除 3 列网格的 3+1 孤儿，但实测列数并不只有 3：
 *   - 1 列（≤516px 容器）、2 列（516~781px）、3 列（782~1047px）、4 列（≥1048px）
 *   - 4 张卡在 1/2/4 列下都恰好整行，只有 3 列是 3+1 孤儿；
 *   - 改成 3 之后，4 列变成「3 张 + 1 个空格」，2 列反而变成 2+1 孤儿。
 *
 * 因此保留 4，由 globals.css 的 [data-grid-cols="3"] 规则在折叠态隐藏第 4 张。
 * 列数由 navigation-category-section.tsx 的 ResizeObserver 读 grid-template-columns
 * 得出，不靠视口断点猜（左侧栏宽度可拖拽，视口宽度推不出列数）。
 *
 * 2026-11-21 首屏露出冲 40%：默认改 6。1920px 下网格实为 6 列（容器 1600px，
 * minmax(240px,1fr)），每组 4 张只占 4/6 行宽，首屏 3 组仅 12 张完整卡、
 * 露出约 26%；改 6 后每组占满一行，首屏 3 组 18 张完整卡、露出约 40%。
 * 孤儿收敛随之改写（见 globals.css）：3 列 6 张恰好两行不再藏卡；4 列藏
 * 第 5、6 张（露 4 张一行）；5 列藏第 6 张（露 5 张一行）；6/2/1 列整行
 * 不藏。SSR 卡数 208 -> 约 312 张，HTML 约 +100KB（RSC 数据本已全量下发，
 * 只增卡片 markup），4MB 预算哨兵由 seo-audit-prod 在线上复核，不进 CI
 * test-web 的产物模式（`/` 为动态渲染，不在预渲染产物里）。
 *
 * 2026-11-26 flight 分片（perf/flight-shard-1126）：上述「暂不做」的裁决已过期——
 * 导航从 392 站涨到 4,824 站，初始 flight 从 234KB 涨到约 2.3MB
 *（dev 实测，见 verify-logs/perf-flight-shard-1126/SUMMARY.md）。
 * 现首屏只下发前 HOME_INITIAL_SSR_CATEGORIES 个分类的全量数据 +
 * 全部 13 个分类的轻量索引（id/标题/站点数/子分类结构，不含站点记录，
 * 见 lib/modular/category-index.ts）；其余分类在滚动到视口时
 * （LazyMountSection）或被工作区筛选/场景应用需要时，
 * 经 GET /api/home/navigation?category=<id> 按需取数。
 * 影院首屏数据（cinemaInitial）仍由服务端用全量树算好，不受分片影响。
 *
 * `NAVHUB_HOME_CARDS_PER_GROUP` 可覆盖；传 0 即恢复全量 SSR 的旧行为。
 */
// 2026-12-23 线①瘦身：默认 6→4（2 核/1.75G、nonce 档每请求重渲染，
// SSR 卡上限随分类 3→2 合计 198→100；env 设 6 可回滚、0=全量）。
const HOME_CARDS_PER_GROUP_DEFAULT = 4;

// 读环境变量定首页每组展示卡片数，非法值回默认。
function homeCardsPerGroup(): number {
  const raw = process.env.NAVHUB_HOME_CARDS_PER_GROUP?.trim();
  if (!raw) return HOME_CARDS_PER_GROUP_DEFAULT;
  const parsed = Number(raw);
  // 非法值退回默认：不让一个错字的配置把首页变成空壳
  return Number.isFinite(parsed) ? Math.max(0, Math.floor(parsed)) : HOME_CARDS_PER_GROUP_DEFAULT;
}

/**
 * 首页首屏服务端渲染的分类数上限（默认 2 个主分类，其余滚动按需取数/水合后呈现）。
 * A-12（2026-12-11 量测）：6,603 站种子库下 flight 978KB 占 HTML 75%，
 * 首屏实际只露出 3 组卡片（2026-11-21 露出量测），第 4 组在折叠线以下，
 * 其全量记录进 flight 纯属预载——改走与第 5 组相同的 LazyMount 按需取数，
 * flight 约省 25%。2026-12-12 首页 resume 响应截断在 1.5MiB、完整 1.72MB，
 * 4→3 瘦身亦为把完整响应压回截断点之下留余量（守卫 test/resume-shell-guard）。
 * 环境变量 NAVHUB_HOME_INITIAL_SSR_CATEGORIES 可调；传 0 即全量 SSR。
 */
// 2026-12-23 线①瘦身：默认 3→2（第 3 类改滚动按需取数，与第 4 类同路；
// 目录带内链与类目索引桩不变；env 设 3 可回滚、0=全量）。
const HOME_INITIAL_SSR_CATEGORIES_DEFAULT = 2;

// 读环境变量定首页首屏 SSR 分类数，非法值回默认。
function homeInitialSsrCategories(): number {
  const raw = process.env.NAVHUB_HOME_INITIAL_SSR_CATEGORIES?.trim();
  if (!raw) return HOME_INITIAL_SSR_CATEGORIES_DEFAULT;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? Math.max(0, Math.floor(parsed)) : HOME_INITIAL_SSR_CATEGORIES_DEFAULT;
}

/**
 * 初始分类每组（直属/子分类）进 flight 的站点上限（预览裁剪，
 * trimInitialCategory）。2026-12-23 实测：前 2 分类全量 1,912 站
 * 双份序列化占首页 HTML 2.0MB 的 79%，首屏每组只渲染 4–16 张。
 * 默认 16（=各展示模式预览上限，icon-wall 16/其余 ≤10；实测前 2
 * 分类 1,912 站裁到 783 站，flight 约省 59%）；展开/筛选/聚焦时按需取全量替换。
 * 环境变量 NAVHUB_HOME_INITIAL_ITEMS_PER_GROUP 可调；0=不裁剪。
 */
const HOME_INITIAL_ITEMS_PER_GROUP_DEFAULT = 16;

function homeInitialItemsPerGroup(): number {
  const raw = process.env.NAVHUB_HOME_INITIAL_ITEMS_PER_GROUP?.trim();
  if (!raw) return HOME_INITIAL_ITEMS_PER_GROUP_DEFAULT;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? Math.max(0, Math.floor(parsed)) : HOME_INITIAL_ITEMS_PER_GROUP_DEFAULT;
}

/**
 * 首页 → 分类 hub 的入口数据。
 *
 * 实测（2026-10-21）：首页模板里 0 条 `/category` 链接，分类页只能靠
 * sitemap 被发现，点击深度断在首页。这里只挑达标分类（分类页对
 * < 门槛的页面直接 404）。URL 用 slug 形态：目录带是全站权重最高的一批内链，
 * 链到 uuid 等于把旧 URL 继续喂给爬虫。
 * 取数失败返回空数组——页面上仍有 /category、/sites、/tags 三个入口，
 * 不因中枢抖动把整条目录带吞掉。
 *
 * 新树口径（2026-10-22，方案 P4）：目录带只放**一级根**，站点数按后代聚合。
 * 一级根在原始 counts 里恒为 0（站点只挂叶子），不聚合就等于目录带永久消失。
 * 选取从「站点数降序」改成权威树 `sort` 升序：这排内链的位置不该随数据浮动，
 * 否则同一个站今天排第一、明天第五，首页每天换脸，爬虫也难判断锚点。
 *
 * 这里返回的 `count` 是**中枢 active 口径**，首页只把它当回退值用：实际显示的数字
 * 来自本页渲染的导航树（`navigation-content.tsx` 的 treeSiteCounts），一屏一个平面。
 * active 计数在这条链路上的职责是「链过去的分类页会不会 404」，不是「有几张卡片」。
 */
async function loadDirectoryLinks() {
  'use cache'
  cacheTag(HUB_CACHE_TAG)
  const [categories, rawCounts] = await Promise.all([
    loadCategories(300),
    // 与类目页的 404 判定同频：页面按 60s 的 active 搜索结果判「是否达标」，
    // 目录带若用 3600s 的计数，健康巡检一次抖动就会出现最长 1 小时的死链。
    loadActiveCategoryCounts(60),
  ])
  const counts = descendantSiteCounts(categories ?? [], rawCounts)
  // 取数失败导致的空目录带不得长缓存。
  cacheLife(homeCacheLife(!categories || !counts))
  if (!categories || !counts) return [];
  // 存量脏行的 sort 可能是 0 或缺失：视为「没排过序」沉到末尾，而不是抢首位
  const rank = (c: (typeof categories)[number]) => (c.sort && c.sort > 0 ? c.sort : Number.MAX_SAFE_INTEGER);
  return categories
    .filter(
      (c) =>
        !c.parentId &&
        c.enabled !== false &&
        !isHiddenCategory(c) &&
        (counts.get(c.id) ?? 0) >= MIN_SITES_FOR_CATEGORY_INDEX,
    )
    .sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title, "zh-CN"))
    .slice(0, DIRECTORY_CATEGORY_LINKS)
    .map((c) => ({
      id: c.id,
      slug: categoryUrlKey(c),
      title: categoryDisplayName(c, categories),
      count: counts.get(c.id) ?? 0,
    }));
}

/**
 * 搜索引擎站点验证：只在配置了对应环境变量时输出 meta。
 *
 * 空字符串不能输出空标签——Google 会把 `content=""` 当成验证失败，而且
 * 空标签会让打包检查误以为「已经配置」。各家 meta 名不同：
 * 百度是 `baidu-site-verification`，Bing 是 `msvalidate.01`（Next 没有专门
 * 字段，走 verification.other），360 是 `360-site-verification`，
 * 搜狗是 `sogou_site_verification`（2026-11-11 补齐这两家）。
 */
function searchEngineVerification(): Metadata['verification'] | undefined {
  const google = process.env.GOOGLE_SITE_VERIFICATION?.trim();
  const bing = process.env.BING_SITE_VERIFICATION?.trim();
  const baidu = process.env.BAIDU_SITE_VERIFICATION?.trim();
  const so360 = process.env.SITE_VERIFICATION_360?.trim();
  const sogou = process.env.SOGOU_SITE_VERIFICATION?.trim();
  const yandex = process.env.YANDEX_SITE_VERIFICATION?.trim();
  const bytedance = process.env.BYTEDANCE_SITE_VERIFICATION?.trim();

  const other: Record<string, string> = {};
  if (bing) other["msvalidate.01"] = bing;
  if (baidu) other["baidu-site-verification"] = baidu;
  if (so360) other["360-site-verification"] = so360;
  if (sogou) other["sogou_site_verification"] = sogou;
  if (bytedance) other["bytedance-verification-code"] = bytedance;

  const verification: NonNullable<Metadata['verification']> = {};
  if (google) verification.google = google;
  if (yandex) verification.yandex = yandex;
  if (Object.keys(other).length > 0) verification.other = other;
  return Object.keys(verification).length > 0 ? verification : undefined;
}

/**
 * 首页 title/description 的搜索口径合成（2026-11-11，SEO_PLAN §二）。
 *
 * 后台 site.json 的 basic.title/description 是品牌与自述口径，不是搜索口径：
 * 实测 title 只有品牌名、description 是「支持中文语义检索、拼音与关键词混合
 * 召回」这类技术自述，搜索用户不搜这些词。所以首页的 <title>/description
 * 在这里按**真实数据**合成，规则是「尊重完整配置、只补裸品牌」：
 * - title：后台已写出含「网址导航」或分隔符的完整标题时原样用；只是裸品牌名
 *   时拼成「品牌 - 网址导航 | AI工具、短剧与在线工具大全」（每个词都有站内
 *   真实内容对应：AI 工具一级分类、短剧专区、在线工具与场景包）。
 * - description：后台文案 ≥60 字视为已认真写过、原样用；否则用真实计数合成
 *   （收录站点数按一级分类后代聚合，与 sitemap/分类页同口径），计数取不到
 *   时退回后台原文案，绝不编数字。
 * generateMetadata 与页面 JSON-LD 共用这一份（React cache 去重），保证
 * head 与结构化数据口径一致。
 */
const getHomeSeo = cache(async () => {
  return loadHomeSeo()
})

async function loadHomeSeo() {
  'use cache'
  cacheTag(HUB_CACHE_TAG)
  const { siteData, navigationData, degraded } = await getData();
  // #880 形态补齐：降级时 SEO 兜底文案短命，不长缓存 600s。
  cacheLife(homeCacheLife(degraded))
  const rawTitle = (siteData.basic.title ?? "").trim();
  const brand = normalizeBrandName(rawTitle || siteData.basic.title);
  const titleLooksComplete =
    rawTitle.includes("网址导航") || /[|｜]/.test(rawTitle) || rawTitle.length >= 12;
  // 拼接基底用收敛后的品牌名而不是原文案：配置里若还是上游旧名
  // （NavSphere 系），normalizeBrandName 会给出站内统一品牌，原文案直接拼
  // 会把旧名带进全站最重要的 title（2026-11-11 沙盒构建实测）。
  // 完整标题也不能原样透传：生产配置实测仍是旧品牌完整标题，
  // 过 sanitizeBrandText 只换品牌、保留 SEO 后缀（2026-12-23）。
  const title = titleLooksComplete
    ? sanitizeBrandText(rawTitle)
    : `${brand} - 网址导航 | AI工具、短剧与在线工具大全`;

  const rawDesc = (siteData.basic.description ?? "").trim();
  let description = rawDesc;
  if (rawDesc.length < 60) {
    const [categories, rawCounts] = await Promise.all([
      loadCategories(300),
      loadActiveCategoryCounts(60),
    ]);
    if (categories && rawCounts) {
      // 双口径（2026-12-02 W292 裁定校正）：收录 = sites 表在架口径——rawCounts
      // 是 loadActiveCategoryCounts 归一化后的 Map<categoryId, sites>（SQL 判据
      // deleted_at IS NULL AND status='active' AND enabled=1，categorySiteCounts），
      // Map 全部值求和即在架总数（站点 category_id 全部命中分类、0 孤儿）；
      // 求和走 sumCategoryCounts（只认 Map 契约形状，非契约形状返回 0 退回原文案，
      // 2026-12-02 修复：此前误把 Map 当数组 .reduce 致首页 TypeError 500）。
      // 精选可导航 = 导航目录口径（navigation.json 递归实算，工作树含在途导入）；
      // rootCount 排除「未分类」空桶（真实大类 19）。
      // 两数各自真实、各自标注口径；任一 <=0 退回原文案，绝不编数字。
      const roots = categories.filter(
        (c) => !c.parentId && c.enabled !== false && !isHiddenCategory(c),
      )
      const navItems = (navigationData?.navigationItems ?? [])
        .flatMap((c) => [
          ...(c.items ?? []),
          ...(c.subCategories ?? []).flatMap((s) => s.items ?? []),
        ])
        // 计数单一源：精选数与收录数同为 active 口径，不再含 broken/pending。
        .filter((s) => isCountableSiteItem(s))
      const totalCollected = sumCategoryCounts(rawCounts)
      const curatedNavigable = navItems.length
      description = homeMetaDescription({
        brand,
        rawDescription: rawDesc,
        totalCollected,
        curatedNavigable,
        rootCount: roots.length,
      })
    }
  }
  // 收口：后台文案 ≥60 字原样用、计数取不到退原文案两条路径此前都无
  // 160 上限，超长会被搜索引擎截半句；文案为空且计数取不到时还会产出
  // 空 description。统一在此截 SITE_DESCRIPTION_MAX，空时走
  // homeMetaDescription 的品牌通用兜底（无数字，不编造计数）。
  const finalDescription = (
    description.trim() ||
    homeMetaDescription({
      brand,
      rawDescription: "",
      totalCollected: 0,
      curatedNavigable: 0,
      rootCount: 0,
    })
  ).slice(0, SITE_DESCRIPTION_MAX);
  return { title, description: sanitizeBrandText(finalDescription), brand };
}

/**
 * 首页元信息：标题与描述走搜索口径合成，并声明 RSS 订阅。
 *
 * 数据来源：getData（站点配置）+ getHomeSeo（搜索口径标题描述）。
 */
export async function generateMetadata(): Promise<Metadata> {
  const verification = searchEngineVerification();
  // 错误隔离残余①（2026-12-25，494 规格）：首行 getData 此前裸 await
  // 在下方 getHomeSeo 的 try 之外，且 getHomeSeo 降级分支的 icons 还
  // 依赖 getData 的 siteData——getData 源失败时降级根本走不到、整页
  // 冒泡。失败时只保留不依赖站点数据的 canonical/hreflang/
  // verification，icons/title/description/分享卡/keywords 省略、
  // 继承根布局默认，不编造 SEO 文案。数据区 HomeDataSection 的
  // getData 错误行为不变（仍冒泡根 error，局部降级 UI 另行点选）。
  let siteData: Awaited<ReturnType<typeof getData>>["siteData"];
  try {
    ({ siteData } = await getData());
  } catch (error) {
    console.error("[home] metadata 站点数据读取失败，降级默认 metadata", error);
    return {
      alternates: {
        canonical: '/',
        languages: { 'zh-CN': '/', en: '/en', 'x-default': '/' },
      },
      ...(verification ? { verification } : {}),
    };
  }
  // title/description 走搜索口径合成（见 getHomeSeo）：后台原文案是品牌自述，
  // 直接当 <title> 会让全站权重最高的页面没有任何搜索词。
  // 错误隔离（2026-12-24，348 残余）：与 HomeJsonLd 共用同一份 cache 的
  // getHomeSeo，只隔离 JSON-LD 时此处抛错仍冒泡整页。SEO 读取失败时
  // 降级安全默认——只保留不依赖 SEO 取数的 canonical/hreflang/icons/
  // verification，title/description/分享卡/keywords 省略、继承根布局
  // 默认（品牌名 + 通用描述 + 默认分享卡），不编造 SEO 文案；正常时
  // 下方 metadata 构造逐字不变。
  let seo: Awaited<ReturnType<typeof getHomeSeo>> | null;
  try {
    seo = await getHomeSeo();
  } catch (error) {
    console.error("[home] metadata SEO 读取失败，降级默认 metadata", error);
    seo = null;
  }
  if (!seo) {
    return {
      alternates: {
        canonical: '/',
        languages: { 'zh-CN': '/', en: '/en', 'x-default': '/' },
      },
      icons: {
        icon: siteData.appearance.favicon,
      },
      ...(verification ? { verification } : {}),
    };
  }

  // 错误隔离残余②（2026-12-25，494 规格）：分享卡是纯增强信息，
  // 此前正常路径裸 await pageShareMetadata 无 catch，抛错冒泡整页。
  // 失败时只省略分享卡（继承根布局默认 OG/Twitter），其余字段照常；
  // 不改 lib/seo/metadata.ts 全站工厂（波及数十调用点，另单评估）。
  let share: Partial<Awaited<ReturnType<typeof pageShareMetadata>>> = {};
  try {
    share = await pageShareMetadata({
      url: '/',
      title: seo.title,
      description: seo.description,
    });
  } catch (error) {
    console.error("[home] metadata 分享卡读取失败，省略分享卡", error);
    share = {};
  }

  return {
    title: { absolute: seo.title },
    description: seo.description,
    // canonical 只写相对路径，交给 metadataBase 解析成绝对地址；
    // RSS 自动发现已上移根布局显式 link（全站一份）；此处再声明 types 会与
    // 根布局重复输出两条 alternate。languages 与 /en 英文入口双向 hreflang
    // （INT 波次 2026-12-23），x-default 指中文首页。
    alternates: {
      canonical: '/',
      languages: { 'zh-CN': '/', en: '/en', 'x-default': '/' },
    },
    // 页面级 share 元信息必须整体走 helper：裸写 openGraph 会把根布局的
    // type/siteName/locale/images 整体顶掉（Next 不深合并）
    ...share,
    keywords: sanitizeBrandText(homeMetaKeywords(siteData.basic.keywords, seo.brand)),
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
/**
 * 首页数据区：四路取数并行、全部结算后渲染 NavigationContent。
 *
 * 流式切分（2026-12-24，102 线零字节定性 / 108 线规格）：此前 HomePage
 * 本体 async、五路 Promise.all 结算前不返回任何 JSX，根布局 children
 * 又不在 Suspense 内——TTFB 等于排队 + 取数 + 全量渲染全部完成，
 * 任一环堵住客户端就是零字节。现在数据区收进页内 Suspense（见下方
 * 同步壳 HomePage），布局壳 + home 同构骨架先行刷出，数据区后填；
 * getHomeSeo 只喂 JSON-LD、零客户端耦合，拆到 HomeJsonLd 独立边界，
 * 不再占数据区关键路径。**禁止根 app/loading.tsx**：祖先段骨架会
 * 覆盖全部子段，给软 404 锁路由先刷 200（route-skeleton.tsx 回归锁）。
 */
async function HomeDataSection({ params }: { params?: Promise<{ mode?: string }> }) {
  // 导航数据与目录带互不依赖：串行 await 等于在白送一个中枢往返的 TTFB，
  // 而首页是爬虫面第一入口（getData 内部已并行，loadDirectoryLinks 内部也已并行）。
  // 影院首张海报的读取同样独立，并进同一批（升级第 1 条：LCP）。
  // 展示模式：中间件已按 Cookie 把请求重写到 /vm/[mode] 变体（见文件头注释），
  // 这里把路由参数归一化为规范模式；直接命中本页（/）即 standard 变体。
  const [{ navigationData, siteData, degraded }, directoryLinks, cinemaPoster, featuredItems, routeParams] = await Promise.all([
    getData(),
    loadDirectoryLinks(),
    getFirstDramaPoster(),
    // P2-12：首页插件精选区（与市场页同款取数口径：featured + sort=featured + limit=6）。
    // 取不到（中枢抖动）返回 null，精选区只留入口、不编假插件名。
    loadFeaturedPlugins(),
    params,
  ]);
  const initialCardDisplayMode: CanonicalCardDisplayMode = normalizeCardDisplayMode(routeParams?.mode);
  // 影院区首屏初始数据（升级第 1 条）：服务端用同一份导航数据算好榜单与横幅
  // 站数，随 RSC 一起下发，影院组件就不再请求 /api/home/navigation；首张海报
  // （读不到时为 null，组件自动退化为客户端 fetch 兜底）直接进 SSR HTML。
  const navigationItems = navigationData?.navigationItems;
  const cinemaInitial: CinemaInitialData = {
    poster: cinemaPoster,
    dramaSites: Array.isArray(navigationItems) ? collectDramaSites(navigationItems) : [],
    // 横幅链向 /category/ai-tools，数字必须与分类页同源（中枢 active 口径，
    // directoryLinks.count）；导航树口径含巡检失效站，会比分类页多出一截。
    // 目录带取不到时才回退导航树计数，不编数字。
    aiToolsCount:
      directoryLinks.find((l) => l.slug === "ai-tools" || l.title === "AI 工具")?.count ??
      (Array.isArray(navigationItems)
        ? countCategorySites(navigationItems, "reg-ai-tools", "AI 工具")
        : null),
    navStatus: Array.isArray(navigationItems) ? "done" : "failed",
  };

  // flight 分片（2026-11-26 perf/flight-shard-1126）：初始 flight 只带前
  // initialCategoryLimit 个分类的全量数据 + 全部 13 个分类的轻量索引
  //（id/标题/站点数/子分类结构，不含站点记录）；其余分类按需取数。
  // initialCategoryLimit<=0 表示全量 SSR（不分片），与旧行为一致。
  // 影院首屏数据（cinemaInitial）已在上面用全量树算好，不受分片影响。
  const ssrCategoryLimit = homeInitialSsrCategories();
  const fullItems = navigationData?.navigationItems ?? [];
  const initialItems = (
    ssrCategoryLimit > 0 ? fullItems.slice(0, ssrCategoryLimit) : fullItems
  ).map((cat) => trimInitialCategory(cat, homeInitialItemsPerGroup()));
  const initialNavigationData = {
    navigationItems: initialItems,
    // 运维侧替换历史不参与首页渲染；无需随 flight 下发。
  };
  const categoryIndex: HomeCategoryIndex = buildHomeCategoryIndex(fullItems);

  return (
    // 插件精选区（M-01 要求「首页有可见区块」）2026-11-25 位置调整：从内容之前
    // 移到内容之后。实测它占首屏 桌面 174px / 移动 324px（38%），把第一张站卡挤到
    // y=653；精选是「发现型」内容，排在找站结果之后更符合任务顺序。可见性不变。
    <NavigationContent
      navigationData={initialNavigationData}
      categoryIndex={categoryIndex}
      siteData={siteData}
      directoryLinks={directoryLinks}
      cardsPerGroup={homeCardsPerGroup()}
      initialCategoryLimit={ssrCategoryLimit}
      initialCardDisplayMode={initialCardDisplayMode}
      cinemaInitial={cinemaInitial}
      pluginItems={featuredItems}
      degradedCatalog={degraded}
    />
  );
}

/**
 * 首页 JSON-LD（WebSite + Organization）：与数据区零客户端耦合，
 * 独立 Suspense 边界后填，不堵骨架先行与数据区到达。
 *
 * SearchAction 已接入：/search 结果页上线且 ?q= 端点经 2026-11-11 生产实测
 * 可达、结果真实（红线 1 的前置条件消失，见 lib/seo/json-ld.ts 文件头）。
 * 不写 aggregateRating（没有评价体系）。
 * origin 只读配置：一旦回退到 headers() 就会把路由动态化（缺配置的
 * 正确降级是「这份 JSON-LD 不输出」，地址保持相对）。
 */
async function HomeJsonLd() {
  const origin = configuredSiteOrigin();
  if (!origin) return null;
  // 错误隔离（2026-12-24，337 复核次要项）：Suspense fallback={null}
  // 只承接等待、不承接错误——getHomeSeo 抛错此前冒泡根 error.tsx
  // 整页替换，SEO 读取失败拖垮整个首页。JSON-LD 是增强信息，读不到
  // 就不输出（与缺 origin 同口径），不编造兜底结构化数据；正常时
  // 下方两份 JSON-LD 构造逐字不变。
  let seo: Awaited<ReturnType<typeof getHomeSeo>>;
  try {
    seo = await getHomeSeo();
  } catch (error) {
    console.error("[home] JSON-LD SEO 读取失败，降级不输出", error);
    return null;
  }
  return (
    <>
      <JsonLd
        data={webSiteLd(
          origin,
          seo.brand,
          seo.description,
          `${origin.replace(/\/+$/, "")}/search?q={search_term_string}`,
        )}
      />
      <JsonLd
        data={organizationLd(origin, seo.brand, '/icons/icon-512.png', seo.description)}
      />
    </>
  );
}

/**
 * 首页同步壳：立即返回 JSX，让布局壳 + home 同构骨架作为先行字节
 * 刷出，数据区与 JSON-LD 各自在页内 Suspense 边界内后填（流式）。
 * 本函数不等待任何取数——这是先行字节的前提，守卫
 * test/home-streaming-shell.test.ts 锁定。/vm/[mode] 重导出本组件，
 * 同步返回后其 loading 边界通常不再触发，保留作慢路径兜底。
 */
export default function HomePage({ params }: { params?: Promise<{ mode?: string }> }) {
  return (
    <>
      <Suspense fallback={<RouteSkeleton variant="home" />}>
        <HomeDataSection params={params} />
      </Suspense>
      <Suspense fallback={null}>
        <HomeJsonLd />
      </Suspense>
    </>
  );
}