/**
 * 元数据刷新任务（refetch_metadata）。
 *
 * 职责：
 * 抓取站点最新元数据（标题、描述、图标）；支持 LLM 富化并受额度控制。
 */

import { enrichUrl } from "@navhub/ai";
import { sanitizeIconUrl } from "@navhub/core";
import type { AppContext } from "../../context.ts";
import type { JobRunHandle } from "../../jobs.ts";
import { reserveLlmQuota, settleLlmQuota } from "../../llm-quota.ts";
import { resolveLlm, enrichLlmOf } from "../../llm-config.ts";
import { callLlm } from "../../llm-usage.ts";
import { indexSite } from "../../index-site.ts";

/**
 * 元数据刷新任务：抓取站点最新标题 / 描述 / 图标，LLM 富化受额度控制；缺 siteId 或站点不存在时抛错。
 * @param ctx 应用上下文
 * @param payload siteId 与是否用 LLM
 */
export async function handleRefetchMetadata(
  ctx: AppContext,
  payload: { siteId?: string; llm?: boolean },
  run?: JobRunHandle
): Promise<void> {
  if (run?.shouldStop()) return;
  if (!payload.siteId) throw new Error("refetch_metadata 需要 siteId");
  const site = await ctx.repo.getSite(payload.siteId);
  if (!site) throw new Error("站点不存在: " + payload.siteId);

  const quota = payload.llm === true ? await reserveLlmQuota(ctx, null) : null;
  const useLlm = quota?.ok === true;
  const aiSkipped = quota && !quota.ok ? "quota" : null;
  const hold = quota && quota.ok ? quota.hold : null;
  const resolved = useLlm ? await resolveLlm(ctx) : null;
  const enriched = await enrichUrl(site.url, {
    llm: resolved ? enrichLlmOf(resolved) : undefined,
    guard: ctx.config.fetch,
    heuristicOnly: !useLlm,
    /**
     * P6：富化调用走统一网关 callLlm，不再直连 chatCompletion + onLlmCall 回调。
     * 用量（scenario job_enrich）、备用池轮换、思考记账都由网关负责；
     * onLlmCall 不再传——网关自己记用量，两边都记会让一次调用在大盘上出现两次。
     * 备用池轮换仍由 enrichUrl 的外层循环驱动（每跳一次网关调用），这里
     * fallbacks 传空，避免网关内部再轮换一次造成重复尝试。
     */
    llmCall: resolved
      ? (provider, opts) =>
          callLlm(
            ctx,
            { provider, fallbacks: [], source: resolved.source },
            {
              scenario: "job_enrich",
              identity: null,
              messages: opts.messages,
              temperature: opts.temperature,
              maxTokens: opts.maxTokens,
              json: opts.json,
              thinking: opts.thinking,
              deadlineAt: opts.deadlineAt,
              // 停机信号透传网关：LLM 调用可被立即中止，不等模型超时
              signal: run?.signal,
            },
          )
      : undefined,
  }).finally(() => settleLlmQuota(ctx, hold));

  const stale = 30 * 86_400_000;
  // 判定元数据是否超 30 天未更新
  const isStale = (updatedAt: number | undefined) => !updatedAt || Date.now() - updatedAt > stale;
  const patch: Record<string, unknown> = {};
  if (!site.description && enriched.description) patch.description = enriched.description;
  if (!site.title && enriched.title) patch.title = enriched.title;

  const enrichedIcon = sanitizeIconUrl(enriched.iconUrl);
  if (!site.iconKey && enrichedIcon) patch.iconKey = enrichedIcon;
  if (isStale(site.updatedAt) && enriched.description && !patch.description) {
    patch.description = enriched.description;
  }
  if (Object.keys(patch).length > 0) {
    await ctx.repo.updateSite(site.id, patch as never);
    await indexSite(ctx, site.id, (patch.title as string) ?? site.title, (patch.description as string) ?? site.description ?? null, site.url);
  }
  await ctx.repo
    .recordEvent("refetch", {
      siteId: site.id,
      meta: { provenance: enriched.provenance, aiSkipped },
    })
    .catch(() => {
      // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
    });
}
