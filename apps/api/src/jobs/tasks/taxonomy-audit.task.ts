import { expireStaleDiscoveryCandidates } from "@navhub/store";
import type { AppContext } from "../../context.ts";

/** 分类与标签体系智能治理审计任务（自 jobs.ts 拆分，行数棘轮治理）。 */
export async function runTaxonomyAuditTask(
  ctx: AppContext,
  payload: { dryRun?: boolean; siteLimit?: number },
  run: { jobId: string; shouldStop: () => boolean },
): Promise<void> {
  if (run.shouldStop()) {
    console.info("[navhub-job] taxonomy_audit 执行前已被要求停手，未扫描", { jobId: run.jobId });
    return;
  }
  const expired = await expireStaleDiscoveryCandidates(ctx.repo);
  if (expired > 0) {
    console.info(`[navhub-taxonomy-audit] 归档过期未审采集候选 ${expired} 条`);
  }
  const res = await ctx.repo.runTaxonomyAudit({
    dryRun: payload.dryRun ?? false,
    siteLimit: payload.siteLimit ?? 500,
  });
  const byKind = Object.entries(res.byKind)
    .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))
    .map(([kind, count]) => `${kind}:${count}`)
    .join(" / ");
  console.info(
    `[navhub-taxonomy-audit] 审计完成：${res.proposalsCount} 条提案（${byKind || "无"}）`,
  );
  if (!payload.dryRun) {
    await ctx.repo.audit({
      actor: "system:job-runner",
      actorKind: "job",
      action: "taxonomy.audit.daily",
      target: "taxonomy",
      diff: { proposalsCount: res.proposalsCount, byKind: res.byKind },
    });
  }
}
