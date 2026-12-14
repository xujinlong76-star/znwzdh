import { randomUUID } from "node:crypto";
import type { Repository } from "../repository.ts";

/**
 * 采集任务队列（crawl_tasks）仓储：URL 级队列的入队、认领与终态回写。
 *
 * 状态机（DDL 设计意图落地，见 migrateCrawlGovernanceTables）：
 *   queued --claim--> running --done--> done
 *                          |--retry--> queued（next_run_at 退避）
 *                          |--attempts 耗尽--> dead_letter
 *                          |--hold--> hold_for_review（SSRF 拦截等需人工看的）
 *                          |--deferred--> queued（robots 本轮不可用：不算一次尝试）
 *   running 租约过期（执行体崩溃/停机未及回写）由 claim 前的回收扫回 queued，
 *   attempts 已耗尽的直接 dead_letter——停机续跑靠这里，不靠进程内存。
 *
 * host 串行（同一 host 同时至多一条 running）由两层保证：
 *   1. claim 选任务时跳过已有 running 的 host（快速路径）；
 *   2. 部分唯一索引 crawl_tasks_running_host_idx 兜底跨实例竞态——
 *      两个实例同时选中同 host 的不同任务时，后到者 CAS 撞唯一冲突被跳过。
 * 限速是礼貌约束不是配额账本，进程内令牌桶在执行器侧做第二道（见 api 侧
 * crawl-rate-limit），队列层只保证「不并发打同一 host」这一硬约束。
 */

export type CrawlTaskStatus = "queued" | "running" | "done" | "dead_letter" | "hold_for_review";

/** 任务载荷：执行器按 taskKind 分派抓取与解析；其余字段是发现上下文。 */
export interface CrawlTaskPayload {
  /** 载荷版本（双管线收敛过渡：新入队恒为 1，存量无此字段按 v0 兼容读） */
  v?: 1;
  /**
   * 生产管线标记。crawl_tasks 同表有两条生产管线（crawl_fetch 与
   * crawl_sources/url-queue），认领必须按管线分流，否则消费者会把对方
   * 的任务当坏 payload 终态掉（F2-01 互毒）。分流的存量判别键是
   * source 列（url-queue 恒为 `crawl:<sourceId>`，本管线恒为裸
   * sourceId）；payload.pipeline 是给未来单管线收敛的显式标记。
   */
  pipeline?: "crawl_fetch";
  /** page = 抓页面产候选；sitemap = 抓子 sitemap 展开 URL */
  taskKind: "page" | "sitemap";
  /** 发现来源的 crawl_sources.id */
  sourceId: string;
  /** 发现来源种类（sitemap/rss/page），写进候选 source 枚举 */
  sourceKind: "sitemap" | "rss" | "page";
  /** 发现深度：源直达 = 0，页面链接展开 = 1（上限由执行器把守） */
  depth: number;
  /** page 任务抓取后是否展开同 host 链接入队（列表页源为 true） */
  expandLinks?: boolean;
  /** RSS 条目自带的标题/摘要提示（页面抓取失败时仍可作候选证据，抓取成功以页面为准） */
  titleHint?: string | null;
  descriptionHint?: string | null;
  /** sitemap 的 lastmod 原文（证据用，不参与调度） */
  lastmod?: string | null;
}

export interface CrawlTask {
  id: string;
  url: string;
  canonicalUrl: string;
  host: string;
  source: string;
  payload: CrawlTaskPayload | null;
  status: CrawlTaskStatus;
  priority: number;
  attempts: number;
  maxAttempts: number;
  nextRunAt: number;
  leaseOwner: string | null;
  leaseExpiresAt: number | null;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface EnqueueCrawlTaskInput {
  url: string;
  canonicalUrl: string;
  host: string;
  /** 来源标识（crawl_sources.id）；source 列同时供 overview 按源计数 */
  source: string;
  payload: CrawlTaskPayload;
  priority?: number;
  maxAttempts?: number;
  now?: number;
}

function rowToTask(row: Record<string, unknown>): CrawlTask {
  let payload: CrawlTaskPayload | null = null;
  if (row.payload_json != null) {
    try {
      payload = JSON.parse(String(row.payload_json)) as CrawlTaskPayload;
    } catch {
      payload = null;
    }
  }
  return {
    id: String(row.id),
    url: String(row.url),
    canonicalUrl: String(row.canonical_url),
    host: String(row.host),
    source: String(row.source),
    payload,
    status: String(row.status) as CrawlTaskStatus,
    priority: Number(row.priority ?? 0),
    attempts: Number(row.attempts ?? 0),
    maxAttempts: Number(row.max_attempts ?? 6),
    nextRunAt: Number(row.next_run_at),
    leaseOwner: row.lease_owner == null ? null : String(row.lease_owner),
    leaseExpiresAt: row.lease_expires_at == null ? null : Number(row.lease_expires_at),
    lastError: row.last_error == null ? null : String(row.last_error),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

/**
 * 批量入队：canonical_url 唯一冲突即跳过（已排队/已处理过的 URL 不重复入队）。
 *
 * 刻意不做「终态复活」：done 表示该 URL 已评估过（产候选或判无候选），
 * 每轮源重跑都复活会把预算烧在重复抓取上；dead_letter/hold_for_review
 * 留给运营处置。候选侧的 last_seen_at 由 upsert 维护，不靠任务复活。
 *
 * @returns 实际新插入条数
 */
export async function enqueueCrawlTasks(
  repo: Repository,
  inputs: EnqueueCrawlTaskInput[],
): Promise<number> {
  let inserted = 0;
  for (const input of inputs) {
    const now = input.now ?? Date.now();
    const changed = await repo.runCount(
      `INSERT INTO crawl_tasks
        (id, url, canonical_url, host, source, payload_json, status, priority,
         attempts, max_attempts, next_run_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, 0, ?, ?, ?, ?)
       ON CONFLICT(canonical_url) DO NOTHING`,
      [
        randomUUID(), input.url, input.canonicalUrl, input.host, input.source,
        JSON.stringify({ v: 1, pipeline: "crawl_fetch", ...input.payload }), input.priority ?? 0,
        input.maxAttempts ?? 6, now, now, now,
      ],
    );
    if (changed > 0) inserted += 1;
  }
  return inserted;
}

/**
 * 回收过期租约：执行体崩溃/停机后留下的 running 行扫回 queued，
 * attempts 已耗尽的直接 dead_letter（不再给一次「白嫖」的尝试）。
 *
 * @returns 回收条数（requeued + deadLettered）
 */
export async function reclaimExpiredCrawlLeases(
  repo: Repository,
  now: number,
): Promise<{ requeued: number; deadLettered: number }> {
  const deadLettered = await repo.runCount(
    `UPDATE crawl_tasks
        SET status = 'dead_letter', lease_owner = NULL, lease_expires_at = NULL,
            last_error = COALESCE(last_error, '执行租约过期且重试次数耗尽'), updated_at = ?
      WHERE status = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at < ?
        AND attempts >= max_attempts AND source NOT LIKE 'crawl:%'`,
    [now, now],
  );
  const requeued = await repo.runCount(
    `UPDATE crawl_tasks
        SET status = 'queued', lease_owner = NULL, lease_expires_at = NULL,
            next_run_at = ?, updated_at = ?
      WHERE status = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at < ?
        AND source NOT LIKE 'crawl:%'`,
    [now, now, now],
  );
  return { requeued, deadLettered };
}

/**
 * 认领到期任务：先回收过期租约，再按优先级选任务，同一 host 至多一条。
 *
 * 认领即 attempts+1（一次真实抓取尝试的计数在认领时落账，执行体崩溃
 * 也算消耗一次——否则崩溃循环的任务永远到不了 dead_letter）。
 * robots 本轮不可用等「没真正尝试」的情形由 complete 的 deferred 退回计数。
 *
 * @returns 认领到的任务（已置 running、带租约）
 */
export async function claimCrawlTasks(
  repo: Repository,
  options: { owner: string; limit: number; leaseMs: number; now?: number },
): Promise<CrawlTask[]> {
  const now = options.now ?? Date.now();
  const limit = Math.max(1, Math.floor(options.limit));
  await reclaimExpiredCrawlLeases(repo, now);

  const leasedRows = await repo.raw(
    "SELECT DISTINCT host FROM crawl_tasks WHERE status = 'running'",
  );
  const leasedHosts = new Set(leasedRows.map((r) => String(r.host)));

  // 分流认领（F2-01）：只认领本管线任务。url-queue 管线的任务
  // source 恒为 `crawl:<sourceId>` 且 payload 无 taskKind，此前被本
  // 消费者认领后直接 dead_letter，候选落地页补全永远跑不到。
  const candidates = await repo.raw(
    `SELECT * FROM crawl_tasks
      WHERE status = 'queued' AND next_run_at <= ? AND source NOT LIKE 'crawl:%'
      ORDER BY priority DESC, next_run_at ASC, created_at ASC, canonical_url ASC
      LIMIT ?`,
    [now, Math.min(400, limit * 8)],
  );

  const claimed: CrawlTask[] = [];
  const pickedHosts = new Set<string>();
  for (const row of candidates) {
    if (claimed.length >= limit) break;
    const host = String(row.host);
    if (leasedHosts.has(host) || pickedHosts.has(host)) continue;
    const id = String(row.id);
    let changed = 0;
    try {
      changed = await repo.runCount(
        `UPDATE crawl_tasks
            SET status = 'running', lease_owner = ?, lease_expires_at = ?,
                attempts = attempts + 1, updated_at = ?
          WHERE id = ? AND status = 'queued'`,
        [options.owner, now + options.leaseMs, now, id],
      );
    } catch {
      // 部分唯一索引冲突 = 另一实例刚认领了同 host 的任务：跳过本 host，
      // 不是故障（与 jobs 去重索引同口径：竞态后到者静默让路）。
      pickedHosts.add(host);
      continue;
    }
    if (changed > 0) {
      pickedHosts.add(host);
      claimed.push(rowToTask({
        ...row,
        status: "running",
        lease_owner: options.owner,
        lease_expires_at: now + options.leaseMs,
        attempts: Number(row.attempts ?? 0) + 1,
        updated_at: now,
      }));
    }
  }
  return claimed;
}

export type CrawlTaskOutcome =
  | { kind: "done"; note?: string }
  | { kind: "retry"; error: string; retryAt: number }
  | { kind: "dead_letter"; error: string }
  | { kind: "hold_for_review"; error: string }
  | { kind: "deferred"; error: string; retryAt: number };

/**
 * 回写任务终态/重试（CAS 于 lease_owner）：租约已被回收接管时返回 false，
 * 调用方必须停手——继续写会覆盖新执行体的状态。
 *
 * retry 在 attempts 已达 max_attempts 时自动落 dead_letter；
 * deferred 退回本次 attempts 计数（没真正发出抓取，不算一次尝试）。
 */
export async function completeCrawlTask(
  repo: Repository,
  id: string,
  owner: string,
  outcome: CrawlTaskOutcome,
  now: number = Date.now(),
): Promise<boolean> {
  const where = "WHERE id = ? AND status = 'running' AND lease_owner = ?";
  let changed = 0;
  switch (outcome.kind) {
    case "done":
      changed = await repo.runCount(
        `UPDATE crawl_tasks SET status = 'done', lease_owner = NULL, lease_expires_at = NULL,
            last_error = ?, updated_at = ? ${where}`,
        [outcome.note ?? null, now, id, owner],
      );
      break;
    case "retry":
      changed = await repo.runCount(
        `UPDATE crawl_tasks
            SET status = CASE WHEN attempts >= max_attempts THEN 'dead_letter' ELSE 'queued' END,
                lease_owner = NULL, lease_expires_at = NULL,
                next_run_at = CASE WHEN attempts >= max_attempts THEN next_run_at ELSE ? END,
                last_error = ?, updated_at = ? ${where}`,
        [outcome.retryAt, outcome.error, now, id, owner],
      );
      break;
    case "dead_letter":
      changed = await repo.runCount(
        `UPDATE crawl_tasks SET status = 'dead_letter', lease_owner = NULL, lease_expires_at = NULL,
            last_error = ?, updated_at = ? ${where}`,
        [outcome.error, now, id, owner],
      );
      break;
    case "hold_for_review":
      changed = await repo.runCount(
        `UPDATE crawl_tasks SET status = 'hold_for_review', lease_owner = NULL, lease_expires_at = NULL,
            last_error = ?, updated_at = ? ${where}`,
        [outcome.error, now, id, owner],
      );
      break;
    case "deferred":
      changed = await repo.runCount(
        `UPDATE crawl_tasks
            SET status = 'queued', lease_owner = NULL, lease_expires_at = NULL,
                attempts = CASE WHEN attempts > 0 THEN attempts - 1 ELSE 0 END,
                next_run_at = ?, last_error = ?, updated_at = ? ${where}`,
        [outcome.retryAt, outcome.error, now, id, owner],
      );
      break;
  }
  return changed > 0;
}

/** 按状态计数（overview 与执行器顺延判定用）。 */
export async function countCrawlTasksByStatus(
  repo: Repository,
): Promise<Record<string, number>> {
  const rows = await repo.raw("SELECT status, COUNT(*) AS total FROM crawl_tasks GROUP BY status");
  return Object.fromEntries(rows.map((r) => [String(r.status), Number(r.total ?? 0)]));
}

/** 到期可认领的任务数（queued 且 next_run_at 已到）。 */
export async function countDueCrawlTasks(repo: Repository, now: number = Date.now()): Promise<number> {
  const rows = await repo.raw(
    "SELECT COUNT(*) AS total FROM crawl_tasks WHERE status = 'queued' AND next_run_at <= ? AND source NOT LIKE 'crawl:%'",
    [now],
  );
  return Number(rows[0]?.total ?? 0);
}
