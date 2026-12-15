/**
 * 短剧真榜单刷新任务（drama_rankings_refresh）。
 *
 * 职责：每天跑一轮（DEFAULT_CRON_SCHEDULES intervalMs 86_400_000，
 * 与 drama_calendar_refresh 同频），用 hotlist 同款 guardedFetch 取搜短剧
 * 热播榜 / 热搜榜 / 收藏榜，解析后存快照进 system_states；三榜相互独立——
 * 单榜失败只记该榜 lastError、保留上一日快照，不拖垮其余两榜、不中断整轮。
 *
 * 失败口径（与 drama_calendar_refresh 一致）：单源失败只记 last_error、
 * 保留上一日快照，不清空榜单、不抛错、不中断整轮；整轮结果记进事件流。
 * 本任务永不抛错——失败本身就是要记录的状态。
 */
import type { AppContext } from "../../context.ts";
import type { JobRunHandle } from "../../jobs.ts";
import type { HotlistFetch } from "../../hotlist/refresh.ts";
import { makeGuardedDramaFetch } from "../../drama/trusted-hosts.ts";
import {
  buildRankingsSnapshot,
  DRAMA_RANKINGS_SNAPSHOT_KEY,
  extractRankingsDateModified,
  parseRankingList,
  rankingsMinEntries,
  RANKING_LISTS,
  type DramaRankingsSnapshot,
  type RankingEntry,
  type RankingListKind,
} from "../../drama/ranking-lists.ts";

export interface DramaRankingsDeps {
  fetchImpl?: HotlistFetch;
  now?: () => number;
  /** 执行句柄：停机/取消时在榜单边界收手 */
  run?: JobRunHandle;
}

export interface DramaRankingsListSummary {
  entries?: number;
  dropped?: number;
  error?: string;
}

export interface DramaRankingsSummary {
  /** 三榜全部成功才为 true；任一榜失败即 false（其余榜仍已更新）。 */
  ok: boolean;
  lists: Record<RankingListKind, DramaRankingsListSummary>;
  fetchedAt: number;
  keptEntries?: number;
  error?: string;
}

/** 读当前快照；损坏或缺失返回 null（不抛错，首轮即无快照）。 */
export async function loadDramaRankingsSnapshot(
  ctx: AppContext,
): Promise<DramaRankingsSnapshot | null> {
  try {
    return await ctx.repo.getSystemState<DramaRankingsSnapshot>(DRAMA_RANKINGS_SNAPSHOT_KEY);
  } catch {
    return null;
  }
}

/**
 * 短剧真榜单刷新：逐榜拉取解析存快照；单榜失败保留上一日快照，永不抛错。
 * @param ctx 应用上下文
 * @param deps.fetchImpl 可注入的抓取实现，now 可注入的时钟
 * @returns 本轮摘要（各榜条目数与错误）
 */
export async function handleDramaRankingsRefresh(
  ctx: AppContext,
  deps: DramaRankingsDeps = {},
): Promise<DramaRankingsSummary> {
  const now = (deps.now ?? Date.now)();
  const fetchImpl = deps.fetchImpl ?? makeGuardedDramaFetch(ctx);
  const prev = await loadDramaRankingsSnapshot(ctx);
  const parsed: Partial<
    Record<RankingListKind, { entries: RankingEntry[]; droppedTitles: number } | null>
  > = {};
  const dateModified: Partial<Record<RankingListKind, string | null>> = {};
  const errors: Partial<Record<RankingListKind, string>> = {};
  const listSummaries = {} as Record<RankingListKind, DramaRankingsListSummary>;

  for (const config of RANKING_LISTS) {
    // 停手边界：未开始的榜单如实记停机中止，快照构建保留其上一日条目
    if (deps.run?.shouldStop()) {
      errors[config.kind] = "停机中止，未开始抓取";
      parsed[config.kind] = null;
      listSummaries[config.kind] = { error: "停机中止，未开始抓取" };
      continue;
    }
    try {
      const res = await fetchImpl(config.url, {
        "User-Agent": ctx.config.fetch.userAgent,
        "Accept-Language": "zh-CN,zh;q=0.9",
        Accept: "text/html,application/xhtml+xml",
      });
      if (res.status !== 200) throw new Error(`${config.label}返回 HTTP ${res.status}`);
      const result = parseRankingList(res.body, config.kind);
      // 分榜阈值（见 ranking-lists.ts 的 RANKINGS_MIN_ENTRIES_BY_KIND）：
      // rebo 源站改版后正常值只有 8 条，阈值 5；reso/shoucang 保持 20。
      if (result.entries.length < rankingsMinEntries(config.kind)) {
        throw new Error(
          `${config.label}解析条目过少（${result.entries.length} 条，阈值 ${rankingsMinEntries(config.kind)} 条），疑似改版，保留上一日快照`,
        );
      }
      parsed[config.kind] = result;
      dateModified[config.kind] = extractRankingsDateModified(res.body);
      listSummaries[config.kind] = {
        entries: result.entries.length,
        dropped: result.droppedTitles,
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      errors[config.kind] = reason;
      parsed[config.kind] = null;
      listSummaries[config.kind] = { error: reason };
    }
  }

  const allOk = RANKING_LISTS.every((c) => !errors[c.kind]);
  let summary: DramaRankingsSummary = {
    ok: allOk,
    lists: listSummaries,
    fetchedAt: now,
  };
  try {
    const next = buildRankingsSnapshot(prev, parsed, now, dateModified, errors);
    await ctx.repo.setSystemState(DRAMA_RANKINGS_SNAPSHOT_KEY, next);
    // 链式刷新统一快照：不等同 tick 的偶然顺序（F3）
    await ctx.repo.enqueueJobIfAbsent("drama_unified_refresh", {}).catch(() => { /* 链式刷新入队失败不阻断本任务：统一快照下个 tick 自愈 */ return null; });
    if (!allOk) {
      summary = {
        ...summary,
        keptEntries: RANKING_LISTS.reduce(
          (sum, c) => sum + (next.lists[c.kind]?.entries.length ?? 0),
          0,
        ),
      };
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    summary = {
      ok: false,
      lists: listSummaries,
      fetchedAt: now,
      keptEntries: RANKING_LISTS.reduce(
        (sum, c) => sum + (prev?.lists[c.kind]?.entries.length ?? 0),
        0,
      ),
      error: `快照落库失败：${reason}`,
    };
  }
  await ctx.repo
    .recordEvent("drama_rankings_refresh", { meta: summary })
    .catch(() => {
      // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
    });
  return summary;
}
