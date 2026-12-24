/**
 * 短剧新集检查任务（drama_update_check）。
 *
 * 职责：每天跑一轮（DEFAULT_CRON_SCHEDULES intervalMs 86_400_000，
 * enqueueJobIfAbsent 保证一天最多一轮），对 drama-featured.json 里检查
 * 方式可查的剧，用 hotlist 同款 guardedFetch 取检查页解析最新集数；
 * 只对已关注该剧的用户，在最新集数相对上次记录确实变大时才发一条
 * inapp 通知（kind drama_update，幂等键 drama_update:${dramaKey}:${ep}）。
 * 单部失败只记 last_error、保留旧值、不通知、不中断整轮；整轮结果记进事件流。
 *
 * 现状（2026-11-17）：可查的是综艺迷作品资料页（kind
 * "zongyimi-subject"，6 部剧——3 部快手、2 部红果、1 部抖音，作品页 URL
 * 无日期、是稳定地址）与搜短剧详情页（kind "soduanju-subject"，解析器
 * 已建成并以 10 个真实详情页样本验证通过，但当前 0 部剧挂接——18 部
 * 精选里可查的 4 部均已完结、已在 featured.json 填死总集数，无新集可等；
 * 解析器供以后轮换的新剧（连载中）挂接用）；
 * 旧快手日榜 URL（kind "ranking"，写死日期）已失效——2026-11-14 实测
 * 当日榜单页 404，数据里不再有 ranking 检查。migu-list 与 wikipedia
 * 仍是占位 kind，无已证实可查的源。
 *
 * 提醒开关：发通知前按 watch_entries.remind 过滤，关掉提醒的用户不收
 * drama_update 通知；但基线（upsertDramaCheckState）仍对所有关注者
 * 执行，以免重开提醒后把积压的旧增长当“新集”补发。
 *
 * 跳涨护栏：单日“总集数”跳涨 >20 集时只记基线、不通知，并在
 * last_error 与本轮事件的 guarded 清单里记一笔待人工复核——“总集数”
 * 是第三方资料站的口径，未证实等于已播出集数，计划值上调时不能误报新集。
 *
 * 通知文案同理守诚实口径（209 单 A）：只说「资料站记录总集数增至 N 集」
 * 并带来源名+资料更新日/抓取日、以平台实际播出为准，不再断言
 * 「更新至第 N 集/已更 N 集」（dramaUpdateNotificationCopy，守卫锁定）。
 */
import type { AppContext} from "../../context.ts";
import type { JobRunHandle} from "../../jobs.ts";
import { makeGuardedHotlistFetch, type HotlistFetch} from "../../hotlist/refresh.ts";
import { dramaKeyFor, loadDramaFeaturedForCheck, type DramaFeatured} from "../../drama/featured.ts";
import { parseRankingEpisode} from "../../drama/ranking.ts";
import { parseZongyimiSubject} from "../../drama/zongyimi.ts";
import { parseSoduanjuSubject} from "../../drama/soduanju.ts";
/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

export interface DramaCheckDeps {
 fetchImpl?: HotlistFetch;
 dramas?: DramaFeatured[];
 now?: () => number;
 /** 执行句柄：停机/取消时在剧目边界收手 */
 run?: JobRunHandle;
}

export interface DramaFailure {
 title: string;
 dramaKey: string;
 reason: string;
}

export interface DramaGuardedJump {
 title: string;
 dramaKey: string;
 userId: string;
 from: number;
 to: number;
}

export interface DramaCheckSummary {
 checked: number;
 updated: number;
 notified: number;
 failed: DramaFailure[];
 skipped: number;
 loadSkipped: number;
 loadedPath: string | null;
 loadError?: string;
 /** 单日跳涨 >20 集、只记基线未通知的（用户，剧）对，待人工复核。 */
 guarded: DramaGuardedJump[];
 /** 每部查到的剧的资料站“资料更新”日期（dramaKey → YYYY-MM-DD），用于陈旧度记录。 */
 sourceUpdatedAt: Record<string, string>;
}

/** 单日跳涨超过该集数只记基线、不通知（疑似资料站口径变化）。 */


export const DRAMA_EPISODE_JUMP_GUARD = 20;

/** 检查 kind → 通知里必须明示的第三方来源名（209 单 A 诚实文案）。 */
const DRAMA_CHECK_SOURCE_NAMES: Record<string, string> = {
 "zongyimi-subject": "综艺迷作品页",
 "soduanju-subject": "搜短剧详情页",
 ranking: "第三方榜单页",
};

const shanghaiDateFmt = new Intl.DateTimeFormat("en-CA", {
 timeZone: "Asia/Shanghai",
 year: "numeric",
 month: "2-digit",
 day: "2-digit",
});

/**
 * 集数增长通知文案（纯函数，守卫测试锁定）：
 * 数据源是第三方资料站的「总集数/记录集数」，未证实等于已播出集数，
 * 所以文案只说「资料站记录增至 N 集」并带来源名+时点，绝不以平台
 * 口吻断言「更新至第 N 集/已更 N 集」。时点优先资料站自报的资料
 * 更新日；没有（如搜短剧详情页只有上映日、榜单页无日期）时写抓取
 * 日期，不编资料日期。
 */
export function dramaUpdateNotificationCopy(input: {
 title: string;
 platformTitle: string;
 checkKind: string;
 latest: number;
 prevEpisode: number;
 sourceUpdatedAt: string | null;
 fetchedAt: number;
}): { title: string; body: string} {
 const sourceName = DRAMA_CHECK_SOURCE_NAMES[input.checkKind]?? "第三方资料站";
 const episodeNoun = input.checkKind === "zongyimi-subject"? "总集数": "记录集数";
 const timeLabel = input.sourceUpdatedAt
 ? `资料更新 ${input.sourceUpdatedAt}`
 : `抓取于 ${shanghaiDateFmt.format(new Date(input.fetchedAt))}`;
 return {
 title: `《${input.title}》资料站记录${episodeNoun}增至 ${input.latest} 集`,
 body: `${input.platformTitle} · 来源：${sourceName}（${timeLabel}）记录${episodeNoun} ${input.prevEpisode}→${input.latest} 集；资料站${episodeNoun}未证实等于已播出集数，以平台实际播出为准。`,
};
}

/** 单部失败：给每个关注者记 last_error、保留旧集数，不通知。 */
async function recordDramaFailure(ctx: AppContext, dramaKey: string, now: number, reason: string): Promise<void> {
 const followers = await ctx.repo.listDramaFollowers(dramaKey);
 for (const userId of followers) {
 const prev = await ctx.repo.getDramaCheckState(userId, dramaKey);
 await ctx.repo.upsertDramaCheckState(userId, dramaKey, { latestEpisode: prev?.latestEpisode?? null, lastCheckedAt: now, lastError: reason}, now);
}
}

/**
 * 短剧新集检查：逐部查资料站最新集数，变大才通知关注者；单日跳涨超 20 集只记基线不通知。
 * @param ctx 应用上下文
 * @param deps.fetchImpl 可注入的抓取实现，now 可注入的时钟，dramas 可注入的剧目清单
 */
export async function handleDramaUpdateCheck(ctx: AppContext, deps: DramaCheckDeps = {}): Promise<void> {
 const now = (deps.now?? Date.now)();
 const fetchImpl = deps.fetchImpl?? makeGuardedHotlistFetch(ctx);
 const loaded = deps.dramas? { dramas: deps.dramas, skipped: 0, path: null as string | null}: loadDramaFeaturedForCheck();
 const summary: DramaCheckSummary = {
 checked: 0,
 updated: 0,
 notified: 0,
 failed: [],
 skipped: 0,
 loadSkipped: loaded.skipped,
 loadedPath: loaded.path,
 guarded: [],
 sourceUpdatedAt: {},
};
 if (loaded.error) summary.loadError = loaded.error;
 for (const drama of loaded.dramas) {
 // 停手边界：每部剧一次抓取（受 guard 超时约束），停机后不再开下一部
 if (deps.run?.shouldStop()) break;
 const dramaKey = dramaKeyFor(drama.platformSiteId, drama.title);
 if (drama.check.kind === "none") {
 summary.skipped += 1;
 continue;
}
 const checkUrl = drama.check.url;
 if (!checkUrl) {
 summary.failed.push({ title: drama.title, dramaKey, reason: "检查描述缺 URL"});
 continue;
}
 let body: string;
 try {
 const res = await fetchImpl(checkUrl, {
 "User-Agent": ctx.config.fetch.userAgent,
 "Accept-Language": "zh-CN,zh;q=0.9",
 Accept: "text/html,application/xhtml+xml",
});
 if (res.status!== 200) throw new Error(`检查页返回 HTTP ${res.status}`);
 body = res.body;
} catch (error) {
 const reason = error instanceof Error? error.message: String(error);
 await recordDramaFailure(ctx, dramaKey, now, reason);
 summary.failed.push({ title: drama.title, dramaKey, reason});
 continue;
}
 // 按 kind 分派解析器：综艺迷作品页精确提取“总集数”，搜短剧详情页
 // 提取“全 N 集 / 更新至第 N 集”，其余 kind 沿用旧榜单解析（标题附近找集数）。
 let latest: number | null;
 let sourceUpdatedAt: string | null = null;
 if (drama.check.kind === "zongyimi-subject") {
 const parsed = parseZongyimiSubject(body, drama.check.titleMatch?? drama.title);
 latest = parsed.episode;
 sourceUpdatedAt = parsed.sourceUpdatedAt;
 if (parsed.sourceUpdatedAt) setOwnRecordValue(summary.sourceUpdatedAt, dramaKey, parsed.sourceUpdatedAt);
} else if (drama.check.kind === "soduanju-subject") {
 // 搜短剧详情页的日期是上映日、不是资料更新日，不进 sourceUpdatedAt。
 latest = parseSoduanjuSubject(body)?.episodes?? null;
} else {
 latest = parseRankingEpisode(body, drama.check.titleMatch?? drama.title);
}
 if (latest === null) {
 const reason = drama.check.kind === "zongyimi-subject"? "综艺迷作品页未解析出集数": drama.check.kind === "soduanju-subject"? "搜短剧详情页未解析出集数": "榜单页未解析出集数";
 await recordDramaFailure(ctx, dramaKey, now, reason);
 summary.failed.push({ title: drama.title, dramaKey, reason});
 continue;
}
 summary.checked += 1;
 const followers = await ctx.repo.listDramaFollowersWithRemind(dramaKey);
 for (const { userId, remind} of followers) {
 const prev = await ctx.repo.getDramaCheckState(userId, dramaKey);
 const prevEpisode = prev?.latestEpisode?? null;
 // 跳涨护栏：单日涨 >20 集疑似资料站口径变化，只记基线、不通知，
 // 在 last_error 里留待复核的记录。
 if (prevEpisode!== null && latest - prevEpisode > DRAMA_EPISODE_JUMP_GUARD) {
 const reason = `集数单日跳涨 ${prevEpisode}→${latest} 集（+${latest - prevEpisode}），疑似资料站口径变化，只记基线未通知，待人工复核`;
 await ctx.repo.upsertDramaCheckState(userId, dramaKey, { latestEpisode: latest, lastCheckedAt: now, lastError: reason}, now);
 summary.guarded.push({ title: drama.title, dramaKey, userId, from: prevEpisode, to: latest});
 continue;
}
 // 回退护栏（209 单 B）：资料站集数变小同样是口径变化信号——基线跟随
 // 新值（后续真增长才有可比基线），但不通知、last_error 留痕待复核，
 // 不许静默清错冒充无事发生，更不断言「已更新/更新至第 N 集」。
 if (prevEpisode!== null && latest < prevEpisode) {
 const reason = `集数回退 ${prevEpisode}→${latest} 集，疑似资料站口径变化，只记基线未通知，待人工复核`;
 await ctx.repo.upsertDramaCheckState(userId, dramaKey, { latestEpisode: latest, lastCheckedAt: now, lastError: reason}, now);
 summary.guarded.push({ title: drama.title, dramaKey, userId, from: prevEpisode, to: latest});
 continue;
}
 const shouldNotify = remind && prevEpisode!== null && latest > prevEpisode;
 await ctx.repo.upsertDramaCheckState(userId, dramaKey, { latestEpisode: latest, lastCheckedAt: now, lastError: null}, now);
 if (shouldNotify) {
 summary.updated += 1;
 const copy = dramaUpdateNotificationCopy({
 title: drama.title,
 platformTitle: drama.platformTitle,
 checkKind: drama.check.kind,
 latest,
 prevEpisode,
 sourceUpdatedAt,
 fetchedAt: now,
});
 await ctx.repo.emitNotification({
 identity: userId,
 kind: "drama_update",
 idempotencyKey: `drama_update:${dramaKey}:${latest}`,
 title: copy.title,
 body: copy.body,
});
 summary.notified += 1;
}
}
}
 await ctx.repo
.recordEvent("drama_update_check", { meta: summary})
.catch(() => {
  // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
});
}
