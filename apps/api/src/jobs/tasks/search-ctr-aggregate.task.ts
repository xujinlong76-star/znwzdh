/**
 * query→site CTR 先验聚合任务（search_ctr_aggregate）。
 *
 * 职责：把 events 里的 click / impression / search 增量聚合成
 * query_site_ctr（水位线 + 14 天半衰期衰减 + 贝叶斯平滑分），
 * 口径与实现都在 store 的 aggregateSearchCtr，本任务只负责
 * 调度语义：停手检查与审计留痕。
 *
 * 节奏与 recompute_rank 同为小时级：先验是慢变量，小时粒度足够，
 * 且与热度重算同节奏便于运维对照两条信号的更新时间。
 * 融合接入（fuse 的 ctr 通道）不在本任务——聚合先行落地，
 * 接入排 P11-B 合入后另线，避免与搜索扩展线同改融合面冲突。
 */

import type { AppContext } from "../../context.ts";

/**
 * CTR 聚合任务：增量聚合一轮并写审计事件。
 * @param ctx 应用上下文
 * @param run 可选执行句柄（协作式停手）
 */
export async function handleSearchCtrAggregate(
  ctx: AppContext,
  run?: { shouldStop(): boolean },
): Promise<void> {
  if (run?.shouldStop()) return;
  const result = await ctx.repo.aggregateSearchCtr();
  if (run?.shouldStop()) return;
  await ctx.repo
    .recordEvent("search_ctr_aggregate", {
      meta: { processed: result.processed, rowsTouched: result.rowsTouched, watermark: result.watermark },
    })
    .catch((err) => {
      // 审计写库失败不回滚聚合结果（水位已推进、计数已落库），但必须留痕：
      // 否则「聚合跑了但事件流里没有」与「聚合没跑」在运维面上同形。
      console.warn("[navhub-job] search_ctr_aggregate 审计写库失败（聚合已落库）", {
        processed: result.processed,
        rowsTouched: result.rowsTouched,
        error: err instanceof Error ? err.message : String(err),
      });
    });
}
