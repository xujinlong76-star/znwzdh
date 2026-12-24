/**
 * 短剧统一数据展示层（2026-11-30 短剧重构 P2-4 / C 线）。
 *
 * /drama 页的唯一数据源：GET /api/drama/unified（构建时清洗产物
 * data/dist/dramas.unified.json 的原样返回）。本模块只做展示层重组——
 * 按统一 JSON 里已有的字段分组、排序、格式化，绝不自带归一化 / 去重 /
 * 季解析 / 题材别名逻辑：
 *  - 续季分组只按 item.normalizedBaseTitle（构建时已算好）聚组，
 *    组内按 item.season（构建时已算好）排序；
 *  - 形态只读 item.format；题材只读 item.genres 原值（构建时已归一）；
 *  - 榜单只读 item.chart 的 metricType / rank / metricValue / favorites /
 *    isPeakMetric（历史峰值标记，2026-11-30 E 线：原始 metric 文本含
 *    “最高热度”的行才有，榜单区据此贴「历史峰值·待复核」徽章）；
 *  - 排播只读 item.schedule 的 status / releaseDate / expectedMonth /
 *    previousDate / leftReserveListAt。
 * 字典的唯一实现仍在 scripts/adaptDramas.ts，前端不得有副本。
 */
import { dramaTitleMatches } from "./drama-search";
import { isDramaIdKey, normalizeDramaTitle } from "./watchlist";

/** 与 scripts/adaptDramas.ts 的 Drama 同形（前端只消费、不重算）。 */
export type UnifiedDramaFormat = "live_action" | "comic_long";
export type UnifiedMonetization = "ad_free" | "freemium" | "vip" | "unknown";

export interface UnifiedDrama {
  id: string;
  title: string;
  /**
   * 归一化剧名（构建时已算好）。首屏投影在与 title 相同时省略
   * （线上 174 条中 119 条相同），消费方一律经 baseTitleOf 取值，
   * 缺省即 title——与全量下发分组结果一致。
   */
  normalizedBaseTitle?: string;
  season: number;
  format: UnifiedDramaFormat;
  totalEpisodes?: number;
  platforms: string[];
  /**
   * 变现模式：中枢恒下发，但前端零消费（线上 174 条全为 unknown），
   * 首屏投影剥离；可选以兼容全量/投影两种形状。
   */
  monetization?: UnifiedMonetization;
  genres: string[];
  chart?: {
    rank: number;
    metricType: "heat" | "search_index";
    metricValue: number;
    /** 历史峰值标记：原始 metric 文本含“最高热度”时为 true（见 scripts/adaptDramas.ts）。 */
    isPeakMetric?: boolean;
    /** 收藏数，万单位（与 metricValue 的绝对值口径不同，展示时补「万」）。 */
    favorites?: number;
    /** 点赞数，万单位（同 favorites）。 */
    likes?: number;
  };
  schedule?: {
    status: "upcoming" | "delayed" | "suspected_live" | "released";
    releaseDate?: string;
    expectedMonth?: string;
    previousDate?: string;
    leftReserveListAt?: string;
  };
  externalUrl?: string;
}

/** 来源标注一条（PR1，与 API 侧 sanitizeDramaSources 输出同形）。 */
export interface DramaSourceAttribution {
  kind: "rankings" | "calendar";
  name: string;
  url: string;
}

/** GET /api/drama/unified 的返回体（与 apps/api/src/routes/drama-unified.ts 同形）。 */
export interface DramaUnifiedResponse {
  ok: true;
  status: "ok" | "empty";
  /** 数据日期：两路快照 fetchedAt 较旧者的上海日期（不是生成日） */
  snapshotDate: string | null;
  /** 统一快照生成时刻（ISO）；基线文件可能缺失 */
  generatedAt?: string | null;
  calendarFetchedAt?: number | null;
  rankingsFetchedAt?: number | null;
  total: number;
  items: UnifiedDrama[];
  error?: string;
  /**
   * 来源标注（恰 4 条：三榜 rankings + 预约榜 calendar）；旧快照
   * 或 empty 时省略，前端经 resolveDramaSources 回落常量标注。
   */
  sources?: DramaSourceAttribution[];
}

/** 统一 JSON 的 dr_ 哈希 id 形状（scripts/adaptDramas.ts 的 makeStableId）。 */
export const DRAMA_ID_PREFIX = "dr_";

/** 归一化剧名取值：投影省略时回落 title（见 UnifiedDrama 注释）。 */
export function baseTitleOf(drama: UnifiedDrama): string {
  return drama.normalizedBaseTitle ?? drama.title;
}

/**
 * /drama 首屏投影（fixall 2026-12-24 06:47，#844）：服务端把整份
 * 快照经 props 下发，174 条 items 与 SSR 卡片 HTML 重复一份进
 * flight（线上 /drama 581,937B）。只剥前端零消费/可无损回落的
 * 字段：monetization（零消费、全 unknown）、与 title 相同的
 * normalizedBaseTitle（119/174，baseTitleOf 回落）、顶层
 * generatedAt/calendarFetchedAt/rankingsFetchedAt（零消费）。
 * 其余字段（chart/schedule/genres/platforms/externalUrl 等）
 * 都是卡片真渲染内容，保留。客户端重取走全量 API 不受影响，
 * 两种形状经可选字段统一。
 */
export function projectDramaUnifiedInitial(
  data: DramaUnifiedResponse,
): DramaUnifiedResponse {
  return {
    ok: data.ok,
    status: data.status,
    snapshotDate: data.snapshotDate,
    total: data.total,
    ...(data.error !== undefined ? { error: data.error } : {}),
    // 来源标注是页头真渲染内容，投影保留；缺失时省略不编造。
    ...(data.sources !== undefined ? { sources: data.sources } : {}),
    items: data.items.map((item) => {
      const { monetization: _dropped, normalizedBaseTitle, ...rest } = item;
      return normalizedBaseTitle !== undefined &&
        normalizedBaseTitle !== item.title
        ? { ...rest, normalizedBaseTitle }
        : rest;
    }),
  };
}

/** 续季分组：按已有的 normalizedBaseTitle 聚组，组内按已有的 season 升序。 */
export function groupSequels(
  items: readonly UnifiedDrama[],
): Map<string, UnifiedDrama[]> {
  const groups = new Map<string, UnifiedDrama[]>();
  for (const item of items) {
    const key = baseTitleOf(item);
    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  }
  for (const list of groups.values()) {
    list.sort((a, b) => a.season - b.season || a.title.localeCompare(b.title, "zh-CN"));
  }
  return groups;
}

/** 同一 IP 的其它季（不含自身）：榜单卡 / 热门剧卡的续季互链用。 */
export function sequelLinksFor(
  drama: UnifiedDrama,
  groups: ReadonlyMap<string, readonly UnifiedDrama[]>,
): UnifiedDrama[] {
  return (groups.get(baseTitleOf(drama)) ?? []).filter(
    (d) => d.id !== drama.id,
  );
}

/** 热度值格式化：统一 JSON 的 metricValue 是原始数值（如 84850000），展示沿用旧口径的“万”单位。 */
export function formatDramaMetricValue(metricValue: number): string {
  if (!Number.isFinite(metricValue) || metricValue <= 0) return "0万";
  const inWan = metricValue / 10000;
  return `${Number.isInteger(inWan) ? inWan : inWan.toFixed(1)}万`;
}

/** 集数文案：统一 JSON 只有总集数（无已更集数），只写核实过的总数，未核实不编。 */
export function unifiedEpisodeText(drama: UnifiedDrama): string {
  if (drama.totalEpisodes !== undefined && drama.totalEpisodes > 0) {
    return `共 ${drama.totalEpisodes} 集`;
  }
  return "集数未核实";
}

export interface UnifiedRankings {
  /** 热播榜：chart.metricType === 'heat'，按构建时已排好的 chart.rank 升序。 */
  heat: UnifiedDrama[];
  /** 热搜榜：chart.metricType === 'search_index'，按 chart.rank 升序。 */
  search: UnifiedDrama[];
  /**
   * 收藏榜：统一 JSON 没有独立的收藏榜单，只有 chart.favorites 字段——
   * 这里按 favorites 降序排快照内有收藏数的剧，并在界面上写明是快照内排序、
   * 不是源站收藏榜原榜（与三路 live 的差异见 P2-4 差异清单）。
   */
  favorites: UnifiedDrama[];
}

export function deriveUnifiedRankings(
  items: readonly UnifiedDrama[],
): UnifiedRankings {
  const heat = items
    .filter((d) => d.chart?.metricType === "heat")
    .sort((a, b) => (a.chart?.rank ?? 999) - (b.chart?.rank ?? 999));
  const search = items
    .filter((d) => d.chart?.metricType === "search_index")
    .sort((a, b) => (a.chart?.rank ?? 999) - (b.chart?.rank ?? 999));
  const favorites = items
    .filter((d) => d.chart?.favorites !== undefined && d.chart.favorites !== null)
    .sort((a, b) => (b.chart?.favorites ?? 0) - (a.chart?.favorites ?? 0));
  return { heat, search, favorites };
}

export interface UnifiedCalendarDay {
  date: string;
  label: string;
  items: UnifiedDrama[];
}

export interface UnifiedCalendarMonth {
  month: string;
  label: string;
  overdue: boolean;
  items: UnifiedDrama[];
}

export interface UnifiedCalendar {
  /** 改档雷达：schedule.previousDate 有值的剧（构建时已记录改档前日期）。 */
  rescheduled: UnifiedDrama[];
  /** 近 14 天时间轴：快照日起 14 天内有 releaseDate 的待播剧，按日分组。 */
  timeline: UnifiedCalendarDay[];
  /** 月份待定：只有 expectedMonth、无 releaseDate 的待播剧，按月分组。 */
  monthGroups: UnifiedCalendarMonth[];
  /** 刚开播：schedule.status === 'suspected_live'（离开预约榜的推断）。 */
  justLaunched: UnifiedDrama[];
  /** 延期未播：schedule.status === 'delayed'。 */
  delayed: UnifiedDrama[];
}

function addDaysISO(isoDate: string, days: number): string {
  // 纯日历运算走 UTC：用 +08:00 构造再本地读回，非 +8 时区浏览器会错一天。
  const [y, m, d] = isoDate.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + days));
  return date.toISOString().slice(0, 10);
}

/** Asia/Shanghai 日期键：UTC 日期在上海凌晨 0-8 点比本地晚一天，窗口会错位。 */
function shanghaiTodayISO(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

function monthLabel(month: string): string {
  const m = month.match(/^(\d{4})-(\d{2})$/);
  if (!m) return month;
  return `${Number(m[1])}年${Number(m[2])}月`;
}

function dayLabel(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const weekdays = ["日", "一", "二", "三", "四", "五", "六"];
  return `${m}月${d}日 周${weekdays[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}`;
}

/**
 * 排播情报站重组（展示层）：只按 schedule 既有字段分组。
 * referenceDate 取 max(snapshotDate, 今天)：快照新鲜时与旧口径一致（以快照日
 * 为准）；快照陈旧时（实测 11 天未更新，fullscan-1211 M1），窗口若仍锚快照日，
 * 已开播的剧会被列成「即将开播」误导用户——改为锚今天，releaseDate 已过的
 * upcoming 剧归入 justLaunched（已开播），不再冒充待播。
 */
export function deriveUnifiedCalendar(
  items: readonly UnifiedDrama[],
  snapshotDate: string | null,
  todayISO: string = shanghaiTodayISO(),
): UnifiedCalendar {
  const reference = snapshotDate && snapshotDate > todayISO ? snapshotDate : todayISO;
  const windowEnd = addDaysISO(reference, 13);
  const currentMonth = reference.slice(0, 7);

  const rescheduled: UnifiedDrama[] = [];
  const timelineByDate = new Map<string, UnifiedDrama[]>();
  const monthByKey = new Map<string, UnifiedDrama[]>();
  const justLaunched: UnifiedDrama[] = [];
  const delayed: UnifiedDrama[] = [];

  for (const item of items) {
    const s = item.schedule;
    if (!s) continue;
    if (s.previousDate) rescheduled.push(item);
    if (s.status === "suspected_live") {
      justLaunched.push(item);
      continue;
    }
    if (s.status === "delayed") {
      delayed.push(item);
      continue;
    }
    if (s.status !== "upcoming") continue;
    // 快照后已到开播日：归「刚开播」，不再列进待播时间轴冒充即将开播。
    if (s.releaseDate && s.releaseDate < reference) {
      justLaunched.push(item);
      continue;
    }
    if (s.releaseDate && s.releaseDate >= reference && s.releaseDate <= windowEnd) {
      const list = timelineByDate.get(s.releaseDate) ?? [];
      list.push(item);
      timelineByDate.set(s.releaseDate, list);
    } else if (!s.releaseDate && s.expectedMonth) {
      const list = monthByKey.get(s.expectedMonth) ?? [];
      list.push(item);
      monthByKey.set(s.expectedMonth, list);
    }
  }

  const timeline: UnifiedCalendarDay[] = [...timelineByDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, dayItems]) => ({
      date,
      label: dayLabel(date),
      items: [...dayItems].sort((a, b) => a.title.localeCompare(b.title, "zh-CN")),
    }));
  const monthGroups: UnifiedCalendarMonth[] = [...monthByKey.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, monthItems]) => ({
      month,
      label: monthLabel(month),
      overdue: month < currentMonth,
      items: [...monthItems].sort((a, b) => a.title.localeCompare(b.title, "zh-CN")),
    }));
  rescheduled.sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
  justLaunched.sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
  delayed.sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
  return { rescheduled, timeline, monthGroups, justLaunched, delayed };
}

/**
 * 题材 chips：只计主网格（热门剧真人区）——与旧 dramaGenreOptions（P1-3）
 * 同一口径，只是语料从 featured 18 部换成统一 JSON 的 live_action。
 * 漫剧不进 chips（不在主网格里）；榜单条目不进 chips（只在榜单区展示）。
 */
export function unifiedGenreOptions(
  items: readonly UnifiedDrama[],
): { name: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const drama of items) {
    if (drama.format !== "live_action") continue;
    for (const g of drama.genres ?? []) counts.set(g, (counts.get(g) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "zh-CN"));
}

export type UnifiedFormatFilter = "all" | "live_action" | "comic_long";

/** 热门剧过滤：题材（无题材的剧不参与题材筛选）+ 剧名 + 形态；与旧 filterFeaturedDramas 同口径。 */
export function filterUnifiedDramas(
  items: readonly UnifiedDrama[],
  query: string,
  genre: string,
  format: UnifiedFormatFilter = "all",
): UnifiedDrama[] {
  const q = query.trim();
  return items.filter(
    (d) =>
      (format === "all" || d.format === format) &&
      (genre === "" || (d.genres ?? []).includes(genre)) &&
      dramaTitleMatches(d.title, q),
  );
}

/** 热门剧主网格排序：有榜单热度值的在前（按 metricValue 降序），其余按剧名。 */
export function sortUnifiedGrid(
  items: readonly UnifiedDrama[],
): UnifiedDrama[] {
  return [...items].sort(
    (a, b) =>
      (b.chart?.metricValue ?? 0) - (a.chart?.metricValue ?? 0) ||
      a.title.localeCompare(b.title, "zh-CN"),
  );
}

/**
 * 平台区统一数据计数：平台名（统一 JSON 里构建时已归一，如“红果”）与导航站
 * 标题（“红果短剧”）按包含关系匹配——这是展示层字符串匹配，不是第二份
 * 平台别名表（别名归一仍只在 adaptDramas.ts 里做）。
 * 返回统一 JSON 里该平台名出现过的剧数；没有的返回 0（不编）。
 */
export function countUnifiedDramasForSite(
  siteTitle: string,
  items: readonly UnifiedDrama[],
): number {
  const site = normalizeDramaTitle(siteTitle).replace(/\s+/g, "");
  if (!site) return 0;
  let count = 0;
  for (const item of items) {
    for (const platform of item.platforms ?? []) {
      const p = normalizeDramaTitle(platform).replace(/\s+/g, "");
      if (p && (site.includes(p) || p.includes(site))) {
        count += 1;
        break;
      }
    }
  }
  return count;
}

/**
 * 题材 chips 全形态计数（D2#12）：题材集与 unifiedGenreOptions 一致
 * （只含真人区出现过的题材），计数按全量（真人+漫剧）重算——chip 数字
 * 须等于点开后可见条数，只计真人会少报。
 */
export function unifiedGenreOptionsAllFormats(
  items: readonly UnifiedDrama[],
): { name: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const d of items) for (const g of d.genres ?? []) counts.set(g, (counts.get(g) ?? 0) + 1);
  return unifiedGenreOptions(items).map((o) => ({ name: o.name, count: counts.get(o.name) ?? o.count }));
}

/**
 * 混排口径（D2#12）：heat 与 search_index 量纲不同不直接比大小——按各自
 * 榜内 rank 分位归一后混排（rank 1 得分最高），无榜单条目殿后按剧名。
 */
export function sortUnifiedGridMixed(items: readonly UnifiedDrama[]): UnifiedDrama[] {
  const byType = new Map<string, number>();
  for (const d of items) {
    if (d.chart) byType.set(d.chart.metricType, Math.max(byType.get(d.chart.metricType) ?? 0, d.chart.rank));
  }
  const score = (d: UnifiedDrama) =>
    d.chart ? 1 - (d.chart.rank - 1) / Math.max(1, byType.get(d.chart.metricType) ?? 1) : -1;
  return [...items].sort((a, b) => score(b) - score(a) || a.title.localeCompare(b.title, "zh-CN"));
}

/**
 * 榜单过滤（2026-12-18 人工测试 P2）：页顶搜索此前只过滤热门剧网格，
 * 真榜单整列不动，用户搜剧名榜单毫无反应。与网格同一口径
 * （filterUnifiedDramas：剧名/题材/形态），无匹配返回空、不回退全榜。
 */
export function filterRankingDramas(
  list: readonly UnifiedDrama[],
  query: string,
  genre: string,
  format: UnifiedFormatFilter = "all",
): UnifiedDrama[] {
  return filterUnifiedDramas(list, query, genre, format);
}

export interface DramaSnapshotAge {
  /** 快照距今天数（自然日差，未来快照记 0） */
  days: number;
  /** ≥2 天视为过期：须明说不是今日榜单 */
  stale: boolean;
  label: string;
}

/**
 * 快照时效标注（2026-12-18 人工测试 P2）：快照 6 天前时页头只写日期，
 * 用户无从判断榜单已过期。按自然日算年龄并给出如实文案；日期缺失/
 * 坏格式返回 null（不编时效）。
 */
export function dramaSnapshotAge(
  snapshotDate: string | null | undefined,
  todayISO: string,
): DramaSnapshotAge | null {
  const parse = (v: string | null | undefined): number | null => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((v ?? "").trim());
    if (!m) return null;
    const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return Number.isNaN(t) ? null : t;
  };
  const snap = parse(snapshotDate);
  const today = parse(todayISO);
  if (snap === null || today === null) return null;
  const days = Math.max(0, Math.round((today - snap) / 86_400_000));
  if (days === 0) return { days, stale: false, label: `今日快照（${snapshotDate}）` };
  if (days === 1) return { days, stale: false, label: `昨日快照（${snapshotDate}）` };
  return {
    days,
    stale: true,
    label: `快照为 ${days} 天前（${snapshotDate}），已过期、不是今日榜单`,
  };
}
