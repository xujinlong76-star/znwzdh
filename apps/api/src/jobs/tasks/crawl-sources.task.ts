/**
 * 定时站点采集任务（crawl_sources）。
 *
 * 消费 crawl_sources 表中已启用且到期的来源（或按 payload.sourceId 定向运行），
 * 调用 crawl-engine.ts 落盘 crawl_tasks / site_discovery_candidates 并记录事件摘要。
 */
import type { AppContext } from "../../context.ts";
import type { JobRunHandle } from "../../jobs.ts";
import { runCrawlSource, type CrawlFetchImpl, type CrawlSourceRunReport } from "../../crawl-engine.ts";

export interface CrawlSourcesPayload {
  sourceId?: string | undefined;
  maxUrlsPerSource?: number | undefined;
  maxSources?: number | undefined;
}

export interface CrawlSourcesSummary {
  ranSources: number;
  discoveredTotal: number;
  upsertedTotal: number;
  failedTotal: number;
  reports: CrawlSourceRunReport[];
}

export async function handleCrawlSources(
  ctx: AppContext,
  payload: CrawlSourcesPayload = {},
  run?: JobRunHandle,
  opts: { fetchImpl?: CrawlFetchImpl; now?: number } = {},
): Promise<CrawlSourcesSummary> {
  const now = opts.now ?? Date.now();
  const maxSources = Math.max(1, Math.min(20, Math.floor(payload.maxSources ?? 10)));
  const maxUrls = Math.max(1, Math.min(100, Math.floor(payload.maxUrlsPerSource ?? 30)));

  const sources = payload.sourceId
    ? (() => ctx.repo.getCrawlSourceById(payload.sourceId).then((s) => (s ? [s] : [])))()
    : ctx.repo.listDueCrawlSources(now, maxSources);
  const due = await sources;

  const reports: CrawlSourceRunReport[] = [];
  for (const source of due) {
    if (run?.shouldStop()) break;
    const report = await runCrawlSource(ctx, source, {
      dryRun: false,
      maxUrls,
      fetchImpl: opts.fetchImpl,
      shouldStop: run ? () => run.shouldStop() : undefined,
      now,
    });
    reports.push(report);
  }

  const summary: CrawlSourcesSummary = {
    ranSources: reports.length,
    discoveredTotal: reports.reduce((s, r) => s + r.discoveredCount, 0),
    upsertedTotal: reports.reduce((s, r) => s + r.upsertedCount, 0),
    failedTotal: reports.reduce((s, r) => s + r.failedCount, 0),
    reports,
  };

  await ctx.repo
    .recordEvent("crawl_sources_run", {
      meta: {
        ranSources: summary.ranSources,
        discoveredTotal: summary.discoveredTotal,
        upsertedTotal: summary.upsertedTotal,
        failedTotal: summary.failedTotal,
      },
    })
    .catch(() => {
      // 遥测写库尽力而为，不阻断任务完成
    });

  return summary;
}
