/**
 * 采集执行器（crawl_fetch，P1-2 线A）。
 *
 * 此前 crawl_sources / crawl_tasks / site_discovery_candidates 三张治理表
 * 只有管理台与审核面在读，生产侧零写入——采集流水线是空转的治理外壳。
 * 本任务把生产侧接上：
 *
 *   生产者：到期 crawl_sources → robots 三态判定 → guardedFetch 抓
 *     sitemap/RSS（page 源只入队根任务）→ URL 规范化后批量入
 *     crawl_tasks（canonical 唯一去重）→ 回写源运行状态与下次排期。
 *   消费者：host 串行认领（队列层硬约束）→ per-host 令牌桶限速 →
 *     robots 按 path 判定 → guardedFetch 抓页面 → 已收录跳过计数、
 *     近重复证据 → upsertSiteDiscoveryCandidate 产出候选（入站归线B，
 *     本线只到候选表）→ 列表页展开同 host 链接（深度上限内）。
 *
 * 停机/预算语义继承 P0-5 与 plugin_audit 模式：
 *   - 批边界查 run.shouldStop()；signal 中止（取消/停机/硬超时）时
 *     在途任务 deferred 退回队列（不消耗尝试），不续排（小时级 cron
 *     兜底重启），Runner 按 cancelled 收尾；
 *   - 软预算（默认 25 分钟，硬超时 30 分钟）或单轮任务上限到点且队列
 *     仍有到期任务 → 以本 run 为键续排一轮 crawl_fetch 立即接力
 *     （dedupe 键带 jobId，避免与本轮自身撞去重）；
 *   - 进度经 updateJobPayloadProgress 的 run_token CAS 落盘，CAS 失败
 *     = 执行代次已被接管，立即停手防双写。
 *
 * 合规与安全：所有出站走 guardedFetch（SSRF 防护不降）；robots
 * Disallow 的路径零请求（判定在抓取前）；robots 5xx 本轮跳过该
 * host（deferred 15 分钟后重试）；SSRF 拦截的任务置
 * hold_for_review 交运营，不反复重试。
 *
 * 手动触发：POST /api/jobs { "kind": "crawl_fetch", "payload": {} }
 * 或 payload { "sourceId": "<crawl_sources.id>" } 单源触发。
 * 跑完后查事件流：events 表 kind='crawl_fetch' 的最新一行 meta 即本轮报告。
 */

import { randomUUID } from "node:crypto";
import { extractMetadata, guardedFetch, SsrfBlockedError } from "@navhub/ai";
import { canonicalizeUrl, siteDedupeKey } from "@navhub/core";
import {
  claimCrawlSource,
  claimCrawlTasks,
  completeCrawlTask,
  countDueCrawlTasks,
  enqueueCrawlTasks,
  getCrawlSource,
  listDueCrawlSources,
  markCrawlSourceRun,
  upsertSiteDiscoveryCandidate,
  type CrawlSource,
  type CrawlTask,
  type CrawlTaskPayload,
  type EnqueueCrawlTaskInput,
} from "@navhub/store";
import type { AppContext } from "../../context.ts";
import type { JobRunHandle } from "../../jobs.ts";
import { getRobotsVerdict } from "../../crawl/robots-rules.ts";
import { HostRateLimiter } from "../../crawl/crawl-rate-limit.ts";
import {
  countTextTokens,
  decodeCrawlBody,
  extractPageLinks,
  looksLikeHtml,
  parseFeed,
  parseSitemap,
} from "../../crawl/crawl-parse.ts";

export interface CrawlFetchPayload {
  /** 单源触发：只跑这个 crawl_sources.id（忽略到期判定） */
  sourceId?: string;
  /** 本轮最多消费的任务数（默认 NAVHUB_CRAWL_MAX_TASKS_PER_RUN=200） */
  maxTasks?: number;
  /** 本轮最多处理的到期源数（默认 20） */
  maxSources?: number;
}

export interface CrawlFetchOptions {
  hostIntervalMs?: number;
  maxHosts?: number;
  maxTasksPerRun?: number;
  maxUrlsPerSource?: number;
  leaseMs?: number;
  maxDepth?: number;
  maxSourcesPerRun?: number;
  /** 软预算（毫秒）：到点收手并续排；默认 25 分钟（硬超时 30 分钟留余量） */
  runBudgetMs?: number;
  /** 单次抓取超时（毫秒） */
  fetchTimeoutMs?: number;
  /** robots 不可用时的 deferred 间隔（毫秒），默认 15 分钟 */
  robotsRetryMs?: number;
  /** 每页展开链接上限，默认 200 */
  maxLinksPerPage?: number;
}

export interface CrawlFetchStats {
  sourcesDue: number;
  sourcesOk: number;
  sourcesPartial: number;
  sourcesError: number;
  sourcesSkippedRobots: number;
  tasksEnqueued: number;
  tasksProcessed: number;
  tasksDone: number;
  tasksRetried: number;
  tasksDeferred: number;
  tasksDeadLettered: number;
  tasksHeldForReview: number;
  candidatesProduced: number;
  alreadyIndexed: number;
  robotsDisallowed: number;
  nonHtml: number;
  http4xx: number;
  continued: boolean;
  stopReason: "drained" | "task_cap" | "budget" | "aborted" | "ownership_lost";
}

const RETRY_BACKOFF_MS = [60_000, 300_000, 900_000, 3_600_000];

function envInt(name: string, fallback: number, min: number, max: number): number {
  const raw = Number(process.env[name]);
  if (!Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(raw)));
}

function resolveOptions(payload: CrawlFetchPayload, opts: CrawlFetchOptions) {
  return {
    hostIntervalMs: opts.hostIntervalMs ?? envInt("NAVHUB_CRAWL_HOST_INTERVAL_MS", 2_000, 0, 60_000),
    maxHosts: opts.maxHosts ?? envInt("NAVHUB_CRAWL_MAX_HOSTS", 4, 1, 16),
    maxTasksPerRun:
      payload.maxTasks ?? opts.maxTasksPerRun ?? envInt("NAVHUB_CRAWL_MAX_TASKS_PER_RUN", 200, 1, 10_000),
    maxUrlsPerSource: opts.maxUrlsPerSource ?? envInt("NAVHUB_CRAWL_MAX_URLS_PER_SOURCE", 2_000, 1, 50_000),
    leaseMs: opts.leaseMs ?? envInt("NAVHUB_CRAWL_LEASE_MS", 120_000, 5_000, 900_000),
    maxDepth: opts.maxDepth ?? envInt("NAVHUB_CRAWL_MAX_DEPTH", 1, 0, 3),
    maxSourcesPerRun:
      payload.maxSources ?? opts.maxSourcesPerRun ?? envInt("NAVHUB_CRAWL_MAX_SOURCES_PER_RUN", 20, 1, 100),
    runBudgetMs: opts.runBudgetMs ?? envInt("NAVHUB_CRAWL_RUN_BUDGET_MS", 25 * 60_000, 1_000, 29 * 60_000),
    fetchTimeoutMs: opts.fetchTimeoutMs ?? 15_000,
    robotsRetryMs: opts.robotsRetryMs ?? 15 * 60_000,
    maxLinksPerPage: opts.maxLinksPerPage ?? 200,
  };
}

function parsePayload(payload: unknown): CrawlFetchPayload {
  if (!payload || typeof payload !== "object") return {};
  const p = payload as Record<string, unknown>;
  const out: CrawlFetchPayload = {};
  if (typeof p.sourceId === "string" && p.sourceId.trim()) out.sourceId = p.sourceId.trim().slice(0, 200);
  if (typeof p.maxTasks === "number" && Number.isFinite(p.maxTasks)) {
    out.maxTasks = Math.min(10_000, Math.max(1, Math.floor(p.maxTasks)));
  }
  if (typeof p.maxSources === "number" && Number.isFinite(p.maxSources)) {
    out.maxSources = Math.min(100, Math.max(1, Math.floor(p.maxSources)));
  }
  return out;
}

/** 规范化并校验待入队 URL；非法/非 http(s) 返回 null。 */
function normalizeCandidateUrl(raw: string): { url: string; canonicalUrl: string; host: string } | null {
  const canonicalUrl = canonicalizeUrl(raw);
  if (!canonicalUrl) return null;
  try {
    const u = new URL(canonicalUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (u.username || u.password) return null;
    return { url: canonicalUrl, canonicalUrl, host: u.host };
  } catch {
    return null;
  }
}

export async function runCrawlFetch(
  ctx: AppContext,
  payload: unknown,
  run: JobRunHandle,
  opts: CrawlFetchOptions = {},
): Promise<void> {
  const parsed = parsePayload(payload);
  const cfg = resolveOptions(parsed, opts);
  const repo = ctx.repo;
  const startedAt = Date.now();
  const softDeadline = startedAt + cfg.runBudgetMs;
  const limiter = new HostRateLimiter({ minIntervalMs: cfg.hostIntervalMs });
  const owner = `${run.jobId}:${run.runToken}`;
  const fetchOptions = {
    timeoutMs: cfg.fetchTimeoutMs,
    maxBytes: 4 * 1024 * 1024,
    maxRedirects: 5,
    allowPrivateNetworks: ctx.config.fetch.allowPrivateNetworks,
    userAgent: ctx.config.fetch.userAgent,
  };

  const stats: CrawlFetchStats = {
    sourcesDue: 0, sourcesOk: 0, sourcesPartial: 0, sourcesError: 0, sourcesSkippedRobots: 0,
    tasksEnqueued: 0, tasksProcessed: 0, tasksDone: 0, tasksRetried: 0, tasksDeferred: 0,
    tasksDeadLettered: 0, tasksHeldForReview: 0, candidatesProduced: 0, alreadyIndexed: 0,
    robotsDisallowed: 0, nonHtml: 0, http4xx: 0, continued: false, stopReason: "drained",
  };
  let ownershipLost = false;

  const persistProgress = async (): Promise<void> => {
    if (ownershipLost) return;
    const remaining = await countDueCrawlTasks(repo).catch(() => {
      /* 计数失败按 0 处理：进度 total 暂时少算，下一轮 persist 会重算；
         为一次计数失败拖垮整个抓取轮次不值得。 */
      return 0;
    });
    const ok = await repo.updateJobPayloadProgress(
      run.jobId,
      { ...parsed, stats: { ...stats } },
      { done: stats.tasksProcessed, total: stats.tasksProcessed + remaining },
      run.runToken,
    );
    if (!ok) ownershipLost = true;
  };

  const enqueue = async (inputs: EnqueueCrawlTaskInput[]): Promise<number> => {
    if (inputs.length === 0) return 0;
    const inserted = await enqueueCrawlTasks(repo, inputs);
    stats.tasksEnqueued += inserted;
    return inserted;
  };

  const buildTask = (
    rawUrl: string,
    taskPayload: CrawlTaskPayload,
    priority: number,
  ): EnqueueCrawlTaskInput | null => {
    const normalized = normalizeCandidateUrl(rawUrl);
    if (!normalized) return null;
    return {
      url: normalized.url,
      canonicalUrl: normalized.canonicalUrl,
      host: normalized.host,
      source: taskPayload.sourceId,
      payload: taskPayload,
      priority,
    };
  };

  /* ------------------------------ 生产者 ------------------------------ */

  const produceFromSource = async (source: CrawlSource): Promise<void> => {
    const now = Date.now();
    const verdict = await getRobotsVerdict(source.url, { fetchOptions, signal: run.signal });
    if (verdict.verdict === "disallowed") {
      stats.sourcesSkippedRobots += 1;
      await markCrawlSourceRun(repo, source.id, {
        lastRunAt: now, lastStatus: "skipped_robots", lastError: verdict.reason,
        nextRunAt: now + source.intervalMs,
      });
      return;
    }
    if (verdict.verdict === "skip") {
      stats.sourcesError += 1;
      const ssrf = verdict.reason.startsWith("ssrf_blocked");
      await markCrawlSourceRun(repo, source.id, {
        lastRunAt: now, lastStatus: "error", lastError: verdict.reason,
        nextRunAt: now + (ssrf ? source.intervalMs : Math.min(source.intervalMs, cfg.robotsRetryMs)),
      });
      return;
    }
    // page 源：只入队根任务，抓取与展开交给消费者（同一条限速/robots 路径）
    if (source.kind === "page") {
      const input = buildTask(source.url, {
        taskKind: "page", sourceId: source.id, sourceKind: "page", depth: 0, expandLinks: true,
      }, source.priority);
      const inserted = input ? await enqueue([input]) : 0;
      stats.sourcesOk += 1;
      await markCrawlSourceRun(repo, source.id, {
        lastRunAt: now, lastStatus: "ok",
        lastError: inserted === 0 ? "根任务已在队列或已处理（canonical 去重）" : null,
        nextRunAt: now + source.intervalMs,
      });
      return;
    }
    let host: string;
    try {
      host = new URL(source.url).host;
    } catch {
      stats.sourcesError += 1;
      await markCrawlSourceRun(repo, source.id, {
        lastRunAt: now, lastStatus: "error", lastError: "源 URL 非法",
        nextRunAt: now + source.intervalMs,
      });
      return;
    }
    await limiter.acquire(host, verdict.crawlDelayMs, run.signal);
    let res;
    try {
      res = await guardedFetch(source.url, fetchOptions, {
        accept: source.kind === "sitemap" ? "application/xml,text/xml,*/*" : "application/rss+xml,application/atom+xml,application/xml,*/*",
        signal: run.signal,
      });
    } catch (err) {
      stats.sourcesError += 1;
      const ssrf = err instanceof SsrfBlockedError;
      await markCrawlSourceRun(repo, source.id, {
        lastRunAt: now, lastStatus: "error",
        lastError: ssrf ? "ssrf_blocked: 源抓取被 SSRF 防护拦截" : `源抓取失败：${err instanceof Error ? err.message : String(err)}`,
        nextRunAt: now + (ssrf ? source.intervalMs : Math.min(source.intervalMs, cfg.robotsRetryMs)),
      });
      return;
    }
    if (res.status >= 400) {
      stats.sourcesError += 1;
      await markCrawlSourceRun(repo, source.id, {
        lastRunAt: now, lastStatus: "error", lastError: `源返回 HTTP ${res.status}`,
        nextRunAt: now + (res.status >= 500 || res.status === 429
          ? Math.min(source.intervalMs, cfg.robotsRetryMs)
          : source.intervalMs),
      });
      return;
    }
    const text = decodeCrawlBody(res.body, res.bodyBytes);
    if (text === null) {
      stats.sourcesError += 1;
      await markCrawlSourceRun(repo, source.id, {
        lastRunAt: now, lastStatus: "error", lastError: "源正文 gzip 解压失败",
        nextRunAt: now + source.intervalMs,
      });
      return;
    }
    const inputs: EnqueueCrawlTaskInput[] = [];
    let discovered = 0;
    if (source.kind === "sitemap") {
      const parsedSitemap = parseSitemap(text);
      for (const child of parsedSitemap.sitemaps) {
        discovered += 1;
        const input = buildTask(child, {
          taskKind: "sitemap", sourceId: source.id, sourceKind: "sitemap", depth: 1,
        }, source.priority);
        if (input) inputs.push(input);
      }
      for (const entry of parsedSitemap.urls) {
        discovered += 1;
        const input = buildTask(entry.loc, {
          taskKind: "page", sourceId: source.id, sourceKind: "sitemap", depth: 0, lastmod: entry.lastmod,
        }, source.priority);
        if (input) inputs.push(input);
      }
    } else {
      for (const item of parseFeed(text)) {
        discovered += 1;
        const input = buildTask(item.link, {
          taskKind: "page", sourceId: source.id, sourceKind: "rss", depth: 0,
          titleHint: item.title, descriptionHint: item.description,
        }, source.priority);
        if (input) inputs.push(input);
      }
    }
    const truncated = inputs.length > cfg.maxUrlsPerSource;
    await enqueue(truncated ? inputs.slice(0, cfg.maxUrlsPerSource) : inputs);
    // 部分完成/解析为空不推进整周期（F2-05）：interval 最长 7 天，
    // 截断或空解析推进整周期等于把剩余 URL 埋一周；1 小时后重扫，
    // canonical 去重保证已入队的不重复生产。
    const partial = truncated || discovered === 0;
    if (partial) stats.sourcesPartial += 1;
    else stats.sourcesOk += 1;
    await markCrawlSourceRun(repo, source.id, {
      lastRunAt: now,
      lastStatus: partial ? "partial" : "ok",
      lastError: truncated
        ? `发现 ${discovered} 条 URL，超出单源单轮上限 ${cfg.maxUrlsPerSource}，本轮截断`
        : discovered === 0
          ? "源未发现任何 URL（解析为空）"
          : null,
      nextRunAt: now + (partial ? Math.min(source.intervalMs, 3_600_000) : source.intervalMs),
    });
  };

  const sources = parsed.sourceId
    ? await getCrawlSource(repo, parsed.sourceId).then((s) => (s ? [s] : []))
    : await listDueCrawlSources(repo, { limit: cfg.maxSourcesPerRun });
  stats.sourcesDue = sources.length;
  for (const source of sources) {
    if (run.shouldStop() || ownershipLost) break;
    if (Date.now() >= softDeadline) break;
    // 源级认领（F2-01）：与 crawl_sources 管线/多副本同读到期源时
    // 只有 CAS 赢家生产，输家跳过——不再双抓同源、互相覆盖
    // next_run_at。租约 30 分钟覆盖单源生产上限，崩溃后自动到期。
    const claimNow = Date.now();
    const claimed = await claimCrawlSource(
      repo, source.id, source.nextRunAt, claimNow + 30 * 60_000, claimNow,
    );
    if (!claimed) continue;
    await produceFromSource(source);
  }
  await persistProgress();

  /* ------------------------------ 消费者 ------------------------------ */

  const retryAtFor = (task: CrawlTask): number => {
    const idx = Math.min(Math.max(task.attempts - 1, 0), RETRY_BACKOFF_MS.length - 1);
    return Date.now() + RETRY_BACKOFF_MS[idx]!;
  };

  const nearDuplicateEvidence = async (
    finalUrl: string,
    canonicalUrl: string,
  ): Promise<{ exactDuplicateOf?: string; nearDuplicateCandidates: string[] }> => {
    // scheme 变体精确命中已收录站（findSiteByUrl 已折 www/尾斜杠，scheme 需显式试）
    try {
      const u = new URL(finalUrl);
      const flipped = `${u.protocol === "https:" ? "http:" : "https:"}//${u.host}${u.pathname}${u.search}`;
      const flippedSite = await repo.findSiteByUrl(flipped);
      if (flippedSite) return { exactDuplicateOf: flippedSite.url, nearDuplicateCandidates: [] };
    } catch {
      // 变体查询失败不阻断候选产出
    }
    const near: string[] = [];
    try {
      const u = new URL(canonicalUrl);
      const prefix = `${u.protocol}//${u.host}/%`;
      const rows = await repo.raw(
        "SELECT url, canonical_url FROM site_discovery_candidates WHERE canonical_url LIKE ? AND canonical_url != ? LIMIT 50",
        [prefix, canonicalUrl],
      );
      const key = siteDedupeKey(canonicalUrl);
      for (const row of rows) {
        if (siteDedupeKey(String(row.canonical_url)) === key) {
          near.push(String(row.url));
          if (near.length >= 5) break;
        }
      }
    } catch {
      // 近重复证据是加分项，查询失败按无证据处理
    }
    return { nearDuplicateCandidates: near };
  };

  const processTask = async (task: CrawlTask): Promise<void> => {
    const finish = async (outcome: Parameters<typeof completeCrawlTask>[3]): Promise<void> => {
      const ok = await completeCrawlTask(repo, task.id, owner, outcome);
      if (!ok) {
        ownershipLost = true;
        return;
      }
      switch (outcome.kind) {
        case "done": stats.tasksDone += 1; break;
        case "retry":
          if (task.attempts >= task.maxAttempts) stats.tasksDeadLettered += 1;
          else stats.tasksRetried += 1;
          break;
        case "deferred": stats.tasksDeferred += 1; break;
        case "dead_letter": stats.tasksDeadLettered += 1; break;
        case "hold_for_review": stats.tasksHeldForReview += 1; break;
      }
    };

    const taskPayload = task.payload;
    if (!taskPayload || (taskPayload.taskKind !== "page" && taskPayload.taskKind !== "sitemap")) {
      await finish({ kind: "dead_letter", error: "任务 payload 不合法（缺 taskKind）" });
      return;
    }
    const verdict = await getRobotsVerdict(task.url, { fetchOptions, signal: run.signal });
    if (verdict.verdict === "disallowed") {
      stats.robotsDisallowed += 1;
      await finish({ kind: "done", note: `robots_disallowed: ${verdict.reason}` });
      return;
    }
    if (verdict.verdict === "skip") {
      if (verdict.reason.startsWith("ssrf_blocked")) {
        await finish({ kind: "hold_for_review", error: verdict.reason });
      } else {
        await finish({ kind: "deferred", error: verdict.reason, retryAt: Date.now() + cfg.robotsRetryMs });
      }
      return;
    }
    try {
      await limiter.acquire(task.host, verdict.crawlDelayMs, run.signal);
    } catch {
      // 限速等待被中止（停机/取消）：退回队列不消耗尝试
      await finish({ kind: "deferred", error: "任务中止信号打断限速等待", retryAt: Date.now() + 60_000 });
      return;
    }
    let res;
    try {
      res = await guardedFetch(task.url, fetchOptions, {
        accept: taskPayload.taskKind === "sitemap" ? "application/xml,text/xml,*/*" : "text/html,*/*",
        signal: run.signal,
      });
    } catch (err) {
      if (err instanceof SsrfBlockedError) {
        await finish({ kind: "hold_for_review", error: "ssrf_blocked: 抓取被 SSRF 防护拦截" });
      } else if (run.signal.aborted) {
        await finish({ kind: "deferred", error: "任务中止信号打断抓取", retryAt: Date.now() + 60_000 });
      } else {
        await finish({
          kind: "retry",
          error: `抓取失败：${err instanceof Error ? err.message : String(err)}`,
          retryAt: retryAtFor(task),
        });
      }
      return;
    }
    if (res.status === 429 || res.status >= 500) {
      await finish({ kind: "retry", error: `HTTP ${res.status}`, retryAt: retryAtFor(task) });
      return;
    }
    if (res.status >= 400) {
      stats.http4xx += 1;
      await finish({ kind: "done", note: `http_4xx: HTTP ${res.status}` });
      return;
    }
    if (res.status < 200 || res.status >= 300) {
      await finish({ kind: "done", note: `http_other: HTTP ${res.status}` });
      return;
    }
    const text = decodeCrawlBody(res.body, res.bodyBytes);
    if (text === null) {
      await finish({ kind: "done", note: "gzip_decode_failed" });
      return;
    }

    if (taskPayload.taskKind === "sitemap") {
      const parsedSitemap = parseSitemap(text);
      const inputs: EnqueueCrawlTaskInput[] = [];
      if (taskPayload.depth < 2) {
        for (const child of parsedSitemap.sitemaps) {
          const input = buildTask(child, {
            taskKind: "sitemap", sourceId: taskPayload.sourceId, sourceKind: taskPayload.sourceKind,
            depth: taskPayload.depth + 1,
          }, task.priority);
          if (input) inputs.push(input);
        }
      }
      for (const entry of parsedSitemap.urls) {
        const input = buildTask(entry.loc, {
          taskKind: "page", sourceId: taskPayload.sourceId, sourceKind: taskPayload.sourceKind,
          depth: 0, lastmod: entry.lastmod,
        }, task.priority);
        if (input) inputs.push(input);
      }
      const truncated = inputs.length > cfg.maxUrlsPerSource;
      await enqueue(truncated ? inputs.slice(0, cfg.maxUrlsPerSource) : inputs);
      await finish({
        kind: "done",
        note: `sitemap_expanded: urls=${parsedSitemap.urls.length} sitemaps=${parsedSitemap.sitemaps.length}${truncated ? " truncated" : ""}`,
      });
      return;
    }

    // page 任务
    if (!looksLikeHtml(text, res.contentType)) {
      stats.nonHtml += 1;
      await finish({ kind: "done", note: `non_html: content-type=${res.contentType ?? "unknown"}` });
      return;
    }
    const finalUrl = res.finalUrl || task.url;
    const indexed = await repo.findSiteByUrl(finalUrl);
    if (indexed) {
      stats.alreadyIndexed += 1;
      await finish({ kind: "done", note: `already_indexed: ${indexed.id}` });
      return;
    }
    const meta = extractMetadata(text, finalUrl);
    const canonicalUrl = canonicalizeUrl(finalUrl);
    const dup = await nearDuplicateEvidence(finalUrl, canonicalUrl);
    await upsertSiteDiscoveryCandidate(repo, {
      id: randomUUID(),
      url: finalUrl,
      canonicalUrl,
      title: meta.title ?? taskPayload.titleHint ?? null,
      description: meta.description ?? taskPayload.descriptionHint ?? null,
      source: taskPayload.sourceKind,
      evidence: {
        tokenCount: countTextTokens(text),
        ...(dup.exactDuplicateOf ? { exactDuplicateOf: dup.exactDuplicateOf } : {}),
        ...(dup.nearDuplicateCandidates.length > 0
          ? { nearDuplicateCandidates: dup.nearDuplicateCandidates }
          : {}),
        crawl: {
          sourceId: taskPayload.sourceId,
          taskId: task.id,
          depth: taskPayload.depth,
          discoveredVia: taskPayload.taskKind,
          httpStatus: res.status,
          finalUrl,
          fetchedAt: Date.now(),
          ...(taskPayload.lastmod ? { lastmod: taskPayload.lastmod } : {}),
        },
      },
    });
    stats.candidatesProduced += 1;

    let expanded = 0;
    if (taskPayload.expandLinks && taskPayload.depth < cfg.maxDepth) {
      const links = extractPageLinks(text, finalUrl).slice(0, cfg.maxLinksPerPage);
      const inputs: EnqueueCrawlTaskInput[] = [];
      for (const link of links) {
        const input = buildTask(link, {
          taskKind: "page", sourceId: taskPayload.sourceId, sourceKind: taskPayload.sourceKind,
          depth: taskPayload.depth + 1, expandLinks: false,
        }, task.priority);
        if (input) inputs.push(input);
      }
      expanded = await enqueue(inputs);
    }
    await finish({ kind: "done", note: expanded > 0 ? `candidate+expanded:${expanded}` : "candidate" });
  };

  while (!ownershipLost) {
    if (run.signal.aborted) {
      stats.stopReason = "aborted";
      break;
    }
    if (stats.tasksProcessed >= cfg.maxTasksPerRun) {
      stats.stopReason = "task_cap";
      break;
    }
    if (Date.now() >= softDeadline) {
      stats.stopReason = "budget";
      break;
    }
    const batch = await claimCrawlTasks(repo, {
      owner,
      limit: Math.min(cfg.maxHosts, cfg.maxTasksPerRun - stats.tasksProcessed),
      leaseMs: cfg.leaseMs,
    });
    if (batch.length === 0) {
      stats.stopReason = "drained";
      break;
    }
    await Promise.all(batch.map((task) => processTask(task)));
    stats.tasksProcessed += batch.length;
    await persistProgress();
  }
  if (ownershipLost) stats.stopReason = "ownership_lost";

  /* ------------------------------ 续排与收尾 ------------------------------ */

  if (
    !ownershipLost &&
    !run.signal.aborted &&
    (stats.stopReason === "task_cap" || stats.stopReason === "budget")
  ) {
    const remaining = await countDueCrawlTasks(repo).catch(() => {
      /* 计数失败按 0 处理：本轮不续排，下一班定时 tick 会重新计数续排，
         不会丢任务（到期任务仍在队列表里）。 */
      return 0;
    });
    if (remaining > 0) {
      // dedupe 键带本 run 的 jobId：与本轮自身（仍 running）不撞键，
      // 同一轮重复续排只留一条；下一轮有自己的 jobId 可再续排。
      await repo.enqueueJobWithDedupeKey("crawl_fetch", {}, `crawl_fetch:tick:${run.jobId}`);
      stats.continued = true;
    }
  }
  await persistProgress();
  await repo.recordEvent("crawl_fetch", { meta: { ...stats } }).catch(() => {
    // 事件落盘失败不拖垮任务终态（与其它巡检任务同口径）
  });
}
