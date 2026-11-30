/**
 * 首页取数层（服务端，`/` 与 `/vm/[mode]` 共用）。
 *
 * 为什么单独成模块（W8-02，2026-11-30）：`/vm/[mode]` 原先 `export { default } from "../../page"`，
 * 与首页共用同一份页面实现、同一份客户端 chunk——预算文件里两者同值 1,486,848 B。
 * 轻量变体要拆出独立的客户端树，就不能再 import `page.tsx`（它静态 import
 * `NavigationContent`，一旦进变体路由的模块图，变体 chunk 又与首页同量）。
 * 这里只放服务端取数（零客户端组件 import），`page.tsx` 与 `vm/[mode]/page.tsx`
 * 各自从这里取数、各渲染各的客户端树。
 *
 * 内容与 `app/page.tsx` 2026-11-30 之前内联的版本逐字一致（仅挪位置）：
 * 取数口径、缓存、回退、注释里的实测数字一律不动。
 */
import { cache } from "react";
import { getProcessedData } from "@/lib/data-loader";
import { getFileContent } from "@/lib/github";
import { loadNavigationCatalog } from "@/lib/navigation-catalog-read";
import { normalizeBrandName } from "@/lib/seo/metadata";
import { MIN_SITES_FOR_CATEGORY_INDEX } from "@/lib/seo/thresholds";
import { descendantSiteCounts } from "@/lib/seo/category-totals";
import { categoryUrlKey, isHiddenCategory } from "@/lib/seo/category-url";
import {
  categoryDisplayName,
  loadActiveCategoryCounts,
  loadCategories,
} from "@/lib/server/categories";

const SITE_PATH = "src/navsphere/content/site.json";

/**
 * 从存储层读取首页数据。
 *
 * NavHub 改动点：上游这里直接 import 构建期静态 JSON，改成经由 StorageAdapter 异步读取，
 * 因此首页内容反映的是数据库（中枢）里的真实数据（ISR 60s 再验证）。
 *
 * 注意：JSON 的 import 已移除，路径常量与上游保持一致，便于后续跟进上游更新。
 */
export const getData = cache(async () => {
  // U-36：导航改读中枢派生的分片（index + 按分类分片），不再读 2MB 整包；
  // 拼装树在渲染字段上与整包逐字等值（见 navigation-catalog-read.test.ts）。
  // 校验不过时 loadNavigationCatalog 自动回落整包读（degraded），永不比现状差。
  // 回滚位：NAVHUB_NAVIGATION_READ_MODE=doc。
  const [navigationLoad, siteRaw] = await Promise.all([
    loadNavigationCatalog(),
    getFileContent(SITE_PATH),
  ]);
  // F3（SPEC §3.1）：`degraded` 只在这里并入返回对象，不改 data-loader 的返回类型
  // （避免一个布尔值引发下游连锁改签名）；其余 `getData()` 调用点只解构 `siteData`，
  // 多出的字段对它们无影响。
  return { ...getProcessedData(navigationLoad.data as never, siteRaw as never), degraded: navigationLoad.degraded };
});

/**
 * 首页目录带最多展示的分类数（2026-11-07 SEO 扫描上调 8 → 50）。
 *
 * 原值 8 的顾虑是「再多就成了分类总览页的重复」；但一级根实测 19 个，
 * 上限 8 意味着首页 HTML 里 11 个根分类没有任何直链，只能靠 /category 二跳
 * 被发现。目录带是纯文本内链、19 条约几 KB，代价可忽略；保留 50 作安全上界，
 * 防止脏数据把根分类撑成几百条时页面失控。
 */
export const DIRECTORY_CATEGORY_LINKS = 50;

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
 * `NAVHUB_HOME_CARDS_PER_GROUP` 可覆盖；传 0 即恢复全量 SSR 的旧行为。
 */
const HOME_CARDS_PER_GROUP_DEFAULT = 6;

export function homeCardsPerGroup(): number {
  const raw = process.env.NAVHUB_HOME_CARDS_PER_GROUP?.trim();
  if (!raw) return HOME_CARDS_PER_GROUP_DEFAULT;
  const parsed = Number(raw);
  // 非法值退回默认：不让一个错字的配置把首页变成空壳
  return Number.isFinite(parsed) ? Math.max(0, Math.floor(parsed)) : HOME_CARDS_PER_GROUP_DEFAULT;
}

/**
 * 首页首屏服务端渲染的分类数上限（默认 4 个主分类，其余水合后即时呈现）。
 * 超出的分类在客户端水合后即时挂载，控制 SSR HTML 体积在 4MB 预算哨兵以内。
 * 环境变量 NAVHUB_HOME_INITIAL_SSR_CATEGORIES 可调；传 0 即全量 SSR。
 */
const HOME_INITIAL_SSR_CATEGORIES_DEFAULT = 4;

export function homeInitialSsrCategories(): number {
  const raw = process.env.NAVHUB_HOME_INITIAL_SSR_CATEGORIES?.trim();
  if (!raw) return HOME_INITIAL_SSR_CATEGORIES_DEFAULT;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? Math.max(0, Math.floor(parsed)) : HOME_INITIAL_SSR_CATEGORIES_DEFAULT;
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
export async function loadDirectoryLinks() {
  const [categories, rawCounts] = await Promise.all([
    loadCategories(3600),
    // 与类目页的 404 判定同频：页面按 60s 的 active 搜索结果判「是否达标」，
    // 目录带若用 3600s 的计数，健康巡检一次抖动就会出现最长 1 小时的死链。
    loadActiveCategoryCounts(60),
  ])
  const counts = descendantSiteCounts(categories ?? [], rawCounts)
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
 * head 与结构化数据口径不变。
 */
export const getHomeSeo = cache(async () => {
  const { siteData } = await getData();
  const rawTitle = (siteData.basic.title ?? "").trim();
  const brand = normalizeBrandName(rawTitle || siteData.basic.title);
  const titleLooksComplete =
    rawTitle.includes("网址导航") || /[|｜]/.test(rawTitle) || rawTitle.length >= 12;
  // 拼接基底用收敛后的品牌名而不是原文案：配置里若还是上游旧名
  // （NavSphere 系），normalizeBrandName 会给出站内统一品牌，原文案直接拼
  // 会把旧名带进全站最重要的 title（2026-11-11 沙盒构建实测）。
  const title = titleLooksComplete ? rawTitle : `${brand} - 网址导航 | AI工具、短剧与在线工具大全`;

  const rawDesc = (siteData.basic.description ?? "").trim();
  let description = rawDesc;
  if (rawDesc.length < 60) {
    const [categories, rawCounts] = await Promise.all([
      loadCategories(3600),
      loadActiveCategoryCounts(60),
    ]);
    if (categories && rawCounts) {
      const counts = descendantSiteCounts(categories, rawCounts);
      const roots = categories.filter((c) => !c.parentId && c.enabled !== false);
      const totalSites = counts
        ? roots.reduce((sum, c) => sum + (counts.get(c.id) ?? 0), 0)
        : 0;
      if (counts && totalSites > 0) {
        description =
          `${brand}收录 ${totalSites} 个精选网站的网址导航，按 ${roots.length} 个大类与使用场景整理，` +
          `覆盖 AI 工具、热门短剧、效率办公、学习考试与设计创作；输入一句需求，AI 帮你找到顺手的网站与工具。`;
      }
    }
  }
  return { title, description, brand };
});
