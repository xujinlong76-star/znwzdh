/**
 * 短剧统一清洗的三路原始输入组装（唯一映射实现）。
 *
 * 原实现位于 scripts/exportDramaSnapshots.ts 的 buildRawInputs；M1
 * 移入 API 运行时，让 drama_unified_refresh 每日任务与离线导出脚本
 * 共用同一套字段映射，避免「脚本一套、任务一套」口径漂移。
 *
 * 映射口径：
 *  - charts：榜单视图条目的 metric（万）+ metricLabel 合成 metricText
 *    （如 "4946万热度" / "8485万最高热度" / "102万热搜"），保留视图
 *    重排后的 rank；genre（单值）→ genres 数组；totalEpisodes →
 *    episodes；favorites/likes 原值透传（null 不写，清洗侧不参与
 *    比较）；榜单无平台/收费字段，缺失记审计，不得猜平台、不得编收费。
 *  - calendar：视图 days[].items → upcoming（带 releaseDate）；
 *    monthPending[].items → upcoming（expectedText "预计 M 月上线"）；
 *    expired（预计日期已过仍在榜）→ upcoming（清洗侧按超期转
 *    delayed）；delayed（退榜后超期）→ upcoming（expectedText 为
 *    YYYY-MM，清洗侧同样转 delayed）；recentChanges → rescheduled
 *    （releaseDate=to，previousDate=from）；recentlyDropped →
 *    justLaunched（expectedText 从 lastLabel 截取「预计…」一段；
 *    leftReserveListAt 按上海日期由 at 毫秒换算）。
 *  - hot：热门剧条目映射 title / platformTitle → platforms / genres /
 *    episodes=max(episodesKnown,totalEpisodes) / url；无收费字段，
 *    monetization 留空记审计。
 */
import { shanghaiDateKey, type DramaCalendarView } from "./calendar.ts";
import type { DramaRankingsView } from "./ranking-lists.ts";
import type { RawCalendarPayload, RawChartItem, RawHotItem } from "./adapt.ts";

/** 热门剧输入：已校验条目数组，或 drama-featured.json 的原始形状。 */
export type DramaFeaturedInput =
  | ReadonlyArray<Record<string, unknown>>
  | { dramas?: unknown }
  | null
  | undefined;

export interface DramaRawInputs {
  charts: RawChartItem[];
  calendarPayload: RawCalendarPayload;
  hot: RawHotItem[];
}

function expectedTextFromLastLabel(lastLabel: string | null | undefined): string | undefined {
  if (!lastLabel) return undefined;
  const m = lastLabel.match(/预计[^/]*/);
  return m ? m[0].trim() : undefined;
}

function featuredRows(featured: DramaFeaturedInput): Record<string, unknown>[] {
  const list: unknown = Array.isArray(featured)
    ? featured
    : (featured as { dramas?: unknown } | null | undefined)?.dramas;
  if (!Array.isArray(list)) return [];
  return list.filter(
    (item): item is Record<string, unknown> =>
      item !== null && typeof item === "object" && !Array.isArray(item),
  );
}

/**
 * 把榜单视图、日历视图与热门剧条目组装为清洗管线的三路原始输入。
 * @param rankings 真榜单视图（buildDramaRankingsView 产物）
 * @param calendar 开播日历视图（buildDramaCalendarView 产物）
 * @param featured 热门剧条目（已校验数组或 drama-featured.json 原始形状）
 * @returns charts / calendarPayload / hot 三路原始输入
 */
export function buildRawInputs(
  rankings: DramaRankingsView,
  calendar: DramaCalendarView,
  featured: DramaFeaturedInput,
): DramaRawInputs {
  const charts: RawChartItem[] = [];
  for (const list of rankings.lists ?? []) {
    for (const e of list.entries ?? []) {
      if (!e.title?.trim()) continue;
      const row: RawChartItem = { title: e.title.trim() };
      if (typeof e.rank === "number") row.rank = e.rank;
      // metric+metricLabel 合成 metricText；metric 为 null 时不编数字。
      if (typeof e.metric === "number" && e.metricLabel) {
        row.metricText = `${e.metric}万${e.metricLabel}`;
      }
      // favorites/likes 在统一快照里沿用榜单的万单位（与既有基线文件
      // 同口径，展示侧补「万」）；metricValue 则由 metricText 换算为
      // 绝对值。两处单位差异在 adapt.ts 的 Drama.chart 注释中写明。
      if (typeof e.favorites === "number") row.favorites = e.favorites;
      if (typeof e.likes === "number") row.likes = e.likes;
      if (typeof e.totalEpisodes === "number") row.episodes = e.totalEpisodes;
      if (e.genre) row.genres = [e.genre];
      if (e.detailUrl) row.url = e.detailUrl;
      charts.push(row);
    }
  }

  const upcoming: NonNullable<RawCalendarPayload["upcoming"]> = [];
  for (const day of calendar.days ?? []) {
    for (const item of day.items ?? []) {
      if (!item.title?.trim() || !item.premiereDate) continue;
      upcoming.push({ title: item.title.trim(), releaseDate: item.premiereDate });
    }
  }
  for (const group of calendar.monthPending ?? []) {
    for (const item of group.items ?? []) {
      if (!item.title?.trim() || typeof group.month !== "number") continue;
      upcoming.push({
        title: item.title.trim(),
        expectedText: `预计${group.month}月上线`,
      });
    }
  }
  // 预计日期已过仍在榜：进 upcoming 后由清洗侧按超期转 delayed，
  // 不让这类剧在统一快照里凭空消失（视图的 expired 区与 /drama 的
  // delayed 区同口径）。
  for (const item of calendar.expired ?? []) {
    if (!item.title?.trim() || !item.premiereDate) continue;
    upcoming.push({ title: item.title.trim(), releaseDate: item.premiereDate });
  }
  // 退榜后超期：expectedMonth（YYYY-MM）作 expectedText，清洗侧
  // parseScheduleTime 可直接解析并转 delayed。
  for (const item of calendar.delayed ?? []) {
    if (!item.title?.trim() || !item.expectedMonth) continue;
    upcoming.push({ title: item.title.trim(), expectedText: item.expectedMonth });
  }
  const rescheduled: NonNullable<RawCalendarPayload["rescheduled"]> = [];
  for (const c of calendar.recentChanges ?? []) {
    if (!c.title?.trim()) continue;
    const row: NonNullable<RawCalendarPayload["rescheduled"]>[number] = {
      title: c.title.trim(),
    };
    if (c.to) row.releaseDate = c.to;
    if (c.from) row.previousDate = c.from;
    rescheduled.push(row);
  }
  const justLaunched: NonNullable<RawCalendarPayload["justLaunched"]> = [];
  for (const d of calendar.recentlyDropped ?? []) {
    if (!d.title?.trim()) continue;
    const row: NonNullable<RawCalendarPayload["justLaunched"]>[number] = {
      title: d.title.trim(),
    };
    const expected = expectedTextFromLastLabel(d.lastLabel);
    if (expected) row.expectedText = expected;
    else if (d.lastDate) row.releaseDate = d.lastDate;
    if (typeof d.at === "number") row.leftReserveListAt = shanghaiDateKey(d.at);
    justLaunched.push(row);
  }

  const hot: RawHotItem[] = [];
  for (const row of featuredRows(featured)) {
    if (typeof row.title !== "string" || !row.title.trim()) continue;
    const out: RawHotItem = { title: row.title.trim() };
    if (typeof row.platformTitle === "string" && row.platformTitle) {
      out.platforms = [row.platformTitle];
    }
    if (Array.isArray(row.genres)) {
      out.genres = row.genres.filter((g): g is string => typeof g === "string");
    }
    const ep = Math.max(
      typeof row.totalEpisodes === "number" ? row.totalEpisodes : 0,
      typeof row.episodesKnown === "number" ? row.episodesKnown : 0,
    );
    if (ep > 0) out.episodes = ep;
    if (typeof row.url === "string" && row.url) out.url = row.url;
    hot.push(out);
  }

  return { charts, calendarPayload: { rescheduled, upcoming, justLaunched }, hot };
}
