/**
 * 体检任务队列（持久化 + 断点续跑 + 崩溃恢复）。
 *
 * 解决的现实问题：`POST /plugins/:slug/audit` 在请求里同步跑最多 200 次外链探活，
 * 客户端一断开这次计算就白做；进程重启更是全部丢失。而体检恰恰是最该「跑完」的操作——
 * 它决定要不要把一批站点从清单里剔除。
 *
 * 设计取舍：
 *   - **文件日志而不是数据库表**：任务是有生命周期的短暂状态（分钟级），
 *     没必要为它引入 SQLite/PG 两套 DDL；文件 + 原子替换足够，且天然单机可读。
 *   - **URL 列表在入队时固定**：续跑必须面对同一批样本，否则「跑了一半」的结果不可比。
 *   - **逐批落盘**：worker 每处理 N 条 save 一次，崩溃后从 `progress.cursor` 继续，
 *     已测过的结果保存在 `results` 里，不会重复消耗对方的带宽。
 *   - **僵死回收**：`running` 但超过 stale 时限没更新（进程被杀/机器重启）→ 重置为 pending。
 */
import { createHash } from "node:crypto";
import { fileStore } from "./file-store.ts";
import type { ProbeOutcomeKind } from "./probe-policy.ts";

export type AuditJobState = "pending" | "running" | "done" | "failed" | "canceled";

export interface AuditJobResult {
  kind: ProbeOutcomeKind;
  status?: number;
}

export interface AuditJobProgress {
  /** 已处理到的样本下标（= 已写入 results 的条数） */
  cursor: number;
  total: number;
  ok: number;
  blocked: number;
  suspicious: number;
  broken: number;
}

export interface AuditJob {
  id: string;
  slug: string;
  /**
   * 幂等键：sha256(slug + 排序后的 URL 列表)。
   *
   * 同一批 URL 重复提交（用户连点、面板重试、脚本重跑）不应该排两个任务白测一遍：
   * 对外是重复的出站请求，对内是两份互相覆盖的进度。命中未完成任务时直接返回原任务。
   */
  idempotencyKey: string;
  /** 本次 enqueue 是否命中了已存在的在途任务（只在返回值上有意义） */
  deduplicated?: boolean;
  /** 入队时固定的抽样列表，保证续跑面对同一批样本 */
  urls: string[];
  state: AuditJobState;
  progress: AuditJobProgress;
  /** 与 urls 同序；未测的为 null */
  results: Array<AuditJobResult | null>;
  createdAt: number;
  updatedAt: number;
  attempt: number;
  /**
   * 最早可被领取的时间（毫秒）。失败重试按指数退避排到这里，
   * 避免一个持续失败的站点被连续砸（既伤对方也烧自己的出口信誉）。
   */
  nextRunAt?: number;
  // retry 清除错误时显式赋 undefined（见 retry 实现），类型如实带 | undefined。
  error?: string | undefined;
}

export interface AuditQueueOptions {
  /** 最多保留多少个任务（超出按 createdAt 淘汰最旧的已完成任务） */
  maxJobs: number;
  now: () => number;
  /** ID 生成器（测试可注入确定性实现） */
  newId: () => string;
}

export interface AuditQueue {
  enqueue(input: { slug: string; urls: readonly string[] }): Promise<AuditJob>;
  /** 取一个待跑任务并置为 running；顺带回收僵死任务 */
  claim(staleMs?: number): Promise<AuditJob | null>;
  /** 保存进度（原子落盘） */
  save(job: AuditJob): Promise<AuditJob>;
  finish(id: string): Promise<AuditJob | null>;
  fail(id: string, error: string): Promise<AuditJob | null>;
  /** 取消：pending 直接置 canceled；running 也置 canceled（worker 下一批落盘时读到即停） */
  cancel(id: string): Promise<AuditJob | null>;
  /**
   * 重试一个失败/取消的任务：重置为 pending，保留 cursor 与已测结果（续跑而不是重头）。
   * 超过上限轮次则拒绝，返回 null——避免一个坏任务被无限重排。
   */
  retry(id: string, maxAttempts?: number): Promise<AuditJob | null>;
  get(id: string): Promise<AuditJob | null>;
  list(): Promise<AuditJob[]>;
  /** 把僵死的 running 任务重置为 pending，返回被回收的 id */
  recoverStale(staleMs: number): Promise<string[]>;
}

interface QueueFile {
  version: 1;
  jobs: AuditJob[];
}

const DEFAULT_STALE_MS = 60_000;

const JOB_STATES: ReadonlySet<string> = new Set(["pending", "running", "done", "failed", "canceled"]);

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

// 条目形状校验：坏条目若放行，claim 排序 NaN、drain 读 progress 直接崩，
// 且下一次 persist 会把坏数据原样写回。宁可整文件隔离（见 openAuditQueue）。
function isAuditJob(value: unknown): value is AuditJob {
  if (!value || typeof value !== "object") return false;
  const j = value as Partial<AuditJob>;
  const progress = j.progress as Partial<AuditJobProgress> | undefined;
  return (
    typeof j.id === "string" &&
    typeof j.slug === "string" &&
    typeof j.idempotencyKey === "string" &&
    Array.isArray(j.urls) &&
    j.urls.every((u) => typeof u === "string") &&
    typeof j.state === "string" &&
    JOB_STATES.has(j.state) &&
    !!progress &&
    isFiniteNumber(progress.cursor) &&
    isFiniteNumber(progress.total) &&
    isFiniteNumber(progress.ok) &&
    isFiniteNumber(progress.blocked) &&
    isFiniteNumber(progress.suspicious) &&
    isFiniteNumber(progress.broken) &&
    Array.isArray(j.results) &&
    isFiniteNumber(j.createdAt) &&
    isFiniteNumber(j.updatedAt) &&
    isFiniteNumber(j.attempt)
  );
}

// 校验从磁盘读回的 JSON 是否为合法的队列文件（version=1、jobs 为数组且条目形状合法）
function isQueueFile(value: unknown): value is QueueFile {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<QueueFile>;
  return v.version === 1 && Array.isArray(v.jobs) && v.jobs.every(isAuditJob);
}

function isNotFound(error: unknown): boolean {
  return !!error && typeof error === "object" && (error as { code?: unknown }).code === "ENOENT";
}

// 新任务的初始进度：游标为 0，各类结果计数均为 0
function emptyProgress(total: number): AuditJobProgress {
  return { cursor: 0, total, ok: 0, blocked: 0, suspicious: 0, broken: 0 };
}

/** 结论 → 汇总计数（只有这四类进进度条，unverified/server-error 计入 broken 之外的「未测准」） */
export function tallyKind(kind: ProbeOutcomeKind): keyof Omit<AuditJobProgress, "cursor" | "total"> | null {
  switch (kind) {
    case "ok":
      return "ok";
    case "blocked":
      return "blocked";
    case "parked":
      return "suspicious";
    case "dead":
    case "server-error":
    case "unverified":
      // 三者都不计入「真健康」；server-error/unverified 与 dead 分开体现在 results 里，
      // 汇总层面统一算 broken（等复检），避免进度条把「没测准」显示成健康。
      return "broken";
    default:
      return null;
  }
}

/**
 * 重试退避：1m / 5m / 15m，带 ±20% 抖动。
 *
 * 为什么需要抖动：多个实例在同一秒失败后按同一间隔重试，会把重试流量对齐成尖峰。
 * 抖动让它们错开（这也是 AWS 架构博客里反复强调的「jitter」）。
 */
export function backoffDelayMs(attempt: number, random: () => number = Math.random): number {
  const base = [60_000, 5 * 60_000, 15 * 60_000];
  const idx = Math.min(base.length - 1, Math.max(0, attempt - 1));
  const delay = base[idx] ?? base[base.length - 1]!;
  const jitter = 0.8 + random() * 0.4; // 0.8x ~ 1.2x
  return Math.round(delay * jitter);
}

/**
 * 打开体检任务队列：从磁盘文件恢复已有任务，返回队列操作对象。
 * @param file 队列文件路径（不存在按空队列首启；损坏先隔离原文再空队列启动，隔离失败抛错不覆盖）
 * @param options 可选配置：maxJobs 任务上限、now 时钟、newId ID 生成器
 * @returns 队列操作对象（enqueue/claim/save/finish/fail/cancel/retry/get/list/recoverStale）
 */
export async function openAuditQueue(
  file: string,
  options: Partial<AuditQueueOptions> = {},
): Promise<AuditQueue> {
  const opts: AuditQueueOptions = {
    maxJobs: 50,
    // 默认用真实时间；测试可注入固定时钟
    now: () => Date.now(),
    // 默认 ID：job_ 前缀 + 时间戳（36 进制）+ 随机串
    newId: () => `job_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    ...options,
  };

  let jobs: AuditJob[] = [];
  let raw: string | null = null;
  try {
    raw = await fileStore().read(file);
  } catch (error) {
    // 只有「文件不存在」是首启空队列；权限/IO 等读错误静默当空队列，
    // 下一次 persist 就会把原文件覆盖掉——任务无声全丢。读错误直接抛。
    if (!isNotFound(error)) throw error;
  }
  if (raw !== null) {
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
    if (isQueueFile(parsed)) {
      jobs = parsed.jobs;
    } else {
      // 损坏/非法形状：先把原文隔离到 .corrupt-<ts> 留证可人工恢复，再空队列启动。
      // 隔离写失败就抛错 fail-closed——绝不在没留底的情况下让 persist 覆盖原文件。
      const quarantine = `${file}.corrupt-${opts.now()}`;
      await fileStore().writeAtomic(quarantine, raw);
    }
  }

  // 落盘串行化：快照按调用顺序写，旧快照不许后落盘覆盖新快照。
  // 不串行化时，两次并发 persist 各自写同一份 jobs 数组的不同时刻快照，
  // 后改名的一方可能把更旧的快照盖到文件上，重启后丢任务。
  // 链不断：一次写失败不毒化后续写；调用方仍拿到本次写的真实结果。
  let persistChain: Promise<void> = Promise.resolve();

  // 队列快照落盘：按调用顺序串行写，旧快照不许覆盖新快照；一次写失败不毒化后续写
  async function persist(): Promise<void> {
    const payload: QueueFile = { version: 1, jobs };
    // 目录创建、临时文件 + 改名、失败清理都在注入的实现里（见 file-store.ts）
    const data = JSON.stringify(payload);
    const run = persistChain.then(() => fileStore().writeAtomic(file, data));
    persistChain = run.catch(() => {});
    await run;
  }

  // 任务数超上限时，按 createdAt 淘汰最旧的已完成/失败/取消任务
  function evictIfNeeded(): void {
    if (jobs.length <= opts.maxJobs) return;
    const removable = jobs
      .filter((j) => j.state === "done" || j.state === "failed" || j.state === "canceled")
      .sort((a, b) => a.createdAt - b.createdAt);
    for (const job of removable) {
      if (jobs.length <= opts.maxJobs) break;
      jobs = jobs.filter((j) => j.id !== job.id);
    }
  }

  const queue: AuditQueue = {
    // 入队：按幂等键复用在途任务，否则新建 pending 任务并落盘
    async enqueue({ slug, urls }) {
      const idempotencyKey = createHash("sha256")
        .update(slug + "\n" + [...urls].sort().join("\n"))
        .digest("hex");
      // 在途任务（pending/running）按幂等键复用；已完成的不复用——重跑是有意的
      const inflight = jobs.find(
        (j) => j.idempotencyKey === idempotencyKey && (j.state === "pending" || j.state === "running"),
      );
      if (inflight) return { ...inflight, deduplicated: true };

      const job: AuditJob = {
        idempotencyKey,
        id: opts.newId(),
        slug,
        urls: [...urls],
        state: "pending",
        progress: emptyProgress(urls.length),
        results: urls.map(() => null),
        createdAt: opts.now(),
        updatedAt: opts.now(),
        attempt: 0,
      };
      jobs.unshift(job);
      evictIfNeeded();
      await persist();
      return job;
    },

    // 领取一个待跑任务并置为 running；领取前先回收僵死任务
    async claim(staleMs = DEFAULT_STALE_MS) {
      await queue.recoverStale(staleMs);
      const now = opts.now();
      const job = jobs
        .filter((j) => j.state === "pending" && (j.nextRunAt ?? 0) <= now)
        .sort((a, b) => a.createdAt - b.createdAt)[0];
      if (!job) return null;
      job.state = "running";
      job.attempt += 1;
      job.updatedAt = opts.now();
      await persist();
      return job;
    },

    // 保存任务进度：更新 updatedAt 后原子落盘
    async save(job) {
      job.updatedAt = opts.now();
      const idx = jobs.findIndex((j) => j.id === job.id);
      if (idx >= 0) jobs[idx] = job;
      else jobs.unshift(job);
      await persist();
      return job;
    },

    // 任务完成：置为 done 并落盘；找不到返回 null
    async finish(id) {
      const job = jobs.find((j) => j.id === id);
      if (!job) return null;
      job.state = "done";
      job.updatedAt = opts.now();
      await persist();
      return job;
    },

    // 任务失败：置为 failed，错误信息截断到前 300 字符后保存
    async fail(id, error) {
      const job = jobs.find((j) => j.id === id);
      if (!job) return null;
      job.state = "failed";
      job.error = error.slice(0, 300);
      job.updatedAt = opts.now();
      await persist();
      return job;
    },

    // 取消任务：done 不可取消；running 置 canceled 后 worker 下一批落盘时停下
    async cancel(id) {
      const job = jobs.find((j) => j.id === id);
      if (!job || job.state === "done") return null;
      job.state = "canceled";
      job.updatedAt = opts.now();
      await persist();
      return job;
    },

    // 重试失败/取消的任务：重置为 pending，保留已测结果，按指数退避排期；超轮次返回 null
    async retry(id, maxAttempts = 3) {
      const job = jobs.find((j) => j.id === id);
      if (!job || (job.state !== "failed" && job.state !== "canceled")) return null;
      if (job.attempt >= maxAttempts) return null;
      job.state = "pending";
      job.error = undefined;
      job.updatedAt = opts.now();
      // 指数退避：第 1/2/3 次重试分别等 1 / 5 / 15 分钟（±20% 抖动，防雪崩同步）
      job.nextRunAt = opts.now() + backoffDelayMs(job.attempt);
      await persist();
      return job;
    },

    // 按 id 取任务，找不到返回 null
    async get(id) {
      return jobs.find((j) => j.id === id) ?? null;
    },

    // 列出全部任务，按创建时间倒序
    async list() {
      return [...jobs].sort((a, b) => b.createdAt - a.createdAt);
    },

    // 回收僵死的 running 任务（超过 staleMs 未更新），重置为 pending 并返回被回收的 id
    async recoverStale(staleMs = DEFAULT_STALE_MS) {
      const cutoff = opts.now() - staleMs;
      const revived: string[] = [];
      for (const job of jobs) {
        if (job.state === "running" && job.updatedAt < cutoff) {
          job.state = "pending";
          job.updatedAt = opts.now();
          revived.push(job.id);
        }
      }
      if (revived.length > 0) await persist();
      return revived;
    },
  };

  return queue;
}

/**
 * 跑一个任务直到完成（或本次批处理结束）。
 *
 * `probeOne` 由调用方注入（生产是 guardedFetch 包装，测试可注入假实现），
 * 这样队列本身不依赖网络，也就能在无网环境把「断点续跑」测干净。
 */
export async function drainAuditJob(
  queue: AuditQueue,
  job: AuditJob,
  probeOne: (url: string) => Promise<AuditJobResult>,
  options: { batchSize?: number; shouldStop?: () => boolean } = {},
): Promise<AuditJob> {
  const batchSize = Math.max(1, options.batchSize ?? 10);
  let processed = 0;

  while (job.progress.cursor < job.urls.length) {
    if (options.shouldStop?.()) break;
    // 取消是「下一批生效」：不在单条探活中途打断（那会留下半个已发起的连接）
    if (job.state === "canceled") break;
    const index = job.progress.cursor;
    const url = job.urls[index];
    if (!url) break;

    const result = await probeOne(url);
    job.results[index] = result;
    const bucket = tallyKind(result.kind);
    if (bucket) job.progress[bucket] += 1;
    job.progress.cursor = index + 1;
    processed += 1;

    // 逐批落盘：崩溃后最多重测 batchSize 条，而不是重头再来
    if (processed % batchSize === 0 || job.progress.cursor === job.urls.length) {
      await queue.save(job);
    }
  }

  if (job.progress.cursor >= job.urls.length) {
    return (await queue.finish(job.id)) ?? job;
  }
  await queue.save(job);
  return job;
}
