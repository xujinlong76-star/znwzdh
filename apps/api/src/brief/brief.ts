/**
 * 小猫猫每日简报：按天组版并落库（公共版），在追提醒按用户现算。
 *
 * 数据诚实口径（本模块的立身之本）：
 * - 热榜精选只来自 hotlist 缓存管道的真实抓取（标题/链接/热度/来源/时间
 *   全量透传），缓存里没有的源不出现、过期的如实带 fetchedAt；
 * - 站内「新收录」只来自 sites 真实 created_at：今天真有新增才标
 *   「今日新收录」，没有就标「最近收录」并带每站的收录日期，不冒充今日；
 * - 站内热度**不进简报**：trend_score 是近 7 天点击/收藏重算，没有
 *   「今日」口径，硬塞进来就是编造——简报只用上面两类真实素材；
 * - 小猫猫开场白由 AI 模型生成时必须锚定当天真实条目（校验见
 *   anchoredOpening），不达标就丢弃、用模板句，绝不让模型编条目。
 */
import { dedupeRankedSites } from "@navhub/core";
import type { AppContext } from "../context.ts";
import { invokeLlmGateway } from "../llm-gateway.ts";
import { HOTLIST_SOURCES } from "../hotlist/sources.ts";
import { isReservedWatchKey, normalizeDramaTitle } from "../drama/featured.ts";
import {
  DRAMA_CALENDAR_SNAPSHOT_KEY,
  type DramaCalendarSnapshot,
} from "../drama/calendar.ts";
import type { WatchEntryRecord } from "@navhub/store";

/** 简报与热榜的「今天」统一按 Asia/Shanghai 算（本站用户都在国内时区） */
export const BRIEF_TIME_ZONE = "Asia/Shanghai";

const datePartsFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: BRIEF_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** epoch ms → Asia/Shanghai 的 YYYY-MM-DD */
export function briefDateKey(ts: number): string {
  return datePartsFmt.format(new Date(ts));
}

/** 当天 05:00（Asia/Shanghai，UTC+8、无夏令时）的 epoch ms。 */
export function briefRegenerateCutoffMs(date: string): number {
  const parts = date.split("-").map(Number);
  const y = parts[0] ?? 1970;
  const m = parts[1] ?? 1;
  const d = parts[2] ?? 1;
  return Date.UTC(y, m - 1, d, 5 - 8, 0, 0, 0);
}

/** 某个 Shanghai 日期键的星期（0=周日）：用 UTC 构造该日历日再取 getUTCDay，避免服务器时区干扰 */
function weekdayOfDateKey(dateKey: string): number {
  const parts = dateKey.split("-").map(Number);
  const y = parts[0] ?? 1970;
  const m = parts[1] ?? 1;
  const d = parts[2] ?? 1;
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/* ------------------------------ 在追提醒 ------------------------------ */

/**
 * isReminderDue 的服务端移植：与前端 lib/watchlist.ts 同一判定，
 * 差别只有时区——前端用浏览器本地日期，服务端统一 Asia/Shanghai。
 * 它只断言「按用户标注的节奏，今天是更新日」，不断言平台真更新了。
 */
export function isWatchReminderDue(entry: WatchEntryRecord, now: Date): boolean {
  // 预约态永不到期：还没开播，没有“更新日”可催；开播日提醒走
  // premieringToday（按开播日历现算），不在这里混进待看区。
  if (isReservedWatchKey(entry.key, entry.platformSiteId)) return false;
  if (!entry.remind) return false;
  const cadence = entry.cadence;
  const today = briefDateKey(now.getTime());
  const isCadenceDay =
    cadence.kind === "daily"
      ? true
      : cadence.kind === "weekly"
        ? cadence.weekdays.includes(weekdayOfDateKey(today))
        : false;
  if (!isCadenceDay) return false;
  if (entry.dismissedOn === today) return false;
  if (briefDateKey(entry.lastProgressAt) >= today) return false;
  if (briefDateKey(entry.createdAt) > today) return false;
  return true;
}

export interface BriefWatchItem {
  key: string;
  title: string;
  platformTitle: string;
  playUrl: string;
  episode: number;
  priority: "high" | "normal";
  /** 预约态开播日提醒才带：预计开播日（YYYY-MM-DD，上海时区）。 */
  premiereDate?: string | null;
  /** 预约态才为 true：平台待确认，无播放页（playUrl 为空）。 */
  reserved?: boolean;
}

export interface BriefWatchSection {
  /** 到更新日、今天还没看 */
  due: BriefWatchItem[];
  /** 节奏未标注：只给「去看看」的诚实入口，不说更新了 */
  check: BriefWatchItem[];
  /**
   * 今天开播（U-377）：预约态条目里预计开播日就是今天的。
   * 开播日按开播日历快照现算（预约榜的预计日期，以官方为准），
   * 快照读不到时本区为空，不编日期、不把预约条目塞进 due/check。
   */
  premieringToday: BriefWatchItem[];
}

/**
 * 组装某用户的追剧提醒分区：到期提醒、节奏未标注的待查看、今天开播的预约；预约态只进开播分区。
 * @param ctx 应用上下文
 * @param userId 用户 id
 * @param now 当前时间（用于判定到期与今天开播）
 * @returns due / check / premieringToday 三区条目
 */
export async function watchSectionForUser(ctx: AppContext, userId: string, now: Date): Promise<BriefWatchSection> {
  const entries = await ctx.repo.listWatchEntries(userId);
  const due: BriefWatchItem[] = [];
  const check: BriefWatchItem[] = [];
  const premieringToday: BriefWatchItem[] = [];
  // 开播日历快照：预约态条目的开播日存在这里（同步协议不存开播日，
  // 跨设备也以快照为准重算）；读不到按空处理，不阻断 due/check。
  const snapshot = await ctx.repo
    .getSystemState<DramaCalendarSnapshot>(DRAMA_CALENDAR_SNAPSHOT_KEY)
    .catch(() => {
      // 可选读取：读不到按缺省值处理，调用方已处理空值。
      return null;
    });
  const premiereByKey = new Map<string, string>();
  for (const e of snapshot?.entries ?? []) {
    if (e.premiereDate) premiereByKey.set(e.key, e.premiereDate);
  }
  const today = briefDateKey(now.getTime());
  for (const entry of entries) {
    const item: BriefWatchItem = {
      key: entry.key,
      title: entry.title,
      platformTitle: entry.platformTitle,
      playUrl: entry.playUrl,
      episode: entry.episode,
      priority: entry.priority,
    };
    // 预约态：不进 due/check；预计开播日是今天才进 premieringToday。
    if (isReservedWatchKey(entry.key, entry.platformSiteId)) {
      const premiereDate = premiereByKey.get(normalizeDramaTitle(entry.title)) ?? null;
      if (premiereDate === today) {
        premieringToday.push({ ...item, premiereDate, reserved: true });
      }
      continue;
    }
    if (entry.cadence.kind === "finished") continue;
    if (isWatchReminderDue(entry, now)) due.push(item);
    else if (entry.cadence.kind === "unknown" && entry.remind) check.push(item);
  }
  // 高优先级排前面
  const rank = (e: BriefWatchItem) => (e.priority === "high" ? 0 : 1);
  due.sort((a, b) => rank(a) - rank(b));
  check.sort((a, b) => rank(a) - rank(b));
  premieringToday.sort((a, b) => rank(a) - rank(b));
  return { due, check, premieringToday };
}

/* ------------------------------ 公共组版 ------------------------------ */

export interface BriefHotPick {
  source: string;
  sourceName: string;
  rank: number;
  title: string;
  url: string;
  hotValue: number | null;
  /** 源站热度标签（如微博「沸」）：与 /api/hotlist 同口径透传，精选与全网热榜展示一致 */
  hotLabel: string | null;
  fetchedAt: number;
}

export interface BriefNewSite {
  id: string;
  title: string;
  url: string;
  description: string | null;
  createdAt: number;
  /** 该站的收录日期（与简报日期同口径），前端如实展示 */
  addedOn: string;
}

export interface BriefPayload {
  date: string;
  /** 参与精选的源（注册顺序）与其缓存时间，整版溯源 */
  hotPicks: BriefHotPick[];
  /** 新收录口径：today = 今日真有新增；recent = 无今日新增、给近 7 天窗口内未展示过的收录
   *  （空态仍用 recent 字面量 + newSites=[] 表达，保持已冻结的 z.enum(["today","recent"]) 线契约不变）。 */
  newSitesScope: "today" | "recent";
  newSites: BriefNewSite[];
  /** 今日（Asia/Shanghai [D 00:00, D+1 00:00)）是否真有新增站点；false 时开场白禁「新收录/新加/今天上新」。 */
  fresh: boolean;
  /** 候选池里最新一条的收录日期（YYYY-MM-DD，Asia/Shanghai，取去重前）；无候选为空串。 */
  newestAddedOn: string;
}

const HOT_PICKS_PER_SOURCE = 5;
const NEW_SITES_LIMIT = 8;
/** 近期新增窗口天数：近 7 天 [D-6, D)，不含今日；今日真新增单列 fresh 口径。 */
export const NEW_SITES_RECENT_DAYS = 6;
/** 去重复活窗口：排除近 14 天已展示过的站点 id（杜绝跨期复读）。 */
export const NEW_SITES_DEDUPE_DAYS = 14;
/** 取数上限：覆盖 14 天去重轮转所需候选池（daily 任务，非请求热路径）。 */
const NEW_SITES_FETCH_LIMIT = 200;
/** 空态阈值：recent 回落池去重后不足 3 条视为无新内容，走空态、不拿旧站凑数。 */
const NEW_SITES_EMPTY_MIN = 3;

/** 某个 Shanghai 日期键的 00:00（UTC+8 无夏令时）epoch ms。 */
export function briefDayStartMs(date: string): number {
  const parts = date.split("-").map(Number);
  const y = parts[0] ?? 1970;
  const m = parts[1] ?? 1;
  const d = parts[2] ?? 1;
  return Date.UTC(y, m - 1, d, -8, 0, 0, 0);
}

/**
 * 简报精选的源新鲜度门（A11）：源缓存超过 48 小时未成功刷新时整源排除。
 * 知乎源密钥缺失时缓存停在数周前，旧实现把同一批条目（搜房网、乐居）
 * 连日当「今日精选」重复下发——过期徽章只能提示、不能替代排除。
 * 48 小时内的源仍入选（前端另有 stale 徽章提示轻微过期）。
 */
export const BRIEF_SOURCE_FRESH_MS = 48 * 60 * 60 * 1000;

export function isBriefSourceFresh(fetchedAt: number, nowMs: number): boolean {
  // 未来 fetchedAt 不算新鲜（F2-09）：时钟漂移/脏数据写出的未来
  // 时间戳此前恒新鲜，旧榜永远进简报。允许 5 分钟时钟偏差。
  return Number.isFinite(fetchedAt) && fetchedAt > 0
    && fetchedAt <= nowMs + 5 * 60_000
    && nowMs - fetchedAt <= BRIEF_SOURCE_FRESH_MS;
}

/**
 * 组装公共简报：每源取前 5 条热榜，附今日或最近的新收录站点（最多 8 条）。
 * @param ctx 应用上下文
 * @param now 当前时间（简报日期口径）
 * @returns 热榜精选与新收录站点
 */
export async function assembleBriefPayload(ctx: AppContext, now: Date): Promise<BriefPayload> {
  const date = briefDateKey(now.getTime());
  const [allEntries, newest] = await Promise.all([
    ctx.repo.listAllHotlistEntries(),
    ctx.repo.newestSites(30),
  ]);

  const bySource = new Map<string, typeof allEntries>();
  for (const entry of allEntries) {
    const list = bySource.get(entry.source) ?? [];
    list.push(entry);
    bySource.set(entry.source, list);
  }
  const hotPicks: BriefHotPick[] = [];
  // 跨源去重（F2-09）：同一热点多源上榜时简报只留首现（源顺序即
  // 优先级），按规范化标题+URL 判重。
  const seenPickKeys = new Set<string>();
  for (const def of HOTLIST_SOURCES) {
    if (!def.covered) continue;
    const sourceItems = bySource.get(def.id) ?? [];
    // 整源以其最新一条的 fetchedAt 判新鲜度：源级刷新是整表替换，
    // 同源条目 fetchedAt 一致；取 max 兼容个别条目时间戳缺失。
    const sourceFetchedAt = sourceItems.reduce((max, e) => Math.max(max, e.fetchedAt || 0), 0);
    if (!isBriefSourceFresh(sourceFetchedAt, now.getTime())) continue;
    const items = sourceItems.slice(0, HOT_PICKS_PER_SOURCE);
    for (const item of items) {
      const pickKey = `${item.title.trim().toLowerCase()}|${item.url.trim().toLowerCase()}`;
      if (seenPickKeys.has(pickKey)) continue;
      seenPickKeys.add(pickKey);
      hotPicks.push({
        source: def.id,
        sourceName: def.name,
        rank: item.rank,
        title: item.title,
        url: item.url,
        hotValue: item.hotValue,
        hotLabel: item.hotLabel,
        fetchedAt: item.fetchedAt,
      });
    }
  }

  // 新收录与站内榜同口径去重：历史重复行不该在简报里出现两次
  const mapped: BriefNewSite[] = dedupeRankedSites(newest).map((s) => ({
    id: s.id,
    title: s.title,
    url: s.url,
    description: s.description ?? null,
    createdAt: s.createdAt,
    // addedOn 只是由 created_at 派生的展示字段，不是业务事实源（禁另立 addedOn 字段）。
    addedOn: briefDateKey(s.createdAt),
  }));

  // 今日窗口 [D 00:00, D+1 00:00) 与近期窗口 [D-6, D)：全部锚定 sites.created_at。
  const dayStart = briefDayStartMs(date);
  const nextDayStart = dayStart + 86_400_000;
  const recentStart = dayStart - NEW_SITES_RECENT_DAYS * 86_400_000;

  const todays = mapped.filter((s) => s.createdAt >= dayStart && s.createdAt < nextDayStart);
  const fresh = todays.length > 0;
  // 有今日真新增就用今日窗口；否则用近 7 天窗口——绝不无限回落到全量 newest（复读根因）。
  const pool = fresh
    ? todays
    : mapped.filter((s) => s.createdAt >= recentStart && s.createdAt < dayStart);

  // 去重守卫：读近 14 天已展示过的 newSites id，本期候选排除这些 id。
  const shown = new Set<string>();
  const prior = await ctx.repo.listDailyBriefs({ limit: NEW_SITES_DEDUPE_DAYS, beforeDate: date });
  for (const row of prior) {
    let parsed: Partial<BriefPayload>;
    try {
      parsed = JSON.parse(row.payload) as Partial<BriefPayload>;
    } catch {
      continue;
    }
    for (const s of parsed.newSites ?? []) {
      if (s && typeof s.id === "string") shown.add(s.id);
    }
  }
  const unseen = pool.filter((s) => !shown.has(s.id));
  // 今日真新增如实展示（哪怕只有 1 条）；空态阈值只作用于 recent 回落池，
  // 防止拿零星旧站冒充「新收录」。去重后不足 8 允许少于 8，不补旧站凑数。
  const newSites = fresh
    ? unseen.slice(0, NEW_SITES_LIMIT)
    : unseen.length >= NEW_SITES_EMPTY_MIN ? unseen.slice(0, NEW_SITES_LIMIT) : [];
  // newestAddedOn 取实际展示条目；空态时回落到候选池最新一条，断供期仍如实给出最后收录日。
  const newestAddedOn = newSites[0]?.addedOn ?? pool[0]?.addedOn ?? "";
  const newSitesScope: "today" | "recent" = fresh ? "today" : "recent";

  return { date, hotPicks, newSitesScope, newSites, fresh, newestAddedOn };
}

/* ------------------------------ 开场白 -------------------------------- */

const hourFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: BRIEF_TIME_ZONE,
  hour: "2-digit",
  hourCycle: "h23",
});

/** 按 Asia/Shanghai 时段选问候语（生成时刻口径；曾写死「早上好」，23 点看简报也早上好） */
export function briefGreeting(now: Date): string {
  const hour = Number(hourFmt.format(now));
  if (hour >= 5 && hour < 11) return "早上好";
  if (hour >= 11 && hour < 14) return "中午好";
  if (hour >= 14 && hour < 18) return "下午好";
  if (hour >= 18 && hour < 23) return "晚上好";
  return "夜深了";
}

/** 模板开场白：只拼真实条目，没有素材就如实说没有 */
export function templateOpening(payload: BriefPayload, now: Date = new Date()): string {
  const greeting = briefGreeting(now);
  const top = payload.hotPicks[0];
  const site = payload.newSites[0];
  // fresh=false 一律中性措辞，禁「新收录/新加/今天上新」，改「站内最近收录于 newestAddedOn 的 X」。
  const neutral = payload.fresh !== true;
  if (top && site) {
    const tail = neutral
      ? `站内最近收录于 ${payload.newestAddedOn} 的「${site.title}」也一并整理好啦。`
      : `站里今天还新收录了「${site.title}」，都帮你整理好啦。`;
    return `早上好喵～今天全网最热的是「${top.title}」（${top.sourceName}），${tail}`;
  }
  if (top) {
    return `${greeting}喵～今天全网最热的是「${top.title}」（${top.sourceName}），各平台的热榜都帮你汇总到这一页啦。`;
  }
  if (site) {
    return neutral
      ? `早上好喵～热榜还在刷新中，站内最近收录于 ${payload.newestAddedOn} 的「${site.title}」可以先看看。`
      : `早上好喵～热榜还在刷新中，先看看站里新收录的「${site.title}」吧。`;
  }
  return neutral
    ? "早上好喵～今天的热榜还在路上，站内最近收录也还没更新，过会儿再来看看。"
    : "早上好喵～今天的热榜和新收录还在路上，过会儿再来看看。";
}

/**
 * 模型开场白的锚定校验（与 ai/chat 的「候选外站点丢弃」同一立场）：
 *  - 必须提及至少一条当天真实条目（热榜标题或新收录站名，取标题前
 *    8 字内的任意 4 字连续片段命中即算引用到，不要求整句照抄）；
 *  - 长度与形状合格（20–90 字、无链接、无 markdown）。
 * 不达标返回 null，调用方回落模板。
 */
export function anchoredOpening(raw: string, payload: BriefPayload): string | null {
  const text = raw.trim().replace(/\s+/g, " ");
  if (text.length < 10 || text.length > 90) return null;
  if (/https?:\/\//.test(text) || /[*#`>]/.test(text)) return null;
  // fresh=false 时禁「新收录/新加/今天上新」：模型若编出这些字样，丢弃回落中性模板。
  if (payload.fresh !== true && /新收录|新加|今天上新/.test(text)) return null;
  const anchors = [
    ...payload.hotPicks.map((p) => p.title),
    ...payload.newSites.map((s) => s.title),
  ];
  const hit = anchors.some((title) => {
    const head = title.slice(0, 10);
    for (let i = 0; i + 4 <= head.length; i++) {
      if (text.includes(head.slice(i, i + 4))) return true;
    }
    return false;
  });
  return hit ? text : null;
}

export type OpeningCaller = (payload: BriefPayload) => Promise<string | null>;

/**
 * 请求路径的开场白时限：首访现生成简报时，开场白最多等这么久。
 *
 * 为什么必须有：web 侧 hubGet 的读超时是 10s，模型开场白的任务级预算
 * 是 60s——首访若等满模型预算，web 先超时降级成「简报服务未启动」，
 * 且那份 null 还会被 web 的 use cache 缓存到刷新窗口（58q8 ④）。
 * 请求路径只给模型一个短窗口：赶得上就用 AI 开场白，赶不上立刻用
 * 模板开场白落库返回；正点版任务（daily_brief）仍走完整 60s 预算
 * 重组覆盖，AI 开场白不会因此消失，只是首访不等它。
 */
export const REQUEST_OPENING_DEADLINE_MS = 3_500;

/** 生产开场白：AI 模型生成 → 锚定校验 → 不过就 null（外层用模板） */
export function makeLlmOpeningCaller(ctx: AppContext, signal?: AbortSignal, deadlineMs = 60_000): OpeningCaller {
  return async (payload) => {
    const hotBlock = payload.hotPicks
      .slice(0, 10)
      .map((p) => `- [${p.sourceName}] ${p.title}`)
      .join("\n");
    const freshBlock = payload.newSites
      .slice(0, 3)
      .map((s) => `- ${s.title}：${(s.description ?? "").slice(0, 40)}`)
      .join("\n");
    if (!hotBlock && !freshBlock) return null;
    try {
      const gw = await invokeLlmGateway(ctx, {
        scenario: "daily_brief",
        identity: null,
        messages: [
          {
            role: "system",
            content:
              "你是网址导航站的小猫猫，为「每日简报」写一句话开场白。口吻亲切简短（20-60字），" +
              "只能提及下面给出的真实条目，不许编造任何新条目、新事实或数字，不许带链接与 markdown。" +
              (payload.fresh === true ? "" : `这些站点不是今日新增，禁说「新收录」「新加」「今天上新」，只能说「站内最近收录于 ${payload.newestAddedOn}」。`) +
              '只输出 JSON：{"opening": "..."}',
          },
          {
            role: "user",
            content: `日期：${payload.date}\n今日热榜条目：\n${hotBlock || "（暂无）"}\n${payload.fresh === true ? "站内今日新收录" : "站内最近收录（非今日新增）"}：\n${freshBlock || "（暂无）"}`,
          },
        ],
        json: true,
        temperature: 0.5,
        maxTokens: 200,
        deadlineAt: Date.now() + deadlineMs,
        // 停机信号透传：任务停机时开场白调用立即中止，走模板开场白收尾
        signal,
      });
      if (!gw.ok) return null;
      const parsed = JSON.parse(gw.res.content || "{}") as { opening?: unknown };
      if (typeof parsed.opening !== "string") return null;
      return anchoredOpening(parsed.opening, payload);
    } catch {
      return null;
    }
  };
}

/* ------------------------------ 生成入口 ------------------------------ */

export interface GeneratedBrief {
  date: string;
  generatedAt: number;
  opening: string;
  openingMode: "ai" | "template";
  payload: BriefPayload;
}

/** 组版 + 开场白 + 落库。openingCaller 可注入（测试用），默认走 AI 模型 */
export async function generateDailyBrief(
  ctx: AppContext,
  opts: {
    now?: Date;
    openingCaller?: OpeningCaller | undefined;
    signal?: AbortSignal;
    /**
     * 开场白等待上限（毫秒）：请求路径传 REQUEST_OPENING_DEADLINE_MS，
     * 超时按「模型没赶上」回落模板；任务路径不传，走模型完整预算。
     * 上限同时收口注入的 caller——挂住的 caller 不能拖住组版落库。
     */
    openingDeadlineMs?: number;
  } = {},
): Promise<GeneratedBrief> {
  const now = opts.now ?? new Date();
  const payload = await assembleBriefPayload(ctx, now);
  const caller =
    opts.openingCaller ?? makeLlmOpeningCaller(ctx, opts.signal, opts.openingDeadlineMs ?? 60_000);
  // 锚定校验在这里再兜一层：无论 caller 是生产模型还是注入实现，
  // 没提及当天真实条目的句子一律丢弃，不让任何路径绕过校验直接落库。
  const openingPromise = caller(payload).catch((err) => {
    console.warn("[navhub-brief] 开场白生成失败，走模板开场白", err);
    return null;
  });
  const rawOpening =
    opts.openingDeadlineMs !== undefined && opts.openingDeadlineMs > 0
      ? await Promise.race([
          openingPromise,
          new Promise<null>((resolve) => {
            const timer = setTimeout(() => resolve(null), opts.openingDeadlineMs);
            timer.unref?.();
          }),
        ])
      : await openingPromise;
  const aiOpening = rawOpening ? anchoredOpening(rawOpening, payload) : null;
  const opening = aiOpening ?? templateOpening(payload);
  const record = {
    date: payload.date,
    generatedAt: now.getTime(),
    opening,
    openingMode: (aiOpening ? "ai" : "template") as "ai" | "template",
    payload: JSON.stringify(payload),
  };
  await ctx.repo.upsertDailyBrief(record);
  return { ...record, payload };
}

/** 读今天的简报；没有就现生成一份（首访/任务未跑时不让页面开天窗） */
export async function getOrGenerateTodayBrief(
  ctx: AppContext,
  opts: { now?: Date; openingCaller?: OpeningCaller | undefined; openingDeadlineMs?: number } = {},
): Promise<GeneratedBrief> {
  const now = opts.now ?? new Date();
  const date = briefDateKey(now.getTime());
  // 请求路径现生成一律带短时限：首访不等慢模型（见 REQUEST_OPENING_DEADLINE_MS），
  // 模板开场白先落库可用，AI 开场白由 daily_brief 任务重组时补上。
  const openingDeadlineMs = opts.openingDeadlineMs ?? REQUEST_OPENING_DEADLINE_MS;
  const existing = await ctx.repo.getDailyBrief(date);
  if (existing) {
    // 凌晨抢跑版自愈：05:00 前生成的早期版（热榜还是昨夜缓存）在 05:00 后
    // 首次被读到时重出一版覆盖，不等 daily_brief 任务（滚动 24h 排期，实际
    // 落点不是 05:00）。05:00 后生成的版全天直读，不反复重生成。
    const cutoff = briefRegenerateCutoffMs(date);
    if (existing.generatedAt < cutoff && now.getTime() >= cutoff) {
      return generateDailyBrief(ctx, { now, openingCaller: opts.openingCaller, openingDeadlineMs });
    }
    let payload: BriefPayload;
    try {
      payload = JSON.parse(existing.payload) as BriefPayload;
      if (!payload || !Array.isArray(payload.hotPicks)) throw new Error("payload 形状损坏");
    } catch {
      // 存量 payload 损坏（半写/手工改库）时裸 JSON.parse 会让今日简报永久 500；
      // 自愈重组一版覆盖坏行，页面永不开天窗。
      console.warn("[brief] 当日简报 payload 损坏，触发重组自愈", { date });
      return generateDailyBrief(ctx, { now, openingCaller: opts.openingCaller, openingDeadlineMs });
    }
    return {
      date: existing.date,
      generatedAt: existing.generatedAt,
      opening: existing.opening,
      openingMode: existing.openingMode,
      payload,
    };
  }
  return generateDailyBrief(ctx, { now, openingCaller: opts.openingCaller, openingDeadlineMs });
}
