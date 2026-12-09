/**
 * Crawl URL 队列消费者。
 * 来源解析只负责发现 URL；此消费者负责访问落地页、补全元数据与正文指纹。
 * 所有网络请求均经 guardedFetch，并在抓取前执行目标域 robots.txt 检查。
 */
import { createHash } from "node:crypto";
import { canonicalizeUrl } from "@navhub/core";
import type { AppContext } from "../../context.ts";
import type { JobRunHandle } from "../../jobs.ts";
import { isRobotsAllowed } from "../../crawl-source-parser.ts";

export const CRAWL_URL_BATCH_SIZE = 20;
export const CRAWL_URL_LEASE_MS = 5 * 60_000;
export const CRAWL_URL_MAX_BYTES = 512 * 1024;

function cleanUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return null;
    return url.toString();
  } catch { return null; }
}

async function canFetchUrl(
  url: string,
  cache: Map<string, string | null | false>,
  guardedFetch: typeof import("@navhub/ai").guardedFetch,
  config: AppContext["config"]["fetch"],
  signal: AbortSignal,
): Promise<boolean> {
  const origin = new URL(url).origin;
  if (cache.has(origin)) {
    const cachedRules = cache.get(origin);
    if (cachedRules === false) return false;
    if (cachedRules === null) return true;
    // Map.get() retains undefined in its type even after has(); fail closed
    // if the cache invariant is ever broken rather than passing it to the parser.
    if (typeof cachedRules !== "string") return false;
    return isRobotsAllowed(cachedRules, url, config.userAgent);
  }
  const result = await guardedFetch(origin + "/robots.txt", {
    ...config, timeoutMs: Math.min(config.timeoutMs, 3_000), maxBytes: 64 * 1024, maxRedirects: 0,
  }, { signal, accept: "text/plain,*/*;q=0.1" });
  if (result.status === 404) {
    cache.set(origin, null);
    return true;
  }
  if (result.status === 401 || result.status === 403) {
    cache.set(origin, false);
    return false;
  }
  if (result.status >= 200 && result.status < 300 && !result.truncated) {
    cache.set(origin, result.body);
    return isRobotsAllowed(result.body, url, config.userAgent);
  }
  throw new Error("robots.txt 获取失败：" + result.status);
}

function readPayload(raw: unknown): Record<string, unknown> {
  try {
    const value = JSON.parse(String(raw ?? "{}")) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch { return {}; }
}

export interface CrawlUrlQueueSummary {
  selected: number;
  completed: number;
  retried: number;
  failed: number;
  robotsDenied: number;
  skipped: number;
  pending: number;
}

export async function handleCrawlUrlQueue(
  ctx: AppContext,
  run: JobRunHandle,
  deps: { now?: () => number; limit?: number } = {},
): Promise<CrawlUrlQueueSummary> {
  const now = deps.now ?? Date.now;
  const summary: CrawlUrlQueueSummary = { selected: 0, completed: 0, retried: 0, failed: 0, robotsDenied: 0, skipped: 0, pending: 0 };
  const timestamp = now();
  const rows = await ctx.repo.raw(
    "SELECT id,url,canonical_url,host,source,payload_json,attempts,max_attempts FROM crawl_tasks " +
    "WHERE (status = 'queued' AND next_run_at <= ?) " +
    "OR (status = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?) " +
    "ORDER BY priority DESC, next_run_at ASC, created_at ASC LIMIT ?",
    [timestamp, timestamp, Math.max(1, Math.min(CRAWL_URL_BATCH_SIZE, Math.floor(deps.limit ?? CRAWL_URL_BATCH_SIZE)))],
  );
  summary.selected = rows.length;
  if (!rows.length) return summary;

  const { guardedFetch } = await import("@navhub/ai");
  const robotsCache = new Map<string, string | null | false>();
  for (const row of rows) {
    if (run.shouldStop()) { summary.skipped += rows.length - summary.completed - summary.retried - summary.failed; break; }
    const id = String(row.id);
    const url = cleanUrl(String(row.url));
    const attempts = Math.max(0, Number(row.attempts) || 0) + 1;
    const maxAttempts = Math.max(1, Math.min(12, Number(row.max_attempts) || 6));
    const startedAt = now();
    // 通过条件更新竞争领取任务；只有成功持有本次租约的 Worker 才能发起网络请求。
    const leaseExpiresAt = startedAt + CRAWL_URL_LEASE_MS;
    await ctx.repo.run(
      "UPDATE crawl_tasks SET status = 'running', attempts = ?, lease_owner = ?, lease_expires_at = ?, updated_at = ? " +
      "WHERE id = ? AND ((status = 'queued' AND next_run_at <= ?) OR " +
      "(status = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?))",
      [attempts, run.runToken, leaseExpiresAt, startedAt, id, startedAt, startedAt],
    );
    const claimed = await ctx.repo.raw(
      "SELECT id FROM crawl_tasks WHERE id = ? AND status = 'running' AND lease_owner = ? AND lease_expires_at = ? LIMIT 1",
      [id, run.runToken, leaseExpiresAt],
    );
    if (!claimed.length) { summary.skipped++; continue; }
    try {
      if (!url) throw new Error("队列 URL 非 HTTP(S) 或包含凭证");
      if (!await canFetchUrl(url, robotsCache, guardedFetch, ctx.config.fetch, run.signal)) {
        summary.robotsDenied++;
        await ctx.repo.run(
          "UPDATE crawl_tasks SET status = 'failed', last_error = ?, lease_owner = NULL, lease_expires_at = NULL, updated_at = ? WHERE id = ? AND lease_owner = ? AND lease_expires_at > ?",
          ["robots.txt 不允许抓取", now(), id, run.runToken, now()],
        );
        continue;
      }
      const response = await guardedFetch(url, {
        ...ctx.config.fetch,
        timeoutMs: Math.min(ctx.config.fetch.timeoutMs, 10_000),
        maxBytes: Math.min(ctx.config.fetch.maxBytes, CRAWL_URL_MAX_BYTES),
        maxRedirects: 0,
      }, { signal: run.signal, accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1" });
      if (response.status < 200 || response.status >= 300) throw new Error("HTTP " + response.status + "（重定向不会自动跟随，请更新候选 URL）");
      if (response.truncated) throw new Error("落地页响应超过 512KB 上限");
      const payload = readPayload(row.payload_json);
      const candidateId = typeof payload.candidateId === "string" ? payload.candidateId : null;
      const finalUrl = cleanUrl(response.finalUrl) ?? url;
      const finalCanonicalUrl = canonicalizeUrl(finalUrl) ?? String(row.canonical_url);
      const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(response.body)?.[1]
        ?.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 500) || null;
      const description = /<meta\b[^>]*(?:name|property)\s*=\s*["'](?:description|og:description)["'][^>]*content\s*=\s*["']([^"']*)["'][^>]*>/i.exec(response.body)?.[1]
        ?? /<meta\b[^>]*content\s*=\s*["']([^"']*)["'][^>]*(?:name|property)\s*=\s*["'](?:description|og:description)["'][^>]*>/i.exec(response.body)?.[1]
        ?? null;
      if (candidateId) {
        // 保留来源扫描阶段已经记录的证据，再叠加落地页抓取证据。
        // 只读取 pending 候选；最终 UPDATE 仍带 status 条件，避免覆盖并发审核结果。
        const candidateRows = await ctx.repo.raw(
          "SELECT evidence_json FROM site_discovery_candidates WHERE id = ? AND status = 'pending' LIMIT 1",
          [candidateId],
        );
        const priorEvidence = readPayload(candidateRows[0]?.evidence_json);
        const evidence = {
          ...priorEvidence,
          ...payload,
          fetchedAt: startedAt,
          finalUrl,
          finalCanonicalUrl,
          contentType: response.contentType,
          contentFingerprint: createHash("sha256").update(response.body).digest("hex"),
          contentBytes: response.bytes,
        };
        await ctx.repo.run(
          "UPDATE site_discovery_candidates " +
          "SET title = CASE WHEN title IS NULL OR title = '' THEN ? ELSE title END, " +
          "description = CASE WHEN description IS NULL OR description = '' THEN ? ELSE description END, " +
          "evidence_json = ?, last_seen_at = ?, updated_at = ? " +
          "WHERE id = ? AND status = 'pending' AND EXISTS (" +
          "SELECT 1 FROM crawl_tasks WHERE id = ? AND lease_owner = ? AND lease_expires_at > ?)",
          [title, description, JSON.stringify(evidence), startedAt, startedAt, candidateId, id, run.runToken, now()],
        );
      }
      // RETURNING 只返回本次仍持有有效租约并成功完成状态转换的行。
      // 不能再用按 id 查询 status 的方式确认：另一个 Worker 可能已完成同一任务，
      // 从而让当前已过期的 Worker 把别人的完成结果计入自己的 summary。
      const completedRows = await ctx.repo.raw(
        "UPDATE crawl_tasks SET status = 'completed', last_error = NULL, lease_owner = NULL, lease_expires_at = NULL, updated_at = ? " +
        "WHERE id = ? AND lease_owner = ? AND lease_expires_at > ? RETURNING id",
        [now(), id, run.runToken, now()],
      );
      if (completedRows.length) summary.completed++; else summary.skipped++;
    } catch (error) {
      if (run.shouldStop()) {
        await ctx.repo.run(
          "UPDATE crawl_tasks SET status = 'queued', next_run_at = ?, lease_owner = NULL, lease_expires_at = NULL, updated_at = ? WHERE id = ? AND lease_owner = ? AND lease_expires_at > ?",
          [now() + 60_000, now(), id, run.runToken, now()],
        );
        summary.skipped++;
        break;
      }
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
      const exhausted = attempts >= maxAttempts;
      const retryAt = now() + Math.min(60 * 60_000, 60_000 * (2 ** Math.min(6, attempts - 1)));
      await ctx.repo.run(
        "UPDATE crawl_tasks SET status = ?, next_run_at = ?, last_error = ?, lease_owner = NULL, lease_expires_at = NULL, updated_at = ? WHERE id = ? AND lease_owner = ? AND lease_expires_at > ?",
        [exhausted ? "failed" : "queued", retryAt, message, now(), id, run.runToken, now()],
      );
      if (exhausted) summary.failed++; else summary.retried++;
      await ctx.repo.recordEvent("crawl_url_task_error", { meta: { taskId: id, host: String(row.host), attempts, exhausted, error: message } }).catch(() => {});
    }
  }
  const pendingRows = await ctx.repo.raw(
    "SELECT COUNT(*) AS total FROM crawl_tasks WHERE status = 'queued' AND next_run_at <= ?",
    [now()],
  );
  summary.pending = Number(pendingRows[0]?.total ?? 0);
  await ctx.repo.recordEvent("crawl_url_tasks", { meta: { ...summary, completedAt: now() } }).catch(() => {});
  return summary;
}
