/**
 * 采集运营总览（/api/admin/crawl/overview）的聚合层。
 *
 * 从 crawl-operations.ts 抽出（2026-12-15 第 242 轮）：路由文件贴着
 * 行数棘轮基线 1025，采集可观测（双管线/源健康/巡检/cron 布尔/
 * 告警）与 AI 审核 24h 汇总的纯聚合搬到这里，路由只留取数编排与
 * 响应组装。查询与聚合口径与抽取前逐字一致；可观测五行查询仍与
 * 总览主查询同一 Promise.all 并行（loadCrawlObservabilityRows 作为
 * 其中一项），不改变并发与失败语义。
 */
type Row = Record<string, unknown>;

/** ctx.repo.raw 的最小形状（SQL + 参数 -> 行数组）。 */
export type CrawlRawQuery = (sql: string, params?: unknown[]) => Promise<Row[]>;

/** AI 审核近 24h 汇总：坏证据行跳过，不影响运营总览。 */
export function summarizeAiModeration(moderationRows: Row[]) {
  const aiModeration = { windowHours: 24, sampleSize: moderationRows.length, completed: 0, errors: 0, quotaBlocked: 0,
    verdicts: { auto_approve: 0, reject: 0, manual_review: 0 } };
  for (const row of moderationRows) {
    try {
      const evidence = JSON.parse(String(row.evidence_json ?? "{}")) as Record<string, unknown>;
      const ai = evidence.aiModeration && typeof evidence.aiModeration === "object"
        ? evidence.aiModeration as Record<string, unknown> : null;
      if (!ai) continue;
      if (ai.status === "completed") {
        aiModeration.completed++;
        // 显式分支而非 verdicts[ai.verdict]++ 动态键写（fullscan 原型污染扫描口径）
        if (ai.verdict === "auto_approve") aiModeration.verdicts.auto_approve++;
        else if (ai.verdict === "reject") aiModeration.verdicts.reject++;
        else if (ai.verdict === "manual_review") aiModeration.verdicts.manual_review++;
      } else if (ai.status === "error") aiModeration.errors++;
      else if (ai.status === "quota_blocked") aiModeration.quotaBlocked++;
    } catch { /* 坏证据不影响运营总览 */ }
  }
  return aiModeration;
}

export interface CrawlObservabilityRows {
  pipelineTasks: Row[];
  pipelineDue: Row[];
  pipelineEvents: Row[];
  sourceHealth: Row[];
  patrol: Row[];
}

/** 采集可观测五行查询（双管线分开计数，source 前缀判别与分流认领同口径）。 */
export async function loadCrawlObservabilityRows(
  raw: CrawlRawQuery,
  nowMs: number,
): Promise<CrawlObservabilityRows> {
  const [pipelineTasks, pipelineDue, pipelineEvents, sourceHealth, patrol] = await Promise.all([
    // 采集可观测（线2 任务4）：双管线分开计数（source 前缀判别，
    // 与分流认领同口径）、到期队列深度与最老到期时刻、各管线
    // 最近一次运行事件、源健康汇总、站点巡检覆盖。
    raw("SELECT CASE WHEN source LIKE 'crawl:%' THEN 'crawl_sources' ELSE 'crawl_fetch' END AS pipeline, status, COUNT(*) AS total FROM crawl_tasks GROUP BY pipeline, status"),
    raw("SELECT CASE WHEN source LIKE 'crawl:%' THEN 'crawl_sources' ELSE 'crawl_fetch' END AS pipeline, COUNT(*) AS due, MIN(next_run_at) AS oldest_due_at FROM crawl_tasks WHERE status = 'queued' AND next_run_at <= ? GROUP BY pipeline", [nowMs]),
    raw("SELECT kind, MAX(created_at) AS last_at FROM events WHERE kind IN ('crawl_fetch', 'crawl_sources') GROUP BY kind"),
    raw("SELECT MAX(last_run_at) AS last_run_at, MAX(CASE WHEN last_status = 'ok' THEN last_run_at END) AS last_success_at, SUM(CASE WHEN last_status = 'error' THEN 1 ELSE 0 END) AS error_sources, SUM(CASE WHEN enabled AND next_run_at <= ? THEN 1 ELSE 0 END) AS due_sources FROM crawl_sources", [nowMs]),
    raw("SELECT SUM(CASE WHEN last_checked_at IS NULL THEN 1 ELSE 0 END) AS unchecked, SUM(CASE WHEN last_checked_at IS NOT NULL THEN 1 ELSE 0 END) AS checked, MAX(last_checked_at) AS last_checked_at, SUM(CASE WHEN status = 'broken' THEN 1 ELSE 0 END) AS broken FROM sites WHERE deleted_at IS NULL"),
  ]);
  return { pipelineTasks, pipelineDue, pipelineEvents, sourceHealth, patrol };
}

/** 双管线/源健康/巡检/cron 配置布尔与告警的纯聚合（口径逐字保留）。 */
export function buildCrawlObservability(
  rows: CrawlObservabilityRows,
  sourceCounts: Record<string, number>,
  nowMs: number,
) {
  const { pipelineTasks, pipelineDue, pipelineEvents, sourceHealth, patrol } = rows;
  const pipelineOf = (name: string) => {
    const byStatus = Object.fromEntries(
      pipelineTasks.filter(r => String(r.pipeline) === name)
        .map(r => [String(r.status), Number(r.total ?? 0)]),
    );
    const dueRow = pipelineDue.find(r => String(r.pipeline) === name);
    const eventRow = pipelineEvents.find(r => String(r.kind) === name);
    return {
      tasksByStatus: byStatus,
      dueQueued: Number(dueRow?.due ?? 0),
      oldestDueQueuedAt: dueRow?.oldest_due_at == null ? null : Number(dueRow.oldest_due_at),
      lastRunEventAt: eventRow?.last_at == null ? null : Number(eventRow.last_at),
    };
  };
  const pipelines = {
    crawlFetch: pipelineOf("crawl_fetch"),
    crawlSourcesLegacy: pipelineOf("crawl_sources"),
  };
  const sh = sourceHealth[0] ?? {};
  const sourceHealthSummary = {
    lastRunAt: sh.last_run_at == null ? null : Number(sh.last_run_at),
    lastSuccessAt: sh.last_success_at == null ? null : Number(sh.last_success_at),
    errorSources: Number(sh.error_sources ?? 0),
    dueSources: Number(sh.due_sources ?? 0),
  };
  const pt = patrol[0] ?? {};
  const healthPatrol = {
    unchecked: Number(pt.unchecked ?? 0),
    checked: Number(pt.checked ?? 0),
    lastCheckedAt: pt.last_checked_at == null ? null : Number(pt.last_checked_at),
    broken: Number(pt.broken ?? 0),
  };
  // cron 密钥只报「是否配置」布尔，绝不回值；口径是 api 进程 env，
  // web 进程缺密钥时 cron 端点仍会 503（见 cron-auth fail-closed）。
  const cron = {
    cronSecretConfigured: Boolean((process.env.CRON_SECRET ?? "").trim()),
    internalJobTokenConfigured: Boolean((process.env.INTERNAL_JOB_TOKEN ?? "").trim()),
  };
  const alerts: string[] = [];
  if (!cron.cronSecretConfigured && !cron.internalJobTokenConfigured) {
    alerts.push("cron_secret_missing: CRON_SECRET/INTERNAL_JOB_TOKEN 均未配置，视频采集 cron 将 503 停摆");
  }
  const enabledSources = (sourceCounts.true ?? sourceCounts["1"] ?? 0);
  if (enabledSources > 0
    && (pipelines.crawlFetch.lastRunEventAt === null
      || nowMs - pipelines.crawlFetch.lastRunEventAt > 2 * 60 * 60_000)) {
    alerts.push("crawl_fetch_stale: 有启用采集源但 crawl_fetch 超过 2 小时无运行事件");
  }
  if (pipelines.crawlFetch.oldestDueQueuedAt !== null
    && nowMs - pipelines.crawlFetch.oldestDueQueuedAt > 2 * 60 * 60_000) {
    alerts.push("crawl_queue_backlog: crawl_fetch 到期任务积压超过 2 小时");
  }
  if (healthPatrol.checked === 0 && healthPatrol.unchecked > 0) {
    alerts.push("health_patrol_never_ran: 站点健康巡检从未产出 lastCheckedAt，死链率未知");
  }
  return { pipelines, sourceHealth: sourceHealthSummary, healthPatrol, cron, alerts };
}
