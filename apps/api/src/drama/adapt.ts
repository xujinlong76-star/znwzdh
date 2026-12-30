/**
 * 短剧三路数据适配与清洗（统一快照的唯一清洗源）。
 *
 * 原实现位于 scripts/adaptDramas.ts；M1 把核心管线移入 API 运行时，
 * 让 drama_unified_refresh 每日任务与离线 CLI 共用同一份字典与清洗
 * 逻辑（GENRE_ALIAS_MAP / PLATFORM_ALIAS_MAP 仍只有这一份实现，
 * 前端与脚本不得自带副本）。scripts/adaptDramas.ts 只保留 CLI 入口
 * 并再导出本模块符号，兼容既有单测导入路径。
 *
 * 输入字段映射口径（真实字段为准）：
 *  - charts：metric（万）+ metricLabel 由 raw-inputs 合成 metricText；
 *    榜单无平台/收费字段，缺失记审计，不得猜平台、不得编收费。
 *  - calendar：视图 days/monthPending/expired/delayed/recentChanges/
 *    recentlyDropped 由 raw-inputs 映射为 upcoming/rescheduled/
 *    justLaunched。
 *  - hot：drama-featured.json 的 title/platformTitle/genres/
 *    episodesKnown/totalEpisodes/url；无收费字段，缺收费记审计。
 *
 * 跨年规则：滑动窗口——滞后 1~2 个月算当年超期转 delayed，滞后超
 * 2 个月算次年远期；与 calendar.ts 的 resolveYear 同一规则。
 */
import crypto from "node:crypto";
/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}
// ============================================================================
// 1. 目标统一模型
// ============================================================================

export type DramaFormat = 'live_action' | 'comic_long';
export type MonetizationType = 'ad_free' | 'freemium' | 'vip' | 'unknown';

export interface Drama {
  id: string;
  title: string;
  normalizedBaseTitle: string;
  season: number;
  format: DramaFormat;
  totalEpisodes?: number;
  platforms: string[];
  monetization: MonetizationType;
  genres: string[];
  chart?: {
    rank: number;
    metricType: 'heat' | 'search_index';
    metricValue: number;
    /**
     * 历史峰值标记（2026-11-30 E 线）：原始 metric 文本含“最高热度”时为 true——
     * 该行数字是历史峰值、不是当日热度；前端据此贴「历史峰值·待复核」徽章。
     * 非峰值行不写该字段（与 favorites/likes 的缺失省略口径一致）。
     */
    isPeakMetric?: boolean;
    /** 收藏数，万单位（榜单原值直传，与 metricValue 的绝对值口径不同，展示侧补「万」）。 */
    favorites?: number;
    /** 点赞数，万单位（同 favorites）。 */
    likes?: number;
  };
  schedule?: {
    status: 'upcoming' | 'delayed' | 'suspected_live' | 'released';
    releaseDate?: string; // YYYY-MM-DD
    expectedMonth?: string; // YYYY-MM
    previousDate?: string;
    leftReserveListAt?: string;
  };
  externalUrl?: string;
}

// ============================================================================
// 2. 三路原始 JSON 结构定义（按常见字段容错设计）
// ============================================================================

export interface RawChartItem {
  rank?: number;
  title: string;
  metricText?: string; // 如 "4946万热度" / "8485万最高热度" / "120万热搜值"
  metricValue?: number;
  metricType?: 'heat' | 'search_index';
  favorites?: string | number;
  likes?: string | number;
  episodes?: string | number; // 如 "全80集" 或 80
  platforms?: string[] | string;
  monetization?: string;
  genres?: string[];
  url?: string;
}

export interface RawCalendarItem {
  title: string;
  releaseDate?: string; // 如 "2026-12-05" 或 "12月5日"
  expectedText?: string; // 如 "预计3月上线" / "预计10月上线"
  previousDate?: string; // 改档前的原定日期
  leftReserveListAt?: string; // 退出预约榜时间
  platforms?: string[] | string;
  url?: string;
}

export interface RawCalendarPayload {
  upcoming?: RawCalendarItem[];
  rescheduled?: RawCalendarItem[];
  justLaunched?: RawCalendarItem[]; // 原“近7天退出预约榜/刚开播”
}

export interface RawHotItem {
  title: string;
  platforms?: string[] | string;
  monetization?: string;
  genres?: string[];
  episodes?: string | number;
  url?: string;
}

// ============================================================================
// 3. 清洗报告结构
// ============================================================================

export interface CleaningReport {
  generatedAt: string;
  todayISO: string;
  summary: {
    rawCounts: { charts: number; calendar: number; hot: number };
    unifiedTotal: number;
    liveActionCount: number;
    comicLongCount: number;
    duplicatesMerged: number;
    sequelLinkedCount: number;
  };
  anomalies: {
    duplicates: Array<{ key: string; titles: string[]; sources: string[] }>;
    chartMetricSplits: Array<{ title: string; rawMetric: string; assignedTo: string; note: string }>;
    farFutureIntercepted: Array<{ title: string; targetMonth: string; reason: string }>;
    scheduleConflicts: Array<{ title: string; resolution: string }>;
    expiredMovedToDelayed: Array<{ title: string; expectedMonth: string }>;
    reclassifiedToComicLong: Array<{ title: string; reason: string }>;
  };
  dataQualityAudit: {
    missingPlatformsCount: number;
    missingMonetizationCount: number;
    missingGenresCount: number;
    genreCounts: Record<string, number>;
  };
}

// ============================================================================
// 4. 字典与基础解析工具（唯一实现，前端不得自带副本）
// ============================================================================



export const GENRE_ALIAS_MAP: Record<string, string> = {
  恋爱: '爱情',
  甜宠: '爱情',
  言情: '爱情',
  家族: '豪门家族',
  豪门: '豪门家族',
  家庭: '家庭伦理',
  亲情: '家庭伦理',
  古装: '古风',
  重生: '穿越重生',
  穿越: '穿越重生',
};

export const PLATFORM_ALIAS_MAP: Record<string, string> = {
  红果短剧: '红果',
  红果免费短剧: '红果',
  抖音短剧: '抖音',
  快手短剧: '快手',
  快手星芒: '快手',
  腾讯微短剧: '腾讯视频',
  爱奇艺微短剧: '爱奇艺',
  优酷短剧: '优酷',
};

const CN_NUM_MAP: Record<string, string> = {
  一: '1', 二: '2', 三: '3', 四: '4', 五: '5', 六: '6', 七: '7', 八: '8', 九: '9',
};

function makeStableId(canonicalKey: string): string {
  const digest = crypto.createHash('sha1').update(canonicalKey).digest('hex').slice(0, 10);
  return `dr_${digest}`;
}

export function parseSeriesIdentity(rawTitle: string): {
  baseTitle: string;
  season: number;
  canonicalKey: string;
} {
  const cleaned = rawTitle.trim().replace(/[《》\s·:：\-—]/g, '');
  const cnSeason = cleaned.match(/第([一二三四五六七八九\d]+)季$/);
  if (cnSeason) {
    const seasonRaw = cnSeason[1] ?? '';
    const num = Number(CN_NUM_MAP[seasonRaw] ?? seasonRaw) || 1;
    const baseTitle = cleaned.replace(/第[一二三四五六七八九\d]+季$/, '');
    return { baseTitle, season: num, canonicalKey: `${baseTitle}#S${num}` };
  }
  const tailDigit = cleaned.match(/(\d+)$/);
  if (tailDigit && Number(tailDigit[1]) >= 2 && Number(tailDigit[1]) <= 9) {
    const num = Number(tailDigit[1]);
    const baseTitle = cleaned.replace(/\d+$/, '');
    return { baseTitle, season: num, canonicalKey: `${baseTitle}#S${num}` };
  }
  return { baseTitle: cleaned, season: 1, canonicalKey: `${cleaned}#S1` };
}

function parseChineseNumber(input?: string | number): number | undefined {
  if (typeof input === 'number' && Number.isFinite(input)) return Math.round(input);
  if (!input) return undefined;
  const str = String(input).replace(/,/g, '').trim();
  const match = str.match(/(\d+(?:\.\d+)?)\s*([万亿wW])?/);
  if (!match) return undefined;
  const num = parseFloat(match[1] ?? '');
  const unit = match[2];
  if (unit === '亿') return Math.round(num * 1e8);
  if (unit === '万' || unit === 'w' || unit === 'W') return Math.round(num * 1e4);
  return Math.round(num);
}

function parseEpisodes(input?: string | number): number | undefined {
  if (typeof input === 'number' && input > 0) return Math.round(input);
  if (!input) return undefined;
  const match = String(input).match(/(\d+)\s*集?/);
  return match ? Number(match[1]) : undefined;
}

function normalizePlatforms(input?: string[] | string): string[] {
  if (!input) return [];
  const rawArr = Array.isArray(input) ? input : input.split(/[/、,，\s]+/);
  return Array.from(
    new Set(
      rawArr
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => (Object.hasOwn(PLATFORM_ALIAS_MAP, s) ? PLATFORM_ALIAS_MAP[s]! : s))
    )
  );
}

function normalizeGenres(input?: string[]): string[] {
  if (!input) return [];
  return Array.from(
    new Set(
      input
        .map((g) => g.trim())
        .filter(Boolean)
        .map((g) => (Object.hasOwn(GENRE_ALIAS_MAP, g) ? GENRE_ALIAS_MAP[g]! : g))
    )
  );
}

function parseMonetization(raw?: string): MonetizationType {
  if (!raw) return 'unknown';
  if (/广告|免费/.test(raw) && !/后付费|前\d+集/.test(raw)) return 'ad_free';
  if (/付费|解锁|充值|前\d+集/.test(raw)) return 'freemium';
  if (/会员|VIP/i.test(raw)) return 'vip';
  return 'unknown';
}

/**
 * 解析日期或预期月份，支持缺年份中文文本的跨年滑动窗口推断
 * 例如当前 2026-11：
 * - "预计10月上线" -> 滞后 1 个月，视为 2026-10（将触发超期转延期）
 * - "预计3月上线"  -> 滞后 8 个月，视为 2027-03（次年远期）
 * 与 apps/api/src/drama/calendar.ts 的 resolveYear 同一规则。
 */
/** 真实月份校验：外部脏数据 13 月 / 0 月不得直入 expectedMonth 污染仲裁。 */
function isValidMonth(month: number): boolean {
  return Number.isInteger(month) && month >= 1 && month <= 12;
}

/** 真实日期校验（含闰年）：2 月 31 日这类假日期不得直入 releaseDate。 */
function isValidDay(year: number, month: number, day: number): boolean {
  if (!isValidMonth(month) || !Number.isInteger(day) || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= (daysInMonth[month - 1] ?? 0);
}

/** previousDate / leftReserveListAt 只放行合法 ISO 日期，脏值降为缺失不透传。 */
function normalizeIsoDate(raw: string | undefined): string | undefined {
  const iso = raw?.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!iso) return undefined;
  const year = Number(iso[1]);
  const month = Number(iso[2]);
  const day = Number(iso[3]);
  if (!isValidDay(year, month, day)) return undefined;
  return `${iso[1]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function parseScheduleTime(
  releaseDateRaw: string | undefined,
  expectedText: string | undefined,
  todayISO: string
): { releaseDate?: string; expectedMonth?: string } {
  const curYear = Number(todayISO.slice(0, 4));
  const curMonth = Number(todayISO.slice(5, 7));

  const inferYear = (targetMonth: number): number => {
    const diff = targetMonth - curMonth;
    // 落后超过 2 个月（如 11 月看到 3 月）判定为明年；落后 1~2 个月判定为当年超期
    return diff < -2 ? curYear + 1 : curYear;
  };

  if (releaseDateRaw) {
    const iso = releaseDateRaw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (iso) {
      const year = Number(iso[1]);
      const month = Number(iso[2]);
      const day = Number(iso[3]);
      // 非法月整体降 unknown；合法月非法日只降到月，不编造具体日期
      if (!isValidMonth(month)) return {};
      const m = String(month).padStart(2, '0');
      if (!isValidDay(year, month, day)) return { expectedMonth: `${iso[1]}-${m}` };
      const d = String(day).padStart(2, '0');
      return { releaseDate: `${iso[1]}-${m}-${d}`, expectedMonth: `${iso[1]}-${m}` };
    }
    const cnDay = releaseDateRaw.match(/(\d{1,2})月(\d{1,2})[日号]?/);
    if (cnDay) {
      const mNum = Number(cnDay[1]);
      const day = Number(cnDay[2]);
      if (!isValidMonth(mNum)) return {};
      const y = inferYear(mNum);
      const m = String(mNum).padStart(2, '0');
      if (!isValidDay(y, mNum, day)) return { expectedMonth: `${y}-${m}` };
      const d = String(day).padStart(2, '0');
      return { releaseDate: `${y}-${m}-${d}`, expectedMonth: `${y}-${m}` };
    }
  }

  const text = `${releaseDateRaw ?? ''} ${expectedText ?? ''}`;
  const ym = text.match(/(\d{4})[-年/.](\d{1,2})/);
  if (ym) {
    const month = Number(ym[2]);
    if (!isValidMonth(month)) return {};
    return { expectedMonth: `${ym[1]}-${String(month).padStart(2, '0')}` };
  }
  const mOnly = text.match(/(\d{1,2})月/);
  if (mOnly) {
    const mNum = Number(mOnly[1]);
    if (!isValidMonth(mNum)) return {};
    const y = inferYear(mNum);
    return { expectedMonth: `${y}-${String(mNum).padStart(2, '0')}` };
  }

  return {};
}

// ============================================================================
// 5. 核心适配与清洗管线
// ============================================================================

export function adaptAndCleanDramas(params: {
  charts: RawChartItem[];
  calendar: RawCalendarPayload;
  hot: RawHotItem[];
  todayISO: string;
}): { dramas: Drama[]; report: CleaningReport } {
  const { charts, calendar, hot, todayISO } = params;
  const currentMonth = todayISO.slice(0, 7);

  const entityMap = new Map<string, Drama>();
  const sourceTracker = new Map<string, { titles: Set<string>; sources: string[] }>();

  const anomalies: CleaningReport['anomalies'] = {
    duplicates: [],
    chartMetricSplits: [],
    farFutureIntercepted: [],
    scheduleConflicts: [],
    expiredMovedToDelayed: [],
    reclassifiedToComicLong: [],
  };

  const getOrCreate = (rawTitle: string, sourceTag: string): Drama => {
    const { baseTitle, season, canonicalKey } = parseSeriesIdentity(rawTitle);
    const tracker = sourceTracker.get(canonicalKey) ?? {
      titles: new Set<string>(),
      sources: [],
    };
    tracker.titles.add(rawTitle.trim());
    tracker.sources.push(sourceTag);
    sourceTracker.set(canonicalKey, tracker);

    const existing = entityMap.get(canonicalKey);
    if (existing) {
      // 优先保留更完整规范的展示标题（如不含多余空格、字数更清晰）
      if (rawTitle.trim().length > existing.title.length && !existing.chart) {
        existing.title = rawTitle.trim();
      }
      return existing;
    }

    const created: Drama = {
      id: makeStableId(canonicalKey),
      title: rawTitle.trim(),
      normalizedBaseTitle: baseTitle,
      season,
      format: 'live_action',
      platforms: [],
      monetization: 'unknown',
      genres: [],
    };
    entityMap.set(canonicalKey, created);
    return created;
  };

  const mergeCommonFields = (
    target: Drama,
    fields: {
      platforms?: string[] | string;
      genres?: string[];
      episodes?: string | number;
      monetization?: string;
      url?: string;
    }
  ) => {
    const nextPlatforms = normalizePlatforms(fields.platforms);
    if (nextPlatforms.length) {
      target.platforms = Array.from(new Set([...target.platforms, ...nextPlatforms]));
    }
    const nextGenres = normalizeGenres(fields.genres);
    if (nextGenres.length) {
      target.genres = Array.from(new Set([...target.genres, ...nextGenres]));
    }
    const ep = parseEpisodes(fields.episodes);
    if (ep && (!target.totalEpisodes || ep > target.totalEpisodes)) {
      target.totalEpisodes = ep;
    }
    const mon = parseMonetization(fields.monetization);
    if (target.monetization === 'unknown' && mon !== 'unknown') {
      target.monetization = mon;
    }
    if (!target.externalUrl && fields.url) {
      target.externalUrl = fields.url;
    }
  };

  // --- Step A: 导入热播榜（单口径拆分） ---
  for (const item of charts) {
    if (!item.title?.trim()) continue;
    const drama = getOrCreate(item.title, 'charts');
    mergeCommonFields(drama, item);

    const rawMetric = item.metricText ?? '';
    const inferredMetricType: 'heat' | 'search_index' =
      item.metricType ?? (/热搜/.test(rawMetric) ? 'search_index' : 'heat');
    const metricValue = item.metricValue ?? parseChineseNumber(rawMetric) ?? 0;
    // 峰值识别与口径拆分同一正则、同一行：原始 metric 文本含“最高热度”
    // 即历史峰值（2026-11-30 E 线）。标记跟随最终落库的 chart 行——
    // 同一剧名跨榜重复时后一行覆盖 chart，isPeakMetric 随之覆写，
    // 徽章永远只描述该行数字本身的口径，不跨行继承。
    const isPeakMetric = /最高热度/.test(rawMetric);

    if (/热搜/.test(rawMetric)) {
      anomalies.chartMetricSplits.push({
        title: drama.title,
        rawMetric,
        assignedTo: 'search_index',
        note: '从热播榜自动拆入热搜榜，避免口径混排',
      });
    } else if (isPeakMetric) {
      anomalies.chartMetricSplits.push({
        title: drama.title,
        rawMetric,
        assignedTo: 'heat',
        note: '原始字段为历史最高热度而非实时热度，已按数值重排并记录待校验',
      });
    }

    drama.chart = {
      rank: item.rank ?? 999,
      metricType: inferredMetricType,
      metricValue,
      isPeakMetric: isPeakMetric || undefined,
      favorites: parseChineseNumber(item.favorites),
      likes: parseChineseNumber(item.likes),
    };
  }

  // --- Step B: 导入热门剧（补充平台、收费、集数与题材） ---
  for (const item of hot) {
    if (!item.title?.trim()) continue;
    const drama = getOrCreate(item.title, 'hot');
    mergeCommonFields(drama, item);
  }

  // --- Step C: 导入开播日历（改档 -> 待播 -> 退榜/刚开播） ---
  const applyUpcomingOrRescheduled = (item: RawCalendarItem, sourceTag: string) => {
    if (!item.title?.trim()) return;
    const drama = getOrCreate(item.title, sourceTag);
    mergeCommonFields(drama, item);

    const { releaseDate, expectedMonth } = parseScheduleTime(
      item.releaseDate,
      item.expectedText,
      todayISO
    );

    const isExpired =
      (releaseDate && releaseDate < todayISO) ||
      (!releaseDate && expectedMonth && expectedMonth < currentMonth);

    const status: NonNullable<Drama['schedule']>['status'] = isExpired
      ? 'delayed'
      : 'upcoming';

    if (isExpired && expectedMonth) {
      anomalies.expiredMovedToDelayed.push({
        title: drama.title,
        expectedMonth,
      });
    }

    drama.schedule = {
      ...drama.schedule,
      status,
      releaseDate: releaseDate ?? drama.schedule?.releaseDate,
      expectedMonth: expectedMonth ?? drama.schedule?.expectedMonth,
      previousDate: normalizeIsoDate(item.previousDate) ?? drama.schedule?.previousDate,
    };
  };

  for (const item of calendar.rescheduled ?? []) {
    applyUpcomingOrRescheduled(item, 'calendar:rescheduled');
  }
  for (const item of calendar.upcoming ?? []) {
    applyUpcomingOrRescheduled(item, 'calendar:upcoming');
  }

  // 处理“近 7 天退出预约榜 / 原刚开播”板块（加冲突仲裁 + 远期闸门）
  for (const item of calendar.justLaunched ?? []) {
    if (!item.title?.trim()) continue;
    const drama = getOrCreate(item.title, 'calendar:justLaunched');
    mergeCommonFields(drama, item);

    const parsed = parseScheduleTime(item.releaseDate, item.expectedText, todayISO);
    const targetMonth =
      parsed.expectedMonth ?? drama.schedule?.expectedMonth;

    // 规则 1：若同时在待播日历中且拥有未来明确档期，拒绝覆盖为“疑似上线”
    if (drama.schedule?.status === 'upcoming') {
      anomalies.scheduleConflicts.push({
        title: drama.title,
        resolution: '同时出现在待播日历与退榜列表，保留待播状态并记录退榜时间',
      });
      drama.schedule.leftReserveListAt = normalizeIsoDate(item.leftReserveListAt);
      continue;
    }

    // 规则 2：远期过滤闸门（原定档期在当前月之后的远期剧，不得标为疑似上线）
    if (targetMonth && targetMonth > currentMonth) {
      anomalies.farFutureIntercepted.push({
        title: drama.title,
        targetMonth,
        reason: `原定 ${targetMonth} 上线，晚于当前月份 ${currentMonth}，拦截并回退为待播`,
      });
      drama.schedule = {
        status: 'upcoming',
        releaseDate: parsed.releaseDate,
        expectedMonth: targetMonth,
        leftReserveListAt: normalizeIsoDate(item.leftReserveListAt),
      };
      continue;
    }

    drama.schedule = {
      status: 'suspected_live',
      releaseDate: parsed.releaseDate,
      expectedMonth: targetMonth,
      leftReserveListAt: normalizeIsoDate(item.leftReserveListAt) ?? todayISO,
    };
  }

  // --- Step D: 全局后处理（漫剧分流、单口径榜单重排、去重统计、质量审计） ---
  const dramas = Array.from(entityMap.values());

  // 1. 形态校验：超过 150 集或 URL/标题含漫剧特征，自动归类 comic_long
  // （夹具口径。真实数据分流另按 P1-4 校准：以 /manju/ URL + 源站形态为准、
  //  集数只作辅助信号——>150 集会划走热门剧 7/18 含疑似真人长剧，见 REPORT §6。）
  for (const d of dramas) {
    const isLongEp = (d.totalEpisodes ?? 0) > 150;
    const isComicHint =
      /\/manju\/|动态漫|漫剧/i.test(`${d.externalUrl ?? ''} ${d.title}`);
    if (isLongEp || isComicHint) {
      d.format = 'comic_long';
      anomalies.reclassifiedToComicLong.push({
        title: d.title,
        reason: isLongEp ? `总集数 ${d.totalEpisodes} 超过 150 集` : 'URL 或标题命中漫剧特征',
      });
    }
  }

  // 2. 榜单单口径内部按 metricValue 降序重排，消灭“高热度反排后面”穿帮
  for (const metricType of ['heat', 'search_index'] as const) {
    const bucket = dramas
      .filter((d) => d.chart?.metricType === metricType)
      .sort((a, b) => (b.chart!.metricValue || 0) - (a.chart!.metricValue || 0));
    bucket.forEach((d, idx) => {
      d.chart!.rank = idx + 1;
    });
  }

  // 3. 统计同源/跨源去重记录
  let duplicatesMerged = 0;
  for (const [key, info] of sourceTracker.entries()) {
    if (info.sources.length > 1) {
      duplicatesMerged += info.sources.length - 1;
      // 仅将“同一来源内重复”或“标题写法不同被合并”写入异常明细
      const uniqueSourceCount = new Set(info.sources).size;
      if (uniqueSourceCount < info.sources.length || info.titles.size > 1) {
        anomalies.duplicates.push({
          key,
          titles: Array.from(info.titles),
          sources: info.sources,
        });
      }
    }
  }

  // 4. 续季关联统计 & 题材计数 & 缺漏审计
  const baseWithS1 = new Set(dramas.filter((d) => d.season === 1).map((d) => d.normalizedBaseTitle));
  const sequelLinkedCount = dramas.filter(
    (d) => d.season > 1 && baseWithS1.has(d.normalizedBaseTitle)
  ).length;

  const genreCounts: Record<string, number> = {};
  let missingPlatformsCount = 0;
  let missingMonetizationCount = 0;
  let missingGenresCount = 0;

  for (const d of dramas) {
    if (d.platforms.length === 0) missingPlatformsCount++;
    if (d.monetization === 'unknown') missingMonetizationCount++;
    if (d.genres.length === 0) missingGenresCount++;
    for (const g of d.genres) {
      setOwnRecordValue(genreCounts, g, ((Object.hasOwn(genreCounts, g) ? genreCounts[g] : undefined) ?? 0) + 1);
    }
  }

  const calendarRawCount =
    (calendar.upcoming?.length ?? 0) +
    (calendar.rescheduled?.length ?? 0) +
    (calendar.justLaunched?.length ?? 0);

  const report: CleaningReport = {
    generatedAt: new Date().toISOString(),
    todayISO,
    summary: {
      rawCounts: { charts: charts.length, calendar: calendarRawCount, hot: hot.length },
      unifiedTotal: dramas.length,
      liveActionCount: dramas.filter((d) => d.format === 'live_action').length,
      comicLongCount: dramas.filter((d) => d.format === 'comic_long').length,
      duplicatesMerged,
      sequelLinkedCount,
    },
    anomalies,
    dataQualityAudit: {
      missingPlatformsCount,
      missingMonetizationCount,
      missingGenresCount,
      genreCounts,
    },
  };

  return { dramas, report };
}
