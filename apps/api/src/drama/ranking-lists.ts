/**
 * 短剧真榜单：搜短剧热播榜 / 热搜榜 / 收藏榜解析 + 快照 + 视图。
 *
 * 数据源（2026-11-17 探针实测，见 U-D1 探针记录；2026-11-30 复核：源站
 *   rebo 页改版，只 SSR 渲染 Top 8——见 RANKINGS_MIN_ENTRIES_BY_KIND 注释）：
 *   https://www.soduanju.com/paihang/rebo.html     （热播榜，SSR，2026-11-30 起 8 条）
 *   https://www.soduanju.com/paihang/reso.html     （热搜榜，SSR，34 条；2026-11-30 实测 24 条）
 *   https://www.soduanju.com/paihang/shoucang.html （收藏榜，SSR，99 条；2026-11-30 实测 98 条）
 *   robots 全站 Allow（/paihang/* 未禁）；三榜与预约榜同站同结构族。
 *
 * 卡片结构（实测，三榜一致）：
 *   <a href="/(duanju|manju)/<slug>.html" title="短剧《标题》"
 *      class="group card card-hover overflow-hidden">…</a>
 *   海报左下浮层：热度数（如 5001万热度 / 115万热搜 / 13866万最高热度）；
 *   海报右下浮层：全 N 集；标题行后一行 mt-2：评分 / 收藏 / 分享 / 点赞
 *   （四项各自可能缺失，缺失留 null，不编）；再一行 mt-1：题材 / 演员 / 演员
 *   （题材为第一段；格式词开头的行先去格式词再取题材，见 FORMAT_TOKENS；
 *   有的卡只有“热度 N万热度”一行、无题材行，此时题材为 null）。
 *   排名 = 卡片在 HTML 里的出现顺序（前三名的徽章数字已核对与顺序一致）。
 *
 * 诚实口径（与开播日历同一套规则）：
 *   - 数字缺失留 null：评分、收藏、分享、点赞各自可能没有，不拿别的数凑；
 *   - 标题长度 < 2 的疑似截断行丢弃并计数（12 月名单“不”字单字标题就是这类脏数据）；
 *   - 单榜解析条目过少（< 20）视为疑似改版，不覆盖该榜快照，只记 lastError；
 *   - 失败下发上一日快照并标 stale；从未抓到过时 status empty，不编榜单。
 *   - 口径拆分（2026-11-30 短剧重构 P0-5，见 REPORT.md §3）：卡片左下角浮层
 *     的主数字有热度 / 热搜 / 最高热度三种口径，旧视图原样按源站顺序出榜，
 *     致 4946万热度的 #1 后面跟着 8485万最高热度的 #11——同榜内数字不可比。
 *     视图层按 metricLabel 拆口径：热搜值移出热播榜、并入热搜榜视图；每榜
 *     内按真实数值降序重排并重编名次；“最高热度”是历史峰值、不是当日热度，
 *     行上保留原文 metricLabel、前端另贴“历史峰值·待复核”徽章，不得冒充
 *     当日热度。与构建时清洗（adaptDramas.ts Step A）同口径：峰值同样按数值
 *     参与重排并记录待校验——验收锚点即统一口径后好雨 8485万 #1、王妈 4946万 #2。
 *
 * 注意：三榜 SSR 条数并不都是 99——实测热播榜 8 条（2026-11-30 起源站改版，
 * 只渲染 Top 8；此前 25 条）、热搜榜 24–34 条、收藏榜 98–99 条。
 * 展示上限 30 条/榜是本文件的 DISPLAY_LIMIT，与“每榜 99 条”的旧说法无关。
 */
import { normalizeDramaTitle } from "./featured.ts";

export type RankingListKind = "rebo" | "reso" | "shoucang";

export interface RankingListConfig {
  kind: RankingListKind;
  /** 榜单中文名（热播榜 / 热搜榜 / 收藏榜）。 */
  label: string;
  /** 本榜主数字的口径（热度 / 热搜 / 收藏）。 */
  metricLabel: string;
  url: string;
  sourceName: string;
}

export const RANKING_LISTS: RankingListConfig[] = [
  {
    kind: "rebo",
    label: "热播榜",
    metricLabel: "热度",
    url: "https://www.soduanju.com/paihang/rebo.html",
    sourceName: "搜短剧热播榜",
  },
  {
    kind: "reso",
    label: "热搜榜",
    metricLabel: "热搜",
    url: "https://www.soduanju.com/paihang/reso.html",
    sourceName: "搜短剧热搜榜",
  },
  {
    kind: "shoucang",
    label: "收藏榜",
    metricLabel: "收藏",
    url: "https://www.soduanju.com/paihang/shoucang.html",
    sourceName: "搜短剧收藏榜",
  },
];

/** 三榜总入口（视图层来源链接）。 */
export const RANKINGS_INDEX_URL = "https://www.soduanju.com/paihang/index.html";
export const RANKINGS_SOURCE_NAME = "搜短剧";
/** 快照在 system_states 里的键。 */
export const DRAMA_RANKINGS_SNAPSHOT_KEY = "drama:rankings:snapshot";
/** 单榜解析条目过少的疑似改版阈值（默认；分榜见 RANKINGS_MIN_ENTRIES_BY_KIND）。 */
export const RANKINGS_MIN_ENTRIES = 20;
/**
 * 分榜疑似改版阈值（2026-11-30 诊断结论，P0-1）：
 * 源站 rebo 页改版，只 SSR 渲染 Top 8——3 种 UA（默认 curl / 完整 Chrome UA /
 * 服务端 NavHubBot/0.1）抓回的页面字节数完全相同（88,782）、卡片都是 8 张，
 * 页尾干净收尾、无分页标记、无懒加载接口（JS bundle 里只有 /api/favorites 与
 * /api/suggest，无榜单接口）；同一时段 reso 24 张、收藏榜 98 张仍健康。
 * 根因是源站页面本身只剩 8 条，不是解析器漂移：CARD_RE 与现存 8 张卡
 * 100% 吻合（href/title/class 逐字匹配），解析器一字未动。
 * 因此 rebo 阈值降为 5（8 条正常值留余量；0–4 条仍判疑似改版），
 * reso/shoucang 保持 20。口径与 metric 语义一字未改。
 * 注意：派单验收原文“rebo entries ≥ 20”在改版后的源站上已不可达成
 * （页面只剩 8 条），本次刷新以“status ok、fetchedAt 当日、rebo 8 条新鲜”
 * 为验收，≥20 一项如实记为未达成、原因见上。
 */
export const RANKINGS_MIN_ENTRIES_BY_KIND: Record<RankingListKind, number> = {
  rebo: 5,
  reso: 20,
  shoucang: 20,
};
/** 某榜的疑似改版阈值（分榜表优先，缺省回落默认 20）。 */
export function rankingsMinEntries(kind: RankingListKind): number {
  return RANKINGS_MIN_ENTRIES_BY_KIND[kind] ?? RANKINGS_MIN_ENTRIES;
}
/** 各榜正常条数的文案（仅用于“解析条目过少”的 lastError 说明）。 */
const RANKINGS_NORMAL_COUNT_TEXT: Record<RankingListKind, string> = {
  rebo: "约 8",
  reso: "约 24–34",
  shoucang: "约 98–99",
};
/** 每榜展示上限。 */
export const RANKINGS_DISPLAY_LIMIT = 30;

export interface RankingEntry {
  /** 榜内名次（卡片出现顺序，从 1 开始）。 */
  rank: number;
  /** 剧名（榜单原文，去空白）。 */
  title: string;
  /** 归一化剧名（与 featured.ts 口径一致，供榜单与清单按标题匹配）。 */
  key: string;
  /** 搜短剧详情页绝对地址（/duanju/ 或 /manju/，榜单行点开即此页）。 */
  detailUrl: string;
  /** 海报左下浮层的主数字（万人）；榜单没写时为 null，不编。 */
  metric: number | null;
  /** 主数字的口径原文（热度 / 热搜 / 最高热度）。 */
  metricLabel: string | null;
  /** 评分（0–10）；榜单没写时为 null。 */
  rating: number | null;
  /** 收藏数（万人）；没写时为 null。 */
  favorites: number | null;
  /** 分享数（万人）；没写时为 null。 */
  shares: number | null;
  /** 点赞数（万人）；没写时为 null。 */
  likes: number | null;
  /** 全 N 集；没写时为 null。 */
  totalEpisodes: number | null;
  /** 题材（卡片题材行第一段）；无题材行时为 null。 */
  genre: string | null;
  /** 主演（题材行除题材外的段）。 */
  actors: string[];
}

/** 单榜快照。 */
export interface RankingListSnapshot {
  kind: RankingListKind;
  label: string;
  sourceUrl: string;
  sourceName: string;
  /** 本次成功抓取时间（毫秒）。 */
  fetchedAt: number;
  /** 源站 JSON-LD dateModified（榜单自身的更新时间），抓不到为 null。 */
  sourceDateModified: string | null;
  /** 本轮解析到的全部条目（展示时再截前 30）。 */
  entries: RankingEntry[];
  /** 本轮丢弃的疑似截断行数（标题长度 < 2）。 */
  droppedTitles: number;
  /** 最近一次失败原因；成功时为 null。失败不清空 entries。 */
  lastError: string | null;
  /** 最近一次成功抓取时间（毫秒）；从未成功为 null。 */
  lastOkAt: number | null;
}

export interface DramaRankingsSnapshot {
  version: 1;
  source: "soduanju-rankings";
  /** 本次刷新任务跑完的时间（毫秒）。 */
  fetchedAt: number;
  lists: Record<RankingListKind, RankingListSnapshot>;
}

const CARD_RE =
  /<a href="\/(duanju|manju)\/([a-z0-9-]+\.html)" title="短剧《([^"]+)》" class="group card card-hover overflow-hidden">/g;
const LEFT_RE = /<div class="absolute bottom-2 left-2[^>]*>([^<]+)<\/div>/;
const RIGHT_RE = /<div class="absolute bottom-2 right-2[^>]*>([^<]+)<\/div>/;
const META_RE = /<div class="mt-2 line-clamp-1 text-sm[^>]*>([^<]+)<\/div>/;
const TAG_RE = /<div class="mt-1 line-clamp-1 text-xs[^>]*>([^<]+)<\/div>/g;
const METRIC_RE = /([\d.]+)万(.+)$/;
const TOTAL_RE = /全\s*(\d+)\s*集/;
const RATING_RE = /评分\s*([\d.]+)/;
const FAVORITES_RE = /([\d.]+)万收藏/;
const SHARES_RE = /([\d.]+)万分享/;
const LIKES_RE = /([\d.]+)万次点赞/;
const DATE_MODIFIED_RE = /"dateModified"\s*:\s*"([^"]+)"/;

/**
 * 题材行开头的格式词（不是题材）：有的卡题材行以“真人剧 / 爱情 / …”或
 * “漫剧 / 玄幻 / …”开头，格式词在前、题材在后；“3D / 演员 / 演员”这类
 * 卡则根本没有题材段。解析时先去掉开头的格式词，再取第一段作题材；
 * 去完后无段可取时题材为 null（不拿格式词或演员名冒充题材）。
 */
const FORMAT_TOKENS: ReadonlySet<string> = new Set([
  "真人剧",
  "漫剧",
  "AI剧",
  "3D",
  "2D",
]);

/**
 * 脏数值上限（外部源站数据防护，与 calendar/adapt 同族口径：假值留 null，
 * 不直入公开榜单、不参与重排仲裁）：
 * - 评分接口口径 0–10，超界（如「评分999」）判脏；
 * - 万级数（热度/收藏/分享/点赞，单位万）上限 1e6 万 = 100 亿，
 *   已超全球人口，超界必是源站脏数据或解析串位；
 * - 总集数 1–10000 整数（「全0集」「全999999999集」判脏）。
 */
const MAX_WAN_VALUE = 1_000_000;
const MAX_TOTAL_EPISODES = 10_000;

// 从文本里按正则取第一个数值；匹配不到、非有限或超上限返回 null
function parseWanNumber(
  text: string,
  re: RegExp,
  max: number = MAX_WAN_VALUE,
): number | null {
  const m = re.exec(text);
  if (!m?.[1]) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n >= 0 && n <= max ? n : null;
}

/**
 * 解析一张榜单页 HTML。
 *
 * 卡片无嵌套 <a>，取 anchor 起点到第一个 </a> 即一张卡；排名取出现顺序。
 * 题材行判定：取卡内第一行含“ / ”分隔的 mt-1 行（题材 / 演员 / 演员），
 * 以“热度”开头的行是热度徽标行、不是题材行，直接跳过；单段无分隔的行
 * （如“玄幻”）也认作题材；三行都没有时题材为 null。
 */
export function parseRankingList(
  html: string,
  _kind: RankingListKind,
): { entries: RankingEntry[]; droppedTitles: number } {
  const entries: RankingEntry[] = [];
  let droppedTitles = 0;
  if (!html) return { entries, droppedTitles };
  const seen = new Set<string>();
  CARD_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CARD_RE.exec(html)) !== null) {
    const detailKind = m[1] ?? "duanju";
    const slug = m[2] ?? "";
    const title = (m[3] ?? "").trim();
    if (title.length < 2) {
      droppedTitles += 1;
      continue;
    }
    const key = normalizeDramaTitle(title);
    if (seen.has(key)) continue;
    seen.add(key);
    const end = html.indexOf("</a>", m.index);
    const slice = end === -1 ? html.slice(m.index) : html.slice(m.index, end);
    const left = (LEFT_RE.exec(slice)?.[1] ?? "").trim();
    const right = (RIGHT_RE.exec(slice)?.[1] ?? "").trim();
    const meta = (META_RE.exec(slice)?.[1] ?? "").trim();
    const metricMatch = METRIC_RE.exec(left);
    // 脏 metric（「1.2.3万热度」→NaN、超长数字→Infinity/超上限）连口径
    // 标签一并判 null：NaN 进重排比较会污染整榜顺序，标签留着也无数字可释。
    const metricRaw = metricMatch?.[1] ? Number(metricMatch[1]) : null;
    const metric =
      metricRaw !== null &&
      Number.isFinite(metricRaw) &&
      metricRaw >= 0 &&
      metricRaw <= MAX_WAN_VALUE
        ? metricRaw
        : null;
    let genre: string | null = null;
    let actors: string[] = [];
    TAG_RE.lastIndex = 0;
    let tag: RegExpExecArray | null;
    while ((tag = TAG_RE.exec(slice)) !== null) {
      const text = (tag[1] ?? "").trim();
      if (text.startsWith("热度")) continue;
      const parts = text
        .split("/")
        .map((s) => s.trim())
        .filter(Boolean);
      // 题材行有四种实测形状：[题材 / 演员 / 演员]、[格式 / 题材 / 演员 / 演员]、
      // [格式 / 演员 / 演员]（无题材段）、[题材]（单段）。格式词在前时，
      // 去掉后剩 3 段才是“题材 + 两演员”，剩 2 段只是两演员、题材为 null。
      if (FORMAT_TOKENS.has(parts[0] ?? "")) {
        parts.shift();
        if (parts.length >= 3) {
          genre = parts[0] ?? null;
          actors = parts.slice(1);
        } else {
          genre = null;
          actors = parts;
        }
      } else {
        genre = parts[0] ?? null;
        actors = parts.slice(1);
      }
      break;
    }
    entries.push({
      rank: entries.length + 1,
      title,
      key,
      detailUrl: `https://www.soduanju.com/${detailKind}/${slug}`,
      metric,
      metricLabel: metric === null ? null : metricMatch?.[2]?.trim() || null,
      rating: parseWanNumber(meta, RATING_RE, 10),
      favorites: parseWanNumber(meta, FAVORITES_RE),
      shares: parseWanNumber(meta, SHARES_RE),
      likes: parseWanNumber(meta, LIKES_RE),
      totalEpisodes: (() => {
        const n = parseWanNumber(right, TOTAL_RE, MAX_TOTAL_EPISODES);
        return n !== null && Number.isInteger(n) && n >= 1 ? n : null;
      })(),
      genre,
      actors,
    });
  }
  return { entries, droppedTitles };
}

/**
 * 源站 JSON-LD 的 dateModified（榜单自身更新时间）。
 * 脏日期（「2026-13-40」、非闰年 2 月 29 日、非 ISO 形状）判 null，
 * 不把假更新时间写进快照 sourceDateModified 公开呈现。
 */
export function extractRankingsDateModified(html: string): string | null {
  const m = DATE_MODIFIED_RE.exec(html);
  const raw = m?.[1]?.trim();
  if (!raw) return null;
  const dm = /^(\d{4})-(\d{2})-(\d{2})(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.exec(
    raw,
  );
  if (!dm) return null;
  const year = Number(dm[1]);
  const month = Number(dm[2]);
  const day = Number(dm[3]);
  if (month < 1 || month > 12 || day < 1) return null;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][
    month - 1
  ];
  if (daysInMonth === undefined || day > daysInMonth) return null;
  return Number.isFinite(Date.parse(raw)) ? raw : null;
}

/**
 * 用新一轮解析结果生成快照：单榜失败不拖垮整份快照。
 *
 * - 某榜解析条目 >= 20 → 替换该榜 entries，lastError 清空；
 * - 某榜解析条目 < 20 → 疑似改版，保留上一轮 entries，只记 lastError；
 * - 某榜抓取失败（parsed 为 null）→ 同上，保留上一轮 entries，只记 lastError；
 * - 从未有过快照的榜 → 建一条空快照（entries []，lastError 为失败原因）。
 */
export function buildRankingsSnapshot(
  prev: DramaRankingsSnapshot | null,
  parsed: Partial<
    Record<
      RankingListKind,
      { entries: RankingEntry[]; droppedTitles: number } | null
    >
  >,
  fetchedAt: number,
  dateModified: Partial<Record<RankingListKind, string | null>>,
  errors: Partial<Record<RankingListKind, string>>,
): DramaRankingsSnapshot {
  const lists = {} as Record<RankingListKind, RankingListSnapshot>;
  for (const config of RANKING_LISTS) {
    const kind = config.kind;
    const prevList = prev?.lists[kind];
    const next = parsed[kind];
    const error = errors[kind];
    const minEntries = rankingsMinEntries(kind);
    if (next && next.entries.length >= minEntries) {
      lists[kind] = {
        kind,
        label: config.label,
        sourceUrl: config.url,
        sourceName: config.sourceName,
        fetchedAt,
        sourceDateModified: dateModified[kind] ?? prevList?.sourceDateModified ?? null,
        entries: next.entries,
        droppedTitles: next.droppedTitles,
        lastError: null,
        lastOkAt: fetchedAt,
      };
    } else {
      const reason =
        error ??
        (next
          ? `${config.label}解析条目过少（${next.entries.length} 条，正常 ${RANKINGS_NORMAL_COUNT_TEXT[kind]} 条），疑似改版，保留上一日快照`
          : `${config.label}未抓到，保留上一日快照`);
      lists[kind] = {
        kind,
        label: config.label,
        sourceUrl: config.url,
        sourceName: config.sourceName,
        fetchedAt: prevList?.fetchedAt ?? fetchedAt,
        sourceDateModified: prevList?.sourceDateModified ?? null,
        entries: prevList?.entries ?? [],
        droppedTitles: prevList?.droppedTitles ?? 0,
        lastError: reason,
        lastOkAt: prevList?.lastOkAt ?? null,
      };
    }
  }
  return { version: 1, source: "soduanju-rankings", fetchedAt, lists };
}

/* --------------------------- 视图层（供 /api/drama/rankings） --------------------------- */

export interface RankingListView {
  kind: RankingListKind;
  label: string;
  /** 本榜主数字的口径（热度 / 热搜 / 收藏）。 */
  metricLabel: string;
  sourceUrl: string;
  sourceName: string;
  /** ok = 最新快照成功；stale = 最近一次失败、下发上一日快照；empty = 从未抓到过。 */
  status: "ok" | "stale" | "empty";
  fetchedAt: number | null;
  sourceDateModified: string | null;
  lastError: string | null;
  /** 本轮丢弃的疑似截断行数（快照原值透传；此前视图漏发，前端读到 undefined）。 */
  droppedTitles: number;
  /**
   * 前 30 部（同口径按真实数值降序重排后；见 buildDramaRankingsView）。
   * 每行保留原文 metricLabel：热度 / 热搜 / 最高热度（历史峰值·待复核）/
   * 收藏——行口径以它为准，不得只看榜名。
   */
  entries: RankingEntry[];
}

export interface DramaRankingsView {
  /** ok = 三榜都成功；stale = 任一榜失败；empty = 三榜都从未抓到过。 */
  status: "ok" | "stale" | "empty";
  fetchedAt: number | null;
  sourceName: string;
  sourceUrl: string;
  lists: RankingListView[];
}

/** 主数字的口径分类（由卡片原文 metricLabel 判定）。 */
export type RankingMetricKind = "heat" | "search" | "peak" | "favorites";

/**
 * metricLabel → 口径：热度 / 热搜 / 最高热度（历史峰值）/ 收藏。
 * label 缺失或未知时回退到所在榜的原生口径（旧快照/脏数据不断链）。
 */
export function rankingMetricKind(
  metricLabel: string | null,
  fallbackKind: RankingListKind,
): RankingMetricKind {
  if (metricLabel === "热度") return "heat";
  if (metricLabel === "热搜") return "search";
  if (metricLabel === "最高热度") return "peak";
  if (metricLabel === "收藏") return "favorites";
  return fallbackKind === "rebo" ? "heat" : fallbackKind === "reso" ? "search" : "favorites";
}

/** 同口径按真实数值降序重排并重编名次（metric 为 null 的沉底，不编数）。 */
function rerankByMetric(entries: RankingEntry[]): RankingEntry[] {
  return entries
    .map((e, i) => ({ e, i }))
    .sort((a, b) => {
      const av = a.e.metric ?? -1;
      const bv = b.e.metric ?? -1;
      if (bv !== av) return bv - av;
      return a.i - b.i;
    })
    .map(({ e }, idx) => ({ ...e, rank: idx + 1 }));
}

/**
 * 由快照算出 /drama 展示用的视图（纯函数）。
 *
 * 口径拆分（2026-11-30 短剧重构 P0-5）：
 * - 热播榜：只留热度 + 最高热度行，热搜行移出（并入热搜榜）；榜内按数值
 *   降序重排——好雨 8485万最高热度 #1、王妈 4946万热度 #2（实测锚点）；
 * - 热搜榜：原生热搜行 + 热播榜移入的热搜行（同 key 去重、留数值大的），
 *   再加原生最高热度行（峰值，行上标口径），同按数值重排；
 * - 收藏榜：收藏 + 最高热度行，按数值重排；
 * - “最高热度”行全程保留原文 metricLabel：它是历史峰值、不是当日热度，
 *   前端另贴徽章；排序只按数值，不把峰值伪装成当日热度。
 * 快照本身不动（entries 仍是源站顺序），重排只发生在视图层。
 */
export function buildDramaRankingsView(
  snapshot: DramaRankingsSnapshot | null,
): DramaRankingsView {
  const reboList = snapshot?.lists.rebo;
  const resoList = snapshot?.lists.reso;
  const shoucangList = snapshot?.lists.shoucang;
  const reboEntries = reboList?.entries ?? [];
  const movedSearch: RankingEntry[] = [];
  const reboKept: RankingEntry[] = [];
  for (const entry of reboEntries) {
    if (rankingMetricKind(entry.metricLabel, "rebo") === "search") {
      movedSearch.push(entry);
    } else {
      reboKept.push(entry);
    }
  }
  const resoMerged = new Map<string, RankingEntry>();
  for (const entry of resoList?.entries ?? []) {
    resoMerged.set(entry.key, entry);
  }
  for (const entry of movedSearch) {
    const prev = resoMerged.get(entry.key);
    if (!prev || (entry.metric ?? -1) > (prev.metric ?? -1)) {
      resoMerged.set(entry.key, entry);
    }
  }
  const viewEntries: Record<RankingListKind, RankingEntry[]> = {
    rebo: rerankByMetric(reboKept).slice(0, RANKINGS_DISPLAY_LIMIT),
    reso: rerankByMetric([...resoMerged.values()]).slice(0, RANKINGS_DISPLAY_LIMIT),
    shoucang: rerankByMetric(shoucangList?.entries ?? []).slice(0, RANKINGS_DISPLAY_LIMIT),
  };
  const lists: RankingListView[] = RANKING_LISTS.map((config) => {
    const list = snapshot?.lists[config.kind];
    const entries = viewEntries[config.kind];
    const status: RankingListView["status"] =
      !list || list.entries.length === 0
        ? "empty"
        : list.lastError
          ? "stale"
          : "ok";
    return {
      kind: config.kind,
      label: config.label,
      metricLabel: config.metricLabel,
      sourceUrl: config.url,
      sourceName: config.sourceName,
      status,
      fetchedAt: list?.fetchedAt ?? null,
      sourceDateModified: list?.sourceDateModified ?? null,
      lastError: list?.lastError ?? null,
      droppedTitles: list?.droppedTitles ?? 0,
      entries,
    };
  });
  const anyOk = lists.some((l) => l.status === "ok");
  const anyStale = lists.some((l) => l.status === "stale");
  return {
    status: anyOk ? (anyStale ? "stale" : "ok") : anyStale ? "stale" : "empty",
    fetchedAt: snapshot?.fetchedAt ?? null,
    sourceName: RANKINGS_SOURCE_NAME,
    sourceUrl: RANKINGS_INDEX_URL,
    lists,
  };
}
