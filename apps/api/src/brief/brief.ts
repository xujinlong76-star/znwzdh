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
import { llmProviderReadyAny, resolveLlm } from "../llm-config.ts";
import { callLlm } from "../llm-usage.ts";
import { parseModelJson } from "../model-json.ts";
import { HOTLIST_SOURCES, sortHotlistSourcesByRegion } from "../hotlist/sources.ts";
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
  /**
   * 「N源上榜」标注（199 A 单）：同一热点（规范化标题或同 URL）在
   * 新鲜源全榜中出现的不同源数；1 = 仅本源上榜，前端不展示徽标。
   * 存量快照无此字段，前端按缺省 1 处理。
   */
  sourceCount: number;
}

/**
 * 精选去重的规范化标题单键（199 A 单，替代旧 title|url 双键——双键
 * 要求标题与 URL 同时相同才判重，跨源同题异 URL 永远去不掉）：
 * NFKC（全半角/兼容字形归一）+ 去空白与标点 + 小写；展示保留原文。
 * 规范化后为空（纯标点标题）时回落原文小写，避免互不相干的纯
 * 标点标题被误合并。
 */
export function normalizeBriefPickTitle(title: string): string {
  const normalized = title
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "");
  return normalized || title.trim().toLowerCase();
}

/** 同 URL 判重键：大小写不敏感、尾斜杠不敏感（同文异标题合并用） */
function normalizeBriefPickUrl(url: string): string {
  return url.trim().toLowerCase().replace(/\/+$/, "");
}

export interface BriefNewSite {
  id: string;
  slug?: string | null;
  title: string;
  url: string;
  description: string | null;
  createdAt: number;
  /** 该站的收录日期（与简报日期同口径），前端如实展示 */
  addedOn: string;
}

export interface BriefPayload {
  date: string;
  /** 参与精选的源与其缓存时间，整版溯源（公共版 GLOBAL 注册原序） */
  hotPicks: BriefHotPick[];
  /** 新收录口径：today = 今天真有新增；recent = 没有今日新增、给最近收录 */
  newSitesScope: "today" | "recent";
  newSites: BriefNewSite[];
}

const HOT_PICKS_PER_SOURCE = 5;
const NEW_SITES_LIMIT = 8;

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
 *
 * 地区排序（199 C 单）：opts.region 给出用户国家码时，精选源序按
 * 本国>全球>unknown保注册序>其他排（排序先于每源截断与去重首现，
 * 只排序不隐藏源）；不给或 "GLOBAL" 时保注册原序——落库的公共
 * 简报与 SEO 载荷恒为 GLOBAL 原序，不随地区排序漂移（139 §3.3）。
 * 地区参数只影响本次组装顺序、不进载荷字段，公共路由不传地区
 * 参数（个性化走客户端重排/私有载荷，见 routes/hotlist.ts）。
 *
 * @param ctx 应用上下文
 * @param now 当前时间（简报日期口径）
 * @param opts.region 用户国家码（ISO alpha-2）或 "GLOBAL"（缺省）
 * @returns 热榜精选与新收录站点
 */
export async function assembleBriefPayload(
  ctx: AppContext,
  now: Date,
  opts: { region?: string | null } = {},
): Promise<BriefPayload> {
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
  // 新鲜源集合（整源以其最新一条 fetchedAt 判新鲜度：源级刷新是
  // 整表替换，同源条目 fetchedAt 一致；取 max 兼容个别时间戳缺失）。
  const freshSources = sortHotlistSourcesByRegion(
    HOTLIST_SOURCES.filter((def) => {
      if (!def.covered) return false;
      const sourceItems = bySource.get(def.id) ?? [];
      const sourceFetchedAt = sourceItems.reduce((max, e) => Math.max(max, e.fetchedAt || 0), 0);
      return isBriefSourceFresh(sourceFetchedAt, now.getTime());
    }),
    opts.region,
  );
  // 「N源上榜」源数索引：按规范化标题键与 URL 键分别收集出现过的
  // 新鲜源（全榜口径，前 5 之外上榜也计；过期源不计）。单条屏蔽
  // blocklist（126 A 单）落地时须在此与下方组装同时过滤（199 预留）。
  const sourcesByTitleKey = new Map<string, Set<string>>();
  const sourcesByUrlKey = new Map<string, Set<string>>();
  for (const def of freshSources) {
    for (const item of bySource.get(def.id) ?? []) {
      const titleKey = normalizeBriefPickTitle(item.title);
      const byTitle = sourcesByTitleKey.get(titleKey) ?? new Set<string>();
      byTitle.add(def.id);
      sourcesByTitleKey.set(titleKey, byTitle);
      const urlKey = normalizeBriefPickUrl(item.url);
      if (urlKey) {
        const byUrl = sourcesByUrlKey.get(urlKey) ?? new Set<string>();
        byUrl.add(def.id);
        sourcesByUrlKey.set(urlKey, byUrl);
      }
    }
  }
  const hotPicks: BriefHotPick[] = [];
  // 跨源去重（199 A 单）：规范化标题单键判重，同题异 URL 只留首现
  // （源顺序即优先级）；同 URL 异标题同样合并。被合并条目的源计入
  // 首现条目的 sourceCount，不另占精选位（每源前 5 口径不变、不回填）。
  const seenTitleKeys = new Set<string>();
  const seenUrlKeys = new Set<string>();
  for (const def of freshSources) {
    const items = (bySource.get(def.id) ?? []).slice(0, HOT_PICKS_PER_SOURCE);
    for (const item of items) {
      const titleKey = normalizeBriefPickTitle(item.title);
      const urlKey = normalizeBriefPickUrl(item.url);
      if (seenTitleKeys.has(titleKey) || (urlKey && seenUrlKeys.has(urlKey))) continue;
      seenTitleKeys.add(titleKey);
      if (urlKey) seenUrlKeys.add(urlKey);
      const sourceCount = new Set([
        ...(sourcesByTitleKey.get(titleKey) ?? []),
        ...(urlKey ? (sourcesByUrlKey.get(urlKey) ?? []) : []),
      ]).size;
      hotPicks.push({
        source: def.id,
        sourceName: def.name,
        rank: item.rank,
        title: item.title,
        url: item.url,
        hotValue: item.hotValue,
        hotLabel: item.hotLabel,
        fetchedAt: item.fetchedAt,
        sourceCount: Math.max(1, sourceCount),
      });
    }
  }

  // 新收录与站内榜同口径去重：历史重复行不该在简报里出现两次
  const mapped: BriefNewSite[] = dedupeRankedSites(newest).map((s) => ({
    id: s.id,
    slug: s.slug ?? null,
    title: s.title,
    url: s.url,
    description: s.description ?? null,
    createdAt: s.createdAt,
    addedOn: briefDateKey(s.createdAt),
  }));
  const todays = mapped.filter((s) => s.addedOn === date);
  const newSitesScope = todays.length > 0 ? "today" : "recent";
  const newSites = (todays.length > 0 ? todays : mapped).slice(0, NEW_SITES_LIMIT);

  return { date, hotPicks, newSitesScope, newSites };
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
  const fresh = payload.newSites[0];
  if (top && fresh) {
    return `${greeting}喵～今天全网最热的是「${top.title}」（${top.sourceName}），站里还收录了「${fresh.title}」，都帮你整理好啦。`;
  }
  if (top) {
    return `${greeting}喵～今天全网最热的是「${top.title}」（${top.sourceName}），各平台的热榜都帮你汇总到这一页啦。`;
  }
  if (fresh) {
    return `${greeting}喵～热榜还在刷新中，先看看站里新收录的「${fresh.title}」吧。`;
  }
  return `${greeting}喵～今天的热榜和新收录还在路上，过会儿再来看看。`;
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
  // 结构化字段名以标签形态混入（recentProgress: / interpretation: / hot:）
  // 是模型把输入 schema 吐回正文，落库后前端原样展示即内部泄漏，拒绝回落模板。
  if (/\b(recentProgress|interpretation|hot)\s*[:：]/.test(text)) return null;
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
    const llm = await resolveLlm(ctx, null);
    if (!llmProviderReadyAny(llm)) return null;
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
      const res = await callLlm(ctx, llm, {
        scenario: "daily_brief",
        identity: null,
        messages: [
          {
            role: "system",
            content:
              "你是网址导航站的小猫猫，为「每日简报」写一句话开场白。口吻亲切简短（20-60字），" +
              "只能提及下面给出的真实条目，不许编造任何新条目、新事实或数字，不许带链接与 markdown。" +
              '只输出 JSON：{"opening": "..."}',
          },
          {
            role: "user",
            content: `日期：${payload.date}\n今日热榜条目：\n${hotBlock || "（暂无）"}\n站内新收录：\n${freshBlock || "（暂无）"}`,
          },
        ],
        json: true,
        temperature: 0.5,
        maxTokens: 200,
        deadlineAt: Date.now() + deadlineMs,
        // 停机信号透传：任务停机时开场白调用立即中止，走模板开场白收尾
        signal,
      });
      const parsed = parseModelJson(res.content || "{}") as { opening?: unknown };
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

/**
 * 当日版最大年龄（2026-12-22 滞后修复）：05:00 正点版若全天冻结，
 * 晚间看到的仍是清晨热榜快照，与「滞后」投诉同型。超过 6 小时后
 * 首次被读到即重组一版（热榜每小时刷新，素材已更新多轮）；
 * 6 小时内直读缓存，不反复重生成、不增加模型调用频次到小时级。
 */
export const BRIEF_MAX_AGE_MS = 6 * 60 * 60 * 1000;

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
    // 滞后自愈：当日版超过最大年龄（任务漏跑/清晨版冻结全天）时重组，
    // 不等次日任务；未来 generatedAt（时钟漂移）不触发，避免反复重生成。
    if (existing.generatedAt <= now.getTime() && now.getTime() - existing.generatedAt > BRIEF_MAX_AGE_MS) {
      // 空素材保护：热榜素材恰全过期/为空时新组版 hotPicks 为空，
      // 旧版有精选则保留旧版，不用空版覆盖丰版（也不白打模型开场白）。
      // 素材恢复后下一次读到仍超龄，会正常重组。payload 损坏时不走
      // 此保护，落到下方损坏自愈重组。
      let existingPayload: BriefPayload | null = null;
      try {
        const parsed = JSON.parse(existing.payload) as BriefPayload;
        if (parsed && Array.isArray(parsed.hotPicks)) existingPayload = parsed;
      } catch {
        existingPayload = null;
      }
      if (existingPayload && existingPayload.hotPicks.length > 0) {
        const peek = await assembleBriefPayload(ctx, now);
        if (peek.hotPicks.length === 0) {
          return {
            date: existing.date,
            generatedAt: existing.generatedAt,
            opening: existing.opening,
            openingMode: existing.openingMode,
            payload: existingPayload,
          };
        }
      }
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
