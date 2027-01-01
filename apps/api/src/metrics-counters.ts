/**
 * 进程内计数器层（2026-12-14 巨石拆分自 metrics.ts）：
 * 检索通道/写入失败/建议降级/LLM 额度闸门观测计数与在途预留缓存。
 * 无 jobs 依赖——metrics.ts 与 jobs.ts 的刻意循环形状不变，
 * renderMetrics 与既有调用方经 metrics.ts 再导出零改动。
 */
import type { AppContext } from "./context.ts";

/* ---------------- 检索通道观测（升级 #6：Query Planner 效果量化） ---------------- */

/** planner 决策计数：early-exit（剪掉语义） vs full（全通道） vs circuit-open（熔断短路） */
let plannerEarlyExit = 0;
let plannerFull = 0;
let plannerCircuitOpen = 0;
/** 语义降级计数（按原因，有界基数 4 类；线64 缺口一可观测面） */
const semanticDegradedCounts = { timeout: 0, "queue-full": 0, "circuit-open": 0, error: 0 };
/** 语义通道未执行的次数（planner 剪枝或调用方显式 disableSemantic，≈ 省下的 embedding 推理） */
export let semanticSkipped = 0;
/** 各通道累计耗时（毫秒，通道自身墙钟；并行区间可重叠） */
const channelSums = { exact: 0, fts: 0, pinyin: 0, semantic: 0 };
let channelSamples = 0;

/** routes/search.ts 在每次检索后调用：记录 planner 决策、通道耗时与语义剪枝 */
export function recordSearchChannels(
  t: {
    exactMs: number;
    ftsMs: number;
    pinyinMs: number;
    semanticMs: number;
    skippedSemantic: boolean;
    semanticDegraded?: "timeout" | "queue-full" | "circuit-open" | "error";
  },
  /** search() 的真实 planner 决策；不要从 skippedSemantic 反推——
   *  显式 disableSemantic 的请求语义没跑但并非 planner 剪枝，反推会让 early_exit 计数虚高 */
  decision: "early-exit" | "full" | "circuit-open",
): void {
  if (decision === "early-exit") {
    plannerEarlyExit++;
  } else if (decision === "circuit-open") {
    plannerCircuitOpen++;
  } else {
    plannerFull++;
  }
  if (t.semanticDegraded) semanticDegradedCounts[t.semanticDegraded]++;
  if (t.skippedSemantic) semanticSkipped++;
  channelSums.exact += t.exactMs;
  channelSums.fts += t.ftsMs;
  channelSums.pinyin += t.pinyinMs;
  channelSums.semantic += t.semanticMs;
  channelSamples++;
}

/**
 * 取搜索规划器统计：早退 / 全量 / 语义跳过次数与各通道平均耗时。
 * @returns 规划器统计
 */
export function getSearchPlannerStats(): {
  earlyExit: number;
  full: number;
  circuitOpen: number;
  semanticSkipped: number;
  semanticDegraded: { timeout: number; "queue-full": number; "circuit-open": number; error: number };
  samples: number;
  avgMs: { exact: number; fts: number; pinyin: number; semantic: number };
} {
  // 算通道平均耗时：无样本返回 0
  const avg = (s: number) => (channelSamples > 0 ? Math.round((s / channelSamples) * 10) / 10 : 0);
  return {
    earlyExit: plannerEarlyExit,
    full: plannerFull,
    circuitOpen: plannerCircuitOpen,
    semanticSkipped,
    semanticDegraded: { ...semanticDegradedCounts },
    samples: channelSamples,
    avgMs: { exact: avg(channelSums.exact), fts: avg(channelSums.fts), pinyin: avg(channelSums.pinyin), semantic: avg(channelSums.semantic) },
  };
}

/* ---------------- 检索写入失败观测（run54） ---------------- */

/**
 * 降级写入的失败计数：事件 / 零结果 / 历史 / 通道观测。
 *
 * 为什么不能只 `.catch(() => undefined)`：写入失败与「这次搜索本来就没数据」
 * 在响应和后续读数里完全同形——HTTP 200、库里没有行，运维无法区分
 * 「用户没搜」与「搜了但没记上」。这里只记固定四类（有界基数），
 * 主链路仍降级继续，但失败可通过 /api/metrics 的 counter 速率看见。
 */
export type SearchWriteComponent = "event_search" | "event_zero_result" | "history" | "channels";
export const SEARCH_WRITE_COMPONENTS: SearchWriteComponent[] = ["event_search", "event_zero_result", "history", "channels"];
const searchWriteFailures = new Map<SearchWriteComponent, number>();

/**
 * 记录一次检索写入失败（按固定四类计数）。
 * @param component 失败的写入环节
 */
export function recordSearchWriteFailure(component: SearchWriteComponent): void {
  searchWriteFailures.set(component, (searchWriteFailures.get(component) ?? 0) + 1);
}

/**
 * 取四类检索写入失败的计数。
 * @returns 按环节的失败次数
 */
export function getSearchWriteFailureStats(): Record<SearchWriteComponent, number> {
  return {
    event_search: searchWriteFailures.get("event_search") ?? 0,
    event_zero_result: searchWriteFailures.get("event_zero_result") ?? 0,
    history: searchWriteFailures.get("history") ?? 0,
    channels: searchWriteFailures.get("channels") ?? 0,
  };
}

/* ---------------- 检索建议读失败观测（run59） ---------------- */

/**
 * 建议读侧（topQueries / zeroResultQueries）失败次数。
 *
 * 与写失败分开：读失败不改变检索命中，只是建议区退化为空；混进
 * search_write_failures_total 会让「数据没写进去」与「建议没读出来」
 * 同形，而两者的排查方向完全不同。无标签，恒导出 0。
 */
let searchSuggestionsDegraded = 0;

/**
 * 记录一次检索建议读失败。
 */
export function recordSearchSuggestionsDegraded(): void {
  searchSuggestionsDegraded++;
}

/**
 * 取检索建议读失败总次数。
 * @returns 失败次数
 */
export function getSearchSuggestionsDegradedCount(): number {
  return searchSuggestionsDegraded;
}


/* ---------------- LLM 额度闸门观测（升级改造方案 P0-3） ---------------- */

/**
 * 额度拒绝计数：按「哪一档 + 哪个计量维度」展开，标签基数固定为 3×2=6。
 *
 * 为什么值得单独一档：拒绝发生在**调用之前**，所以 llm_usage 里不会有行——
 * 只看用量曲线无法回答「今天闸门拦掉了多少」。有了它，运维能区分
 * 「没人用」与「用量顶到上限被拦」，这两种情况的处置完全不同。
 */
const QUOTA_SCOPES = ["identity", "anonymous", "system"] as const;
const QUOTA_METRICS = ["calls", "tokens"] as const;
const quotaRejections = new Map<string, number>();
/** 拒绝完全由**在途预留**造成的次数：闸门开始吃并发时的第一手证据 */
export let quotaRejectionsByReservation = 0;
/** 结算失败次数（预留只能等 TTL 回收，期间白占额度） */
export let quotaSettleFailures = 0;

/**
 * 记录一次 LLM 额度拒绝：按档位与计量维度计数，在途预留造成的单独计数。
 * @param scope 档位
 * @param metric 计量维度
 * @param blockedByReservation 是否完全由在途预留造成
 */
export function recordLlmQuotaRejected(scope: string, metric: string, blockedByReservation: boolean): void {
  const s = (QUOTA_SCOPES as readonly string[]).includes(scope) ? scope : "identity";
  const m = (QUOTA_METRICS as readonly string[]).includes(metric) ? metric : "calls";
  const key = `${s}\u0000${m}`;
  quotaRejections.set(key, (quotaRejections.get(key) ?? 0) + 1);
  if (blockedByReservation) quotaRejectionsByReservation++;
}

/**
 * 记录一次额度结算失败（预留只能等 TTL 回收）。
 */
export function recordLlmQuotaSettleFailure(): void {
  quotaSettleFailures++;
}

/**
 * 取各档位与计量维度的额度拒绝计数。
 * @returns 按「档位 | 维度」的拒绝次数
 */
export function getLlmQuotaRejectionStats(): Record<string, number> {
  return Object.fromEntries(
    QUOTA_SCOPES.flatMap((scope) =>
      QUOTA_METRICS.map((metric) => [
        `${scope}|${metric}`,
        quotaRejections.get(`${scope}\u0000${metric}`) ?? 0,
      ]),
    ),
  );
}

/**
 * 在途预留读数同样走 5s 复用：它是 COUNT+SUM，抓取风暴下不能每次 /metrics 都打一遍表。
 *
 * 失败时返回上一次的缓存值（没有则 0）而不是抛出——预留 gauge 坏了不该让整条
 * /metrics 500，那会把「进程还活着」的探针一起带走。
 */
let quotaReservationsCache: { at: number; value: { active: number; tokens: number } } | null = null;
// 取在途预留读数：5 秒复用，失败返回上次缓存值或 0
export async function cachedQuotaReservations(ctx: AppContext): Promise<{ active: number; tokens: number }> {
  if (quotaReservationsCache && Date.now() - quotaReservationsCache.at < 5000) return quotaReservationsCache.value;
  try {
    const value = await ctx.repo.sumAllLlmQuotaReservations();
    quotaReservationsCache = { at: Date.now(), value: { active: value.active, tokens: value.tokens } };
    return quotaReservationsCache.value;
  } catch {
    return quotaReservationsCache?.value ?? { active: 0, tokens: 0 };
  }
}

/**
 * 快照版本号的健康态（升级改造方案 P1-1）。
 *
 * 三态而不是一个布尔：`data_version` 的**触发器创建失败**（权限受限的 PG 部署、
 * 并发启动撞 DDL）不会让服务起不来，但会让版本号冻结 —— 而冻结的版本号比没有
 * 版本号更危险，因为缓存看起来一直在正确失效。健康度必须能区分：
 *   - ok：触发器齐全且版本号读得到；
 *   - triggers_missing：应有而没有（写入不会 bump，缓存退回 TTL）；
 *   - unreadable：版本号本身读不到（老库没这张表 / 单行没种下 / 目录查询失败）。
 * 枚举固定为这三个值 ⇒ 序列数恒定。
 */
