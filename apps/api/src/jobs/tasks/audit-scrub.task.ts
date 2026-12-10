/**
 * 存量审计脱敏（P1-4A，自 jobs.ts 抽出，巨石文件冻结 ARCH-07）。
 *
 * 先 dry-run 计数，有命中才导出归档并改写。归档文件写
 * data/audit-scrub-archive-<ts>.jsonl（运维归档，不进 git），确认无误后
 * 由运维删除。失败只打日志不阻断启动，但会大声报出——存量明文 token
 * 还在库里时不能静默。
 */
import type { AppContext } from "../../context.ts";

export async function scrubAuditDiffsOnce(ctx: AppContext): Promise<void> {
  try {
    const dry = await ctx.repo.scrubAuditLogDiffs({ dryRun: true });
    if (dry.changed === 0) return;
    const { appendFile, mkdir } = await import("node:fs/promises");
    const { dirname, resolve } = await import("node:path");
    const archivePath = resolve(
      process.env.NAVHUB_AUDIT_SCRUB_ARCHIVE_PATH || `data/audit-scrub-archive-${Date.now()}.jsonl`,
    );
    await mkdir(dirname(archivePath), { recursive: true });
    const applied = await ctx.repo.scrubAuditLogDiffs({
      archive: async (entry) => {
        await appendFile(archivePath, JSON.stringify(entry) + "\n", "utf8");
      },
    });
    console.info(
      `[navhub-job] 审计存量脱敏完成：扫描 ${applied.scanned} 行，改写 ${applied.changed} 行，原 diff 归档于 ${archivePath}`,
    );
    await ctx.repo.audit({
      actor: "system",
      actorKind: "system",
      action: "audit.scrub",
      diff: { scanned: applied.scanned, changed: applied.changed },
    }).catch(() => {
      // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。（审计留痕失败不阻断脱敏主流程，脱敏结果已落库并归档）
    });
  } catch (err) {
    console.error("[navhub-job] 审计存量脱敏失败（存量明文可能仍在库中，下次启动重试）:", err);
  }
}
