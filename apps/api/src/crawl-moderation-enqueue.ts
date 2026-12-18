import type { AppContext } from "./context.ts";

export async function enqueueCrawlModerationJob(
  ctx: AppContext,
  input: { actor: string; actorKind?: string; ip: string },
): Promise<string | null> {
  return ctx.repo.withTransaction(async () => {
    const createdId = await ctx.repo.enqueueJobIfAbsent("crawl_moderate", {
      trigger: "manual",
      actor: input.actor,
    });
    const existing = createdId
      ? []
      : await ctx.repo.raw(
          "SELECT id FROM jobs WHERE kind='crawl_moderate' AND status IN ('pending','running','retrying','cancelling') LIMIT 1",
        );
    await ctx.repo.auditStrict({
      ip: input.ip,
      actor: input.actor,
      actorKind: input.actorKind,
      action: "crawl.moderation_run_enqueue",
      target: createdId ?? String(existing[0]?.id ?? "already-queued"),
      diff: { queued: createdId !== null },
    });
    return createdId;
  });
}
