import type { Repository } from "../repository.ts";

/**
 * 采集来源（crawl_sources）仓储：执行器侧的到期扫描与运行回写。
 * 管理台 CRUD 在 routes/crawl-sources.ts（直查同表），这里只收
 * 执行器需要的三件事，避免执行器内嵌 SQL 散落。
 */

export type CrawlSourceKind = "sitemap" | "rss" | "page";

export interface CrawlSource {
  id: string;
  url: string;
  kind: CrawlSourceKind;
  enabled: boolean;
  priority: number;
  intervalMs: number;
  nextRunAt: number;
  lastRunAt: number | null;
  lastStatus: string | null;
  lastError: string | null;
}

const COLUMNS =
  "id,url,kind,enabled,priority,interval_ms,next_run_at,last_run_at,last_status,last_error";

function rowToSource(row: Record<string, unknown>): CrawlSource {
  return {
    id: String(row.id),
    url: String(row.url),
    kind: String(row.kind) as CrawlSourceKind,
    enabled: Boolean(row.enabled),
    priority: Number(row.priority ?? 0),
    intervalMs: Number(row.interval_ms ?? 3_600_000),
    nextRunAt: Number(row.next_run_at ?? 0),
    lastRunAt: row.last_run_at == null ? null : Number(row.last_run_at),
    lastStatus: row.last_status == null ? null : String(row.last_status),
    lastError: row.last_error == null ? null : String(row.last_error),
  };
}

/** 到期可跑的采集源：enabled 且 next_run_at 已到，优先级高者先。 */
export async function listDueCrawlSources(
  repo: Repository,
  options: { limit?: number; now?: number } = {},
): Promise<CrawlSource[]> {
  const now = options.now ?? Date.now();
  const limit = Math.min(100, Math.max(1, Math.floor(options.limit ?? 20)));
  const rows = await repo.raw(
    `SELECT ${COLUMNS} FROM crawl_sources
      WHERE enabled = 1 AND next_run_at <= ?
      ORDER BY priority DESC, next_run_at ASC, id ASC LIMIT ?`,
    [now, limit],
  );
  return rows.map(rowToSource);
}

/** 按 id 取采集源（手动单源触发用）；找不到返回 null。 */
export async function getCrawlSource(repo: Repository, id: string): Promise<CrawlSource | null> {
  const rows = await repo.raw(`SELECT ${COLUMNS} FROM crawl_sources WHERE id = ? LIMIT 1`, [id]);
  return rows[0] ? rowToSource(rows[0]) : null;
}

/**
 * 源级认领（F2-01/F2-05）：两条管线（及多副本）同读到期源时，
 * 以 next_run_at 为 CAS 键抢占——赢家把 next_run_at 推到租约到期
 * （claimUntil），输家跳过本源；赢家跑完由 markCrawlSourceRun 写
 * 真实下次排期，崩溃则租约到期后源自动重新到期（最长延迟一个
 * 租约期，不再是整 interval 最长 7 天）。无新列、无迁移。
 *
 * @returns 是否抢到认领
 */
export async function claimCrawlSource(
  repo: Repository,
  id: string,
  expectedNextRunAt: number,
  claimUntil: number,
  now: number = Date.now(),
): Promise<boolean> {
  const changed = await repo.runCount(
    `UPDATE crawl_sources SET next_run_at = ?, updated_at = ?
      WHERE id = ? AND next_run_at = ? AND enabled = 1`,
    [claimUntil, now, id, expectedNextRunAt],
  );
  return changed > 0;
}

/**
 * 回写一次源运行结果：last_run_at/last_status/last_error/next_run_at 同批落盘。
 * nextRunAt 由执行器按成功/失败/跳过口径计算（成功 = now+interval，
 * 失败退避、robots 不可用下轮重试），仓储只负责写。
 */
export async function markCrawlSourceRun(
  repo: Repository,
  id: string,
  result: { lastRunAt: number; lastStatus: string; lastError: string | null; nextRunAt: number },
): Promise<void> {
  await repo.run(
    `UPDATE crawl_sources
        SET last_run_at = ?, last_status = ?, last_error = ?, next_run_at = ?, updated_at = ?
      WHERE id = ?`,
    [result.lastRunAt, result.lastStatus, result.lastError, result.nextRunAt, result.lastRunAt, id],
  );
}
