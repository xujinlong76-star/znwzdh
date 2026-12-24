"use client";

import { useMemo, useState } from "react";
import { useWatchlist } from "@/hooks/useWatchlist";
import { normalizeDramaTitle } from "@/lib/watchlist";
import { safeHref } from "@/lib/safe-url";
import { WatchlistAddButton } from "@/components/watchlist-add-button";
import { DramaRetryButton } from "@/components/drama-retry-button";
import type { DramaDataState } from "@/hooks/useDramaData";
import {
  deriveUnifiedRankings,
  dramaSnapshotAge,
  filterRankingDramas,
  formatDramaMetricValue,
  groupSequels,
  sequelLinksFor,
  type DramaUnifiedResponse,
  type UnifiedDrama,
  type UnifiedFormatFilter,
} from "@/lib/drama-unified";
import { localDateKey } from "@/lib/watchlist";
import { resolveDramaSources } from "@/lib/drama-sources";

/**
 * 真榜单区块（/drama 内，U-D1；2026-11-30 短剧重构 P2-4 切到统一 JSON）。
 *
 * 数据来自 GET /api/drama/unified 的每日快照（构建时清洗产物），不再拉
 * 三路 live（useDramaRankings / /api/hub/drama/rankings 保留作回退/调试，
 * /drama 页不再使用）。展示层只做重组：
 * - 热播榜 = chart.metricType 'heat'，按构建时已排好的 chart.rank；
 * - 热搜榜 = chart.metricType 'search_index'，按 chart.rank；
 * - 收藏榜 = chart.favorites 有值的剧按收藏数降序（统一 JSON 没有独立
 *   收藏榜单，榜首数字是快照内排序位次，不是源站原榜名次，见页头数据口径）。
 * 数字只写快照给的：缺失留空、不编热度。本地清单里在追的剧贴“在追”角标
 * （按归一化剧名匹配）。续季互链（P1-5）：同一 normalizedBaseTitle 的
 * 其它季在行内互链，点开清掉页内筛选、滚到对应季的卡片。
 *
 * 与 live 的差异（预期、非 bug）：统一 JSON 是每日快照、live 是实时；
 * 快照自 2026-11-30 起带 isPeakMetric 口径标注（原始 metric 文本含
 * “最高热度”的行，E 线补进统一 JSON），峰值行贴「历史峰值·待复核」
 * 徽章（带 title 悬停说明，2026-11-30 真机复核 ISSUE-2：C 线文案收敛时删掉的旧版说明按 6675b4e9 原样补回）；不带评分/分享/详情页链接以外的来源字段——差异清单见 C 线回报。
 */

const TABS = [
  { kind: "heat", label: "热播榜" },
  { kind: "search", label: "热搜榜" },
  { kind: "favorites", label: "收藏榜" },
] as const;

type RankingKind = (typeof TABS)[number]["kind"];

/** 一行的副数字：只拼快照里有的，缺失的跳过、不凑数。 */
function secondaryText(drama: UnifiedDrama): string {
  const parts: string[] = [];
  // chart.favorites/likes 在统一快照里是万单位（榜单原值），展示须补「万」
  if (drama.chart?.favorites !== undefined && drama.chart.favorites !== null) {
    parts.push(`${drama.chart.favorites}万收藏`);
  }
  if (drama.chart?.likes !== undefined && drama.chart.likes !== null) {
    parts.push(`${drama.chart.likes}万次点赞`);
  }
  if (drama.totalEpisodes !== undefined && drama.totalEpisodes !== null) {
    parts.push(`共 ${drama.totalEpisodes} 集`);
  }
  return parts.join(" / ");
}

// 榜单行：前三名高亮，追剧中的剧标「在追」，热度缺失不编数
function RankingRow({
  drama,
  position,
  kind,
  watching,
  sequels,
  onSequelNavigate,
}: {
  drama: UnifiedDrama;
  /** 行内位次：热播/热搜取 chart.rank；收藏榜取快照内排序位次。 */
  position: number;
  kind: RankingKind;
  watching: boolean;
  sequels: UnifiedDrama[];
  onSequelNavigate: (dramaId: string) => void;
}) {
  const top3 = position <= 3;
  const metricLabel = kind === "search" ? "热搜" : kind === "favorites" ? "收藏" : "热度";
  const mainMetric =
    kind === "favorites"
      ? drama.chart?.favorites !== undefined && drama.chart.favorites !== null
        ? `${drama.chart.favorites}万${metricLabel}`
        : "收藏未公布"
      : drama.chart
        ? `${formatDramaMetricValue(drama.chart.metricValue)}${metricLabel}`
        : "热度未公布";
  const titleNode = drama.externalUrl ? (
    <a
      href={safeHref(drama.externalUrl)}
      target="_blank"
      rel="noopener noreferrer"
      className="min-w-0 truncate text-sm font-semibold text-zinc-900 underline-offset-2 hover:underline dark:text-zinc-100"
      title={`${drama.title} · 去搜短剧看详情`}
    >
      {drama.title}
    </a>
  ) : (
    <span className="min-w-0 truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100" title={drama.title}>
      {drama.title}
    </span>
  );
  return (
    // 榜单行不设 id 锚点：续季互链只锚到热门剧网格的卡片（id=`drama-${dr_ id}`），
    // 同一部剧在榜单与网格各出现一次时锚点必须唯一。
    // min-w-0：grid item 默认 min-width:auto 会按最长不换行标题（truncate 的
    // nowrap 全文宽）把轨道顶宽，390 视口溢出 7px（2026-11-30 真机复核 ISSUE-3
    // 实测：行宽 381 > 轨道 358；只给行加 min-width:0 后 docScrollWidth 397→390）。
    <li className="flex min-w-0 items-start gap-3 rounded-xl border border-zinc-200 bg-white p-3 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
      <span
        aria-label={`第 ${position} 名`}
        className={
          top3
            ? "flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-pinned/15 text-sm font-bold text-pinned-foreground"
            : "flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-sm font-semibold text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400"
        }
      >
        {position}
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-2">
          {titleNode}
          {watching && (
            <span className="shrink-0 rounded-full bg-scene-media/10 px-2 py-0.5 text-[11px] font-medium text-scene-media-foreground">
              在追
            </span>
          )}
          {(drama.genres ?? []).length > 0 && (
            <span className="shrink-0 rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">
              {drama.genres[0]}
            </span>
          )}
          {drama.chart?.isPeakMetric === true && (
            <span
              className="shrink-0 rounded-full bg-pinned/15 px-2 py-0.5 text-[11px] font-medium text-pinned-foreground"
              title="这是源站历史峰值、不是当日热度，数字待源站复核"
            >
              历史峰值·待复核
            </span>
          )}
        </p>
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
          {mainMetric}
          {secondaryText(drama) ? ` · ${secondaryText(drama)}` : ""}
        </p>
        {sequels.length > 0 && (
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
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
      </div>
      <div className="shrink-0">
        <WatchlistAddButton
          reserved
          defaultTitle={drama.title}
          dramaId={drama.id}
          disabled={watching}
        />
      </div>
    </li>
  );
}

export function DramaRankingsSection({
  unified,
  onSequelNavigate,
  query = "",
  genre = "",
  format = "all",
}: {
  unified: DramaDataState<DramaUnifiedResponse>;
  onSequelNavigate: (dramaId: string) => void;
  /** 页顶搜索/题材/形态筛选：榜单与热门剧网格同口径过滤（P2 修复） */
  query?: string;
  genre?: string;
  format?: UnifiedFormatFilter;
}) {
  const { ready, entries } = useWatchlist();
  const [tab, setTab] = useState<RankingKind>("heat");

  const watchingTitles = useMemo(() => {
    if (!ready) return new Set<string>();
    return new Set(entries.map((e) => normalizeDramaTitle(e.title)));
  }, [ready, entries]);

  return (
    <section aria-label="真榜单" className="mt-10">
      <h2 className="text-xl font-semibold">真榜单</h2>
      {unified.kind === "loading" ? (
        <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400" aria-busy="true">
          正在加载真榜单…
        </p>
      ) : unified.kind === "failed" ? (
        <div className="mt-4 rounded-xl border border-dashed border-zinc-300 bg-white dark:border-zinc-700 dark:bg-zinc-900 p-4 text-sm text-zinc-600 dark:text-zinc-400">
          <p>真榜单这次没加载出来，点重试再拉一次；平台入口与热门剧不受影响。</p>
          <DramaRetryButton onRetry={unified.reload} />
        </div>
      ) : (
        <RankingsBody
          query={query}
          genre={genre}
          format={format}
          data={unified.data}
          tab={tab}
          onTab={setTab}
          watchingTitles={watchingTitles}
          onSequelNavigate={onSequelNavigate}
          onRetry={unified.reload}
        />
      )}
    </section>
  );
}

/**
 * 榜单脚注（PR1）：来源可见标注，当前 tab 榜名链接对应源页
 * （按 url 后缀匹配 sources，匹配不到按固定顺序回落）。
 */
function RankingsSourceFootnote({
  data,
  tab,
}: {
  data: DramaUnifiedResponse;
  tab: RankingKind;
}) {
  const sources = resolveDramaSources(data.sources);
  const suffix =
    tab === "heat" ? "/rebo.html" : tab === "search" ? "/reso.html" : "/shoucang.html";
  const fallbackIndex = tab === "heat" ? 0 : tab === "search" ? 1 : 2;
  const currentSource =
    sources.find((s) => s.kind === "rankings" && s.url.endsWith(suffix)) ??
    sources[fallbackIndex] ??
    sources[0];
  return (
    <p className="mt-3 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
      榜单来源：搜短剧热播榜 / 热搜榜（收藏榜按快照内收藏数排序，非源站原榜）；热度为快照当日数值。{" "}
      {currentSource ? (
        <a
          href={safeHref(currentSource.url)}
          target="_blank"
          rel="noopener noreferrer"
          className="underline underline-offset-2 hover:text-zinc-900 dark:hover:text-zinc-100"
        >
          {currentSource.name}
        </a>
      ) : null}
    </p>
  );
}

// 榜单主体：按当前榜切换列表，榜单过期时标明上一日快照
function RankingsBody({
  data,
  tab,
  onTab,
  watchingTitles,
  onSequelNavigate,
  onRetry,
  query = "",
  genre = "",
  format = "all",
}: {
  data: DramaUnifiedResponse;
  query?: string;
  genre?: string;
  format?: UnifiedFormatFilter;
  tab: RankingKind;
  onTab: (kind: RankingKind) => void;
  watchingTitles: ReadonlySet<string>;
  onSequelNavigate: (dramaId: string) => void;
  /** 空快照时原地重拉（快照落库后不必整页刷新）。 */
  onRetry: () => void;
}) {
  const rankings = useMemo(() => deriveUnifiedRankings(data.items), [data.items]);
  const groups = useMemo(() => groupSequels(data.items), [data.items]);
  if (data.status === "empty" || data.items.length === 0) {
    return (
      <div className="mt-4 rounded-xl border border-dashed border-zinc-300 bg-white dark:border-zinc-700 dark:bg-zinc-900 p-4 text-sm text-zinc-600 dark:text-zinc-400">
        <p>真榜单暂无数据（本次快照为空），稍后再来。</p>
        <DramaRetryButton onRetry={onRetry} />
        <RankingsSourceFootnote data={data} tab={tab} />
      </div>
    );
  }
  const filtering = query.trim() !== "" || genre !== "" || format !== "all";
  const filtered = {
    heat: filterRankingDramas(rankings.heat, query, genre, format),
    search: filterRankingDramas(rankings.search, query, genre, format),
    favorites: filterRankingDramas(rankings.favorites, query, genre, format),
  };
  const list = filtered[tab];
  const snapshotAge = dramaSnapshotAge(data.snapshotDate, localDateKey(Date.now()));
  return (
    <div>
      {snapshotAge?.stale ? (
        <p role="status" className="mt-2 rounded-xl border border-dashed border-pinned/40 bg-pinned/10 px-3 py-2 text-xs text-pinned-foreground">
          {snapshotAge.label}，热度为快照当日数值。
        </p>
      ) : null}
      <div className="mt-4 flex flex-wrap gap-2" role="tablist" aria-label="榜单选择">
        {TABS.map((t) => (
          <button
            key={t.kind}
            type="button"
            role="tab"
            aria-selected={tab === t.kind}
            onClick={() => onTab(t.kind)}
            className={
              tab === t.kind
                ? "min-h-[44px] rounded-full bg-zinc-900 px-4 py-2 text-sm font-medium text-white dark:bg-zinc-100 dark:text-zinc-900"
                : "min-h-[44px] rounded-full border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
            }
          >
            {t.label}（{filtered[t.kind].length}{filtering ? `/${rankings[t.kind].length}` : ""}）
          </button>
        ))}
      </div>
      {list.length === 0 ? (
        <p className="mt-4 rounded-xl border border-dashed border-zinc-300 bg-white dark:border-zinc-700 dark:bg-zinc-900 p-4 text-sm text-zinc-600 dark:text-zinc-400">
          {filtering
            ? `这个榜里没有符合当前搜索/筛选的剧（已按「${query.trim() || genre || "形态筛选"}」过滤，原榜 ${rankings[tab].length} 部）。`
            : "这个榜本次快照暂无数据，稍后再来。"}
        </p>
      ) : (
        <>
          <ol className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {list.map((drama, idx) => (
              <RankingRow
                // dr_ id 是构建时稳定哈希，全局唯一；同一部剧在榜内只出现一次。
                key={drama.id}
                drama={drama}
                position={tab === "favorites" ? idx + 1 : (drama.chart?.rank ?? idx + 1)}
                kind={tab}
                watching={watchingTitles.has(normalizeDramaTitle(drama.title))}
                sequels={sequelLinksFor(drama, groups)}
                onSequelNavigate={onSequelNavigate}
              />
            ))}
          </ol>
          <p className="mt-3 text-xs text-zinc-500 dark:text-zinc-400">
            共 {list.length} 部
            {filtering ? `（搜索过滤后，原榜 ${rankings[tab].length} 部）` : ""}
          </p>
        </>
      )}
      <RankingsSourceFootnote data={data} tab={tab} />
    </div>
  );
}
