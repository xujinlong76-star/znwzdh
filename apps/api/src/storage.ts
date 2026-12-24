/**
 * 存储适配层：把 NavSphere 的「JSON 文件」语义翻译到 NavHub 的数据库语义。
 *
 * 背景（这是整个改造方案的关键）：
 *   NavSphere 全站的持久化只经过两个函数 ——
 *       getFileContent(path)             读文件
 *       commitFile(path, content, ...)   写文件
 *   数据落在 3 个 JSON：navigation.json / site.json / resource-metadata.json，
 *   共约 69 处调用点。
 *
 * 因此**不需要修改那 69 处**：只要在前端把这两个函数的实现换成"调用 NavHub API"，
 * 整个后台（增删改查、拖拽排序、投稿审核）就自动落到了真实数据库上。
 *
 * 本模块实现服务端一侧：以 path 为键，读写等价的 JSON 结构。
 */
import type { AppContext } from "./context.ts";
import { alternativeHealthGate, canonicalizeUrl, compareSitesByManualRank, compareSitesByPopularityRank, getEnhancedSiteData, isExcludedAlternativeTarget, resolveSiteIcon, type SiteAction, type SiteRelation, type SiteLiveMetrics, type SiteHealth } from "@navhub/core";
import { countVideoItems, slugify } from "@navhub/store";
import { backfillDerivedFacets, formatFacetBackfillReport } from "./facet-backfill.ts";
import { indexSitesBatch } from "./index-site.ts";
import { loadVideoCatalogFromDb, resolveVideoStoreMode, syncReplacementHistorySafely, syncVideoCatalogSafely, VIDEO_REPLACEMENTS_PATH } from "./video-catalog.ts";
import { deriveVideoShards } from "./video-shards.ts";
import { deriveNavigationShards, NAVIGATION_SHARD_FORMAT_VERSION } from "./navigation-shards.ts";

/** 外置替换审计文档的 basename（路径事实源在 video-catalog.ts，避免两处硬编码漂移） */
const REPLACEMENTS_BASENAME = VIDEO_REPLACEMENTS_PATH.split("/").pop()!;

export const NAVIGATION_PATH = "src/navsphere/content/navigation.json";
export const SITE_PATH = "src/navsphere/content/site.json";
export const RESOURCE_PATH = "src/navsphere/content/resource-metadata.json";
export const DEFAULT_NAVIGATION_PATH = "src/navsphere/content/navigation-default.json";
export const VIDEOS_PATH = "src/navsphere/content/videos.json";

/** NavSphere 的站点项结构（= NavHub 的 site，扩展 4.0 动态特性） */
interface NsItem {
  id: string;
  /** 详情 URL 标识 /site/{slug}（2026-12-24）：首页卡片内链走 slug，缺省退 id */
  slug?: string | undefined;
  title: string;
  href: string;
  description?: string | undefined;
  icon?: string | undefined;
  useDefaultIcon?: boolean | undefined;
  enabled: boolean;
  /** 站点状态（A10）：前台展示面靠它把 broken 站挡在精选/推荐位之外；分类列表仍保留展示并标失效。 */
  status?: string | undefined;
  /** 中枢站点 id（03 §2.3 步骤 5）：情况一 hubId = id（W1 实测），读回时由站点行 id 派生。 */
  hubId?: string | undefined;
  weight?: number | undefined;
  trendScore?: number | undefined;
  tags?: string[] | undefined;
  actions?: SiteAction[] | undefined;
  relations?: SiteRelation[] | undefined;
  liveMetrics?: SiteLiveMetrics | undefined;
  workspaces?: string[] | undefined;
  health?: SiteHealth | undefined;
}

interface NsSubCategory {
  id: string;
  title: string;
  icon?: string | undefined;
  description?: string | undefined;
  parentId?: string;
  enabled?: boolean;
  items?: NsItem[];
}

interface NsCategory {
  id: string;
  title: string;
  description?: string | undefined;
  icon?: string | undefined;
  enabled?: boolean;
  items?: NsItem[];
  subCategories?: NsSubCategory[];
}

interface NsNavigationData { navigationItems: NsCategory[] }

/**
 * 单次导出 navigation.json 允许的最大站点数（防大库全表拉取 OOM，可通过 NAVHUB_NAVIGATION_MAX_SITES 调整）。
 *
 * 2026-11-06 深扫 C-3：旧写法 `Math.max(100, Number(env || 15000))`，当 env 是
 * `abc` 时 Number("abc")=NaN，Math.max(100,NaN)=NaN，于是 :266 的 `sites.length > NaN`
 * 恒 false —— 上限静默消失，大库下 /api/storage 全表读进内存组装，OOM 且无日志。
 * 与 SNAPSHOT_TTL_MS 同口径：非法值一律回退默认并显式警告（不静默）。
 */
const NAVIGATION_MAX_SITES = (() => {
  const raw = process.env.NAVHUB_NAVIGATION_MAX_SITES;
  if (raw === undefined || raw.trim() === "") return 15_000;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 100) {
    console.warn(`[navhub] NAVHUB_NAVIGATION_MAX_SITES 非法值 ${JSON.stringify(raw)}，回退默认 15000`);
    return 15_000;
  }
  return Math.max(100, Math.floor(n));
})();

/* ------------------------------------------------------------------ *
 * 快照读缓存
 *
 * 背景：`/api/storage?path=navigation.json` 每次都会把「全部类目 + 全部站点
 * + 每站增强数据」重新组装一遍。站点规模小时（50 站 ≈ 15ms）无所谓，
 * 但这是全站唯一没有缓存的全量操作，成本随站点数线性增长，而首页
 * `force-dynamic` 会让每次访问都触发它。
 *
 * 失效策略与一致性判据见下面 `snapshotCache` 的注释（P1-1 起以版本号为准）。
 * ------------------------------------------------------------------ */
const SNAPSHOT_TTL_MS = (() => {
  const raw = process.env.NAVHUB_SNAPSHOT_TTL_MS;
  if (raw === undefined || raw.trim() === "") return 30_000;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 30_000;
})();

/**
 * 快照读缓存（升级改造方案 P1-1：版本号取代指纹）。
 *
 * 缓存的**正确性**判据从「COUNT/MAX 指纹」换成 `data_version` 单行表的主键读数：
 *   - 指纹是五条子查询的聚合，PG 上是顺序扫描 —— 而且**命中也要付**，因为它就是命中判据；
 *   - 版本号是 O(1) 点查，且写侧由数据库触发器递增（`migrate.ts` 的 nav_version 触发器），
 *     所以另一个实例/后台任务/运维脚本的写入在下一次读就可见，不再受 TTL 约束。
 *     这一点对标准模式（多副本）才是新能力：以前 A 实例写、B 实例最长滞后一个 TTL。
 *
 * 读顺序是这里唯一真正要紧的一条：**版本号必须在构建之前读**。
 * 反过来（先建、再取版本）会把「V 时刻的数据」标成 V+1：构建窗口里落下的那次写入
 * 被永久记为已包含，缓存于是把旧快照一直喂给「读-改-写」的写侧 —— 就是丢数据。
 * 现在这个方向最多让下一次读多重建一次。
 *
 * 失效仍然有三层，版本号只是把第 3 层从「TTL 兜底」升级成「立即一致」：
 *   1. 写请求成功后 server.ts 的 onResponse 统一 invalidateSnapshotCache()；
 *   2. writeStoragePath 内部再显式失效一次；
 *   3. 版本号（读不到时退回 TTL，见下面的 degradedReads）。
 */
/**
 * 导航快照的两种视图（P1-6）。
 *
 * `raw` 是写回数据源：必须包含停用/待审/归档记录，否则「快照里没有 = 用户删了」
 * 的全量对齐会把它们真删掉。`public` 是给匿名/只读调用方的展示投影：
 * 排除停用记录与未发布状态（pending/archived），避免只读凭据看到后台态。
 *
 * 两者由**同一次查询**构建（见 buildSnapshotPairWithMetrics）：投影差异只是内存里
 * 的过滤，重复查库会让「缓存命中」重新变成一次全量读。
 */
export type NavigationView = "raw" | "public";

interface SnapshotEntry {
  data: NsNavigationData;
  publicData: NsNavigationData;
  expiresAt: number;
  version: number | null;
}

let snapshotCache: SnapshotEntry | null = null;

/** 让下一次读取重建快照。写路径与 server 的 onResponse 都会调用。 */
export function invalidateSnapshotCache(): void {
  snapshotCache = null;
}

/* 观测读数：只给 /metrics 与测试用，不参与任何业务判断 */
let snapshotHits = 0;
let snapshotMisses = 0;
let snapshotBuilds = 0;
/** 版本号取不到（老库没这张表 / 单行没种下）的次数：此时一致性退回 TTL */
let snapshotDegradedReads = 0;
let snapshotLastBuildSeconds = 0;
let snapshotBuildSecondsTotal = 0;
let snapshotLastBytes = 0;

/** 构建一次快照并记录耗时/体积（体积用序列化字节，它就是网络上的那个数）。 */
let inFlightSnapshotPromise: Promise<{ raw: NsNavigationData; publicData: NsNavigationData }> | null = null;
// 构建一对导航快照（全量 + 公开投影）并记录耗时与体积
async function buildSnapshotPairWithMetrics(ctx: AppContext): Promise<{ raw: NsNavigationData; publicData: NsNavigationData }> {
  const started = process.hrtime.bigint();
  const { sites, categories } = await loadNavigationRows(ctx);
  const raw = projectNavigation(sites, categories, "raw");
  const publicData = projectNavigation(sites, categories, "public");
  snapshotBuildSecondsTotal += Number(process.hrtime.bigint() - started) / 1e9;
  snapshotBuilds++;
  snapshotLastBuildSeconds = Number(process.hrtime.bigint() - started) / 1e9;
  // 序列化一次只为取体积；重建本身是重路径，这里的个位数毫秒不影响结论
  snapshotLastBytes = Buffer.byteLength(JSON.stringify(raw), "utf8");
  return { raw, publicData };
}

/**
 * 读导航快照：TTL 内命中直接返回，版本号不一致或过期时重建；并发请求共享同一次构建。
 * @param ctx 应用上下文
 * @param view raw 全量或 public 展示投影
 * @param knownVersion 已知的版本号，可复用
 * @returns 导航数据
 */
async function readNavigationSnapshot(
  ctx: AppContext,
  view: NavigationView = "raw",
  knownVersion?: number | null,
): Promise<NsNavigationData> {
  // 按视图取快照条目：public 取公开投影，否则取全量
  const pick = (entry: SnapshotEntry) => (view === "public" ? entry.publicData : entry.data);
  if (SNAPSHOT_TTL_MS <= 0) {
    const built = await buildSnapshotPairWithMetrics(ctx);
    return view === "public" ? built.publicData : built.raw;
  }
  // 路由层为 ETag 已经点查过版本号时直接复用：命中路径因此只付一次点查。
  // 注意 undefined 与 null 的区别 —— null 是「读不到」，仍按降级路径走。
  const version = knownVersion === undefined ? await ctx.repo.readNavDataVersion() : knownVersion;
  const now = Date.now();
  if (snapshotCache && snapshotCache.expiresAt > now) {
    if (version === null) {
      // 降级：没有版本号可用时信任 TTL（和改指纹之前的行为一致），
      // 而不是「读不到就每次重建」——那会让一个可选的观测件变成可用性故障。
      snapshotDegradedReads++;
      snapshotHits++;
      return pick(snapshotCache);
    }
    // 缓存里记的是 null（当时读不到）时不能算命中：那份数据的出处已经无法证明。
    if (snapshotCache.version === version) {
      snapshotHits++;
      return pick(snapshotCache);
    }
  }
  snapshotMisses++;
  // 并发防击穿 (SingleFlight)：多个并发请求只触发一次全量快照构建，
  // 其余请求共享同一个正在执行的 Promise，避免高并发下数据库连接暴涨与 GC 卡死
  if (!inFlightSnapshotPromise) {
    inFlightSnapshotPromise = buildSnapshotPairWithMetrics(ctx).finally(() => {
      inFlightSnapshotPromise = null;
    });
  }
  const built = await inFlightSnapshotPromise;
  snapshotCache = { data: built.raw, publicData: built.publicData, expiresAt: now + SNAPSHOT_TTL_MS, version };
  return pick(snapshotCache);
}

/** 供 /api/health、/api/metrics 与测试观察缓存状态（不参与业务）。 */
export function snapshotCacheInfo(): {
  cached: boolean;
  ttlMs: number;
  /** 当前缓存条目的数据版本号；null = 没缓存或版本号不可用 */
  version: number | null;
  hits: number;
  misses: number;
  builds: number;
  /** 版本号读不到、只能靠 TTL 保持一致的读取次数（非 0 = 触发器没建起来或老库） */
  degradedReads: number;
  lastBuildSeconds: number;
  /** 构建耗时合计（秒）：用于平均 rebuild 时间，避免再加一个带 label 的直方图 */
  buildSecondsTotal: number;
  /** 最近一次快照的序列化字节数 */
  bytes: number;
} {
  return {
    cached: snapshotCache !== null,
    ttlMs: SNAPSHOT_TTL_MS,
    version: snapshotCache?.version ?? null,
    hits: snapshotHits,
    misses: snapshotMisses,
    builds: snapshotBuilds,
    degradedReads: snapshotDegradedReads,
    lastBuildSeconds: snapshotLastBuildSeconds,
    buildSecondsTotal: snapshotBuildSecondsTotal,
    bytes: snapshotLastBytes,
  };
}

/** 测试用：把观测计数清零（不改缓存内容本身） */
export function resetSnapshotMetricsForTest(): void {
  snapshotHits = 0;
  snapshotMisses = 0;
  snapshotBuilds = 0;
  snapshotDegradedReads = 0;
  snapshotLastBuildSeconds = 0;
  snapshotBuildSecondsTotal = 0;
  snapshotLastBytes = 0;
}


/**
 * 把数据库读成 NavSphere 的 navigation.json 形状。
 * 组级顺序严格按 sort，保证前端拖拽排序结果可复现。
 *
 * 不做可见性过滤 —— 快照是写回数据源，见 buildNavigationData 上方注释。
 */
async function loadNavigationRows(ctx: AppContext): Promise<{
  sites: Awaited<ReturnType<AppContext["repo"]["listAllSites"]>>;
  categories: Awaited<ReturnType<AppContext["repo"]["listCategories"]>>;
}> {
  // 容量守卫：以前先跑一条 `stats()`（五个 COUNT/MAX 聚合）只为判断「会不会超上限」，
  // 而现在正要把这类重查询请出热路径 —— 改成「多取一行」：
  // 拉到 MAX+1 行就说明库里确实更多，直接 413；否则这批行本身就是要用数据，
  // 一次查询同时完成守卫与取数。代价是报错里不再给出精确总数（只说超过上限），
  // 而精确总数对处置建议没有影响。
  //
  // `facets: false`：快照形状（NsItem）里没有分面，写回也从不按快照里的分面删分面
  // （见 upsertSite），所以这里省掉一条聚合查询 —— 整个快照因此是 4 条语句。
  const sites = await ctx.repo.listAllSites(NAVIGATION_MAX_SITES + 1, { facets: false });
  if (sites.length > NAVIGATION_MAX_SITES) {
    const err = new Error(
      `站点数已超过单文件快照上限 (${NAVIGATION_MAX_SITES})，请改用分页接口 /api/sites 或调大 NAVHUB_NAVIGATION_MAX_SITES`,
    ) as Error & { statusCode?: number };
    err.statusCode = 413;
    throw err;
  }
  const categories = (await ctx.repo.listCategories()).sort((a, b) => a.sort - b.sort);
  return { sites, categories };
}

/**
 * 可见性判据（P1-6）。
 *
 * 与 `/api/sites` 的数据面最小化口径一致：pending / archived 是编辑工作面的
 * 中间态，只读调用方无权知道它们是否存在；broken 是「已上线但暂时不可用」，
 * 站点列表对匿名可见，这里也保留（否则一次探针失败就会让链接从导航消失）。
 * `enabled=false` 是管理员手动停用，任何公开投影都不应包含。
 */
export function isPubliclyVisibleSite(s: { enabled: boolean; status: string }): boolean {
  return s.enabled !== false && (s.status === "active" || s.status === "broken");
}

/**
 * 导航 public 投影的平替门槛（321 单 B，2026-12-24）：卡片「平替」徽标
 * 取 relations 第一条 alternative，此前 public 投影原样透传，目标
 * broken/dead/软删的失效条占位、后面可用平替轮不到。这里与 relations
 * GET 同步同一 core 单源谓词（@navhub/core alternative-gate，只 import
 * 不复制判据）：alternative 边目标 broken 或巡检 dead 档剔除（前端自动
 * 顺延下一条），targetSiteId 解析不到（软删/消失，listAllSites 只含未
 * 软删行）同剔；保留边标 tier=A/claimLabel/healthGate，bot-blocked
 * suspect-bot 与 pending/archived/未来戳/stale/unchecked/单次失败保留
 * usableClaim=false，usableClaim 仅 active+fresh(0<=age<=7天)+巡检 ok。
 * 无 targetSiteId 按 targetUrl 解析，与 relations GET 的 findSiteByUrl
 * 同口径（原样/canonical/尾斜杠/www 有无 7 种变体、只认未软删行）：
 * 变体由 targetUrl 生成、按存量 url 原文精确命中，不反向放宽；站外
 * 未知与软删 URL 解析不到保留 unchecked。非 alternative 边不是平替
 * 宣称，不剔不标 A、原样透传。
 *
 * 解析表必须用入参全量 sites：public 的 visibleSites 已滤掉
 * broken/pending/archived 目标，用之会把 broken 目标解析不到、误判
 * 站外未知保留。now 取快照构建时刻（public 投影随快照缓存，age 判定
 * 以构建时为准）。raw 视图绝不走本函数——raw 是管理端读改写面，
 * 快照缺项会被写回当成用户删除，逐字节不变是红线。
 */
function gatePublicRelations(
  relations: SiteRelation[],
  byId: Map<string, { status: string; health?: SiteHealth }>,
  byExactUrl: Map<string, { status: string; health?: SiteHealth }>,
  now: number,
): SiteRelation[] {
  const gated: SiteRelation[] = [];
  for (const row of relations) {
    if (row.relationType !== "alternative") {
      gated.push(row);
      continue;
    }
    let target: { status: string; health?: SiteHealth } | undefined;
    if (row.targetSiteId) {
      target = byId.get(row.targetSiteId);
      if (!target) continue;
    } else {
      const canonical = canonicalizeUrl(row.targetUrl);
      const alt = canonical.endsWith("/") ? canonical.slice(0, -1) : canonical + "/";
      const withWww = canonical.replace(/^(https?:\/\/)(?!www\.)/i, "$1www.");
      const withWwwAlt = withWww.endsWith("/") ? withWww.slice(0, -1) : withWww + "/";
      const withoutWww = canonical.replace(/^(https?:\/\/)www\./i, "$1");
      const withoutWwwAlt = withoutWww.endsWith("/") ? withoutWww.slice(0, -1) : withoutWww + "/";
      for (const variant of [row.targetUrl, canonical, alt, withWww, withWwwAlt, withoutWww, withoutWwwAlt]) {
        target = byExactUrl.get(variant);
        if (target) break;
      }
    }
    if (target && isExcludedAlternativeTarget(target, now)) continue;
    gated.push({
      ...row,
      tier: "A" as const,
      claimLabel: "对标平替",
      healthGate: target
        ? alternativeHealthGate(target, now)
        : { state: "unchecked" as const, usableClaim: false, lastCheckedAt: null },
    });
  }
  return gated;
}

/**
 * 投影：把行集组装成导航树。
 *
 * `view="public"` 做可见性过滤，并对 relations 的 alternative 边过
 * 平替健康门槛（gatePublicRelations，只剔失效边 + 加 tier/healthGate，
 * 其余字段不改）—— 前台渲染消费 actions/relations/liveMetrics/
 * workspaces/health，裁剪字段会让公开快照与站内渲染出现两套数据。
 * `view="raw"` 全量原样投影，逐字节不变（管理端读改写红线）。
 */
function projectNavigation(
  sites: Awaited<ReturnType<AppContext["repo"]["listAllSites"]>>,
  categories: Awaited<ReturnType<AppContext["repo"]["listCategories"]>>,
  view: NavigationView,
): NsNavigationData {
  const publicOnly = view === "public";
  const visibleSites = publicOnly ? sites.filter(isPubliclyVisibleSite) : sites;
  const visibleCategories = publicOnly ? categories.filter((c) => c.enabled !== false) : categories;
  // 类目与站点**都不做可见性预过滤**（raw 视图）：快照必须是数据的全量投影。
  // 隐藏语义（enabled=false）由渲染层负责 —— web 端 data-loader 的
  // filterNavigationData 已经过滤了类目/子类目/站点三级。
  //
  // 为什么 raw 不能在这里预过滤：快照写回把「快照里没有」当成「用户删了」。
  // 被停用的类目如果在读侧就被滤掉，NavSphere 原版后台（按快照读改写）
  // 既看不到它、也无法再启用它，下一次任意保存还会把它硬删、站点进回收站。
  //
  // 站点必须先于类目取到位：`listSites` 默认 limit 100，快照以前会静默截断到
  // 100 个站点，所以这里用的是全量版本（同上面容量守卫的那一次查询）。
  const byCategory = new Map<string, typeof visibleSites>();
  for (const s of visibleSites) {
    const list = byCategory.get(s.categoryId);
    if (list) list.push(s); else byCategory.set(s.categoryId, [s]);
  }

  // public 平替门槛的解析表用全量 sites（见 gatePublicRelations 说明）；
  // raw 不建表、不触 relations，保证逐字节不变。now=快照构建时刻。
  const gateNow = Date.now();
  const siteById = new Map<string, (typeof sites)[number]>();
  const siteByExactUrl = new Map<string, (typeof sites)[number]>();
  if (publicOnly) {
    for (const s of sites) {
      siteById.set(s.id, s);
      if (!siteByExactUrl.has(s.url)) siteByExactUrl.set(s.url, s);
    }
  }

  const toItem = (s: (typeof visibleSites)[number], tags: string[]): NsItem => {
    const enhanced = getEnhancedSiteData(s.url, s.title);
    const rawRelations = s.relations ?? enhanced.relations;
    return {
      id: s.id,
      slug: s.slug ?? undefined,
      title: s.title,
      href: s.url,
      description: s.description ?? undefined,
      // 03 §2.3 步骤 5（写回回归门禁）：整包写回再读回时 hubId 必须原样保留。
      // 站点行没有独立的 hubId 列——情况一 hubId = id，读回直接由行 id 派生；
      // 此前 toItem 不出该字段，写回一轮即丢映射（W2b 实测）。
      hubId: s.id,
      // 自定义图标走 resolveSiteIcon 的第 3 参（而非 `iconKey || ...` 短路）：
      // 指向第三方图标服务的脏值会在这里被视同没有自定义图标，避免进快照 / RSC payload。
      icon: resolveSiteIcon(s.url, s.title, s.iconKey),
      enabled: s.enabled,
      status: s.status,
      weight: s.weight,
      trendScore: s.trendScore,
      tags: s.tags ?? tags,
      actions: s.actions ?? enhanced.actions,
      // public 过平替门槛（无 relations 时保持 undefined 不造空数组）；
      // raw 原样透传同一引用，逐字节不变。
      relations:
        publicOnly && rawRelations
          ? gatePublicRelations(rawRelations, siteById, siteByExactUrl, gateNow)
          : rawRelations,
      liveMetrics: s.liveMetrics ?? enhanced.liveMetrics,
      workspaces: s.workspaces ?? enhanced.workspaces,
      health: s.health,
    };
  };

  // 叶内站序按视图分工（William 2026-12-09 定版：管理端按手工序读）：
  //   - public（前台展示）：知名度投影 pin → popularity → sort → trend → visit → id（方案 A）；
  //   - raw（管理端读改写面）：手工序优先 sort → pin → popularity → trend → visit → id。
  // 写侧拖拽保存把数组下标写进 sort；raw 若也按知名度重排，手工序读回即被
  // 盖掉（拖完刷新「弹回去」）。sort 相同的存量站回落知名度链，见 core
  // ranking.ts compareSitesByManualRank 的说明与单测。
  const compareSitesByRank = publicOnly ? compareSitesByPopularityRank : compareSitesByManualRank;

  const tops = visibleCategories.filter((c) => c.parentId === null);
  const navigationItems: NsCategory[] = tops.map((c) => {
    const own = (byCategory.get(c.id) ?? []).sort(compareSitesByRank);
    const children = visibleCategories.filter((x) => x.parentId === c.id).sort((a, b) => a.sort - b.sort);

    const node: NsCategory = {
      id: c.id,
      title: c.title,
      icon: c.icon ?? undefined,
      description: c.description ?? undefined,
      enabled: c.enabled,
    };
    if (own.length > 0) node.items = own.map((s) => toItem(s, s.tags));
    if (children.length > 0) {
      node.subCategories = children.map((sub) => {
        const subSites = (byCategory.get(sub.id) ?? []).sort(compareSitesByRank);
        return {
          id: sub.id,
          title: sub.title,
          icon: sub.icon ?? undefined,
          description: sub.description ?? undefined,
          parentId: c.id,
          enabled: sub.enabled,
          items: subSites.map((s) => toItem(s, s.tags)),
        };
      });
    }
    return node;
  });

  return { navigationItems };
}

/**
 * 构建全量导航数据：读库里站点与分类，投影成导航文档。
 * @param ctx 应用上下文
 * @returns 全量导航数据
 */
export async function buildNavigationData(ctx: AppContext): Promise<NsNavigationData> {
  const { sites, categories } = await loadNavigationRows(ctx);
  return projectNavigation(sites, categories, "raw");
}

/**
 * 「前端快照托管」的 source 集合——只有这些来源的记录会被全量对齐删除。
 *   null / navsphere：NavSphere 前端自己创建/编辑的（默认托管）
 *   seed：一次性导入的初始内容（管理员在后台里照常管理，可删）
 * 其余来源（manual / api / mcp / mcp-batch / ai / submission / import）
 * 是经其它通道创建的，即使不在快照里也必须保留——否则用 MCP 加一个站点、
 * 前端后台再保存一次导航，那个站点就被静默删除了（D1：真实的数据丢失）。
 */
const SNAPSHOT_MANAGED_SOURCES = new Set<string | null>([null, "navsphere", "seed"]);

// 判定某来源的记录是否由前端快照托管（可被全量对齐删除）
function isSnapshotManaged(source: string | null | undefined): boolean {
  return SNAPSHOT_MANAGED_SOURCES.has(source ?? null);
}

/**
 * 把 NavSphere 提交上来的 navigation.json 整体写回数据库。
 * 采用「全量对齐」而非逐条 diff：前台提交的就是完整快照，语义更明确、也更不容易漏。
 *
 * 全量对齐的删除语义有**来源过滤**（D1 缺陷的修复），见 isSnapshotManaged。
 *
 * 写放大的收口（P1-2）：存量行已经全量读出，diff 在内存里做；只有真正变化的
 * 站点才落 UPDATE，新增/复活/删除分别走多行 INSERT、批量 UPDATE、批量软删。
 * 此前是每站点 `updateSite`（先读、再写、再回读）——8k 站点保存 ≈ 1.6 万次重读
 * 全部压在同一条写事务里，SQLite 长时间持锁。
 */
export async function writeNavigationData(
  ctx: AppContext,
  data: NsNavigationData,
  guard: ShrinkGuardOptions = {},
): Promise<{ categories: number; sites: number }> {
  // 标签同步与向量回填在主事务提交后执行（setSiteTags 自带事务、向量索引在
  // 库外，都不能嵌套进主事务）：事务内只收集待办，提交后逐项落实。
  const pendingTagSync: Array<{ id: string; tags: string[] }> = [];
  const pendingReindexIds = new Set<string>();
  // DS-02：事务内只收集待删站点的向量清理，提交后才执行（见下方）。
  const pendingVectorRemovals: string[] = [];
  // 本轮被快照复活的站点：复活语义是「按 createSiteWithId 分支清零关联数据」，
  // post-commit 的分面回填若在同一轮把 pricing/platform 又补回去，复活就不再
  // 等价于重建（回填会把刚清掉的 site_facets 重新写出 2 行）。这批站点与
  // createSiteWithId 直建/复活的站点同等对待：本轮不 heal，下一次写回再补齐。
  const revivedIds = new Set<string>();
  const result = await ctx.repo.withTransaction(async () => {
    // D-02 乐观并发：事务内比对版本指纹，期间数据被改则整包写回 409，
    // 不让旧副本静默覆盖（比对与写入同事务，sqlite 下原子）。
    if (guard.ifVersion !== undefined) {
      const currentVersion = await readNavigationVersion(ctx);
      if (currentVersion !== null && currentVersion !== guard.ifVersion) {
        throw new StorageVersionConflictError(currentVersion);
      }
    }
    const input = Array.isArray(data?.navigationItems) ? data.navigationItems : [];
    let categoryCount = 0;
    let siteCount = 0;

    const existingCats = await ctx.repo.listCategories();
    // 必须全量：只看到前 100 个存量站点时，超出部分会在下面被当作「不在快照里」
    // 或匹配不到存量行走 createSiteWithId 撞主键（见 listAllSites 注释）。
    // facets:false：写回只用 id / source / categoryId（索引字段的标签由
    // updateSitesFromSnapshot 对变化行补取），一条 8000 行的聚合查询换不来任何语义。
    // 写侧与读侧（buildNavigationData）同款 MAX+1 探测：超限直接 413，否则
    // 存量基线被静默截断——缩水判据失真，且截断行会被误判「新增」撞主键 500
    // （写侧容量守卫，P1-1）。
    const existingSites = await ctx.repo.listAllSites(NAVIGATION_MAX_SITES + 1, { facets: false });
    if (existingSites.length > NAVIGATION_MAX_SITES) {
      const err = new Error(
        `站点数已超过单文件快照上限 (${NAVIGATION_MAX_SITES})，保存被拒绝：请调大 NAVHUB_NAVIGATION_MAX_SITES`,
      ) as Error & { statusCode?: number };
      err.statusCode = 413;
      throw err;
    }
    // O(1) 索引代替线性 find：原来是"每个快照条目扫一遍全表"= O(n²)，
    // 数千站点的大库保存一次要做上百万次比较（实测是最主要的保存耗时来源）。
    const catIndex = new Map(existingCats.map((c) => [c.id, c]));
    const siteIndex = new Map(existingSites.map((s) => [s.id, s]));
    // 快照「可见集」：与 buildNavigationData 的投影规则严格一致（顶级类目 + 其直接子类目）。
    // 只有本该出现在快照里的记录，缺席才等于被删除；快照模型看不见的记录
    // （三级及更深类目、父类目不存在的孤儿类目）不能被写回顺手清掉。
    const emittedCatIds = new Set<string>();
    for (const c of existingCats) {
      if (c.parentId === null) emittedCatIds.add(c.id);
      else if (catIndex.get(c.parentId)?.parentId === null) emittedCatIds.add(c.id);
    }
    const seenCategoryIds = new Set<string>();
    const seenSiteIds = new Set<string>();
    // 快照里的站点先收集，循环结束后统一分类落库；重复 id 的顺序语义与逐条写回一致
    // （后出现的覆盖先出现的）。
    const snapshotSites: ReturnType<typeof snapshotSiteWrite>[] = [];

    let catSort = 0;
    for (const top of input) {
      seenCategoryIds.add(top.id);
      const existing = catIndex.get(top.id);
      if (existing) {
        await ctx.repo.updateCategory(top.id, {
          title: top.title,
          icon: top.icon ?? null,
          description: top.description ?? null,
          enabled: top.enabled !== false,
          sort: catSort,
        });
      } else {
        await ctx.repo.createCategory({
          id: top.id, title: top.title, icon: top.icon ?? null,
          description: top.description ?? null, sort: catSort, source: "navsphere",
        });
      }
      categoryCount++;
      catSort++;

      let itemSort = 0;
      for (const item of top.items ?? []) {
        seenSiteIds.add(item.id);
        snapshotSites.push(snapshotSiteWrite(item, top.id, itemSort++));
        siteCount++;
      }

      for (const sub of top.subCategories ?? []) {
        seenCategoryIds.add(sub.id);
        const subExisting = catIndex.get(sub.id);
        if (subExisting) {
          await ctx.repo.updateCategory(sub.id, {
            title: sub.title, icon: sub.icon ?? null,
            description: sub.description ?? null, enabled: sub.enabled !== false, sort: catSort,
          });
        } else {
          await ctx.repo.createCategory({
            id: sub.id, title: sub.title, icon: sub.icon ?? null,
            description: sub.description ?? null, parentId: top.id, sort: catSort, source: "navsphere",
          });
        }
        categoryCount++;
        catSort++;

        itemSort = 0;
        for (const item of sub.items ?? []) {
          seenSiteIds.add(item.id);
          snapshotSites.push(snapshotSiteWrite(item, sub.id, itemSort++));
          siteCount++;
        }
      }
    }

    // 缩水保护：快照是整包覆盖，前端一次客户端 bug 或误操作就能把库删空。
    // 基线只数「这份快照有权删除的托管站点」（来源受管 + 类目在可见集里），
    // 手工/MCP 创建的站点不参与比较——否则一个 5000 站点的库加了两条手工记录，
    // 就会让 80% 的判据悄悄变宽/变窄。
    // 类目更新已经在这个事务里执行过，这里抛错会整体回滚，不会留下「改了一半」。
    const managedExistingCount = existingSites.filter(
      (s) => isSnapshotManaged(s.source) && emittedCatIds.has(s.categoryId),
    ).length;
    const shrink = evaluateNavigationShrink(managedExistingCount, snapshotSites.length);

    // 类目维度守卫（P0-1）：站点守卫盯的是站点数，纯类目树不受它保护，
    // 而类目删除是物理删除（无回收站）。两道判据：
    //   1) 基线判据：托管可见类目 ≥ NAV_CATEGORY_SHRINK_MIN_BASELINE 时套用同款 80% 判据；
    //   2) 子树清空探测：挂 ≥ NAV_CATEGORY_SUBTREE_WIPE_MIN_CHILDREN 个托管子类目的
    //      可见类目被快照清零——真实运营极少整层清空，形状回归每次都长这样。
    // 只数托管子类目：MCP/API 创建的类目本就不在删除范围内（D1），不构成「丢失」。
    const managedVisibleCats = existingCats.filter(
      (c) => isSnapshotManaged(c.source) && emittedCatIds.has(c.id),
    );
    const categoryShrink = evaluateCategoryShrink(managedVisibleCats.length, categoryCount);
    const childrenByParent = new Map<string, number>();
    for (const c of existingCats) {
      if (c.parentId !== null && isSnapshotManaged(c.source) && emittedCatIds.has(c.parentId)) {
        childrenByParent.set(c.parentId, (childrenByParent.get(c.parentId) ?? 0) + 1);
      }
    }
    const wipedSubtrees: string[] = [];
    for (const top of input) {
      const existingChildren = childrenByParent.get(top.id) ?? 0;
      if (existingChildren >= NAV_CATEGORY_SUBTREE_WIPE_MIN_CHILDREN && (top.subCategories ?? []).length === 0) {
        wipedSubtrees.push(`「${top.title}」${existingChildren} -> 0`);
      }
    }
    const categoryViolation = categoryShrink
      ? `托管可见类目 ${managedVisibleCats.length} -> ${categoryCount}（低于 ${NAV_CATEGORY_SHRINK_MIN_BASELINE} 基线的 80%）`
      : wipedSubtrees.length > 0
        ? `子类目整层丢失：${wipedSubtrees.join("、")}`
        : null;

    // 站点与类目判据共用同一套二阶段确认协议：expectedCount 声明的都是
    // 本次真实写入的站点数（重试客户端只需要一个数字，两个判据同时校验）。
    if (shrink || categoryViolation) {
      const verdict = shrink ?? {
        existingCount: managedExistingCount,
        incomingCount: snapshotSites.length,
        minimumAllowed: Math.ceil(managedExistingCount * NAVIGATION_SHRINK_KEEP_RATIO),
      };
      const fullVerdict = categoryViolation ? { ...verdict, categoryViolation } : verdict;
      if (!guard.confirmLargeDeletion) throw new NavigationShrinkError("navigation_shrink_requires_confirmation", fullVerdict);
      if (guard.expectedCount === undefined) throw new NavigationShrinkError("navigation_shrink_expected_count_required", fullVerdict);
      if (guard.expectedCount !== snapshotSites.length) {
        throw new NavigationShrinkError("navigation_shrink_expected_count_mismatch", { ...fullVerdict, declaredExpectedCount: guard.expectedCount });
      }
    }

    // 内存 diff：存量行命中且字段一致 → 跳过（重复保存是后台最常见的回流路径）。
    // 不在存量集合里的 id 还要区分「真新增」与「回收站复活」：后者若走 INSERT
    // 会撞主键，语义也必须是复活（清空关联数据）而不是新建。
    const toUpdate: ReturnType<typeof snapshotSiteWrite>[] = [];
    const toCreate: ReturnType<typeof snapshotSiteWrite>[] = [];
    for (const row of snapshotSites) {
      const found = siteIndex.get(row.id);
      if (!found) toCreate.push(row);
      else if (snapshotSiteChanged(found, row)) toUpdate.push(row);
    }
    const deletedIds = await ctx.repo.listDeletedSiteIds(toCreate.map((row) => row.id));
    const toRevive = toCreate.filter((row) => deletedIds.has(row.id));
    const toInsert = toCreate.filter((row) => !deletedIds.has(row.id));

    if (toUpdate.length > 0) await ctx.repo.updateSitesFromSnapshot(toUpdate);
    if (toRevive.length > 0) await ctx.repo.reviveSitesFromSnapshot(toRevive);
    for (const row of toRevive) revivedIds.add(row.id);
    let dedupeSkippedIds = new Set<string>();
    if (toInsert.length > 0) {
      const bulk = await ctx.repo.insertSitesBulk(
        toInsert.map((row) => ({ ...row, source: "navsphere" })),
        { hydrate: false },
      );
      // 去重守卫跳过的行（快照里带了与存量同键的变体重复，如已被 v4 合并的旧 id）：
      // 它们不在库里，后续标签同步/向量回填必须排除，否则会写出悬空引用。
      dedupeSkippedIds = new Set(bulk.skipped.map((s) => s.id));
      if (bulk.skipped.length > 0) {
        console.warn(
          `[storage] 快照写回跳过 ${bulk.skipped.length} 条去重冲突站点：${bulk.skipped
            .map((s) => `${s.id} (${s.url}) -> ${s.existingSiteId ?? "?"}`)
            .join("; ")}`,
        );
      }
    }

    // 标签同步的待办收集：SnapshotSiteWrite 刻意不带 tags（批量写行不碰标签表），
    // 于是在此之前，新导入的站点永远没有标签、文件里改了标签也永不生效——
    // 搜索的标签通道与「相似站点」对这批站点恒哑。这里把快照文件里的 tags
    // 与库内现有标签（slug 口径）逐站比对，有差异的记入 pendingTagSync，
    // 事务提交后由 setSiteTags 落实。（标签不进 embedding 文本——
    // siteEmbeddingText 只用标题/简介/网址——故标签变化本身不需要重建向量；
    // 需要重建的是标题/简介/网址真变了的站点，见下方 pendingReindexIds。）
    const tagsById = new Map<string, string[]>();
    for (const top of input) {
      for (const item of top.items ?? []) {
        if (Array.isArray(item.tags)) tagsById.set(item.id, item.tags);
      }
      for (const sub of top.subCategories ?? []) {
        for (const item of sub.items ?? []) {
          if (Array.isArray(item.tags)) tagsById.set(item.id, item.tags);
        }
      }
    }
    const insertedOrRevived = new Set(
      [...toInsert, ...toRevive].map((r) => r.id).filter((id) => !dedupeSkippedIds.has(id)),
    );
    for (const row of snapshotSites) {
      const desired = tagsById.get(row.id);
      if (!desired) continue;
      const existingSlugs = new Set((siteIndex.get(row.id)?.tags ?? []).map((t) => slugify(t)));
      const desiredSlugs = new Set(desired.map((t) => slugify(t)));
      const differs =
        insertedOrRevived.has(row.id) ||
        existingSlugs.size !== desiredSlugs.size ||
        [...desiredSlugs].some((s) => !existingSlugs.has(s));
      if (differs) {
        pendingTagSync.push({ id: row.id, tags: desired });
      }
    }
    for (const row of [...toUpdate, ...toInsert, ...toRevive]) {
      if (!dedupeSkippedIds.has(row.id)) pendingReindexIds.add(row.id);
    }

    // 快照语义：本次未出现的「前端托管」站点/类目视为被删除。
    // 这是"全量对齐"必须付的代价，也是它比 diff 更可靠的原因。
    // 但删除范围被 source 严格限界（D1 缺陷修复）：经 API/MCP/AI/投稿创建的
    // 记录即使不在快照里也保留——否则用 MCP 加一个站点、前端后台再保存一次
    // 导航，那个站点就被静默删除了（真实的数据丢失）。
    const removedSiteIds = existingSites
      .filter((s) => isSnapshotManaged(s.source) && !seenSiteIds.has(s.id))
      // 只有「可见集里的站点」缺席才算删除；所属类目不在快照可见集里
      // （孤儿 categoryId 等，接口未强校验）的站点本就不进快照，不能据此删除。
      .filter((s) => emittedCatIds.has(s.categoryId))
      .map((s) => s.id);
    if (removedSiteIds.length > 0) {
      await ctx.repo.softDeleteSites(removedSiteIds);
      // DS-02：向量库在主事务之外，不能嵌套进事务——remove 只收集、提交后才
      // 执行。事务内调会在回滚/死锁重试后让 DB 恢复而向量已删，站点在语义
      // 检索里静默消失（与本文件设计注释“向量只在提交后”自相矛盾）。
      pendingVectorRemovals.push(...removedSiteIds);
    }
    for (const c of existingCats) {
      // 同上：不可见的类目缺席 ≠ 删除
      if (isSnapshotManaged(c.source) && emittedCatIds.has(c.id) && !seenCategoryIds.has(c.id)) await ctx.repo.deleteCategory(c.id);
    }

    // 确认放行与数据写在同一个事务里：审计要么和数据一起提交，要么一起回滚。
    // 类目守卫命中也属于「大规模删除」：放行审计要携带类目说明，事后才连得起来。
    if (shrink || categoryViolation) {
      await guard.onLargeDeletionConfirmed?.(
        categoryViolation ? { existingCount: managedExistingCount, incomingCount: snapshotSites.length, minimumAllowed: Math.ceil(managedExistingCount * NAVIGATION_SHRINK_KEEP_RATIO), categoryViolation } : (shrink as ShrinkVerdict),
      );
    }
    return { categories: categoryCount, sites: siteCount };
  });

  // 主事务已提交：落实标签同步、向量回填与已删站点的向量清理（DS-02：
  // remove 必须在提交后，见上方 pendingVectorRemovals）。单站失败不回滚
  // 已提交的导航数据，下一次整包导入会再次比对补齐。
  if (pendingVectorRemovals.length > 0) {
    await ctx.vectors.remove(pendingVectorRemovals).catch(() => {
      // 尽力而为的附带操作：失败不影响主流程。
    });
  }
  for (const t of pendingTagSync) {
    await ctx.repo.setSiteTags(t.id, t.tags).catch(() => {
      // 尽力而为的附带操作：失败不影响主流程。
    });
  }
  if (pendingReindexIds.size > 0) {
    const fresh = await ctx.repo.getSitesByIds([...pendingReindexIds]);
    const items = [...fresh.values()].map((s) => ({ id: s.id, title: s.title, description: s.description ?? null, url: s.url }));
    await indexSitesBatch(ctx, items).catch(() => {
      // 尽力而为的附带操作：失败不影响主流程。
    });
  }
  // A3 分面回填：快照不带 facets（见上方注释），新导入的站点 pricing 恒为空——
  // 在此对全库 heal 一遍：缺 pricing/platform 的按 core 推导补齐（人工核实
  // 覆盖表 > 强信号规则 > unknown 显式未标注），已有值永不覆盖（管理员手标
  // 优先）。必须排在标签同步之后：推导信号包含标签。失败只吞掉记日志，
  // 与标签/向量两项 post-commit 的容错口径一致，下次写回会再次 heal。
  try {
    const allSites = await ctx.repo.listAllSites(NAVIGATION_MAX_SITES, {});
    // 复活站点本轮跳过（见 revivedIds 注释）：它们的 facets 是被复活语义刻意
    // 清零的，同轮补回等于把「清空」改回「继承推导值」，与测试钉住的
    // createSiteWithId 等价性冲突；下一次写回的 heal 会照常给它们补齐。
    const healSites = revivedIds.size > 0 ? allSites.filter((s) => !revivedIds.has(s.id)) : allSites;
    const facetReport = await backfillDerivedFacets(ctx, healSites);
    if (facetReport.filledPricing > 0 || facetReport.filledPlatform > 0) {
      console.info(`[storage] 分面回填：${formatFacetBackfillReport(facetReport)}`);
    }
  } catch (err) {
    console.warn("[storage] 分面回填失败（不影响本次写回）:", err);
  }
  // 导航快照分片派生（U-36，主方案 A）：写回提交后同步派生 public 快照的
  // index / 分类分片，web 读路径改读分片进 Data Cache，首页 ISR 才真生效。
  // 纪律（照抄 writeVideosData）：派生失败只记 error 日志、不连带写失败——
  // 源数据已经落库，读路径靠 sourceVersion 校验发现分片缺失/不一致时自动
  // 回落整包读。派生源是提交后重建的 public 快照（不是本次提交的输入文档：
  // 输入可能含停用站，public 投影才是首页真实读到的内容）。
  const shardsFresh = await ensureNavigationShardsFresh(ctx, { forceRebuildSnapshot: true });
  if (!shardsFresh) {
    // 派生未成（失败或 E2E 关闭派生）：旧索引/分片与新整包已不一致，
    // 失效索引让读路径回落整包读到新数据，而不是继续渲染旧分片
    // （2026-12-09 门槛① CI 分片 4/4 实证）。下一次读分片时自愈
    // 派生会重建索引（派生开启时）；E2E 播种直写分片不经此路径，
    // 其索引不受影响。
    try {
      await ctx.repo.runCount("DELETE FROM jobs WHERE id = ?", [
        "kv:" + pathToKey("src/navsphere/content/navigation-index.json"),
      ]);
    } catch (err) {
      console.warn("[storage] 失效导航分片索引失败（读路径将靠版本校验回落）:", err);
    }
  }
  return result;
}

let inFlightNavShardsPromise: Promise<boolean> | null = null;

/**
 * 确保导航分片（navigation-index.json + navigation-cat-*.json）已派生且版本与当前 data_version 对齐。
 *
 * 触发时机：
 *  1. writeNavigationData 提交后；
 *  2. 服务启动预热（main.ts）；
 *  3. readStoragePath 读分片发现缺失或 sourceVersion 落后于 data_version 时惰性自愈
 *     （覆盖 seed、/api/sites 单站增删改、dedupe-sites.mjs 批量去重等不经 writeNavigationData 的写路径）。
 *
 * 空库保护：当 public 快照中无任何一级分类（如 E2E 空库）时不派生空索引，
 * 保持返回 null 以便前端按既有约定回退构建期基线。
 */
export async function ensureNavigationShardsFresh(
  ctx: AppContext,
  opts: { knownVersion?: number | null; forceRebuildSnapshot?: boolean } = {},
): Promise<boolean> {
  // E2E 专用开关（playwright webServer env 注入，生产不设）：关闭分片自愈派生。
  // 并行 E2E 写站点会持续递增 data_version，自愈随之反复把测试播种/降级桩
  // 覆盖成 DB 快照派生分片，首页数据在测试中途漂移（gate1 多轮实证）。
  // 派生逻辑本身由单测覆盖；E2E 关闭后读路径回落到已写索引/分片与整包基线。
  if (process.env.NAVHUB_E2E_DISABLE_NAV_DERIVE === "1") {
    return false;
  }
  if (opts.forceRebuildSnapshot) {
    invalidateSnapshotCache();
  }
  if (inFlightNavShardsPromise) {
    return inFlightNavShardsPromise;
  }
  // 在途的分片派生：并发调用共享同一 Promise
  inFlightNavShardsPromise = (async () => {
    try {
      const version = opts.knownVersion === undefined ? await ctx.repo.readNavDataVersion() : opts.knownVersion;
      if (version === null) {
        console.warn("[navigation] 分片派生跳过：data_version 取不到（读路径将回落整包读）");
        return false;
      }
      const existingIndex = (await readKv(ctx, pathToKey("src/navsphere/content/navigation-index.json"))) as {
        kind?: unknown;
        formatVersion?: unknown;
        sourceVersion?: unknown;
      } | null;
      if (
        !opts.forceRebuildSnapshot &&
        existingIndex &&
        existingIndex.kind === "navhub-navigation-index" &&
        existingIndex.formatVersion === NAVIGATION_SHARD_FORMAT_VERSION &&
        existingIndex.sourceVersion === version
      ) {
        return true;
      }
      const publicDoc = await readNavigationSnapshot(ctx, "public", version);
      if (!Array.isArray(publicDoc?.navigationItems) || publicDoc.navigationItems.length === 0) {
        return false;
      }
      const derived = deriveNavigationShards(publicDoc, version);
      for (const w of derived.writes) {
        await writeKv(ctx, pathToKey(w.path), w.data);
      }
      return true;
    } catch (err) {
      console.error("[navigation] 分片派生失败（读路径将回落整包读）:", err);
      return false;
    }
  })().finally(() => {
    inFlightNavShardsPromise = null;
  });
  return inFlightNavShardsPromise;
}

type SiteRow = Awaited<ReturnType<AppContext["repo"]["listSites"]>>[number];

/** 快照条目 → 托管字段（与旧 upsertSite 的取值规则逐字一致） */
function snapshotSiteWrite(item: NsItem, categoryId: string, sort: number) {
  // 自定义图标作为第 3 参传给 resolveSiteIcon：指向第三方图标服务的脏值不会写回库里
  // （前端后台把快照读出来再保存一遍是常见的回流路径，这里必须同样净化）
  const resolvedIcon = resolveSiteIcon(item.href, item.title, item.icon);
  return {
    id: item.id,
    slug: item.slug ?? null,
    url: item.href,
    title: item.title ?? item.href,
    description: item.description ?? null,
    categoryId,
    iconKey: resolvedIcon || null,
    enabled: item.enabled !== false,
    sort,
  };
}

/** 快照托管的字段是否有变化；不变就不写（updated_at 也不动） */
function snapshotSiteChanged(existing: SiteRow, row: ReturnType<typeof snapshotSiteWrite>): boolean {
  return (
    existing.url !== row.url ||
    existing.title !== row.title ||
    (existing.description ?? null) !== row.description ||
    existing.categoryId !== row.categoryId ||
    (existing.iconKey ?? null) !== row.iconKey ||
    (existing.enabled !== false) !== row.enabled ||
    Number(existing.sort ?? 0) !== row.sort
  );
}

/**
 * site.json 的基线默认值。
 *
 * 为什么必须有基线：前端的 generateMetadata() 直接读 siteData.basic.title 等字段，
 * 若中枢在"用户从未保存过站点配置"时返回 {}，首页会在渲染期抛错。
 * 因此这里给出可用的默认品牌信息，用户后台保存后会覆盖它。
 */
export const DEFAULT_SITE_CONFIG = {
  basic: {
    // 留「导航」作类目描述词：seo-audit 的 <title> ≥4 字符底线与 e2e 标题断言都依赖它
    title: "58q8导航",
    description: "AI 原生的网址导航 —— 支持中文语义检索、拼音与关键词混合召回",
    keywords: "58q8导航,网址导航,网址大全,AI工具导航,AI工具大全,免费AI工具,在线工具大全,实用网站推荐,热门网站排行榜,短剧网站大全,效率办公工具,学习考试网站,网站平替推荐,相似网站推荐",
  },
  appearance: {
    // Phase 2 批 E：/assets/images/alogo.webp 与 favicon.webp 从未进过仓库
    // （public/assets/ 整个目录都不存在），默认品牌图一直 404；改指站内真实
    // 资产 /icons/icon-192.png（站点标志，与布局回退值同源）。
    logo: "/icons/icon-192.png",
    favicon: "/icons/icon-192.png",
    theme: "system",
  },
  navigation: { linkTarget: "_blank" },
} as const;

/**
 * 已知死路径的品牌资产（58q8 巡检 ④）：上游默认图从未进过仓库，
 * Phase 2 批 E 只改了 DEFAULT_SITE_CONFIG，已落库的旧配置里仍可能
 * 存着这两个值。读侧映射到站内真实资产；上传资产
 * （/api/site/asset/*）与外链不动。与 web 侧
 * lib/data-loader.ts / lib/site-settings.ts 同一口径。
 */
const DEAD_BRAND_ASSET_PATHS = new Set(["/assets/images/alogo.webp", "/assets/images/favicon.webp"]);
const BRAND_ASSET_FALLBACK = "/icons/icon-192.png";

/** 把配置里已知死路径的品牌资产值换成真实资产（原地修 appearance 段） */
export function repairDeadBrandAssets(config: Record<string, unknown>): Record<string, unknown> {
  const appearance = config.appearance;
  if (!appearance || typeof appearance !== "object" || Array.isArray(appearance)) return config;
  const out = { ...config, appearance: { ...(appearance as Record<string, unknown>) } };
  for (const key of ["logo", "favicon", "appleTouchIcon", "pwaIcon192", "pwaIcon512", "pwaMaskable512"]) {
    const value = out.appearance[key];
    if (typeof value === "string" && DEAD_BRAND_ASSET_PATHS.has(value.trim())) {
      out.appearance[key] = BRAND_ASSET_FALLBACK;
    }
  }
  return out;
}

/**
 * site.json：站点全局配置。用 jobs 表里的键值存储，避免为此另加一张表。
 * 未保存过时返回 DEFAULT_SITE_CONFIG（而不是空对象），保证前端渲染不炸。
 * 已保存的旧配置过一遍死路径修复（只修读出值，不回写库——下次后台
 * 保存时自然落新值，读侧修复保证存量配置立刻不再裂图）。
 */
export async function readSiteConfig(ctx: AppContext): Promise<Record<string, unknown>> {
  const row = await readKv(ctx, "site-config");
  if (!row || typeof row !== "object" || Object.keys(row as object).length === 0) {
    return structuredClone(DEFAULT_SITE_CONFIG) as unknown as Record<string, unknown>;
  }
  return repairDeadBrandAssets(row as Record<string, unknown>);
}

/**
 * 写站点全局配置：先锁品牌资产，校验引用的上传资源存在，再落库。
 * @param ctx 应用上下文
 * @param config 站点配置
 */
export async function writeSiteConfig(ctx: AppContext, config: Record<string, unknown>): Promise<void> {
  await ctx.repo.withTransaction(async () => {
    await lockBrandAssets(ctx);
    for (const [path, references] of assetReferences(config)) {
      if (await readKv(ctx, pathToKey(path)) === null) {
        throw Object.assign(new Error(`引用的上传资源不存在，请重新上传：${references.join("、")}`), { statusCode: 409 });
      }
    }
    await writeKv(ctx, "site-config", config);
  });
}

/** resource-metadata.json：资源（工具/文档）元数据 */
export async function readResourceMetadata(ctx: AppContext): Promise<unknown> {
  return (await readKv(ctx, "resource-metadata")) ?? {};
}

/**
 * 写资源元数据：直接落 KV。
 * @param ctx 应用上下文
 * @param data 资源元数据
 */
export async function writeResourceMetadata(ctx: AppContext, data: unknown): Promise<void> {
  await writeKv(ctx, "resource-metadata", data);
}

/**
 * 视频库条目计数：顶层 items + 子分类 items。
 *
 * 口径与关系表同步（video-catalog.ts 的 flatten）保持一致，否则缩水保护
 * 会比错两把尺子——文档里 300 条、表里 320 条时按比例判定毫无意义。
 */
export function countVideoDocItems(data: unknown): number {
  const items = (data as { navigationItems?: any[] })?.navigationItems || [];
  return items.reduce((acc: number, c: any) => {
    return acc + (c.items?.length || 0) + (c.subCategories || []).reduce((s: number, sub: any) => s + (sub.items?.length || 0), 0);
  }, 0);
}

/** 触发缩水保护所需的最小存量（少于它说明多半是首次导入，不是覆盖写） */
export const VIDEO_SHRINK_MIN_BASELINE = 100;
/** 允许的最低保留比例：写入量低于存量的 80% 即视为疑似数据损毁 */
export const VIDEO_SHRINK_KEEP_RATIO = 0.8;

/** 一次疑似缩水的覆盖写：三个数字是给操作者做判断用的，缺一不可 */
export interface ShrinkVerdict {
  existingCount: number;
  incomingCount: number;
  minimumAllowed: number;
  /** 调用方声明的条数；二阶段确认时必填 */
  declaredExpectedCount?: number;
  /** 类目维度守卫的命中说明（站点判据未触发时它就是主因）；进 409 响应体与审计 diff */
  categoryViolation?: string;
}

export type VideoShrinkVerdict = ShrinkVerdict;

/** 纯函数：方便把「判定」和「拦截后的处置」分开测 */
export function evaluateVideoShrink(existingCount: number, incomingCount: number): ShrinkVerdict | null {
  if (existingCount < VIDEO_SHRINK_MIN_BASELINE) return null;
  if (incomingCount >= existingCount * VIDEO_SHRINK_KEEP_RATIO) return null;
  return {
    existingCount,
    incomingCount,
    minimumAllowed: Math.ceil(existingCount * VIDEO_SHRINK_KEEP_RATIO),
  };
}

export type VideoShrinkBlockCode =
  | "video_shrink_requires_confirmation"
  | "video_shrink_expected_count_required"
  | "video_shrink_expected_count_mismatch";

/**
 * 缩水保护拦下了一次写入。
 *
 * 409 而不是 500：这是一次「按设计被拒」的请求，客户端要能据此弹出确认框，
 * 而不是把它当成中枢故障重试。`code` 是给机器的，`message` 是给操作者的。
 */
export class VideoShrinkError extends Error {
  readonly code: VideoShrinkBlockCode;
  readonly verdict: ShrinkVerdict;
  // 构造缩水保护错误：消息按拦截原因拼装，含存量 / 写入 / 下限三数
  constructor(code: VideoShrinkBlockCode, verdict: ShrinkVerdict) {
    const { existingCount, incomingCount, minimumAllowed, declaredExpectedCount } = verdict;
    const base = `待写入 ${incomingCount} 条，少于库内 ${existingCount} 条的 80%（下限 ${minimumAllowed} 条）`;
    super(
      code === "video_shrink_requires_confirmation"
        ? `写入被视频库缩水保护拦下：${base}。若这确实是一次合法的大规模删除，请带 confirmLargeDeletion=true 且 expectedCount=${incomingCount} 重试`
        : code === "video_shrink_expected_count_required"
          ? `已确认大规模删除，但仍缺 expectedCount：${base}，expectedCount 必须填本次真实写入的 ${incomingCount} 条`
          : `expectedCount 与真实写入条数不一致：声明 ${declaredExpectedCount} 条，实际 ${incomingCount} 条（${base}），拒绝放行`,
    );
    this.name = "VideoShrinkError";
    this.code = code;
    this.verdict = verdict;
  }
  // 缩水保护是按设计被拒：HTTP 409
  get statusCode(): number {
    return 409;
  }
}

/** 两阶段确认的参数：视频库与导航快照写回共用 */
export interface ShrinkGuardOptions {
  /** 乐观并发版本（navigation 整树写）：与当前版本指纹不符时回 409 */
  ifVersion?: number | undefined;
  /** 二阶段确认的第一段：调用方明确知道这是一次大规模删除 */
  confirmLargeDeletion?: boolean | undefined;
  /**
   * 二阶段确认的第二段：调用方声明「我这次就是要写这么多条」。
   *
   * 必须与真实条数逐字相等，确认才有效——否则一个陈旧的确认框（或者一个
   * 无脑带 confirm=true 的脚本）可以把任意内容盖掉，保护就退化成了摆设。
   */
  expectedCount?: number | undefined;
  /** 确认放行后回调：身份与 IP 只有调用方知道，审计由它落笔 */
  onLargeDeletionConfirmed?: ((verdict: ShrinkVerdict) => void | Promise<void>) | undefined;
}

/* ------------------------- 导航快照写回的缩水保护 ------------------------- */

/**
 * 判据与视频库相同（100 基线 / 80% 保留率），但常量分开导出：
 * 两个域的「正常批量删除」频率不同，允许以后各自调参而不互相牵连。
 */
export const NAVIGATION_SHRINK_MIN_BASELINE = 100;
export const NAVIGATION_SHRINK_KEEP_RATIO = 0.8;

/**
 * 类目维度守卫（P0-1）的独立常量。
 *
 * 为什么需要：站点守卫盯的是站点数，纯类目树不受它保护——子类目整层被前端
 * 形状回归（丢 `subCategories` 字段）清掉时，站点若都挂在子类目下会跟着软删
 * （数量变化被站点守卫接住），但**挂在顶级类目下的类目树**（或站点都还在、
 * 只是挪了位置）完全绕过站点判据；而类目删除是物理删除，没有回收站。
 *
 *  - `NAV_CATEGORY_SHRINK_MIN_BASELINE`：类目基线判据的最小规模。类目总量远小
 *    于站点，照抄 100 基线等于永远不触发；20 是「值得为它保留整层结构」的量级。
 *  - `NAV_CATEGORY_SUBTREE_WIPE_MIN_CHILDREN`：子树清空探测的阈值。一个挂满
 *    ≥3 个托管子类目的可见类目被快照清零，真实运营极少这么干，形状回归却
 *    每次都长这样——与规模无关，任何库都受保护。
 */
export const NAV_CATEGORY_SHRINK_MIN_BASELINE = 20;
export const NAV_CATEGORY_SUBTREE_WIPE_MIN_CHILDREN = 3;

/**
 * 类目基线判据（纯函数）：与 evaluateNavigationShrink 同款 80% 保留率，
 * 但基线独立（20）——直接复用站点判据会把 100 基线带进来，类目总量
 * 通常不过十几二十个，那样等于永远不触发。
 */
export function evaluateCategoryShrink(existingCount: number, incomingCount: number): ShrinkVerdict | null {
  if (existingCount < NAV_CATEGORY_SHRINK_MIN_BASELINE) return null;
  if (incomingCount >= existingCount * NAVIGATION_SHRINK_KEEP_RATIO) return null;
  return {
    existingCount,
    incomingCount,
    minimumAllowed: Math.ceil(existingCount * NAVIGATION_SHRINK_KEEP_RATIO),
  };
}

/** 纯函数：基线是「当前可被这次快照删除的托管站点数」，不是全表站点数 */
export function evaluateNavigationShrink(existingCount: number, incomingCount: number): ShrinkVerdict | null {
  if (existingCount < NAVIGATION_SHRINK_MIN_BASELINE) return null;
  if (incomingCount >= existingCount * NAVIGATION_SHRINK_KEEP_RATIO) return null;
  return {
    existingCount,
    incomingCount,
    minimumAllowed: Math.ceil(existingCount * NAVIGATION_SHRINK_KEEP_RATIO),
  };
}

export type NavigationShrinkBlockCode =
  | "navigation_shrink_requires_confirmation"
  | "navigation_shrink_expected_count_required"
  | "navigation_shrink_expected_count_mismatch";

export class NavigationShrinkError extends Error {
  readonly code: NavigationShrinkBlockCode;
  readonly verdict: ShrinkVerdict;
  // 构造导航缩水保护错误：消息含存量 / 写入 / 下限，类目守卫命中时前置原因
  constructor(code: NavigationShrinkBlockCode, verdict: ShrinkVerdict) {
    const { existingCount, incomingCount, minimumAllowed, declaredExpectedCount } = verdict;
    const base = `待写入 ${incomingCount} 个站点，少于库内可托管站点 ${existingCount} 个的 80%（下限 ${minimumAllowed} 个）`;
    // 类目守卫命中时它才是主因（站点判据可能根本没触发），必须让人第一眼看到真实原因
    const catNote = verdict.categoryViolation ? `类目守卫命中：${verdict.categoryViolation}。` : "";
    super(
      code === "navigation_shrink_requires_confirmation"
        ? `${catNote}写入被导航快照缩水保护拦下：${base}。若这确实是一次合法的大规模删除，请带 confirmLargeDeletion=true 且 expectedCount=${incomingCount} 重试`
        : code === "navigation_shrink_expected_count_required"
          ? `${catNote}已确认大规模删除，但仍缺 expectedCount：${base}，expectedCount 必须填本次真实写入的 ${incomingCount} 个站点`
          : `${catNote}expectedCount 与真实写入条数不一致：声明 ${declaredExpectedCount} 个站点，实际 ${incomingCount} 个（${base}），拒绝放行`,
    );
    this.name = "NavigationShrinkError";
    this.code = code;
    this.verdict = verdict;
  }
  // 缩水保护是按设计被拒：HTTP 409
  get statusCode(): number {
    return 409;
  }
}

/**
 * videos.json：视频导航数据。
 *
 * 从未写入过时返回 **null**（而不是 { navigationItems: [] }）。
 * 这是刻意的：null 让前端能区分「本来就没数据」（静默回退到构建期基线）
 * 与「中枢里确实存了空列表」—— 否则像 /videos 这种从没存过的页面
 * 会在**每个请求**上刷一条回退警告，把真正的问题淹没。
 */
/* ------------------ 视频库 KV 快照缓存（P1-4） ------------------ */

interface VideoSnapshotEntry {
  data: unknown;
  expiresAt: number;
  version: number | null;
}

let videoSnapshotCache: VideoSnapshotEntry | null = null;
let inFlightVideoSnapshot: Promise<unknown> | null = null;
/* 观测读数（与导航快照缓存同款口径；暂无 /metrics 出口，测试与排查用） */
let videoSnapshotHits = 0;
let videoSnapshotMisses = 0;
let videoSnapshotDegradedReads = 0;

/** 写路径成功后调用：下一次 readVideosData 立即重建（版本号兜底之外的立即一致层） */
export function invalidateVideoSnapshotCache(): void {
  videoSnapshotCache = null;
}

/** 供 /api/health、/metrics 与测试观察缓存状态（不参与业务判定） */
export function videoSnapshotCacheInfo(): {
  cached: boolean;
  version: number | null;
  hits: number;
  misses: number;
  degradedReads: number;
} {
  return {
    cached: videoSnapshotCache !== null,
    version: videoSnapshotCache?.version ?? null,
    hits: videoSnapshotHits,
    misses: videoSnapshotMisses,
    degradedReads: videoSnapshotDegradedReads,
  };
}

/**
 * KV 路径的缓存读：版本号 + SingleFlight，纪律与导航 snapshotCache 完全同款。
 *
 * 为什么值得：6.37MB 的 videos.json 是全站最大的单个 JSON 文档，json/dual 模式下
 * routes/videos 的每次列表/详情请求都要付一次 JSON.parse + flatten（导航侧早有
 * 版本号 + SingleFlight 快照缓存，视频侧一直没有）。
 *
 * 两条铁律（从导航侧的事故账里抄来的）：
 *   1. **版本号必须在构建之前读**——反过来会把「V 时刻的数据」标成 V+1，
 *      构建窗口里落下的写入被永久记为已包含；
 *   2. db 模式**不缓存**：readKvVersion 反映的是 KV 版本，与关系表写入无关，
 *      缓存会把表的更新喂成旧数据。
 */
async function readVideosDataCached(ctx: AppContext): Promise<unknown> {
  const version = await readKvVersion(ctx, "videos");
  const now = Date.now();
  if (videoSnapshotCache && videoSnapshotCache.expiresAt > now) {
    if (version === null) {
      // 降级：版本号读不到时信任 TTL（与导航同款），而不是「读不到就每次重建」
      videoSnapshotDegradedReads++;
      videoSnapshotHits++;
      return videoSnapshotCache.data;
    }
    if (videoSnapshotCache.version === version) {
      videoSnapshotHits++;
      return videoSnapshotCache.data;
    }
  }
  videoSnapshotMisses++;
  if (!inFlightVideoSnapshot) {
    inFlightVideoSnapshot = readKv(ctx, "videos").finally(() => {
      inFlightVideoSnapshot = null;
    });
  }
  const data = await inFlightVideoSnapshot;
  videoSnapshotCache = { data, expiresAt: now + SNAPSHOT_TTL_MS, version };
  return data;
}

/**
 * 读视频导航数据：db 模式优先读关系表（空表回落 KV），否则读 KV 缓存；从未写入返回 null。
 * @param ctx 应用上下文
 * @returns 视频导航文档或 null
 */
export async function readVideosData(ctx: AppContext): Promise<unknown> {
  // `db` 模式：优先读关系表，表为空（首次切换 / 迁移未跑 / 被误清空）时回落 KV。
  // 回落而不是返回空库 —— 读路径绝不能因为影子表没准备好就让视频库消失。
  if (resolveVideoStoreMode() === "db") {
    const fromDb = await loadVideoCatalogFromDb(ctx);
    if (fromDb) return fromDb;
  }
  const fromKv = (await readVideosDataCached(ctx)) as { navigationItems?: any[] } | null;
  // 这里**不能**加「表里条数多于 KV 就用表」的启发式：`json` / `dual` 模式下关系表
  // 只是影子副本，可能早已和 KV 分叉（实测：KV 74 条、表 5,578 条）。按条数多的那侧供数
  // 会返回站点上根本不存在的幻影视频——这正是 routes/videos.ts 明令禁止的口径。
  // 判据只有 `resolveVideoStoreMode() === "db"` 一个；未切读就一律以 KV 为事实源。
  // 缓存共享同一个对象：调用方只读（routes/videos 的 filter/slice 均不改动文档）。
  return fromKv;
}

/**
 * 缩水判定的基线 = **即将被覆盖的那份文档**当前有多少条。
 *
 * 早先取关系表的 COUNT：`json` 模式下影子表可能根本没同步（基线 0，守卫形同虚设），
 * 也可能被手工导入过而与 KV 分叉（基线虚高，原样保存都被拦）。两种情况下判据都不对。
 * 关系表只在 KV 从未写入时回落：首次导入 / 切换期它至少是已知库容。
 */
async function currentVideoBaseline(ctx: AppContext): Promise<number> {
  try {
    const current = await readKv(ctx, "videos");
    if (current !== null) return countVideoDocItems(current);
  } catch {
    // 当前文档读不出来时继续走关系表：写入本来就会覆盖它，
    // 不能因为基线读取失败就把正常保存判死。
  }
  return await countVideoItems(ctx.repo).catch(() => {
    // 可选读取：读不到按缺省值处理，调用方已处理空值。
    return 0;
  });
}

/**
 * 写视频导航数据：先过缩水保护（两阶段确认），落库后同步影子表并派生分片；派生失败不连带写失败。
 * @param ctx 应用上下文
 * @param data 视频导航文档
 * @param ifVersion 乐观并发版本号
 * @param guard 缩水保护确认参数
 */
export async function writeVideosData(
  ctx: AppContext,
  data: unknown,
  ifVersion?: number,
  guard: ShrinkGuardOptions = {},
): Promise<void> {
  const incomingItems = countVideoDocItems(data);
  const shrink = evaluateVideoShrink(await currentVideoBaseline(ctx), incomingItems);
  if (shrink) {
    if (!guard.confirmLargeDeletion) throw new VideoShrinkError("video_shrink_requires_confirmation", shrink);
    if (guard.expectedCount === undefined) throw new VideoShrinkError("video_shrink_expected_count_required", shrink);
    if (guard.expectedCount !== incomingItems) {
      throw new VideoShrinkError("video_shrink_expected_count_mismatch", { ...shrink, declaredExpectedCount: guard.expectedCount });
    }
  }
  await writeKv(ctx, "videos", data, ifVersion);
  // `dual` / `db` 模式下把文档同步进关系表。失败只记状态，不影响本次写入 ——
  // 影子表是副本，副本故障不该让正本写入报错（详见 video-catalog.ts 文件头）。
  await syncVideoCatalogSafely(ctx, data);
  // 写成功即失效视频快照缓存（P1-4）：版本号判据本会在下一次读时自然失效，
  // 显式失效把「降级读（版本号拿不到）」窗口内的一致性也补齐，与导航侧同款三层纪律。
  invalidateVideoSnapshotCache();
  // 快照分片派生（VIDEOS_ISR_PLAN 路线 b）：源文档落库后同步派生 index / 分类
  // 分片 / idmap，web 读路径改读分片进 Data Cache，/videos 的 ISR 才真生效。
  // 纪律：派生失败只记 error 日志、**不连带写失败**——源文档已经落库，
  // 读路径靠 sourceVersion 校验发现分片缺失/不一致时自动回落整包读。
  // 落库顺序由 deriveVideoShards 的 writes 数组保证：分片 → idmap → index
  // （index 是提交标记，最后写，读到新 index 即代表同版本分片已就位）。
  try {
    const version = await readKvVersion(ctx, "videos");
    if (version !== null) {
      const derived = deriveVideoShards(data, version);
      for (const w of derived.writes) {
        await writeKv(ctx, pathToKey(w.path), w.data);
      }
    }
  } catch (err) {
    console.error("[videos] 分片派生失败（读路径将回落整包读）:", err);
  }
  // 确认放行只在写入真的落库之后记账：半途失败留一条「已放行」的审计，
  // 比不留更糟——它会让排查者以为数据已经按新内容覆盖了。
  if (shrink) await guard.onLargeDeletionConfirmed?.(shrink);
}

/* --------------------------- 键值读写（复用 jobs 表） --------------------------- */

/**
 * 读取键值。
 *
 * 注意：返回 null 表示「从未写入过」，与「写入过空对象」是不同语义 ——
 * 调用方需要据此决定是否返回默认值。
 */
export async function readKv(ctx: AppContext, key: string, strict = false): Promise<unknown> {
  // KV 与业务表共用 SQLite 单连接，读取也必须经过 Repository 门禁，避免看到
  // 他人事务的未提交 payload（回滚后读取结果还会凭空消失）。
  const row = (await ctx.repo.raw("SELECT payload FROM jobs WHERE id = ?", ["kv:" + key]))[0] as
    | { payload?: string }
    | undefined;
  const payloadStr = row?.payload;
  if (payloadStr === undefined) return null;
  try {
    return JSON.parse(payloadStr);
  } catch {
    if (strict) throw Object.assign(new Error("站点配置损坏，无法确认资源引用；已禁止清理"), { statusCode: 503 });
    return null;
  }
}

/**
 * 读取 KV 文档的版本号（= 最近一次写入的 `updated_at`）。
 *
 * 为什么需要它：`PUT /api/storage` 是「整包覆盖」语义，`writeKv` 用
 * `ON CONFLICT DO UPDATE` 直接替换 payload。A、B 两个写入方各自「读整包 → 改 → 写」
 * 时，后写的会把先写的整批内容抹掉，且**没有任何报错**（last-write-wins）。
 * 视频库有三个写入口（harvest / ai-autonomous-harvest / webhook-harvest）恰好是这种模式。
 *
 * 返回 `null` 表示从未写入过。
 */
export async function readKvVersion(ctx: AppContext, key: string): Promise<number | null> {
  const row = (await ctx.repo.raw("SELECT updated_at FROM jobs WHERE id = ?", ["kv:" + key]))[0] as
    | { updated_at?: unknown }
    | undefined;
  return typeof row?.updated_at === "number" ? row.updated_at : null;
}

/** 版本冲突（HTTP 409）。调用方需重新读取后重放变更。 */
export class StorageVersionConflictError extends Error {
  readonly currentVersion: number | null;
  // 构造版本冲突错误：消息含当前版本号
  constructor(currentVersion: number | null) {
    super("写入冲突：数据已被其它写入方修改（currentVersion=" + String(currentVersion) + "）");
    this.name = "StorageVersionConflictError";
    this.currentVersion = currentVersion;
  }
  // 版本冲突：HTTP 409
  get statusCode(): number {
    return 409;
  }
}

/**
 * 写入 KV 文档；`ifVersion` 给出时做乐观并发控制。
 *
 * 判定与写入**必须在同一个同步块内**（sqlite 下）或同一事务语义下（pg），
 * 否则「检查完到写入前」仍有竞态窗口。这里采用「先读版本 → 比对 → 立刻写」，
 * 在单进程 sqlite（同步 API）下是原子的；pg 下依赖 `updated_at` 的单调性，
 * 最坏情况退化为原有的 last-write-wins，但不会比现状更差。
 */
async function writeKv(
  ctx: AppContext,
  key: string,
  value: unknown,
  ifVersion?: number,
): Promise<void> {
  const payload = JSON.stringify(value);
  const now = Date.now();

  /**
   * 乐观并发为什么必须写成**数据库层的条件更新**，不能在应用层「先读再写」：
   *
   * 原来的实现是 `const current = await readKvVersion(...)` → 比对 → 写入。
   * 这三步之间有 await，窗口是敞开的。sqlite 驱动全是同步调用，
   * 微任务排队让窗口实际关着（实测 12 轮并发全部 A=200/B=409）；
   * 但 pg 驱动是真异步网络往返，两家写入方会同时通过比对，
   * 后写的那次把前一次悄悄覆盖 —— 正是 ifVersion 要防的丢失更新。
   *
   * 所以 sqlite / pg 都走「UPDATE ... WHERE updated_at = 期望值 + 判断受影响行数」：
   * 比对与写入在同一条语句里，由数据库保证原子性。
   *
   * 同时把 `updated_at` 改成 `max(旧值 + 1, now)`：
   * 版本号就是 updated_at，若两次写入落在同一毫秒，版本会相同，
   * 第三方拿着这个版本号仍能通过比对 —— 那是个 1ms 宽的同版本窗口。
   * 取 max 后版本**严格单调递增**，客户端可以真的依赖「版本一定变大」。
   */
  const id = "kv:" + key;
  const isPg = ctx.db.dialect === "pg";

  if (ifVersion !== undefined) {
    // 条件 UPDATE 仍是单条原子语句；改走 Repository 只为统一写门禁，避免落在
    // 无关事务的连接上并被其 ROLLBACK 连带抹掉。PG 没有 SQLite 的两参数 MAX，
    // 必须用 GREATEST；Repository 随后会把 ? 占位符转换成 $n。
    const changed = await ctx.repo.runCount(
      isPg
        ? "UPDATE jobs SET payload = ?, updated_at = GREATEST(updated_at + 1, ?) WHERE id = ? AND updated_at = ?"
        : "UPDATE jobs SET payload = ?, updated_at = MAX(updated_at + 1, ?) WHERE id = ? AND updated_at = ?",
      [payload, now, id, ifVersion],
    );
    if (changed === 0) {
      throw new StorageVersionConflictError(await readKvVersion(ctx, key));
    }
    return;
  }

  await ctx.repo.run(
    "INSERT INTO jobs (id, kind, payload, status, attempts, created_at, updated_at) VALUES (?,?,?,?,0,?,?) " +
      "ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, " +
      (isPg
        ? "updated_at = GREATEST(jobs.updated_at + 1, excluded.updated_at)"
        : "updated_at = MAX(jobs.updated_at + 1, excluded.updated_at)"),
    [id, "kv", payload, "done", now, now],
  );
}

/** 内容文件的 basename（用于类型分发） */
function basename(path: string): string {
  return path.split("/").pop() ?? path;
}

/* ------------------------------------------------------------------ *
 * 品牌资产文档（上传的 logo / favicon / ogImage）
 *
 * 上传走 HTTP 表单 → web 侧 base64 编码 → `PUT /api/storage` 落成 KV 文档。
 * 这里只提供管理端清理所需的两个原语：列举与删除。
 *
 * 允许范围被收死在这一条目录 + 上传路由的命名形状里：
 *  - 不提供通用 KV 删除——`kv:site-config`、`doc:` 下的任意内容文件
 *    都可能是运营数据，误删一次就是整站导航消失；
 *  - `[name]` GET 路由用同一份命名正则，所以不会出现「列表里有、访问不到」的分叉。
 * ------------------------------------------------------------------ */
export const ASSET_DOC_DIR = "src/navsphere/content/assets";

/** 上传路由生成的资产文档名：`<kind>-<10 位内容哈希>.<位图扩展名>.json` */
const ASSET_DOC_NAME_RE = /^(?:logo|favicon|ogImage|appleTouchIcon|pwaIcon192|pwaIcon512|pwaMaskable512)-[0-9a-f]{10}\.(?:png|jpe?g|webp|ico)\.json$/;

/** 该路径是否是「允许管理的品牌资产文档」（删除/列举的唯一准入判定） */
export function isAssetDocPath(path: string): boolean {
  const norm = path.trim().replace(/^\/+/, "");
  const prefix = ASSET_DOC_DIR + "/";
  if (!norm.startsWith(prefix)) return false;
  return ASSET_DOC_NAME_RE.test(norm.slice(prefix.length));
}

// 锁品牌资产：PG 用事务级咨询锁串行化配置保存与删除
async function lockBrandAssets(ctx: AppContext): Promise<void> {
  // PostgreSQL 的事务锁跨进程串行化配置保存与删除；SQLite 已持有 BEGIN IMMEDIATE 写锁。
  // 方言判定已收敛到 Repository 能力方法（见 packages/store/src/repository/io.ts）。
  await ctx.repo.acquireAdvisoryXactLock("navhub:brand-assets");
}

// 收集配置里引用的品牌资产文档路径及其引用字段
function assetReferences(config: unknown): Map<string, string[]> {
  const references = new Map<string, string[]>();
  const pending: Array<{ value: unknown; field: string }> = [{ value: config, field: "" }];
  while (pending.length) {
    const { value, field } = pending.pop()!;
    if (value && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) pending.push({ value: child, field: field ? `${field}.${key}` : key });
    } else if (typeof value === "string") {
      let pathname: string;
      try { pathname = decodeURIComponent(new URL(value, "http://navhub.invalid").pathname); } catch { continue; }
      if (!pathname.startsWith("/api/site/asset/")) continue;
      const path = `${ASSET_DOC_DIR}/${pathname.slice("/api/site/asset/".length)}.json`;
      if (isAssetDocPath(path)) references.set(path, [...(references.get(path) ?? []), field]);
    }
  }
  return references;
}

// 读已保存站点配置里的品牌资产引用：配置损坏时抛 503 禁止清理
async function persistedAssetReferences(ctx: AppContext): Promise<Map<string, string[]>> {
  const config = await readKv(ctx, "site-config", true);
  if (config !== null && (typeof config !== "object" || Array.isArray(config))) {
    throw Object.assign(new Error("站点配置格式异常，无法确认资源引用；已禁止清理"), { statusCode: 503 });
  }
  return assetReferences(config);
}

export interface AssetDocInfo {
  references: string[];
  kind: string;
  createdAt: number;
  mime: string | null;
  sha256: string | null;
  width: number | null;
  height: number | null;
  /** 资产文档路径（含 .json），与上传返回值 / 存储键一一对应 */
  path: string;
  /** 对外访问名（`/api/site/asset/<name>`） */
  name: string;
  /** 文档字节数（base64 后的 JSON，用于展示占用） */
  bytes: number;
  updatedAt: number;
}

/**
 * 列举已上传的资产文档（按最近更新倒序）。
 *
 * 直接查 jobs 表的 KV 行，不额外维护一份索引：索引与真实存储之间一旦分叉，
 * 「删了列表项但文档还在」「列表为空却占着空间」这类问题就只能靠人工核对。
 */
export async function listAssetDocs(ctx: AppContext, limit = 500): Promise<AssetDocInfo[]> {
  const cap = Math.min(Math.max(1, Math.floor(limit)), 1000);
  const prefix = "kv:" + pathToKey(ASSET_DOC_DIR + "/");
  type Row = {
    id: string; bytes: number | string | null; updated_at: number | string | null;
    created_at: number | string; mime: string | null; sha256: string | null;
    width: number | null; height: number | null;
  };
  const sql = ctx.db.dialect === "sqlite"
    ? "SELECT id, length(payload) AS bytes, updated_at, created_at, " +
      "json_extract(payload, '$.mime') AS mime, json_extract(payload, '$.sha256') AS sha256, " +
      "json_extract(payload, '$.width') AS width, json_extract(payload, '$.height') AS height " +
      "FROM jobs WHERE id LIKE ? AND json_valid(payload) ORDER BY updated_at DESC LIMIT ?"
    : "SELECT id, LENGTH(payload) AS bytes, updated_at, created_at, " +
      "payload::jsonb->>'mime' AS mime, payload::jsonb->>'sha256' AS sha256, " +
      "payload::jsonb->>'width' AS width, payload::jsonb->>'height' AS height " +
      "FROM jobs WHERE id LIKE $1 ORDER BY updated_at DESC LIMIT $2";
  const rows = await ctx.repo.raw(sql, [prefix + "%", cap]) as Row[];
  const references = await persistedAssetReferences(ctx);
  const out: AssetDocInfo[] = [];
  for (const row of rows) {
    const path = String(row.id).replace(/^kv:doc:/, "");
    if (!isAssetDocPath(path)) continue;
    out.push({
      path,
      name: path.slice(ASSET_DOC_DIR.length + 1).replace(/\.json$/, ""),
      bytes: Number(row.bytes ?? 0),
      updatedAt: Number(row.updated_at ?? 0),
      references: references.get(path) ?? [],
      kind: path.slice(ASSET_DOC_DIR.length + 1).split("-")[0]!,
      createdAt: Number(row.created_at),
      mime: row.mime,
      sha256: row.sha256,
      width: row.width === null ? null : Number(row.width),
      height: row.height === null ? null : Number(row.height),
    });
  }
  return out;
}

/**
 * 写入一份品牌资产文档（R11 的正规入口：POST /api/site/asset）。
 *
 * 通用 PUT /api/storage 对 ASSET_DOC_DIR 前缀恒 403（防绕过上传校验造文档）；
 * 本函数是唯一写入通路，服务端独立复验，不信任调用方声明：
 *  - kind 白名单 + 每类字节上限（与 web 侧 site-assets 同口径）；
 *  - magic bytes 与声明 mime 一致（只收位图，svg 一律拒）；
 *  - 必需尺寸类（appleTouchIcon/pwa*）只收 PNG 并核 IHDR 尺寸；
 *  - sha256 服务端自算，文件名 `<kind>-<sha10>.<ext>.json` 服务端拼，
 *    调用方给不了任意路径。
 */
const ASSET_KIND_MAX_BYTES: Record<string, number> = {
  logo: 512 * 1024,
  favicon: 128 * 1024,
  ogImage: 1024 * 1024,
  appleTouchIcon: 512 * 1024,
  pwaIcon192: 512 * 1024,
  pwaIcon512: 1024 * 1024,
  pwaMaskable512: 1024 * 1024,
};
const ASSET_REQUIRED_SIZE: Record<string, number> = {
  appleTouchIcon: 180,
  pwaIcon192: 192,
  pwaIcon512: 512,
  pwaMaskable512: 512,
};
const ASSET_MIME_FORMAT: Record<string, { format: string; ext: string }> = {
  "image/png": { format: "png", ext: "png" },
  "image/jpeg": { format: "jpeg", ext: "jpg" },
  "image/webp": { format: "webp", ext: "webp" },
  "image/x-icon": { format: "ico", ext: "ico" },
  "image/vnd.microsoft.icon": { format: "ico", ext: "ico" },
};

function detectAssetFormat(buf: Buffer): string | null {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpeg";
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "webp";
  if (buf.length >= 4 && buf[0] === 0 && buf[1] === 0 && buf[2] === 1 && buf[3] === 0) return "ico";
  return null;
}

export async function writeSiteAssetDoc(
  ctx: AppContext,
  input: { kind: string; mime: string; data: string; width?: unknown; height?: unknown },
): Promise<{ name: string; path: string; url: string; bytes: number; mime: string; sha256: string; width: number | null; height: number | null }> {
  const fail = (message: string, statusCode: number) => {
    throw Object.assign(new Error(message), { statusCode });
  };
  const maxBytes = ASSET_KIND_MAX_BYTES[input.kind];
  if (maxBytes === undefined) fail("未知的图片类型，允许：" + Object.keys(ASSET_KIND_MAX_BYTES).join("/"), 400);
  const declared = ASSET_MIME_FORMAT[input.mime.toLowerCase()];
  if (!declared) fail("只支持 PNG / JPEG / WebP / ICO 位图", 415);
  const requiredSize = ASSET_REQUIRED_SIZE[input.kind];
  if (requiredSize && declared!.format !== "png") fail(`${input.kind} 必须上传 PNG 图片`, 415);
  if (typeof input.data !== "string" || !input.data) fail("缺少图片数据", 400);
  const buffer = Buffer.from(input.data, "base64");
  if (!buffer.length) fail("图片数据为空", 400);
  if (buffer.length > maxBytes!) fail(`文件过大（${input.kind} 上限 ${maxBytes! / 1024} KB）`, 413);
  const detected = detectAssetFormat(buffer);
  if (detected !== declared!.format) fail("图片内容与声明类型不一致", 415);
  let width: number | null = null;
  let height: number | null = null;
  if (detected === "png" && buffer.length >= 24) {
    width = buffer.readUInt32BE(16);
    height = buffer.readUInt32BE(20);
  } else {
    width = typeof input.width === "number" && Number.isFinite(input.width) ? Math.trunc(input.width) : null;
    height = typeof input.height === "number" && Number.isFinite(input.height) ? Math.trunc(input.height) : null;
  }
  if (requiredSize && (width !== requiredSize || height !== requiredSize)) {
    fail(`${input.kind} 必须是 ${requiredSize}×${requiredSize} PNG，当前为 ${width}×${height}`, 422);
  }
  const { createHash } = await import("node:crypto");
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  const name = `${input.kind}-${sha256.slice(0, 10)}.${declared!.ext}`;
  const path = `${ASSET_DOC_DIR}/${name}.json`;
  await writeKv(ctx, pathToKey(path), {
    encoding: "base64",
    kind: input.kind,
    mime: input.mime.toLowerCase(),
    bytes: buffer.length,
    sha256,
    width,
    height,
    data: buffer.toString("base64"),
  });
  return { name, path, url: "/api/site/asset/" + name, bytes: buffer.length, mime: input.mime.toLowerCase(), sha256, width, height };
}

/**
 * 删除一份品牌资产文档。
 *
 * 只删 `doc:` 键；`kv:site-config` 这类结构化配置即使路径拼错也进不来。
 * 返回 deleted=false 表示文档本来就不存在（路由据此回 404，而不是伪报成功）。
 */
export async function deleteAssetDoc(ctx: AppContext, path: string): Promise<{ deleted: boolean }> {
  const norm = path.trim().replace(/^\/+/, "");
  if (!isAssetDocPath(norm)) {
    const err = new Error("只允许删除上传的品牌资产（src/navsphere/content/assets/<kind>-<hash>.<ext>.json）") as Error & { statusCode?: number };
    err.statusCode = 400;
    throw err;
  }
  return ctx.repo.withTransaction(async () => {
    await lockBrandAssets(ctx);
    const references = (await persistedAssetReferences(ctx)).get(norm) ?? [];
    if (references.length) {
      throw Object.assign(new Error(`资源仍被已保存的配置引用：${references.join("、")}，请先替换并保存设置`), { statusCode: 409 });
    }
    const id = "kv:" + pathToKey(norm);
    const deleted = await ctx.repo.runCount("DELETE FROM jobs WHERE id = ?", [id]);
    return { deleted: deleted > 0 };
  });
}

/**
 * 把任意内容路径归一化成键值存储的 key。
 *
 * 存在的意义：NavSphere 的内容文件不止导航/站点/资源/视频这几个，
 * 而"哪些文件值得结构化建模"会随业务演进变化。与其每次新增文件都改一遍后端，
 * 不如给未知文件一个**通用 JSON 文档**通路 —— 后端因此不会被上游的文件清单卡住。
 *
 * R61：`path` 永不直接用于文件系统路径——它只作 KV 键（`doc:` 前缀）与
 * 结构化分发的判据（`basename`），没有任何消费方把它还原成磁盘路径。
 * 即便如此，入口仍做 allowlist/normalize：拒绝 `..` 段、`.` 段、绝对路径
 * 与反斜杠，免得将来有人给 KV 文档加「导出到磁盘」同步时就地拿到路径穿越。
 */
export function pathToKey(path: string): string {
  return "doc:" + path.replace(/^\/+/, "");
}

/**
 * R61：存储 path 准入校验（PUT /api/storage 与写入口的统一关口）。
 * 返回归一化后的路径（去前导斜杠、trim）；非法直接抛错（statusCode 400）。
 * 与 StorageWriteInput（packages/core/src/mcp-schemas.ts）的 zod 校验同款，
 * 服务端再验一次——CLI/内部调用方不走 zod，不能只信 schema 层。
 */
export function assertSafeStoragePath(path: string): string {
  const norm = String(path ?? "").trim().replace(/^\/+/, "");
  if (!norm) {
    throw Object.assign(new Error("存储路径不能为空"), { statusCode: 400 });
  }
  if (norm.length > 4096) {
    throw Object.assign(new Error("存储路径过长"), { statusCode: 400 });
  }
  if (norm.includes("\\")) {
    throw Object.assign(new Error("存储路径不得含反斜杠"), { statusCode: 400 });
  }
  const segments = norm.split("/");
  if (segments.some((s) => s === ".." || s === "." || s === "")) {
    throw Object.assign(new Error("存储路径不得含 .. 或 . 段、不得含空段"), { statusCode: 400 });
  }
  return norm;
}

/**
 * 判定文件名是否为导航分片文档（index 或分类分片）。
 * @param name 文件名
 * @returns 是分片文档返回 true
 */
export function isNavigationShardDocName(name: string): boolean {
  return name === "navigation-index.json" || /^navigation-cat-.+\.json$/.test(name);
}

/**
 * 分发：把 NavSphere 的 path 映射到上面的处理函数。
 *
 * `view` 只影响 navigation.json（及同源的 navigation-default.json）：
 * `public` 返回过滤后的展示投影，`raw`（默认）是全量快照。其它内容文件没有
 * 「后台态」概念，两种视图一致。
 */
export async function readStoragePath(
  ctx: AppContext,
  path: string,
  opts: { view?: NavigationView; navVersion?: number | null } = {},
): Promise<unknown> {
  const name = basename(path);
  // navigation-default.json 是"默认模板"，当前实现下与导航数据同源
  if (name === "navigation-default.json" || name === "navigation.json") {
    return readNavigationSnapshot(ctx, opts.view ?? "raw", opts.navVersion);
  }
  if (name === "site.json") return readSiteConfig(ctx);
  if (name === "resource-metadata.json") return readResourceMetadata(ctx);
  if (name === "videos.json") return readVideosData(ctx);
  if (isNavigationShardDocName(name)) {
    const version = opts.navVersion === undefined ? await ctx.repo.readNavDataVersion() : opts.navVersion;
    const existing = (await readKv(ctx, pathToKey(path))) as { sourceVersion?: unknown } | null;
    if (existing && typeof existing === "object" && version !== null && existing.sourceVersion === version) {
      return existing;
    }
    const healed = await ensureNavigationShardsFresh(ctx, { knownVersion: version });
    if (healed) {
      return readKv(ctx, pathToKey(path));
    }
    // 版本已确认落后且自愈未成：派生开启时回 null，让 Web 读路径按
    // 既定口径回落整包读（见 writeNavigationData 处注释「读路径靠
    // sourceVersion 校验发现分片缺失/不一致时自动回落整包读」）。
    // 回旧分片会让 Web 的 index↔shard 一致性校验误判通过，首页长期
    // 渲染旧导航、整包新数据永不可见（2026-12-09 门槛① CI 分片
    // 4/4 实证：种子导航在收敛窗口内未生效）。
    // E2E 关闭派生时例外：测试播种直写分片/索引，版本被并行站点写
    // 顶落后仍须回播种分片（回 null 会回落到别的播种整包，基线
    // 恢复永不收敛，同轮分片 3/4 实证）；整包播种的生效改由
    // writeNavigationData 在派生未成时失效索引保证（见该处）。
    // version 取不到（null）时无从判定新旧，维持回既有分片的旧行为。
    if (version !== null && process.env.NAVHUB_E2E_DISABLE_NAV_DERIVE !== "1") return null;
    return existing;
  }
  // 其余内容文件走通用 JSON 文档。从未写入过时返回 null（与"保存了空对象"区分开），
  // 由调用方决定是静默回退还是告警。
  return readKv(ctx, pathToKey(path));
}

/**
 * 读取某个内容路径的当前版本（仅 KV 类路径有版本概念）。
 *
 * 供 `GET /api/storage/version` 与写入前的乐观并发校验使用。
 * 结构化路径（navigation.json / site.json / resource-metadata.json）走各自的
 * 关系表，不在此列 —— 返回 null。
 */
export async function readStorageVersion(ctx: AppContext, path: string): Promise<number | null> {
  const name = basename(path);
  if (name === "navigation.json") {
    return readNavigationVersion(ctx);
  }
  if (name === "site.json" || name === "resource-metadata.json") {
    return null;
  }
  const key = name === "videos.json" ? "videos" : pathToKey(path);
  return readKvVersion(ctx, key);
}

/**
 * navigation 文档版本指纹：sites/categories 的 MAX(updated_at)。
 * 任何站点/类目增删改都会推进对应行 updated_at（删除可能使 MAX 回落，
 * 但版本只要「变了」即可被比对发现）；同毫秒内的两次写入可能同版本，
 * 窗口约 1ms，最坏退化为原有 last-write-wins，不比现状更差。
 * 两表皆空时回 null（空库无版本可言，写侧不做校验）。
 */
export async function readNavigationVersion(ctx: AppContext): Promise<number | null> {
  const rows = (await ctx.repo.raw(
    "SELECT MAX(updated_at) AS v FROM (SELECT updated_at FROM sites UNION ALL SELECT updated_at FROM categories)",
  )) as Array<{ v?: unknown }>;
  const v = rows[0]?.v;
  return typeof v === "number" ? v : null;
}

/**
 * 写内容路径：按文件名分发到导航 / 站点配置 / 资源元数据 / 视频库 / 通用 KV；导航与视频写回带缩水保护。
 * @param ctx 应用上下文
 * @param path 内容路径
 * @param content JSON 文本
 * @param opts 乐观版本号与缩水确认参数
 * @returns 写入结果与说明
 */
export async function writeStoragePath(
  ctx: AppContext,
  path: string,
  content: string,
  opts?: { ifVersion?: number | undefined } & ShrinkGuardOptions,
): Promise<{ ok: true; note: string; version?: number | undefined }> {
  // R61：先验 path（拒绝 .. 段、绝对路径、反斜杠），再做任何分发。
  const norm = assertSafeStoragePath(path);
  // R11：品牌资产文档只允许经 POST /api/site/asset（U1：magic bytes + sharp
  // 校验）写入；通用分支直接拒绝 ASSET_DOC_DIR 前缀，不让 PUT /api/storage
  // 绕过上传校验造一份 GET 路由认账的资产文档。核查过：唯一内部调用方是
  // baseline.ts 的 baseline-import.json，不在该前缀下，不受影响。
  if (norm.startsWith(ASSET_DOC_DIR + "/")) {
    throw Object.assign(
      new Error("品牌资产文档只允许经 POST /api/site/asset 上传写入，通用存储接口拒绝直接写入"),
      { statusCode: 403 },
    );
  }
  const parsed = content.trim() ? JSON.parse(content) : {};
  if (basename(path) === "navigation.json") {
    const r = await writeNavigationData(ctx, parsed as NsNavigationData, {
      // 与 videos.json 同一条通道：网关层漏传一个字段，二阶段确认就会永远 409
      ifVersion: opts?.ifVersion,
      confirmLargeDeletion: opts?.confirmLargeDeletion,
      expectedCount: opts?.expectedCount,
      onLargeDeletionConfirmed: opts?.onLargeDeletionConfirmed,
    });
    // 与 server.ts 的 onResponse 失效互为兜底：即便将来有调用方绕过 HTTP 层，
    // 也不会把旧快照继续喂给前端。
    invalidateSnapshotCache();
    const version = await readNavigationVersion(ctx);
    return { ok: true, note: "已写入 " + r.categories + " 个类目 / " + r.sites + " 个站点", version: version ?? undefined };
  }
  if (basename(path) === "site.json") {
    await writeSiteConfig(ctx, parsed as Record<string, unknown>);
    return { ok: true, note: "站点配置已更新" };
  }
  if (basename(path) === "resource-metadata.json") {
    await writeResourceMetadata(ctx, parsed);
    return { ok: true, note: "资源元数据已更新" };
  }
  if (basename(path) === "videos.json") {
    // 确认参数必须原样透传：写 videos.json 有两条入口（HTTP PUT /api/storage 与 CLI），
    // 这里漏掉一个字段，等于其中一条入口的二阶段确认永远失效（409 无限重试）。
    await writeVideosData(ctx, parsed, opts?.ifVersion, {
      confirmLargeDeletion: opts?.confirmLargeDeletion,
      expectedCount: opts?.expectedCount,
      onLargeDeletionConfirmed: opts?.onLargeDeletionConfirmed,
    });
    const version = await readKvVersion(ctx, "videos");
    return { ok: true, note: "视频导航数据已更新", version: version ?? undefined };
  }
  if (basename(path) === REPLACEMENTS_BASENAME) {
    await writeKv(ctx, pathToKey(path), parsed, opts?.ifVersion);
    // 这份文档是替换审计的**权威副本**（不截断）。同步进关系表后，
    // `video_replacements` 才持有全量而不仅是 videos.json 内联的那 100 条。
    // 同步失败不影响本次写入（副本语义，见 video-catalog.ts 文件头第 2 条）。
    await syncReplacementHistorySafely(ctx, parsed);
    const version = await readKvVersion(ctx, pathToKey(path));
    return { ok: true, note: "替换审计已更新", version: version ?? undefined };
  }
  await writeKv(ctx, pathToKey(path), parsed, opts?.ifVersion);
  const version = await readKvVersion(ctx, pathToKey(path));
  return { ok: true, note: "内容文件已更新: " + basename(path), version: version ?? undefined };
}