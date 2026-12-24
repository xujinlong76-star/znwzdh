"use client";

import Link from "next/link";
import { SiteOutboundLink } from '@/components/site-outbound-link'
import { X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DramaSite } from "@/lib/drama-sites";
import { loadDramaFeatured } from "@/lib/drama-featured";
import { WatchlistAddButton } from "@/components/watchlist-add-button";
import { DramaCalendarSection } from "@/components/drama-calendar-section";
import { DramaRankingsSection } from "@/components/drama-rankings-section";
import { DramaRetryButton } from "@/components/drama-retry-button";
import { useDramaUnified } from "@/hooks/useDramaData";
import { useDramaCheckStates } from "@/hooks/useDramaCheckStates";
import { useWatchlist } from "@/hooks/useWatchlist";
import { safeHref } from "@/lib/safe-url";
import { formatRelativeTime } from "@/lib/format-relative-time";
import {
  cadenceLabel,
  isReminderDue,
  isReservedEntry,
  localDateKey,
  normalizeDramaTitle,
  partitionWatchlist,
  selectContinueWatching,
  type WatchEntry,
} from "@/lib/watchlist";
import {
  computeDramaWatchStats,
  dramaCheckStateFor,
  hasNewEpisodes,
  latestEpisodeText,
} from "@/lib/drama-watch-stats";
import { buildDramaMigration } from "@/lib/drama-watch-migration";
import type {
  DramaSourceAttribution,
  DramaUnifiedResponse,
} from "@/lib/drama-unified";
import {
  DRAMA_SOURCE_INDEX_URL,
  resolveDramaSources,
} from "@/lib/drama-sources";
import {
  countUnifiedDramasForSite,
  dramaSnapshotAge,
  filterUnifiedDramas,
  groupSequels,
  sequelLinksFor,
  unifiedEpisodeText,
  sortUnifiedGridMixed,
  unifiedGenreOptionsAllFormats,
  type UnifiedDrama,
  type UnifiedFormatFilter,
} from "@/lib/drama-unified";
import {
  readWatchProgressLog,
  type WatchProgressLogEntry,
} from "@/lib/watch-progress-log";

/**
 * 短剧专区内容岛：榜单区 + 平台区 + 日历区 + 继续追 + 剧目区。
 * （2026-11-30 短剧重构 P2-4 / C 线：数据源切到统一 JSON。）
 * - 唯一数据源是 GET /api/drama/unified（构建时清洗产物，每日快照）；
 *   三路 live hooks（useDramaRankings / useDramaCalendar）保留作回退/调试，
 *   /drama 页不再使用；热门剧 featured.json 不再是剧目区来源（只留
 *   loadDramaFeatured 作“哪些剧有集数检查配置”的判定，统一 JSON 补齐
 *   检查信息后退役）。
 * - 平台区仍取导航站（站点收集结果由 page.tsx 传入）：
 *   平台入口不是三路 live 数据；统一 JSON 只给每平台补一个“快照中有 N 部剧”
 *   的计数（平台名在构建时已归一，前端只做包含匹配，不自带别名表）。
 * - 剧目卡：来源链接只写“查看来源”，不编链接性质（统一 JSON 不带
 *   linkNote）；集数只写统一 JSON 里的总集数，没核实的写“集数未核实”，不编。
 * - 续季互链（P1-5）：同一 normalizedBaseTitle 的其它季在卡上互链，
 *   点开清掉页内筛选、滚到对应季的卡片（锚点 id=`drama-${dr_ id}`）。
 * - 搜索与题材/形态筛选在页顶置顶工具栏（P1-6），与“我的追剧”角标同行。
 * - 文案收敛：全页口径说明只剩页头的 DramaSourceBadge 一处（悬停见全文），
 *   其余分散文案已删（删除清单见 C 线回报）。
 * - 追剧 ID 迁移（P1-7）：统一数据就绪后一次性把旧 key（平台键 /
 *   reserved:: 键）按整标题匹配迁到 dr_ id，只换键、进度保留；新写入
 *   （榜单预约、热门剧追剧、日历预约）直接用 dr_ id 作键。
 * - 继续追（U-D8）：首页 selectContinueWatching 行原样搬过来 + 本地轻量
 *   统计（在追 X 部、本周看了 Y 集、记录超进度 Z 部）；未登录也一样算，不逼登录；
 *   Z 只在服务端确实有检查基线时显示，匿名不编。
 * - 清单行“资料站记录 X 集”（U-D3）：X 是资料站记录的总集数、不是已播
 *   集数；无基线时只对有检查配置的剧写“资料站未查到集数”，其余行不写。
 */

/** 导航文案里写了“需在……App 内观看”的平台，就是 App-only 平台。 */
const APP_ONLY_RE = /需在.{0,10}App 内观看/;

// 判断某短剧站是否仅提供 App 端（描述命中仅 App 标识）
function isAppOnlySite(site: DramaSite): boolean {
  return site.description !== undefined && APP_ONLY_RE.test(site.description);
}

/**
 * 数据口径徽章（全页唯一一处口径说明）：短标签常驻，完整口径只放在
 * title 里、悬停可见；其余各区的分散免责/口径文案已全部删除、收敛到这里。
 */
function DramaSourceBadge({ snapshotDate }: { snapshotDate: string | null }) {
  const age = dramaSnapshotAge(snapshotDate, localDateKey(Date.now()));
  const full =
    `数据口径：榜单与排播来自搜短剧公开榜单与预约榜的每日快照` +
    `${snapshotDate ? `（${snapshotDate}）` : ""}，数字缺失留空、不编热度与集数；` +
    `榜单与报道页链接不是正片；档期为平台预计、以官方为准，刚开播为推断` +
    `（离开预约榜不等于确认开播）；漫剧按统一数据的形态分区、集数只作参考；` +
    `追剧清单只记你自己填的集数与节奏，未登录时只保存在本机。`;
  return (
    <span
      className="inline-flex cursor-help items-center rounded-full border border-zinc-300 px-2.5 py-1 text-xs font-medium text-zinc-600 dark:border-zinc-700 dark:text-zinc-300"
      title={full}
    >
      数据口径 · {age ? age.label : snapshotDate ? `快照 ${snapshotDate}` : "每日快照"}
    </span>
  );
}

/**
 * 页头可见来源行（PR1）：徽章 title 全文保留，本行把来源与版权
 * 升级为常驻可见；failed/empty/loading 时 sources 传 undefined，
 * 回落常量保标注不消失。外链一律 safeHref + noopener。
 */
function DramaSourceAttributionLine({
  snapshotDate,
  sources,
}: {
  snapshotDate: string | null;
  sources?: DramaSourceAttribution[];
}) {
  const resolved = resolveDramaSources(sources);
  return (
    <div className="mt-3 max-w-3xl text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
      <p>
        数据来源：榜单与开播档期来自
        <a
          href={safeHref(DRAMA_SOURCE_INDEX_URL)}
          target="_blank"
          rel="noopener noreferrer"
          className="underline underline-offset-2 hover:text-zinc-900 dark:hover:text-zinc-100"
        >
          搜短剧
        </a>
        公开榜单与预约榜的每日快照{snapshotDate ? `（${snapshotDate}）` : ""}
        ，仅供参考、以原站为准。本站不存储、不播放视频，点开剧名在原站查看；剧名与榜单信息版权归原权利方所有。
      </p>
      <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
        {resolved.map((source) => (
          <a
            key={`${source.kind}-${source.url}`}
            href={safeHref(source.url)}
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-2 hover:text-zinc-900 dark:hover:text-zinc-100"
          >
            {source.name}
          </a>
        ))}
      </p>
    </div>
  );
}

/** 统一 JSON 的平台名（构建时已归一，如“红果”）在导航站里找对应的入口。 */
function findPlatformSite(
  drama: UnifiedDrama,
  sites: DramaSite[],
): DramaSite | null {
  for (const name of drama.platforms ?? []) {
    const p = normalizeDramaTitle(name).replace(/\s+/g, "");
    if (!p) continue;
    const hit = sites.find((s) => {
      const t = normalizeDramaTitle(s.title).replace(/\s+/g, "");
      return t && (t.includes(p) || p.includes(t));
    });
    if (hit) return hit;
  }
  return null;
}

/**
 * 热门剧卡（真人区与漫剧区共用；2026-11-30 短剧重构 P1-4 抽出，
 * 两区只差分区标题与说明，卡本身同一口径；P2-4 起语料为统一 JSON）。
 */
function UnifiedDramaCard({
  drama,
  sequels,
  platformSite,
  appOnly,
  onSequelNavigate,
}: {
  drama: UnifiedDrama;
  sequels: UnifiedDrama[];
  platformSite: DramaSite | null;
  appOnly: boolean;
  onSequelNavigate: (dramaId: string) => void;
}) {
  const platformText = (drama.platforms ?? []).join("、");
  return (
    <li
      id={`drama-${drama.id}`}
      className="flex flex-col rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900 p-4 shadow-sm"
    >
      <h3 className="text-balance text-base font-semibold leading-snug">
        {drama.title}
      </h3>
      <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
        {platformText ? `${platformText} · ` : ""}
        {unifiedEpisodeText(drama)}
        {drama.season > 1 ? ` · 第 ${drama.season} 季` : ""}
      </p>
      {(drama.genres ?? []).length > 0 && (
        <p className="mt-2 flex flex-wrap gap-1">
          {(drama.genres ?? []).map((g) => (
            <span
              key={g}
              className="rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400"
            >
              {g}
            </span>
          ))}
        </p>
      )}
      {sequels.length > 0 && (
        <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
          同系列：
          {sequels.map((s) => (
            <a
              key={s.id}
              href={`#drama-${s.id}`}
              onClick={(e) => {
                e.preventDefault();
                onSequelNavigate(s.id);
              }}
              className="ml-1 underline underline-offset-2 hover:text-zinc-900 dark:hover:text-zinc-100"
            >
              第 {s.season} 季
            </a>
          ))}
        </p>
      )}
      {appOnly && (
        <p className="mt-2">
          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
            需在 App 内观看
          </span>
        </p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        {drama.externalUrl && (
          <a
            href={safeHref(drama.externalUrl)}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm text-zinc-700 underline hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-zinc-100"
          >
            查看来源
          </a>
        )}
        {platformSite ? (
          <WatchlistAddButton
            platform={{
              siteId: platformSite.id,
              title: platformSite.title,
              href: drama.externalUrl ?? platformSite.href,
            }}
            defaultTitle={drama.title}
            dramaId={drama.id}
          />
        ) : (
          <WatchlistAddButton
            reserved
            defaultTitle={drama.title}
            dramaId={drama.id}
          />
        )}
      </div>
    </li>
  );
}

/** “继续追”行角标：与首页影院区同口径（今日待看 / 可查更新 / 节奏文案）。 */
function continueBadge(entry: WatchEntry, now: Date): string {
  if (isReminderDue(entry, now)) return "今日待看";
  if (entry.cadence.kind === "unknown") return "可查更新";
  return cadenceLabel(entry.cadence);
}

/**
 * “继续追”行时间 meta（B1 收尾）：只写真实改进度的时间。
 * - episode > 0 且 lastProgressAt 合法才写“上次进度 ×天前”；
 * - 还没开始看（episode = 0）的剧没有进度可写，不写时间；
 * - lastProgressAt 非法（NaN / ≤0 / 非数字）时整段省略，绝不渲染 formatRelativeTime 的“—”。
 * 时间只在页面刷新时重算，与相对时间函数的其余调用点同口径。
 */
export function progressTimeMeta(entry: WatchEntry, now: Date): string | null {
  if (entry.episode <= 0) return null;
  const ts = entry.lastProgressAt;
  if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return null;
  return `上次进度 ${formatRelativeTime(ts, now.getTime())}`;
}

export function DramaContent({
  sites,
  initialUnified,
}: {
  sites: DramaSite[];
  /** SSR 预取的统一快照：有则首屏真渲染，无则客户端取数/诚实空态 */
  initialUnified?: DramaUnifiedResponse | null;
}) {
  const unified = useDramaUnified(initialUnified);
  const unifiedItems = unified.kind === "ready" ? unified.data.items : [];
  const snapshotDate = unified.kind === "ready" ? unified.data.snapshotDate : null;

  // --- 追剧清单 + P1-7 一次性键迁移 ---
  const watchlist = useWatchlist();
  const { ready, entries, storageBlocked } = watchlist;
  // 本组件是懒加载子树：挂载时 useWatchlist 的全局 hydrated 标记可能
  // 已被布局里的其它实例翻成 true，ready 首渲即为 true，与 SSR 的
  // 「我的追剧」不一致触发水合失败（本地栈实测）。ready 派生的渲染
  // 一律等本地 mounted 后再切换，首帧与 SSR 对齐。
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    setMounted(true);
  }, []);
  const showWatch = mounted && ready && !storageBlocked;
  const migrationDoneRef = useRef(false);
  useEffect(() => {
    if (migrationDoneRef.current) return;
    if (unified.kind !== "ready" || !ready || storageBlocked) return;
    if (typeof watchlist.migrateKeys !== "function") return;
    const { mapping } = buildDramaMigration(entries, unified.data.items);
    if (mapping.size > 0) watchlist.migrateKeys(mapping);
    migrationDoneRef.current = true;
  }, [unified, ready, storageBlocked, entries, watchlist]);

  const parts = showWatch ? partitionWatchlist(entries, new Date()) : null;
  const dueCount = parts?.due.length ?? 0;

  // --- U-D8 继续追：首页同款取行 + 本地统计 + 服务端检查状态 ---
  const checkStates = useDramaCheckStates();
  const [progressLog, setProgressLog] = useState<WatchProgressLogEntry[]>([]);
  useEffect(() => {
    setProgressLog(readWatchProgressLog());
  }, []);
  const now = new Date();
  const continueWatching = showWatch ? selectContinueWatching(entries, now) : [];
  const stats = showWatch
    ? computeDramaWatchStats(entries, checkStates.byKey, progressLog, now)
    : null;
  // 有集数检查配置的剧（featured.json 的 check 配置，统一 JSON 补齐后退役）：
  // 按 dr_ id 与归一化剧名双份记——已迁移的条目 key 是 dr_ id，未迁移的仍是旧键。
  const checkable = useMemo(() => {
    const ids = new Set<string>();
    const titles = new Set<string>();
    if (unified.kind !== "ready") return { ids, titles };
    const byTitle = new Map(
      unified.data.items.map((d) => [normalizeDramaTitle(d.title), d.id]),
    );
    for (const d of loadDramaFeatured().dramas) {
      if (d.check.kind === "none") continue;
      titles.add(normalizeDramaTitle(d.title));
      const id = byTitle.get(normalizeDramaTitle(d.title));
      if (id) ids.add(id);
    }
    return { ids, titles };
  }, [unified]);

  // --- P1-6 置顶工具栏：全局搜剧 + 题材/形态筛选 + “我的追剧”角标 ---
  const [query, setQuery] = useState("");
  const [genre, setGenre] = useState("");
  const [format, setFormat] = useState<UnifiedFormatFilter>("all");
  const [filterReady, setFilterReady] = useState(false);
  // 挂载时从 URL 读回筛选状态（mount 后读 location.search，避开 useSearchParams 的 Suspense 问题）。
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setQuery(params.get("q") ?? "");
    setGenre(params.get("genre") ?? "");
    setFilterReady(true);
  }, []);
  // 筛选变化时写回 URL（replaceState，不产生历史记录）；读回前不写，免得冲掉进页参数。
  useEffect(() => {
    if (!filterReady) return;
    const params = new URLSearchParams(window.location.search);
    if (query) params.set("q", query);
    else params.delete("q");
    if (genre) params.set("genre", genre);
    else params.delete("genre");
    const next = params.toString();
    const url = next ? `${window.location.pathname}?${next}` : window.location.pathname;
    window.history.replaceState(null, "", url);
  }, [query, genre, filterReady]);

  // “明日开播 M”：预约态条目里预计开播日就是明天的部数（真实追剧数据）。
  const tomorrowKey = useMemo(() => {
    const d = new Date();
    return localDateKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime());
  }, []);
  const tomorrowCount = showWatch
    ? entries.filter((e) => isReservedEntry(e) && e.premiereDate === tomorrowKey).length
    : 0;

  // 续季互链跳转：清掉页内筛选（目标季可能正被筛掉），再滚到对应季的卡片。
  const handleSequelNavigate = useCallback((dramaId: string) => {
    setQuery("");
    setGenre("");
    setFormat("all");
    window.setTimeout(() => {
      document.getElementById(`drama-${dramaId}`)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }, 0);
  }, []);

  // 题材 chips：只计主网格（热门剧真人区）的题材——点任意 chip，
  // 主网格结果数与 chip 数字一致（统一 JSON 版，见 lib/drama-unified）。
  // 题材计数全形态（D2#12）：chip 数字须等于点开后真人+漫剧可见条数，
  // unifiedGenreOptions 只计真人会少报；此处按全量重算计数，题材集不变。
  const genreOptions = useMemo(() => unifiedGenreOptionsAllFormats(unifiedItems), [unifiedItems]);
  const sequelGroups = useMemo(() => groupSequels(unifiedItems), [unifiedItems]);

  const filtering = query.trim() !== "" || genre !== "" || format !== "all";
  const gridFiltered = useMemo(
    () => filterUnifiedDramas(unifiedItems, query, genre, format),
    [unifiedItems, genre, query, format],
  );
  // 混排口径（D2#12）：heat 与 search_index 量纲不同不直接比大小——
  // 按各自榜内 rank 分位归一后混排，无榜单条目殿后按剧名。
  const gridSorted = useMemo(() => sortUnifiedGridMixed(gridFiltered), [gridFiltered]);
  const liveFiltered = useMemo(
    () => gridSorted.filter((d) => d.format === "live_action"),
    [gridSorted],
  );
  const comicFiltered = useMemo(
    () => gridSorted.filter((d) => d.format === "comic_long"),
    [gridSorted],
  );

  const nothingFound =
    filtering && liveFiltered.length === 0 && comicFiltered.length === 0;

  // 平台分流（2026-11-30 短剧重构 P1-1）：观众入口与片方 / 创作者入口分开。
  const audienceSites = useMemo(
    () => sites.filter((s) => s.group !== "creators"),
    [sites],
  );
  const creatorSites = useMemo(
    () => sites.filter((s) => s.group === "creators"),
    [sites],
  );
  // 平台区统一数据计数（展示层）：统一 JSON 里该平台名出现过的剧数。
  const unifiedCounts = useMemo(() => {
    const map = new Map<string, number>();
    if (unified.kind !== "ready") return map;
    for (const site of sites) {
      map.set(site.id, countUnifiedDramasForSite(site.title, unified.data.items));
    }
    return map;
  }, [unified, sites]);

  return (
    // 注意：根节点是普通 div 不是 <main>——主内容地标在 page.tsx（<main id="main-content">），
    // 这里再套一层 main 会造成嵌套地标。
    <div className="mx-auto w-full max-w-7xl px-4 py-8">
      <header className="max-w-3xl">
        <h1 className="text-3xl font-bold">短剧专区</h1>
        <p className="mt-3 text-zinc-600 dark:text-zinc-400">
          {audienceSites.length} 个短剧平台入口与热门剧追剧清单
          {creatorSites.length > 0
            ? `（另有 ${creatorSites.length} 个片方与创作者入口在下方专区）。`
            : "。"}
        </p>
        <p className="mt-3 flex flex-wrap items-center gap-2">
          <DramaSourceBadge snapshotDate={snapshotDate} />
          <Link
            href="/me/watchlist"
            className="inline-flex items-center rounded-full bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-white"
          >
            {dueCount > 0 ? `今日待看 ${dueCount} 部 · 去追剧清单` : "我的追剧"}
          </Link>
        </p>
        <DramaSourceAttributionLine
          snapshotDate={snapshotDate}
          sources={unified.kind === "ready" ? unified.data.sources : undefined}
        />
      </header>

      {/* P1-6 置顶工具栏：搜剧 + 题材/形态筛选 + “我的追剧”角标（sticky 置顶）。 */}
      <div className="sticky top-0 z-30 -mx-4 mt-6 border-b border-zinc-200 bg-white/95 px-4 py-3 backdrop-blur dark:border-zinc-800 dark:bg-zinc-950/95">
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative w-full max-w-md flex-1">
              <label className="sr-only" htmlFor="drama-search">
                搜剧名
              </label>
              <input
                id="drama-search"
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜剧名，如「红果」「万妖图录」…"
                className="h-11 w-full rounded-full border border-zinc-300 bg-white px-4 pr-11 text-sm text-zinc-900 outline-none placeholder:text-zinc-400 focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-zinc-400"
              />
              {query !== "" && (
                <button
                  type="button"
                  aria-label="清除搜索"
                  title="清除搜索"
                  onClick={() => setQuery("")}
                  className="absolute right-0 top-1/2 flex h-11 w-11 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full text-zinc-500 hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 dark:text-zinc-400 dark:hover:text-zinc-100"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
            <Link
              href="/me/watchlist"
              className="inline-flex shrink-0 items-center rounded-full border border-zinc-300 px-4 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              {showWatch
                ? `在追 ${stats?.tracking ?? 0} 部 · 明日开播 ${tomorrowCount} 部`
                : "我的追剧"}
            </Link>
          </div>
          {genreOptions.length > 0 && (
            <div className="flex flex-wrap gap-2" role="group" aria-label="按题材筛选">
              <button
                type="button"
                aria-pressed={genre === ""}
                onClick={() => setGenre("")}
                className={
                  genre === ""
                    ? "min-h-[44px] rounded-full bg-zinc-900 px-4 py-2 text-sm font-medium text-white dark:bg-zinc-100 dark:text-zinc-900"
                    : "min-h-[44px] rounded-full border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                }
              >
                全部题材
              </button>
              {genreOptions.map((g) => (
                <button
                  key={g.name}
                  type="button"
                  aria-pressed={genre === g.name}
                  onClick={() => setGenre(genre === g.name ? "" : g.name)}
                  className={
                    genre === g.name
                      ? "min-h-[44px] rounded-full bg-zinc-900 px-4 py-2 text-sm font-medium text-white dark:bg-zinc-100 dark:text-zinc-900"
                      : "min-h-[44px] rounded-full border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  }
                >
                  {g.name}（{g.count}）
                </button>
              ))}
            </div>
          )}
          <div className="flex flex-wrap gap-2" role="group" aria-label="按形态筛选">
            {(
              [
                { value: "all", label: "全部形态" },
                { value: "live_action", label: "真人短剧" },
                { value: "comic_long", label: "漫剧" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                aria-pressed={format === opt.value}
                onClick={() => setFormat(opt.value)}
                className={
                  format === opt.value
                    ? "min-h-[44px] rounded-full bg-zinc-900 px-4 py-2 text-sm font-medium text-white dark:bg-zinc-100 dark:text-zinc-900"
                    : "min-h-[44px] rounded-full border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                }
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <DramaRankingsSection unified={unified} query={query} genre={genre} format={format} onSequelNavigate={handleSequelNavigate} />

      <section aria-label="短剧平台" className="mt-10">
        <h2 className="text-xl font-semibold">平台入口</h2>
        {audienceSites.length === 0 ? (
          <p className="mt-4 rounded-xl border border-dashed border-zinc-300 bg-white dark:border-zinc-700 dark:bg-zinc-900 p-4 text-sm text-zinc-600 dark:text-zinc-400">
            平台入口这次没取回来（数据为空），刷新页面再试；上面的真榜单与下面的热门剧不受影响。

          </p>
        ) : null}
        <ul className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {audienceSites.map((site) => (
            <li
              key={site.id}
              className="rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900 p-4 shadow-sm"
            >
              <SiteOutboundLink siteId={site.id} title={site.title} href={safeHref(site.href)} className="block" rel="noopener noreferrer">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-base font-semibold">{site.title}</span>
                  {site.region === "海外" && (
                    <span className="rounded-full bg-info/10 px-2 py-0.5 text-xs font-medium text-info-foreground">
                      海外
                    </span>
                  )}
                  {isAppOnlySite(site) && (
                    <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                      需在 App 内观看
                    </span>
                  )}
                </span>
                {site.description && (
                  <span className="mt-2 block text-sm text-zinc-600 dark:text-zinc-400">
                    {site.description}
                  </span>
                )}
                {(unifiedCounts.get(site.id) ?? 0) > 0 && (
                  <span className="mt-2 block text-xs text-zinc-500 dark:text-zinc-400">
                    统一快照中有 {(unifiedCounts.get(site.id) ?? 0)} 部剧
                  </span>
                )}
              </SiteOutboundLink>
            </li>
          ))}
        </ul>
      </section>

      {creatorSites.length > 0 && (
        <section aria-label="片方与创作者入口" className="mt-10">
          <h2 className="text-xl font-semibold">片方与创作者入口</h2>
          <ul className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {creatorSites.map((site) => (
              <li
                key={site.id}
                className="rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900 p-4 shadow-sm"
              >
                <SiteOutboundLink siteId={site.id} title={site.title} href={safeHref(site.href)} className="block" rel="noopener noreferrer">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-base font-semibold">{site.title}</span>
                    {site.region === "海外" && (
                      <span className="rounded-full bg-info/10 px-2 py-0.5 text-xs font-medium text-info-foreground">
                        海外
                      </span>
                    )}
                  </span>
                  {site.description && (
                    <span className="mt-2 block text-sm text-zinc-600 dark:text-zinc-400">
                      {site.description}
                    </span>
                  )}
                </SiteOutboundLink>
              </li>
            ))}
          </ul>
        </section>
      )}

      <DramaCalendarSection unified={unified} />

      {continueWatching.length > 0 && (
        <section aria-label="继续追" className="mt-10">
          <h2 className="text-xl font-semibold">继续追</h2>
          {stats && (
            <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
              在追 {stats.tracking} 部 · 本周看了 {stats.watchedThisWeek} 集
              {stats.hasNew !== null ? ` · 记录超进度 ${stats.hasNew} 部` : ""}
            </p>
          )}
          <ul className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {continueWatching.map((entry) => {
              const state = dramaCheckStateFor(entry, checkStates.byKey);
              const latestText = latestEpisodeText(state);
              const showUnknown =
                latestText === null &&
                (checkable.ids.has(entry.key) ||
                  checkable.titles.has(normalizeDramaTitle(entry.title)));
              const progressMeta = progressTimeMeta(entry, now);
              return (
                <li
                  key={entry.key}
                  className="flex flex-col rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900 p-4 shadow-sm"
                >
                  <p className="flex flex-wrap items-center gap-2">
                    <a
                      href={safeHref(entry.playUrl)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-w-0 truncate text-base font-semibold text-zinc-900 underline-offset-2 hover:underline dark:text-zinc-100"
                      title={`去${entry.platformTitle}首页搜《${entry.title}》`}
                    >
                      {entry.title}
                    </a>
                    {hasNewEpisodes(entry, state) && (
                      <span className="shrink-0 rounded-full bg-rose-500/10 px-2 py-0.5 text-[11px] font-medium text-rose-700 dark:text-rose-400">
                        记录超进度
                      </span>
                    )}
                  </p>
                  <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                    {entry.platformTitle} ·{" "}
                    {entry.episode > 0 ? `看到第 ${entry.episode} 集` : "还没开始看"}
                    {latestText ? ` · ${latestText}` : ""}
                    {showUnknown ? " · 资料站未查到集数" : ""}
                    {progressMeta ? ` · ${progressMeta}` : ""}
                  </p>
                  <p className="mt-2">
                    <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">
                      {continueBadge(entry, now)}
                    </span>
                  </p>
                </li>
              );
            })}
          </ul>
          <p className="mt-3 text-sm">
            <Link href="/me/watchlist" className="text-zinc-700 underline hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-zinc-100">
              去我的追剧管理全部清单
            </Link>
          </p>
        </section>
      )}

      <section aria-label="热门剧" className="mt-10">
        <h2 className="text-xl font-semibold">热门剧</h2>

        {unified.kind === "loading" ? (
          <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400" aria-busy="true">
            正在加载热门剧…
          </p>
        ) : unified.kind === "failed" ? (
          <div className="mt-4 rounded-xl border border-dashed border-zinc-300 bg-white dark:border-zinc-700 dark:bg-zinc-900 p-4 text-sm text-zinc-600 dark:text-zinc-400">
            <p>热门剧这次没加载出来，点重试再拉一次；平台入口与榜单不受影响。</p>
            <DramaRetryButton onRetry={unified.reload} />
          </div>
        ) : nothingFound ? (
          <p className="mt-4 rounded-xl border border-dashed border-zinc-300 bg-white dark:border-zinc-700 dark:bg-zinc-900 p-4 text-sm text-zinc-600 dark:text-zinc-400">
            {genre !== ""
              ? query.trim() !== ""
                ? `没有同时符合「${genre}」和「${query.trim()}」的剧`
                : "这个题材暂无收录"
              : `没找到叫「${query.trim()}」的剧`}
            。换个题材或剧名试试，或去
            <Link href="/category/short-drama" className="underline">
              短剧分类
            </Link>
            看看。
          </p>
        ) : (
          <>
            {unifiedItems.length === 0 ? (
              <p className="mt-4 rounded-xl border border-dashed border-zinc-300 bg-white dark:border-zinc-700 dark:bg-zinc-900 p-4 text-sm text-zinc-600 dark:text-zinc-400">
                首批热门剧正在整理，稍后上新。先逛逛上面的平台入口，或去
                <Link href="/category/short-drama" className="underline">
                  短剧分类
                </Link>
                看看。
              </p>
            ) : (
              <>
                {liveFiltered.length > 0 && (
                  <ul className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    {liveFiltered.map((drama) => {
                      const site = findPlatformSite(drama, audienceSites);
                      return (
                        <UnifiedDramaCard
                          key={drama.id}
                          drama={drama}
                          sequels={sequelLinksFor(drama, sequelGroups)}
                          platformSite={site}
                          appOnly={site !== null && isAppOnlySite(site)}
                          onSequelNavigate={handleSequelNavigate}
                        />
                      );
                    })}
                  </ul>
                )}
                {comicFiltered.length > 0 && (
                  <div className="mt-8">
                    <h3 className="text-base font-semibold">漫剧区</h3>
                    <ul className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                      {comicFiltered.map((drama) => {
                        const site = findPlatformSite(drama, audienceSites);
                        return (
                          <UnifiedDramaCard
                            key={drama.id}
                            drama={drama}
                            sequels={sequelLinksFor(drama, sequelGroups)}
                            platformSite={site}
                            appOnly={site !== null && isAppOnlySite(site)}
                            onSequelNavigate={handleSequelNavigate}
                          />
                        );
                      })}
                    </ul>
                  </div>
                )}
              </>
            )}
          </>
        )}
      </section>
    </div>
  );
}
