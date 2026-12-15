/**
 * 采集来源注册表仓储（Wave 2 P1-3：从 routes/crawl-sources.ts 收口裸 SQL）。
 */
import { randomUUID } from "node:crypto";
import type { Repository } from "../repository.ts";

export type CrawlSourceKind = "sitemap" | "rss" | "page";

export interface CrawlSourceRecord {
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

const CRAWL_SOURCE_COLUMNS =
  "id,url,kind,enabled,priority,interval_ms,next_run_at,last_run_at,last_status,last_error";

function mapRow(row: Record<string, unknown>): CrawlSourceRecord {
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

export async function listCrawlSources(repo: Repository, limit = 100): Promise<CrawlSourceRecord[]> {
  const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
  const rows = await repo.raw(
    `SELECT ${CRAWL_SOURCE_COLUMNS} FROM crawl_sources ORDER BY priority DESC, id ASC LIMIT ?`,
    [safeLimit],
  );
  return rows.map(mapRow);
}

export async function getCrawlSourceById(repo: Repository, id: string): Promise<CrawlSourceRecord | null> {
  const rows = await repo.raw(
    `SELECT ${CRAWL_SOURCE_COLUMNS} FROM crawl_sources WHERE id = ? LIMIT 1`,
    [id],
  );
  return rows[0] ? mapRow(rows[0]) : null;
}

export async function findCrawlSourceByUrl(
  repo: Repository,
  url: string,
  excludeId?: string,
): Promise<CrawlSourceRecord | null> {
  const rows = excludeId
    ? await repo.raw(
        `SELECT ${CRAWL_SOURCE_COLUMNS} FROM crawl_sources WHERE url = ? AND id <> ? LIMIT 1`,
        [url, excludeId],
      )
    : await repo.raw(`SELECT ${CRAWL_SOURCE_COLUMNS} FROM crawl_sources WHERE url = ? LIMIT 1`, [url]);
  return rows[0] ? mapRow(rows[0]) : null;
}

export async function createCrawlSource(
  repo: Repository,
  input: { url: string; kind: CrawlSourceKind; priority: number; intervalMs: number; now?: number },
): Promise<CrawlSourceRecord> {
  const id = randomUUID();
  const now = input.now ?? Date.now();
  await repo.run(
    "INSERT INTO crawl_sources (id,url,kind,enabled,priority,interval_ms,next_run_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
    [id, input.url, input.kind, 1, input.priority, input.intervalMs, now, now, now],
  );
  return {
    id,
    url: input.url,
    kind: input.kind,
    enabled: true,
    priority: input.priority,
    intervalMs: input.intervalMs,
    nextRunAt: now,
    lastRunAt: null,
    lastStatus: null,
    lastError: null,
  };
}

export async function updateCrawlSource(
  repo: Repository,
  id: string,
  patch: { url?: string; kind?: CrawlSourceKind; enabled?: boolean; priority?: number; intervalMs?: number },
): Promise<CrawlSourceRecord | null> {
  const sets: string[] = [];
  const values: unknown[] = [];
  if (patch.url !== undefined) { sets.push("url = ?"); values.push(patch.url); }
  if (patch.kind !== undefined) { sets.push("kind = ?"); values.push(patch.kind); }
  if (patch.enabled !== undefined) { sets.push("enabled = ?"); values.push(patch.enabled ? 1 : 0); }
  if (patch.priority !== undefined) { sets.push("priority = ?"); values.push(patch.priority); }
  if (patch.intervalMs !== undefined) { sets.push("interval_ms = ?"); values.push(patch.intervalMs); }
  if (sets.length === 0) return getCrawlSourceById(repo, id);
  sets.push("updated_at = ?");
  values.push(Date.now(), id);
  await repo.run(`UPDATE crawl_sources SET ${sets.join(", ")} WHERE id = ?`, values);
  return getCrawlSourceById(repo, id);
}

export async function deleteCrawlSource(repo: Repository, id: string): Promise<boolean> {
  const changes = await repo.runCount("DELETE FROM crawl_sources WHERE id = ?", [id]);
  return changes > 0;
}

/** 列出已启用且到达下次调度时间的采集来源（优先级降序、最早到期优先）。兼容 (now, limit) 与 ({ now, limit }) 两种调用形态。 */
export async function listDueCrawlSources(
  repo: Repository,
  nowOrOptions: number | { limit?: number; now?: number } = Date.now(),
  limitArg = 20,
): Promise<CrawlSourceRecord[]> {
  const now = typeof nowOrOptions === "number" ? nowOrOptions : (nowOrOptions.now ?? Date.now());
  const limit = typeof nowOrOptions === "number" ? limitArg : (nowOrOptions.limit ?? 20);
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  const enabledCond = repo.db.dialect === "pg" ? "(enabled = 1)" : "enabled = 1";
  const rows = await repo.raw(
    `SELECT ${CRAWL_SOURCE_COLUMNS} FROM crawl_sources WHERE ${enabledCond} AND next_run_at <= ? ORDER BY priority DESC, next_run_at ASC, id ASC LIMIT ?`,
    [now, safeLimit],
  );
  return rows.map(mapRow);
}

/** 记录一次来源采集执行结果并推进下一次调度时间。 */
export async function recordCrawlSourceRun(
  repo: Repository,
  id: string,
  input: { status: "ok" | "partial" | "failed"; error?: string | null; nextRunAt: number; now?: number },
): Promise<void> {
  const now = input.now ?? Date.now();
  const err = input.error ? String(input.error).slice(0, 1000) : null;
  await repo.run(
    "UPDATE crawl_sources SET last_run_at = ?, next_run_at = ?, last_status = ?, last_error = ?, updated_at = ? WHERE id = ?",
    [now, input.nextRunAt, input.status, err, now, id],
  );
}

/** 执行器侧类型别名（与 CrawlSourceRecord 同形）。 */
export type CrawlSource = CrawlSourceRecord;

/** 按 id 取采集源（手动单源触发用）；找不到返回 null。 */
export async function getCrawlSource(repo: Repository, id: string): Promise<CrawlSource | null> {
  return getCrawlSourceById(repo, id);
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
 * nextRunAt 由执行器按成功/失败/跳过口径计算，仓储只负责写。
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
