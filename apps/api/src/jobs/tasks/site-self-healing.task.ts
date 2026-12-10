/**
 * 死链修复提案生成任务（site_self_healing，P1-2 线C）：真查 Wayback +
 * 平替实测，提案落库（实现本体在 healing-proposals.ts，此处只做
 * 入队形态分发与审计落账）。
 *
 * 两种入队形态：
 *  - { siteId }：单站生成。触发点 = health_check 首次转 broken（转态入队）；
 *    站点已恢复时不生成、改为把活跃提案置 expired（自愈恢复不留僵尸提案）。
 *  - { sweep: true }：每日排期兜底，扫「broken 且无活跃提案」逐站入队，
 *    防转态入队丢失（进程崩溃、入队失败）让 broken 站永远没提案。
 * 旧实现只调纯函数现算后写审计：通配 wayback URL 恒真、提案不落库、
 * 且排期 NOT_SCHEDULED + 零入队点，任务注册了但不可达。
 */
import type { AppContext } from "../../context.ts";

export async function runSiteSelfHealingTask(
  ctx: AppContext,
  payload: { siteId?: string; sweep?: boolean },
): Promise<void> {
  const { generateHealingProposal, sweepHealingProposals } = await import("../../healing-proposals.ts");
  if (payload.sweep) {
    const result = await sweepHealingProposals(ctx, { mode: "enqueue" });
    await ctx.repo.recordEvent("site_healing_sweep", { meta: { ...result } }).catch(() => {
      // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
    });
    return;
  }
  if (!payload.siteId) throw new Error("site_self_healing 需要 siteId 或 sweep");
  const site = await ctx.repo.getSite(payload.siteId);
  if (!site) throw new Error("站点不存在: " + payload.siteId);

  if (site.status !== "broken") {
    // 入队后站点已恢复（巡检 200 或运营已修复）：活跃提案随之失效
    await ctx.repo.expireHealingProposalsForSite(site.id);
    return;
  }

  const proposal = await generateHealingProposal(ctx, site);
  if (!proposal) return;

  await ctx.repo.audit({
    actor: "system:job-runner",
    actorKind: "job",
    action: "site.heal",
    target: site.id,
    diff: {
      proposalId: proposal.id,
      proposalKind: proposal.kind,
      targetUrl: proposal.targetUrl,
      diagnosis: (proposal.evidence as { diagnosis?: unknown }).diagnosis,
    },
  });

  await ctx.repo.recordEvent("site_healing", {
    siteId: site.id,
    meta: { proposalId: proposal.id, proposalKind: proposal.kind },
  }).catch(() => {
    // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
  });
}

