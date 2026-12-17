/**
 * 站点截图采集登记（U-5 截图管线的数据层）。
 *
 * 两条事实源分工：
 *  - `sites.screenshot_key`：展示事实源。详情槽只认它；采集失败绝不写它，
 *    无图站保持真实占位（图标 +「暂无截图」），不拿失败/占位冒充截图。
 *  - `screenshot_captures`：采集过程事实源。何时采的、采了几次、为什么失败、
 *    下次何时重试（退避），全记在这里。
 *
 * 到期口径（listScreenshotDueSites）：
 *  - 从未采过（无登记行且无 key）→ 立即到期；
 *  - 采过但失败（无 key）→ 退避到期后重试：6h × 2^(连续失败-1)，上限 14 天；
 *  - 有 key 但截图超过 TTL（90 天）→ 刷新到期；刷新失败保留旧图，
 *    同样按退避重试，不把已展示的真图撤掉。
 */
import type { Repository } from "../repository.ts";

/** 截图新鲜期：超过即到期刷新（站点改版后旧截图会误导决策） */
export const SCREENSHOT_TTL_MS = 90 * 24 * 3600 * 1000;
/** 失败退避基数：第一次失败后等 6 小时再试 */
export const SCREENSHOT_BACKOFF_BASE_MS = 6 * 3600 * 1000;
/** 失败退避上限 */
export const SCREENSHOT_BACKOFF_MAX_MS = 14 * 24 * 3600 * 1000;

export interface ScreenshotCaptureRecord {
  siteId: string;
  status: "ok" | "failed";
  assetKey: string | null;
  bytes: number | null;
  width: number | null;
  height: number | null;
  error: string | null;
  attempts: number;
  failures: number;
  capturedAt: number | null;
  lastAttemptAt: number;
}

export interface ScreenshotDueSite {
  id: string;
  url: string;
  title: string;
  attempts: number;
  failures: number;
  /** true = 已有旧图、这次是刷新；false = 从未有图 */
  refresh: boolean;
}

export interface ScreenshotStats {
  activeSites: number;
  withScreenshot: number;
  captureOk: number;
  captureFailed: number;
  dueNow: number;
}

/** 连续失败 n 次后的退避时长（n=0 → 0，立即可采） */
export function screenshotBackoffMs(failures: number): number {
  if (failures <= 0) return 0;
  return Math.min(SCREENSHOT_BACKOFF_BASE_MS * 2 ** (failures - 1), SCREENSHOT_BACKOFF_MAX_MS);
}

function rowToCapture(row: Record<string, unknown>): ScreenshotCaptureRecord {
  return {
    siteId: String(row.site_id),
    status: row.status === "ok" ? "ok" : "failed",
    assetKey: row.asset_key != null ? String(row.asset_key) : null,
    bytes: row.bytes != null ? Number(row.bytes) : null,
    width: row.width != null ? Number(row.width) : null,
    height: row.height != null ? Number(row.height) : null,
    error: row.error != null ? String(row.error) : null,
    attempts: Number(row.attempts ?? 0),
    failures: Number(row.failures ?? 0),
    capturedAt: row.captured_at != null ? Number(row.captured_at) : null,
    lastAttemptAt: Number(row.last_attempt_at ?? 0),
  };
}

export async function getScreenshotCapture(
  repo: Repository,
  siteId: string,
): Promise<ScreenshotCaptureRecord | null> {
  const rows = await repo.raw("SELECT * FROM screenshot_captures WHERE site_id = ?", [siteId]);
  return rows[0] ? rowToCapture(rows[0]) : null;
}

/**
 * 到期站点清单（采集任务与批量 worker 共用同一口径）。
 *
 * SQL 先粗筛（无 key / 无成功时间 / 截图过期），退避在 JS 按连续失败数精确算——
 * 指数退避写进 SQL 要在两个方言里各写一遍幂运算，JS 算一份更可靠；
 * 候选量级是全站 6,689 行以内，粗筛后逐行判定的代价可忽略。
 */
export async function listScreenshotDueSites(
  repo: Repository,
  options: { limit: number; now?: number; ttlMs?: number },
): Promise<ScreenshotDueSite[]> {
  const now = options.now ?? Date.now();
  const staleBefore = now - (options.ttlMs ?? SCREENSHOT_TTL_MS);
  const rows = await repo.raw(
    `SELECT s.id, s.url, s.title, s.screenshot_key,
            c.attempts, c.failures, c.captured_at, c.last_attempt_at
       FROM sites s
       LEFT JOIN screenshot_captures c ON c.site_id = s.id
      WHERE s.status = 'active' AND s.enabled = ${repo.enabledLiteral} AND s.deleted_at IS NULL
        AND (s.screenshot_key IS NULL OR c.captured_at IS NULL OR c.captured_at < ?)
      ORDER BY COALESCE(c.last_attempt_at, 0) ASC, s.id ASC`,
    [staleBefore],
  );
  const due: ScreenshotDueSite[] = [];
  for (const row of rows) {
    const failures = Number(row.failures ?? 0);
    const lastAttemptAt = row.last_attempt_at != null ? Number(row.last_attempt_at) : null;
    if (lastAttemptAt !== null && now - lastAttemptAt < screenshotBackoffMs(failures)) continue;
    due.push({
      id: String(row.id),
      url: String(row.url),
      title: String(row.title),
      attempts: Number(row.attempts ?? 0),
      failures,
      refresh: row.screenshot_key != null,
    });
    if (due.length >= options.limit) break;
  }
  return due;
}

/** 采集成功登记：写登记行（status=ok、连续失败清零）。sites.screenshot_key 由调用方经 updateSite 写。 */
export async function recordScreenshotSuccess(
  repo: Repository,
  siteId: string,
  input: { assetKey: string; bytes: number; width: number; height: number; now?: number },
): Promise<void> {
  const now = input.now ?? Date.now();
  await repo.run(
    `INSERT INTO screenshot_captures
       (site_id, status, asset_key, bytes, width, height, error, attempts, failures, captured_at, last_attempt_at, created_at, updated_at)
     VALUES (?, 'ok', ?, ?, ?, ?, NULL, 1, 0, ?, ?, ?, ?)
     ON CONFLICT(site_id) DO UPDATE SET
       status = 'ok', asset_key = excluded.asset_key, bytes = excluded.bytes,
       width = excluded.width, height = excluded.height, error = NULL,
       attempts = screenshot_captures.attempts + 1, failures = 0,
       captured_at = excluded.captured_at, last_attempt_at = excluded.last_attempt_at,
       updated_at = excluded.updated_at`,
    [siteId, input.assetKey, input.bytes, input.width, input.height, now, now, now, now],
  );
}

/**
 * 采集失败登记：只写登记行，绝不碰 sites.screenshot_key。
 * 已有成功截图时 status 保持 ok（旧图继续展示），只累加连续失败与错误；
 * 从未成功时 status=failed。两种情形都按连续失败退避重试。
 */
export async function recordScreenshotFailure(
  repo: Repository,
  siteId: string,
  input: { error: string; now?: number },
): Promise<void> {
  const now = input.now ?? Date.now();
  await repo.run(
    `INSERT INTO screenshot_captures
       (site_id, status, asset_key, bytes, width, height, error, attempts, failures, captured_at, last_attempt_at, created_at, updated_at)
     VALUES (?, 'failed', NULL, NULL, NULL, NULL, ?, 1, 1, NULL, ?, ?, ?)
     ON CONFLICT(site_id) DO UPDATE SET
       status = CASE WHEN screenshot_captures.captured_at IS NOT NULL THEN 'ok' ELSE 'failed' END,
       error = excluded.error,
       attempts = screenshot_captures.attempts + 1,
       failures = screenshot_captures.failures + 1,
       last_attempt_at = excluded.last_attempt_at,
       updated_at = excluded.updated_at`,
    [siteId, input.error.slice(0, 500), now, now, now],
  );
}

/** 清除截图登记（sites.screenshot_key 与资产文件由调用方处理） */
export async function deleteScreenshotCapture(repo: Repository, siteId: string): Promise<void> {
  await repo.run("DELETE FROM screenshot_captures WHERE site_id = ?", [siteId]);
}

export async function screenshotStats(
  repo: Repository,
  options: { now?: number; ttlMs?: number } = {},
): Promise<ScreenshotStats> {
  const now = options.now ?? Date.now();
  const [siteRows, captureRows, due] = await Promise.all([
    repo.raw(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN screenshot_key IS NOT NULL THEN 1 ELSE 0 END) AS with_key
         FROM sites WHERE status = 'active' AND enabled = ${repo.enabledLiteral} AND deleted_at IS NULL`,
      [],
    ),
    repo.raw(
      `SELECT SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END) AS ok,
              SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
         FROM screenshot_captures`,
      [],
    ),
    listScreenshotDueSites(repo, { limit: Number.MAX_SAFE_INTEGER, now, ttlMs: options.ttlMs }),
  ]);
  return {
    activeSites: Number(siteRows[0]?.total ?? 0),
    withScreenshot: Number(siteRows[0]?.with_key ?? 0),
    captureOk: Number(captureRows[0]?.ok ?? 0),
    captureFailed: Number(captureRows[0]?.failed ?? 0),
    dueNow: due.length,
  };
}
