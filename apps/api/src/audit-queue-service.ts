/**
 * 体检任务队列的服务端接线（P14-B：文件队列迁 jobs 表）。
 *
 * 与同步体检的分工：
 *   - `POST /plugins/:slug/audit`（同步）：面板点一下就要数字，30 条样本、秒级返回，不落盘；
 *   - 本模块（异步）：一次最多 200 条、可被面板关掉/进程重启打断后续跑，
 *     给「批量净网」这类长任务用。URL 列表由调用方给定（调用方本来就知道包里有啥，
 *     服务端不必再读一遍清单，避免同一份 manifest 解析两次）。
 *
 * 迁移前实现是进程内数组 + 本地 `data/audit-jobs.json`：多副本部署时每个实例
 * 各跑各的——同批 URL 在两个实例各入队一次会探活两遍，入队实例消失后任务
 * 在别的实例上不存在。现在任务落在 jobs 表（kind=plugin_audit）：
 *   - 去重走 dedupe_key（sha256(slug+排序 URL)）+ 活状态部分唯一索引；
 *   - 认领/心跳/回收走 JobRunner 既有机制（PG SKIP LOCKED、sqlite 事务认领）；
 *   - 逐批进度（cursor + results）随 payload 以 run_token CAS 落盘，续跑不重测；
 *   - 停机中止继承 P0-5 语义（收 cancelled），启动清扫把停机中止的行重新排队续跑。
 *
 * 路由层继续用 AuditQueue 形状（enqueue/get/list/cancel/retry），响应形态不变。
 * 旧文件队列实现（@navhub/core 的 openAuditQueue）保留：回滚导出脚本写出的
 * audit-jobs.json 仍可被旧代码读回。
 *
 * 已知取舍（核对报告 §1）：probe-cache.json 仍是本地文件——可再生缓存，
 * 多副本下只是缓存不一致（性能问题非正确性），不进本次迁移。
 */
import { createHash } from "node:crypto";
import { readFile, rename } from "node:fs/promises";
import { resolve } from "node:path";
import {
  auditPageHealth,
  backoffDelayMs,
  classifyProbeError,
  classifyProbeStatus,
  drainAuditJob,
  isTextualContentType,
  type AuditJob,
  type AuditJobProgress,
  type AuditJobResult,
  type AuditJobState,
  type AuditQueue,
} from "@navhub/core";
import { guardedFetch, outboundProfile } from "@navhub/ai";
import type { JobRecord, Repository } from "@navhub/store";
// core 的落盘实现由宿主注入：导入本模块即完成自注册（见 fs-file-store.ts）
import "./fs-file-store.ts";

/** 异步任务探活沿用 probe profile：超时/体积/UA 只有一份定义（packages/ai/src/outbound.ts） */
const JOB_PROFILE = outboundProfile("probe");

/** jobs 表中审计任务的 kind */
export const PLUGIN_AUDIT_KIND = "plugin_audit";

/** 终态任务保留上限（对齐旧文件队列 maxJobs=50 淘汰语义） */
const MAX_KEPT_TERMINAL = 50;

/** 手动重试轮次上限（对齐旧文件队列 retry 的 maxAttempts=3） */
const MAX_AUDIT_ATTEMPTS = 3;

/** jobs.payload 中审计任务的续跑状态（入队时固定 urls，逐批更新 progress/results） */
export interface PluginAuditPayload {
  slug: string;
  urls: string[];
  results: Array<AuditJobResult | null>;
  progress: AuditJobProgress;
  /** 已执行的轮次（handler 每认领一次 +1）；手动重试上限以它为准 */
  attempt: number;
  idempotencyKey: string;
}

/**
 * 旧队列文件路径：环境变量 NAVHUB_AUDIT_QUEUE_PATH 未设时用 data/audit-jobs.json。
 * 迁移后只用于启动导入与回滚导出，不再是运行时队列。
 * @returns 旧队列文件的绝对路径
 */
export function auditQueuePath(): string {
  return resolve(process.env.NAVHUB_AUDIT_QUEUE_PATH || "data/audit-jobs.json");
}

// 幂等键：sha256(slug + 排序后的 URL 列表)，与旧文件队列同算法（迁移去重才对得上）
function auditIdempotencyKey(slug: string, urls: readonly string[]): string {
  return createHash("sha256").update(slug + "\n" + [...urls].sort().join("\n")).digest("hex");
}

// 新任务的初始进度：游标为 0，各类结果计数均为 0
function emptyProgress(total: number): AuditJobProgress {
  return { cursor: 0, total, ok: 0, blocked: 0, suspicious: 0, broken: 0 };
}

// jobs 状态 → 对外 AuditJobState。cancelling 对外报 canceled：旧文件队列在
// cancel 时立即置 canceled（worker 下一批停手），面板口径保持一致；
// retrying 是退避等待，对外与 pending 无区别。
function toAuditState(status: string): AuditJobState {
  switch (status) {
    case "running":
      return "running";
    case "cancelling":
    case "cancelled":
      return "canceled";
    case "done":
      return "done";
    case "failed":
      return "failed";
    default:
      return "pending";
  }
}

// 校验 payload 是否为合法的审计续跑状态；不合法返回 null（调用方按坏任务处理）
function asAuditPayload(value: unknown): PluginAuditPayload | null {
  if (!value || typeof value !== "object") return null;
  const p = value as Partial<PluginAuditPayload>;
  if (typeof p.slug !== "string" || !Array.isArray(p.urls) || !p.urls.every((u) => typeof u === "string")) return null;
  const urls = p.urls as string[];
  const results: Array<AuditJobResult | null> = urls.map((_, i) => {
    const r = Array.isArray(p.results) ? p.results[i] : null;
    return r && typeof r === "object" && typeof (r as AuditJobResult).kind === "string" ? (r as AuditJobResult) : null;
  });
  const rawProgress = (p.progress ?? {}) as Partial<AuditJobProgress>;
  // 数值守卫（第 33 轮 F4）：旧文件迁移直入的非数值（如 "x"）经 Math.floor
  // 产出 NaN，Math.min/max 不吸收 NaN，cursor=NaN 会让 drain 循环空转收尾。
  // 非有限值一律归 0 再钳制（与 parseJobsPage 的 Number.isFinite 口径一致）。
  const finiteCount = (v: unknown): number =>
    typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 0;
  const progress: AuditJobProgress = {
    cursor: Math.min(urls.length, finiteCount(rawProgress.cursor)),
    total: urls.length,
    ok: finiteCount(rawProgress.ok),
    blocked: finiteCount(rawProgress.blocked),
    suspicious: finiteCount(rawProgress.suspicious),
    broken: finiteCount(rawProgress.broken),
  };
  return {
    slug: p.slug,
    urls,
    results,
    progress,
    attempt: finiteCount(p.attempt),
    idempotencyKey: typeof p.idempotencyKey === "string" ? p.idempotencyKey : auditIdempotencyKey(p.slug, urls),
  };
}

// jobs 行 → 对外 AuditJob；payload 不合法时返回 null（不该发生，发生即数据损坏）
function rowToAuditJob(row: JobRecord): AuditJob | null {
  const payload = asAuditPayload(row.payload);
  if (!payload) return null;
  return {
    id: row.id,
    slug: payload.slug,
    idempotencyKey: payload.idempotencyKey,
    urls: payload.urls,
    state: toAuditState(row.status),
    progress: payload.progress,
    results: payload.results,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    attempt: payload.attempt,
    ...(row.nextRunAt !== null && row.status === "pending" ? { nextRunAt: row.nextRunAt } : {}),
    ...(row.error ? { error: row.error.slice(0, 300) } : {}),
  };
}

/**
 * 取 jobs 表支撑的审计队列（路由层入口）。
 *
 * 形状与旧文件队列的 AuditQueue 一致，语义差异只在并发与持久层：
 * enqueue 按 dedupe_key 跨实例去重；claim 由 JobRunner 拥有（这里的 claim
 * 走同一 claimNextJob，供测试与手动消费）；save/finish/fail 需执行代次
 * 上下文，路由层不调用——handler 用 run 作用域的落盘（见 runPluginAuditJob）。
 * @param repo 仓储实例
 * @returns 审计队列操作对象
 */
export function getAuditQueue(repo: Repository): AuditQueue {
  const queue: AuditQueue = {
    // 入队：按幂等键复用活任务（跨实例），否则新建 pending 并淘汰超限终态行
    async enqueue({ slug, urls }) {
      const idempotencyKey = auditIdempotencyKey(slug, urls);
      const payload: PluginAuditPayload = {
        slug,
        urls: [...urls],
        results: urls.map(() => null),
        progress: emptyProgress(urls.length),
        attempt: 0,
        idempotencyKey,
      };
      const { id, deduplicated } = await repo.enqueueJobWithDedupeKey(PLUGIN_AUDIT_KIND, payload, idempotencyKey);
      // 终态任务修剪只是保留上限的卫生清理，失败不影响本次入队结果，下次入队会再修剪
      await repo.pruneTerminalJobsByKind(PLUGIN_AUDIT_KIND, MAX_KEPT_TERMINAL).catch(() => { /* 修剪失败可吞：入队已成功，保留上限下轮再收 */ });
      const row = await repo.getJob(id);
      const job = row ? rowToAuditJob(row) : null;
      if (!job) throw new Error("审计任务入队后读不回: " + id);
      return deduplicated ? { ...job, deduplicated: true } : job;
    },

    // 认领：与 JobRunner 同一路径（claimNextJob 限定 kind）；attempt 在 handler 落盘时 +1
    async claim() {
      const claimed = await repo.claimNextJob({ kinds: [PLUGIN_AUDIT_KIND] });
      if (!claimed) return null;
      return rowToAuditJob(claimed);
    },

    // 路由层不写进度：进度落盘必须带 run_token CAS，走 runPluginAuditJob 的作用域落盘
    async save(job) {
      return job;
    },

    async finish(id) {
      return queue.get(id);
    },

    async fail(id) {
      return queue.get(id);
    },

    // 取消：pending 直接 cancelled；running 标 cancelling（路由层再中止本地执行体）；
    // failed 对齐旧语义改 cancelled；done 不可取消返回 null
    async cancel(id) {
      const row = await repo.getJob(id);
      if (!row || row.kind !== PLUGIN_AUDIT_KIND) return null;
      const result = await repo.cancelJob(id);
      if (result) return queue.get(id);
      if (row.status === "failed") {
        await repo.run(
          "UPDATE jobs SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'failed'",
          [Date.now(), id],
        );
        return queue.get(id);
      }
      if (row.status === "cancelled") return queue.get(id);
      return null;
    },

    // 重试：仅 failed/canceled 且未超轮次；保留 cursor/results，按指数退避排期
    async retry(id, maxAttempts = MAX_AUDIT_ATTEMPTS) {
      const row = await repo.getJob(id);
      if (!row || row.kind !== PLUGIN_AUDIT_KIND) return null;
      const job = rowToAuditJob(row);
      if (!job || (job.state !== "failed" && job.state !== "canceled")) return null;
      if (job.attempt >= maxAttempts) return null;
      const nextRunAt = Date.now() + backoffDelayMs(job.attempt);
      const updated = await repo.retryJobAt(id, nextRunAt);
      return updated ? rowToAuditJob(updated) : null;
    },

    async get(id) {
      const row = await repo.getJob(id);
      if (!row || row.kind !== PLUGIN_AUDIT_KIND) return null;
      return rowToAuditJob(row);
    },

    async list() {
      const rows = await repo.listJobsByKind(PLUGIN_AUDIT_KIND, 200);
      return rows.flatMap((row) => {
        const job = rowToAuditJob(row);
        return job ? [job] : [];
      });
    },

    // 僵死回收由 JobRunner 的 reapStaleJobs 统一负责（心跳 + attempts 分流）
    async recoverStale() {
      return [];
    },
  };
  return queue;
}

/** 一条 URL 的探活（判定全部走 core，内容层只判停放/软 404，与候选探活同口径） */
export async function probeOneForJob(url: string): Promise<AuditJobResult> {
  const started = Date.now();
  try {
    const res = await guardedFetch(url, {
      timeoutMs: JOB_PROFILE.timeoutMs,
      maxBytes: JOB_PROFILE.maxBytes,
      maxRedirects: JOB_PROFILE.maxRedirects,
      userAgent: JOB_PROFILE.userAgent,
    });
    const byStatus = classifyProbeStatus(res.status);
    if (byStatus) return { kind: byStatus.kind, ...(res.status ? { status: res.status } : {}) };

    if (res.body && isTextualContentType(res.contentType)) {
      const health = auditPageHealth(url, res.body, undefined, undefined, { truncated: res.truncated });
      if (health.status === "SUSPICIOUS_PARKED" || health.status === "SOFT_404") {
        return { kind: "parked", status: res.status };
      }
      // 截断时不下内容结论（与同步体检同一条纪律）
    }
    return { kind: "ok", status: res.status };
  } catch (err) {
    const outcome = classifyProbeError(err, {
      elapsedMs: Date.now() - started,
      timeoutMs: JOB_PROFILE.timeoutMs,
      url,
    });
    return { kind: outcome.kind };
  }
}

// 测试探针注入点：生产恒为 null（走 probeOneForJob 真探活）；
// 验收测试用它计数探活次数、制造停机窗口（与 resetJobStatsForTest 同类测试钩）。
let probeOverrideForTest: ((url: string) => Promise<AuditJobResult>) | null = null;

/** 测试专用：注入/清除探活替身。生产代码不得调用。 */
export function setPluginAuditProbeForTest(fn: ((url: string) => Promise<AuditJobResult>) | null): void {
  probeOverrideForTest = fn;
}

/** handler 需要的执行句柄子集（JobRunner 的 JobRunHandle 结构兼容） */
export interface PluginAuditRunHandle {
  jobId: string;
  runToken: string;
  shouldStop(): boolean;
}

/**
 * plugin_audit 任务执行体（JobRunner handler）。
 *
 * 复用 core 的 drainAuditJob 分批逻辑（batchSize=10 逐批落盘、cursor 续跑），
 * 落盘走 updateJobPayloadProgress 的 run_token CAS：
 *   - CAS 失败 = 本执行代次已被回收/接管 → 立即停手（shouldStop 并入该信号），
 *     避免与新执行体双写、双探；
 *   - 停机/取消/预算由 run.shouldStop() 在批边界收手，最后一批进度照常落盘
 *     （CAS 覆盖 cancelling），终态由 Runner 按 P0-5 语义收；
 *   - 正常跑完直接返回，Runner 写 done；抛错走 Runner 退避重试，续跑读 payload。
 * attempt 在开跑时 +1 并落盘（手动重试上限与旧文件队列同口径）。
 */
export async function runPluginAuditJob(
  repo: Repository,
  run: PluginAuditRunHandle,
  payload: unknown,
): Promise<void> {
  const parsed = asAuditPayload(payload);
  if (!parsed) throw new Error("plugin_audit 任务 payload 不合法，无法续跑");
  const probeOne = probeOverrideForTest ?? probeOneForJob;

  let ownershipLost = false;
  const persist = async (job: AuditJob): Promise<void> => {
    const next: PluginAuditPayload = {
      slug: job.slug,
      urls: job.urls,
      results: job.results,
      progress: job.progress,
      attempt: job.attempt,
      idempotencyKey: job.idempotencyKey,
    };
    const ok = await repo.updateJobPayloadProgress(run.jobId, next, {
      done: job.progress.cursor,
      total: job.progress.total,
    }, run.runToken);
    if (!ok) ownershipLost = true;
  };

  const job: AuditJob = {
    id: run.jobId,
    slug: parsed.slug,
    idempotencyKey: parsed.idempotencyKey,
    urls: parsed.urls,
    state: "running",
    progress: { ...parsed.progress },
    results: [...parsed.results],
    createdAt: 0,
    updatedAt: 0,
    attempt: parsed.attempt + 1,
  };
  // 开跑先落 attempt 并验所有权：CAS 失败说明行已被回收/接管，本代次直接退出
  await persist(job);
  if (ownershipLost) return;

  const runQueue: AuditQueue = {
    enqueue: async () => job,
    claim: async () => null,
    save: async (j) => {
      await persist(j);
      return j;
    },
    // 终态由 Runner 写（completeJob CAS）；这里只回本地完成态供 drain 返回
    finish: async () => ({ ...job, state: "done" as const }),
    fail: async () => null,
    cancel: async () => null,
    retry: async () => null,
    get: async () => job,
    list: async () => [job],
    recoverStale: async () => [],
  };

  await drainAuditJob(runQueue, job, probeOne, {
    batchSize: 10,
    shouldStop: () => ownershipLost || run.shouldStop(),
  });
  // drain 在完成时已逐批落盘（含最后一批）；中途停手时也已 save 过。
  // 这里再补一次终局落盘兜底（CAS 失败则所有权已失，静默退出由 Runner 收尾）。
  if (!ownershipLost) await persist(job);
}

/** 存量迁移结果（启动日志与测试断言用） */
export interface LegacyAuditMigrationResult {
  imported: number;
  skippedTerminal: number;
  deduplicated: number;
  renamedTo: string | null;
}

/**
 * 启动时把旧文件队列的未终态任务导入 jobs 表（P14-B 存量迁移）。
 *
 * 规则（核对报告 §1 定版）：
 *   - pending/running 导入（running 按 pending 续跑，保留 cursor/results/attempt）；
 *   - 终态不导入（旧队列本就只保留最近 50 个，历史价值低）；
 *   - 保留旧任务 id（客户端可能正拿着它轮询）；去重键 = 原 idempotencyKey；
 *   - 导入后文件改名 audit-jobs.json.migrated-<ts> 留底，不再被运行时读取；
 *   - 幂等：改名在导入后执行，崩溃重跑靠 dedupe_key/同 id 判定不重复导入；
 *   - 文件不合法（非 version=1 队列形态）：改名 .invalid-<ts> 留底、导入 0，
 *     不让坏文件每次启动都触发同一条失败路径。
 */
export async function migrateLegacyAuditQueue(repo: Repository): Promise<LegacyAuditMigrationResult> {
  const file = auditQueuePath();
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch {
    return { imported: 0, skippedTerminal: 0, deduplicated: 0, renamedTo: null };
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  const jobs = (parsed as { version?: unknown; jobs?: unknown } | null)?.version === 1
    && Array.isArray((parsed as { jobs?: unknown }).jobs)
    ? ((parsed as { jobs: unknown[] }).jobs)
    : null;
  if (!jobs) {
    const renamedTo = file + ".invalid-" + stamp;
    await rename(file, renamedTo);
    return { imported: 0, skippedTerminal: 0, deduplicated: 0, renamedTo };
  }

  let imported = 0;
  let skippedTerminal = 0;
  let deduplicated = 0;
  for (const entry of jobs) {
    const legacy = entry as Partial<AuditJob> | null;
    if (!legacy || typeof legacy.id !== "string" || typeof legacy.slug !== "string" || !Array.isArray(legacy.urls)) {
      skippedTerminal += 1;
      continue;
    }
    if (legacy.state !== "pending" && legacy.state !== "running") {
      skippedTerminal += 1;
      continue;
    }
    const payload = asAuditPayload({
      slug: legacy.slug,
      urls: legacy.urls,
      results: legacy.results,
      progress: legacy.progress,
      attempt: legacy.attempt,
      idempotencyKey: legacy.idempotencyKey,
    });
    if (!payload) {
      skippedTerminal += 1;
      continue;
    }
    const result = await repo.enqueueJobWithDedupeKey(PLUGIN_AUDIT_KIND, payload, payload.idempotencyKey, { id: legacy.id });
    if (result.deduplicated) deduplicated += 1;
    else imported += 1;
  }
  const renamedTo = file + ".migrated-" + stamp;
  await rename(file, renamedTo);
  return { imported, skippedTerminal, deduplicated, renamedTo };
}

/**
 * 启动清扫：把上次停机中止的审计任务重新排队（P14-B）。
 * P0-5 停机把在途任务收成 cancelled；审计任务可从 cursor 续跑，
 * 新实例启动时改回 pending 即自动续跑（用户手动取消的不受影响）。
 * @returns 重新排队的任务数
 */
export async function requeueShutdownCancelledAuditJobs(repo: Repository): Promise<number> {
  return repo.requeueShutdownCancelledJobs(PLUGIN_AUDIT_KIND);
}
