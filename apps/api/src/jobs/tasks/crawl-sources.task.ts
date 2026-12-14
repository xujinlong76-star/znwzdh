/**
 * 自动采集来源任务：按 next_run_at 顺序抓取已启用来源，候选只入待审队列。
 * 不自动批准、不直接写正式站点；外部请求统一走 guardedFetch SSRF 防护。
 */
import { randomUUID, createHash } from "node:crypto";
import { canonicalizeUrl } from "@navhub/core";
import { upsertSiteDiscoveryCandidate } from "@navhub/store";
import type { AppContext } from "../../context.ts";
import type { JobRunHandle } from "../../jobs.ts";
import { isRobotsAllowed, parseFeedItems, parsePageItem, parseSitemapItems, type CrawlDiscoveredItem } from "../../crawl-source-parser.ts";
import { handleCrawlUrlQueue } from "./crawl-url-queue.task.ts";

export const CRAWL_SOURCE_BATCH_SIZE = 10;
export const CRAWL_ITEMS_PER_SOURCE = 50;
export const CRAWL_SITEMAP_INDEX_CHILDREN = 5;

export interface CrawlSourceRunSummary {
  sources: number; succeeded: number; failed: number; discovered: number; deduplicated: number; skipped: number; robotsDenied: number;
}

function cleanUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password) return null;
    return u.toString();
  } catch { return null; }
}


async function robotsAllows(
  targetUrl: string,
  cache: Map<string, string | null | false>,
  guardedFetch: typeof import("@navhub/ai").guardedFetch,
  fetchConfig: AppContext["config"]["fetch"],
  signal: AbortSignal,
): Promise<boolean> {
  const origin = new URL(targetUrl).origin;
  if (cache.has(origin)) {
    const cachedRules = cache.get(origin);
    if (cachedRules === false) return false;
    if (cachedRules === null) return true;
    // Map.get() retains undefined in its type even after has(); fail closed
    // if the cache invariant is ever broken rather than passing it to the parser.
    if (typeof cachedRules !== "string") return false;
    return isRobotsAllowed(cachedRules, targetUrl, fetchConfig.userAgent);
  }
  const response = await guardedFetch(origin + "/robots.txt", {
    ...fetchConfig, timeoutMs: Math.min(fetchConfig.timeoutMs, 3_000),
    maxBytes: 64 * 1024, maxRedirects: 0,
  }, { signal, accept: "text/plain,*/*;q=0.1" });
  if (response.status === 404) {
    cache.set(origin, null);
    return true;
  }
  if (response.status === 401 || response.status === 403) {
    cache.set(origin, false);
    return false;
  }
  if (response.status >= 200 && response.status < 300 && !response.truncated) {
    cache.set(origin, response.body);
    return isRobotsAllowed(response.body, targetUrl, fetchConfig.userAgent);
  }
  throw new Error("robots.txt 获取失败：" + response.status);
}

export async function handleCrawlSources(
  ctx: AppContext,
  run: JobRunHandle,
  deps: { now?: () => number } = {},
): Promise<CrawlSourceRunSummary> {
  const now = deps.now ?? Date.now;
  const summary: CrawlSourceRunSummary = { sources: 0, succeeded: 0, failed: 0, discovered: 0, deduplicated: 0, skipped: 0, robotsDenied: 0 };
  const sources = await ctx.repo.raw(
    "SELECT id,url,kind,interval_ms,priority,next_run_at FROM crawl_sources WHERE enabled = 1 AND next_run_at <= ? ORDER BY priority DESC, next_run_at ASC, id ASC LIMIT ?",
    [now(), CRAWL_SOURCE_BATCH_SIZE],
  );
  summary.sources = sources.length;
  const { guardedFetch } = await import("@navhub/ai");
  const robotsCache = new Map<string, string | null | false>();
  for (const row of sources) {
    if (run.shouldStop()) { summary.skipped += sources.length - summary.succeeded - summary.failed; break; }
    const sourceId = String(row.id);
    // 源级认领（F2-01）：以 next_run_at 为 CAS 键抢占，赢家把
    // next_run_at 推到 30 分钟租约，输家跳过——与 crawl_fetch
    // 管线/多副本同读到期源时不再双抓、互覆排期。
    const claimedSource = await ctx.repo.runCount(
      "UPDATE crawl_sources SET next_run_at = ?, updated_at = ? WHERE id = ? AND next_run_at = ? AND enabled = 1",
      [now() + 30 * 60_000, now(), sourceId, Number(row.next_run_at ?? 0)],
    );
    if (!claimedSource) { summary.skipped++; continue; }
    const sourceUrl = cleanUrl(String(row.url));
    const intervalMs = Math.max(60_000, Math.min(7 * 24 * 60 * 60_000, Number(row.interval_ms) || 3_600_000));
    const startedAt = now();
    try {
      if (!sourceUrl) throw new Error("采集来源 URL 非 HTTP(S) 或包含凭证");
      const robotsAllowed = await robotsAllows(sourceUrl, robotsCache, guardedFetch, ctx.config.fetch, run.signal);
      if (run.shouldStop()) { summary.skipped++; break; }
      if (!robotsAllowed) {
        summary.robotsDenied++;
        await ctx.repo.run(
          "UPDATE crawl_sources SET last_run_at = ?, last_status = ?, last_error = ?, next_run_at = ?, updated_at = ? WHERE id = ?",
          [startedAt, "robots_denied", "robots.txt 不允许抓取该来源", startedAt + intervalMs, now(), sourceId],
        );
        continue;
      }
      const response = await guardedFetch(sourceUrl, {
        ...ctx.config.fetch,
        timeoutMs: Math.min(ctx.config.fetch.timeoutMs, 12_000),
        maxBytes: Math.min(ctx.config.fetch.maxBytes, 1_000_000),
        maxRedirects: 0,
      }, { signal: run.signal, accept: "application/xml,application/rss+xml,application/atom+xml,text/html;q=0.9,*/*;q=0.1" });
      if (response.status < 200 || response.status >= 300) throw new Error("HTTP " + response.status + "（采集来源重定向已拒绝；需先逐跳检查目标 robots.txt）");
      if (response.truncated) throw new Error("采集响应超过 1MB 上限，已拒绝截断内容");
      let items: CrawlDiscoveredItem[] = [];
      let childFailures = 0;
      const kind = String(row.kind);
      if (kind === "sitemap") {
        const sitemapRefs = parseSitemapItems(response.body, response.finalUrl, CRAWL_SITEMAP_INDEX_CHILDREN);
        if (/<(?:[\w.-]+:)?sitemapindex\b/i.test(response.body)) {
          for (const ref of sitemapRefs) {
            if (run.shouldStop()) break;
            // Sitemap index 可引用其他域名；必须先检查该域名自己的 robots.txt。
            if (!await robotsAllows(ref.url, robotsCache, guardedFetch, ctx.config.fetch, run.signal)) {
              summary.robotsDenied++;
              continue;
            }
            const nested = await guardedFetch(ref.url, {
              ...ctx.config.fetch, timeoutMs: Math.min(ctx.config.fetch.timeoutMs, 12_000),
              maxBytes: Math.min(ctx.config.fetch.maxBytes, 1_000_000), maxRedirects: 0,
            }, { signal: run.signal, accept: "application/xml,text/xml,*/*;q=0.1" });
            if (nested.status >= 200 && nested.status < 300 && !nested.truncated) {
              items.push(...parseSitemapItems(nested.body, nested.finalUrl, CRAWL_ITEMS_PER_SOURCE - items.length));
            } else if (nested.status >= 300 && nested.status < 400) {
              throw new Error("Sitemap 子文件重定向已拒绝；需先逐跳检查目标 robots.txt");
            } else {
              // 子 sitemap 失败不再静默标 ok（F2-05）：计数后按
              // partial 收尾并缩短下次排期，剩余子表下轮补抓。
              childFailures++;
            }
            if (items.length >= CRAWL_ITEMS_PER_SOURCE) break;
          }
        } else {
          items = parseSitemapItems(response.body, response.finalUrl, CRAWL_ITEMS_PER_SOURCE);
        }
      } else if (kind === "rss") {
        items = parseFeedItems(response.body, response.finalUrl, CRAWL_ITEMS_PER_SOURCE);
      } else if (kind === "page") {
        items = [parsePageItem(response.body, response.finalUrl)];
      } else {
        throw new Error("不支持的采集来源类型: " + kind);
      }

      const seen = new Set<string>();
      let itemFailures = 0;
      let stoppedMidSource = false;
      for (const item of items) {
        if (run.shouldStop()) { summary.skipped++; stoppedMidSource = true; break; }
        const url = cleanUrl(item.url);
        if (!url) { summary.skipped++; continue; }
        const canonicalUrl = canonicalizeUrl(url);
        if (!canonicalUrl || seen.has(canonicalUrl)) { summary.deduplicated++; continue; }
        seen.add(canonicalUrl);
        try {
        const id = randomUUID();
        const before = await ctx.repo.raw("SELECT id FROM site_discovery_candidates WHERE canonical_url = ? LIMIT 1", [canonicalUrl]);
        const candidate = await upsertSiteDiscoveryCandidate(ctx.repo, {
          id, url, canonicalUrl,
          title: item.title,
          description: item.description,
          source: "crawl:" + sourceId,
          evidence: {
            sourceId, sourceKind: kind, sourceUrl,
            discoveryFingerprint: createHash("sha256").update(canonicalUrl + "\n" + (item.title ?? "") + "\n" + (item.description ?? "")).digest("hex"),
            fetchedAt: startedAt,
          },
          now: startedAt,
        });
        const host = new URL(url).hostname.toLowerCase();
        const queueId = randomUUID();
        const queuePayload = JSON.stringify({
          v: 1, pipeline: "crawl_sources",
          candidateId: candidate.id, sourceId, sourceKind: kind, sourceUrl,
          discoveredTitle: item.title, discoveredDescription: item.description,
          discoveryFingerprint: createHash("sha256").update(canonicalUrl + "\n" + (item.title ?? "") + "\n" + (item.description ?? "")).digest("hex"),
        });
        await ctx.repo.run(
          "INSERT INTO crawl_tasks (id,url,canonical_url,host,source,payload_json,status,priority,attempts,max_attempts,next_run_at,created_at,updated_at) " +
          "VALUES (?,?,?,?,?,?,'queued',?,0,6,?,?,?) " +
          // 终态词表统一（F2-01）：本管线终态与 crawl_fetch 同为
          // done/dead_letter；存量 'failed'/'completed' 行按旧词表兼容
          // 复活判定。复活时必须换新 payload——旧 candidateId 已失效，
          // 不换会让 url-queue 把证据写到旧候选上。只复活本管线自己的
          // 行（source 前缀判别），不碰 crawl_fetch 的 dead_letter。
          "ON CONFLICT(canonical_url) DO UPDATE SET " +
          "status = CASE WHEN crawl_tasks.source LIKE 'crawl:%' AND crawl_tasks.status IN ('dead_letter', 'failed') THEN 'queued' ELSE crawl_tasks.status END, " +
          "attempts = CASE WHEN crawl_tasks.source LIKE 'crawl:%' AND crawl_tasks.status IN ('dead_letter', 'failed') THEN 0 ELSE crawl_tasks.attempts END, " +
          "next_run_at = CASE WHEN crawl_tasks.source LIKE 'crawl:%' AND crawl_tasks.status IN ('dead_letter', 'failed') THEN excluded.next_run_at ELSE crawl_tasks.next_run_at END, " +
          "payload_json = CASE WHEN crawl_tasks.source LIKE 'crawl:%' AND crawl_tasks.status IN ('dead_letter', 'failed') THEN excluded.payload_json ELSE crawl_tasks.payload_json END, " +
          "last_error = CASE WHEN crawl_tasks.source LIKE 'crawl:%' AND crawl_tasks.status IN ('dead_letter', 'failed') THEN NULL ELSE crawl_tasks.last_error END, " +
          "updated_at = excluded.updated_at",
          [queueId, url, canonicalUrl, host, "crawl:" + sourceId, queuePayload, Number(row.priority) || 0, startedAt, startedAt, startedAt],
        );
        if (before.length) summary.deduplicated++; else summary.discovered++;
        } catch {
          // 毒丸条目隔离（F2-05）：单条候选/入队失败只计数跳过，
          // 不再拖垮整源（此前一条坏条目让整源 error 并堵死后续）。
          itemFailures++;
          summary.skipped++;
        }
      }
      // 部分完成不推进整周期（F2-05）：停机中途/子表失败/条目失败
      // 时 interval 最长 7 天，推进整周期等于埋掉剩余发现；1 小时
      // 后重扫，canonical 去重防重复。全部完成才推进整周期。
      const partial = stoppedMidSource || childFailures > 0 || itemFailures > 0;
      summary.succeeded++;
      await ctx.repo.run(
        "UPDATE crawl_sources SET last_run_at = ?, last_status = ?, last_error = ?, next_run_at = ?, updated_at = ? WHERE id = ?",
        [startedAt, partial ? "partial" : "ok",
         partial ? `部分完成：子表失败 ${childFailures}、条目失败 ${itemFailures}${stoppedMidSource ? "、停机中途" : ""}` : null,
         startedAt + (partial ? Math.min(intervalMs, 3_600_000) : intervalMs), now(), sourceId],
      );
    } catch (error) {
      if (run.shouldStop()) { summary.skipped++; break; }
      summary.failed++;
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
      await ctx.repo.run(
        "UPDATE crawl_sources SET last_run_at = ?, last_status = ?, last_error = ?, next_run_at = ?, updated_at = ? WHERE id = ?",
        // 失败退避（F2-05）：此前固定 60s，坏源每小时霸占批次名额
        // 饿死其余源；改为 interval 的 1/4 钳制在 [5min, 1h]。
        // 无失败计数列做不了真指数退避，此口径先止饿死。
        [startedAt, "error", message, startedAt + Math.min(3_600_000, Math.max(300_000, Math.floor(intervalMs / 4))), now(), sourceId],
      );
      await ctx.repo.recordEvent("crawl_source_error", { meta: { sourceId, kind: String(row.kind), error: message } }).catch(() => { /* 记录错误事件失败不能覆盖来源自身的失败状态；JobRunner 会按 next_run_at 退避重试。 */ });
    }
  }

  const urlQueue = await handleCrawlUrlQueue(ctx, run, { now });
  await ctx.repo.recordEvent("crawl_sources", { meta: { ...summary, urlQueue, completedAt: now() } }).catch(() => { /* 汇总事件仅用于观测；事件存储短暂故障不能抹掉已完成的来源处理结果。 */ });
  // 来源失败与 URL 队列临时失败均交给 JobRunner 1m/2m 指数退避；
  // 已成功来源 next_run_at 已推进，重试时只会处理到期来源与 URL 队列。
  if (summary.failed > 0 || urlQueue.retried > 0 || urlQueue.pending > 0) {
    throw new Error("采集来源失败 " + summary.failed + " 个，落地页待重试 " + urlQueue.retried + " 个，队列积压 " + urlQueue.pending + " 个，已安排 JobRunner 退避重试");
  }
  return summary;
}
