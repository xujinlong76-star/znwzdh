/**
 * 任务队列 Runner（定时自动化）。
 *
 * 四种任务：
 *   health_check     可用性巡检（SSRF 安全抓取，写 health_checks + sites 健康列）
 *   refetch_metadata 刷新站点元数据（标题/描述/图标），可选手动 LLM 富化
 *   recompute_rank   重算全站热度分（trend_score）
 *   reindex          重建检索线索（拼音/FTS 由 updateSite 负责；向量按需重建）
 *
 * 单实例锁：lite 用主库之外的独立 SQLite 租约文件（TTL 120s，崩溃自动释放），
 * standard 用 PG advisory lock。两者都不持有长事务，不会阻塞正常读写。
 * 没有锁就跳过本次循环——多副本部署时只有一个实例在跑任务。
 *
 * 防重入：tick 串行执行，上一次没跑完这次直接跳过（任务错过就等下一轮）。
 */

import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { readFile, stat, unlink } from "node:fs/promises";
import { canonicalizeUrl, siteDedupeKey, CONSECUTIVE_FAILURES_THRESHOLD, runAutonomousHealing, planPatrol } from "@navhub/core";
import { chunkList } from "@navhub/store";
import type { AppContext } from "./context.ts";
import { assertRestoreStagingPath } from "./restore-staging.ts";
import { runMcpAuditReconciliation } from "./jobs/tasks/mcp-audit-reconciliation.task.ts";
import { runScheduledBackup, type ScheduledBackupPayload } from "./jobs/tasks/scheduled-backup.task.ts";
import { indexSitesBatch } from "./index-site.ts";
import { indexPluginsBatch, indexItemFromManifest } from "./index-plugin.ts";
import { ADMIN_NOTIFICATION_IDENTITY } from "./notifications.ts";
import {
  TaskRegistry,
  type JobHandler,
  type JobHandlerContext,
  handleHealthCheck,
  handleRecomputeRank,
  handleRefetchMetadata,
  handleDataRetention,
  handleHotlistRefresh,
  handleDailyBrief,
  handleDramaUpdateCheck,
  handleDramaCalendarRefresh,
  handleDramaRankingsRefresh,
  handlePluginUrlHealth,
  handlePluginSeedSync,
  handlePluginTapSync,
  handleScreenshotCapture,
  runRetentionMainPhase,
  previewRetentionSideEffects,
  applyRetentionSideEffects,
  previewDataRetention,
} from "./jobs/index.ts";

export {
  TaskRegistry,
  type JobHandler,
  type JobHandlerContext,
  handleHealthCheck,
  handleRecomputeRank,
  handleRefetchMetadata,
  handleDataRetention,
  handleHotlistRefresh,
  handleDailyBrief,
  handleDramaUpdateCheck,
  handleDramaCalendarRefresh,
  handleDramaRankingsRefresh,
  handlePluginUrlHealth,
  handlePluginSeedSync,
  handlePluginTapSync,
  previewDataRetention,
};

/** 仓储返回的站点行类型：显式取一次，避免重构期返回类型退化时回调参数变成隐式 any */
type SiteRow = Awaited<ReturnType<AppContext["repo"]["listSites"]>>[number];
type ClaimedJob = NonNullable<Awaited<ReturnType<AppContext["repo"]["claimNextJob"]>>>;

/**
 * 连续失败达到该次数才把站点标为 broken。
 *
 * 为什么不是「一次失败即 broken」：单次探测会被 403/429/超时/CDN 抖动命中。
 * 实测（2026-10-18，50 站点）有 15 个被标 broken，其中 kubernetes.io、
 * figma.com、npmjs.com 等知名站点实际可正常访问 —— 误判率 30%。
 * 连续 N 次（默认 2）能把绝大多数瞬时抖动过滤掉。
 *
 * 默认值 2 是 03 方案 §3.3 已裁决的本站值（core 的
 * CONSECUTIVE_FAILURES_THRESHOLD，唯一事实源；本站巡检周期是天级，
 * 阈值 3 会让一次真实下线多等一个周期才标出）。环境变量
 * NAVHUB_HEALTH_FAIL_THRESHOLD 仍可覆盖（运维旋钮，不改语义）。
 */
export const HEALTH_FAIL_THRESHOLD = Math.max(1, Number(process.env.NAVHUB_HEALTH_FAIL_THRESHOLD ?? CONSECUTIVE_FAILURES_THRESHOLD));

/**
 * 健康判定的纯函数部分（可单测，不碰网络）。
 *
 * @param ok 本次探测是否健康
 * @param priorConsecutiveFailures 本次之前已连续失败次数（不含本次）
 */
export function shouldMarkBroken(
  ok: boolean,
  priorConsecutiveFailures: number,
  threshold: number = HEALTH_FAIL_THRESHOLD,
): boolean {
  if (ok) return false;
  return priorConsecutiveFailures + 1 >= threshold;
}

/**
 * 每轮 `health_check` 把多少比例的抓取名额分给「从未探测过」的站点。
 *
 * 为什么需要这个旋钮（2026-11-07 九维评审 4-2）：两条 SLO 抢同一个日预算 ——
 *   ① 已探测样本里 `lastCheckedAt` 超过 7×24h 的比例 ≤5%（新鲜度）；
 *   ② 未探测站点占比要往下走（覆盖率）。
 * 实测库 4839 条活跃站点、4258 条未探测、581 条已探测：日预算 100 时，
 * 维持 ① 需 ≈581×0.95/7 ≈ 79 个名额，只剩 21 个给 ②，清空 4258 条要 203 天。
 * 也就是说**当前日预算无法同时满足两条 SLO**——这个数字由
 * `scripts/check-health-coverage.mjs` 按真实库实时投影，不写死在这里。
 *
 * 默认 0.5 是明确的取舍：先把 88% 的未知状态压下来，接受过渡期内已探测
 * 样本会变旧。运维可用 `NAVHUB_HEALTH_BACKFILL_SHARE` 覆盖（0~1）。
 */
export const HEALTH_BACKFILL_SHARE = (() => {
  const raw = Number(process.env.NAVHUB_HEALTH_BACKFILL_SHARE ?? 0.25);
  return Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : 0.25;
})();

/**
 * 每轮 `health_check` 的抓取名额。默认 100 沿用历史值。
 *
 * 为什么把它从硬编码挪到 env：4-2 的两条 SLO 是**预算的函数**，不是代码的函数。
 * 实测库 4839 条活跃站点 / 4258 条未探测时，日 100 只能做到「未知 86 天清空 +
 * 已探测 12 天轮一遍」，而 SLO 要求 7 天内轮完；同时满足约需 131/天。
 * 把预算做成可配，运维才能在不改代码的前提下对齐 SLO —— 而调高的代价
 * （外呼量、被风控概率，快照里已有 45 条探测中止）必须由人判断，不能由代码擅自决定。
 * 复核工具：`node scripts/check-health-coverage.mjs --check --strict`。
 */
export const HEALTH_CHECK_LIMIT = (() => {
  const raw = Number(process.env.NAVHUB_HEALTH_LIMIT ?? 240);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 240;
})();

/**
 * 一轮巡检的选站结果。除了站点本身，还要带上「名额怎么分的、库里还剩多少」——
 * 只报 checked/ok 无法回答「未知状态是在减少还是在原地打转」，
 * 而这正是 4-2 的核心指标。
 */
export interface PatrolSelection {
  targets: SiteRow[];
  /** 本轮计划分配的名额 */
  quota: { backfill: number; refresh: number };
  /** 实际选中的构成（队列不足时与 quota 不同） */
  picked: { backfill: number; refresh: number };
  /** 选站前的整库基数 */
  depth: { unchecked: number; checked: number };
}

export type JobKind = "health_check" | "refetch_metadata" | "recompute_rank" | "reindex" | "site_self_healing" | "token_audit" | "purge_trash" | "taxonomy_audit" | "data_retention" | "plugin_governance" | "user_data_audit" | "backup_restore" | "scheduled_backup" | "hotlist_refresh" | "daily_brief" | "drama_update_check" | "drama_calendar_refresh" | "drama_rankings_refresh" | "plugin_url_health" | "mcp_audit_reconciliation" | "plugin_seed_sync" | "plugin_tap_sync" | "screenshot_capture";

export const JOB_KINDS: JobKind[] = ["health_check", "refetch_metadata", "recompute_rank", "reindex", "site_self_healing", "token_audit", "purge_trash", "taxonomy_audit", "data_retention", "plugin_governance", "user_data_audit", "backup_restore", "scheduled_backup", "hotlist_refresh", "daily_brief", "drama_update_check", "drama_calendar_refresh", "drama_rankings_refresh", "plugin_url_health", "mcp_audit_reconciliation", "plugin_seed_sync", "plugin_tap_sync", "screenshot_capture"];

/** data_retention 任务的参数：mode 决定走哪条路，apply 决定是否真的动手 */
export interface DataRetentionPayload {
  /** rollup = 过期明细压成日统计再删（默认）；cleanup = 原样归档后删（任务里只允许 dry-run） */
  mode?: "cleanup" | "rollup" | undefined;
  /** 默认 false。定时调度刻意不自动删除 —— 先看见，再决定。 */
  apply?: boolean;
  /** rollup：单表单轮最多处理多少天，默认 30 */
  maxDays?: number | undefined;
  /** rollup：单天分组数上限，默认 5000（超限的整天跳过） */
  maxGroups?: number | undefined;
  /** cleanup：单表最多扫描多少行后收尾，默认 200000（别一次扫全表） */
  maxScan?: number | undefined;
  /** 内部遥测（health_checks / llm_usage）保留天数，默认 90；dry-run 只统计命中量。 */
  telemetryDays?: number | undefined;
}

export interface JobEventPayload {
  jobId: string;
  kind: JobKind | string;
  /**
   * `cancelling` = 已要求停手、handler 还没确认（管理端应显示「正在收尾」，
   * 且不能给出「重试」入口——重试会和还在跑的执行体并发写同一批数据）。
   */
  status: "pending" | "running" | "cancelling" | "completed" | "failed" | "retrying" | "cancelled";
  attempts?: number;
  error?: string | null;
  /** 本次执行耗时（不含排队等待）；只有任务真正跑过才有 */
  durationMs?: number;
  timestamp: number;
}

export class JobEventBus extends EventEmitter {
  // 广播任务更新：同时发给全部订阅者与该任务专属频道
  emitJobUpdate(payload: JobEventPayload): void {
    this.emit("job", payload);
    this.emit(`job:${payload.jobId}`, payload);
  }
}

export const jobEventBus = new JobEventBus();
jobEventBus.setMaxListeners(200);

export interface CronScheduleConfig {
  kind: JobKind;
  intervalMs: number;
  payload?: Record<string, unknown>;
}

export const DEFAULT_CRON_SCHEDULES: CronScheduleConfig[] = [
  { kind: "recompute_rank", intervalMs: 3600_000 },
  { kind: "health_check", intervalMs: 86_400_000, payload: { limit: HEALTH_CHECK_LIMIT } },
  { kind: "purge_trash", intervalMs: 86_400_000, payload: { olderThanDays: 30 } },
  { kind: "token_audit", intervalMs: 7 * 86_400_000 },
  { kind: "taxonomy_audit", intervalMs: 86_400_000 },
  // 插件治理巡检：只产告警与审计，不自动下架任何插件/评价
  { kind: "plugin_governance", intervalMs: 4 * 3600_000 },
  // 搜索包 URL 健康探活（P1-4 前缀引擎登录墙化）：每天对 5 个 search-pack 种子的
  // 全部外部检索 URL 探活一次，只记事件与审计，不自动下架（见 tasks/plugin-url-health.task.ts）。
  { kind: "plugin_url_health", intervalMs: 86_400_000 },
  // 数据治理默认只做 rollup 的 dry-run：自动化可以先"看见"，不该先"动手"。
  // 确认过输出后再把 payload 改成 { mode: "rollup", apply: true }（或手动触发一次）。
  { kind: "data_retention", intervalMs: 86_400_000, payload: { mode: "rollup", apply: false, maxDays: 30, telemetryDays: 90 } },
  // 用户数据质量巡检（T24）：只统计与上报，不修复不删除——
  // 修复动作属于用户自检（POST /api/me/diagnostics 自动修）或运维决策。
  { kind: "user_data_audit", intervalMs: 86_400_000 },
  // 全网热榜刷新：每小时逐源拉取公开榜单进缓存（单源失败保留旧缓存）
  { kind: "hotlist_refresh", intervalMs: 3600_000 },
  // 每日简报：按天组版落库（热榜精选 + 新收录 + 小猫猫开场白）
  { kind: "daily_brief", intervalMs: 86_400_000 },
  // 短剧新集检查：每天对可查榜单取一次最新集数，变大才通知关注者
  { kind: "drama_update_check", intervalMs: 86_400_000 },
  // 短剧开播日历：每天拉一次搜短剧预约榜，解析预计档期存快照（与上条同频）
  { kind: "drama_calendar_refresh", intervalMs: 86_400_000 },
  // 短剧真榜单：每天拉一次搜短剧热播/热搜/收藏榜，解析存快照（与上条同频）
  { kind: "drama_rankings_refresh", intervalMs: 86_400_000 },
  // MCP 审计/配额双写对账（ADR-0010）：每天 5 点校验 quota==audit，差异告警 + 过期 key 清理
  { kind: "mcp_audit_reconciliation", intervalMs: 86_400_000 },
  // 站点截图采集（U-5）：每天按到期口径截 100 站；未配置 CDP 端点时诚实跳过
  { kind: "screenshot_capture", intervalMs: 86_400_000, payload: { limit: 100 } },
  // 应用内定时全量备份：物理快照 + sha256 清单 + 保留轮换（日备 7 + 周备 4）。
  // intervalMs 可由 NAVHUB_BACKUP_INTERVAL_MS 覆盖（checkRecurringSchedules 生效值），
  // 表内 24h 是默认口径，与 DEFAULT_SCHEDULES 的 DAILY 声明一致。
  { kind: "scheduled_backup", intervalMs: 86_400_000 },
];

/**
 * 只能手动触发、**绝不进 DEFAULT_CRON_SCHEDULES** 的 kind。
 *
 * 入队只看 `checkRecurringSchedules()` 遍历的那张表（按 intervalMs 到期），
 * 与 cron 表达式、`cronDue()` 都无关 —— 所以「cron: "MANUAL"」并不构成保护：
 * 把这些 kind 加进排期表，它们就会按 intervalMs 真的自动跑起来。
 * backup_restore 一旦自动执行，是按备份把库改回去，属不可逆操作。
 * plugin_seed_sync / plugin_tap_sync 同理：两者都会向插件市场写库
 * （种子同步改版本、订阅源同步导入新包），自动跑等于无人值守改数据。
 * 守卫在 apps/api/test/upgrade-batch1.test.ts「手动专属任务绝不被排期」。
 */
export const MANUAL_ONLY_KINDS: JobKind[] = ["backup_restore", "plugin_seed_sync", "plugin_tap_sync"];

/**
 * 入队所需的最低 scope：常规任务 write，破坏性任务 admin。
 *
 * `POST /api/jobs` 的 route scope 只能是单一 label，但同一条路由下既有只产
 * 读数的巡检，也有不可逆操作（恢复覆盖数据、物理清空回收站、按保留策略删
 * 事件/审计）。路由 label 取最低门槛（write）才能同时拦住匿名与只读，
 * 破坏性的差别只能在处理器里按 kind 判定。
 *
 * 开放模式下匿名身份持有全部 scope（见 auth.ts `ANONYMOUS_IDENTITY`），
 * 因此这里不改变个人/NAS 部署的历史行为。
 */
export function jobEnqueueScope(kind: JobKind, payload: unknown): "write" | "admin" {
  // scheduled_backup 会写备份文件并按保留策略删旧备份，属破坏性面，手动触发需 admin
  //（定时入队是系统行为，不经此判定）。
  if (kind === "backup_restore" || kind === "purge_trash" || kind === "scheduled_backup" || kind === "plugin_seed_sync" || kind === "plugin_tap_sync") return "admin";
  if (kind === "data_retention") {
    const apply =
      typeof payload === "object" && payload !== null && (payload as { apply?: unknown }).apply === true;
    // dry-run 只统计不删，保持 write；apply:true 会真的删事件/审计，提级
    return apply ? "admin" : "write";
  }
  return "write";
}

/**
 * staging 文件的读取上限。
 *
 * 端点自己的 body limit 是 16MB（5 万站点约 9.3MB），正常 staging 远小于此；
 * 任务侧直接 `readFile` 前先看大小，挡的是「路径指到了别的大文件」——那种情况
 * 会先把整个文件读进内存才在 JSON.parse 失败，等于一次自伤的 OOM。
 */
const RESTORE_STAGING_MAX_BYTES = 64 * 1024 * 1024;

/**
 * SQLite 独立租约的有效期（不是「任务预算」）：崩溃后最多等这么久，别的实例就能接管。
 * 有效期内必须由心跳续期，否则跑过 TTL 的长任务会让锁被合法夺走。
 */
const LOCK_TTL_MS = 120_000;
/** 默认心跳周期 = TTL/3：连续两次续期都失败才会过期，留出重试窗口 */
const LOCK_HEARTBEAT_DEFAULT_MS = Math.floor(LOCK_TTL_MS / 3);
/** 执行中任务的心跳（reapStaleJobs 的判定窗口是 15 分钟） */
const JOB_HEARTBEAT_DEFAULT_MS = 60_000;
/**
 * 排期定时器的检查周期（P1-4）。
 *
 * 与 worker tick 彻底解耦：tick 会被一个长任务占满整轮（reindex 默认预算 10 分钟），
 * 而最短的排期是 1 小时——每分钟看一眼「到点没有」足够，且不会给 DB 添负担。
 */
const CRON_TICK_DEFAULT_MS = 60_000;
const PG_LOCK_KEY = 728_501_001;

/** PG 独占连接（advisory lock 是会话级的：加锁与解锁必须在同一连接上） */
interface PgLockClient {
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[]; rowCount: number | null }>;
  /** 传 error 时 node-postgres 会销毁连接，而不是把仍持锁的会话归还池。 */
  release(error?: unknown): void;
}

/** 失败重试的次数上限（含首次执行共 attempts 次机会后耗尽 → failed） */
export const MAX_JOB_ATTEMPTS = 3;
/** 指数退避基数：第 n 次失败后延迟 base * 2^(n-1)（1min, 2min, 4min…） */
const BACKOFF_BASE_MS = 60_000;
/** 退避上限：防止极端场景下任务被推迟到"永远等不到" */
const BACKOFF_CAP_MS = 60 * 60_000;

/**
 * 单次执行超出预算。
 *
 * 为什么单独一个类型：超时与普通异常的处理策略不同——超时的 handler 可能
 * 还在后台跑，**不能立刻重试**（否则同一任务会被两个执行流并发处理）。
 * 因此超时一律落 `failed` 终态，由人工确认后再 retry。
 */
export class JobBudgetExceededError extends Error {
  readonly kind: string;
  readonly budgetMs: number;
  // 构造预算超限错误：消息含任务类型与预算毫秒数
  constructor(kind: string, budgetMs: number) {
    super("任务 " + kind + " 超出单次执行预算（" + budgetMs + "ms）");
    this.name = "JobBudgetExceededError";
    this.kind = kind;
    this.budgetMs = budgetMs;
  }
}

/**
 * 在预算内等待一个 Promise；超时抛 JobBudgetExceededError。
 *
 * 抽成独立函数（而不是内联在 process 里）有两个原因：
 *  1. 可单测：不必造一个会卡住的 handler 才能验证超时；
 *  2. 定时器一定被清理：work 先完成时不能留下一个指向已结束任务的 timer。
 *
 * budgetMs <= 0 表示不设预算（保留给手动任务/测试）。
 */
export async function runWithBudget<T>(work: Promise<T>, budgetMs: number, kind: string): Promise<T> {
  if (budgetMs <= 0) return work;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const budget = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new JobBudgetExceededError(kind, budgetMs)), budgetMs);
      if (timer && typeof timer.unref === "function") timer.unref();
    });
    return await Promise.race([work, budget]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 分批任务在预算到点前留出的默认安全余量：最后一次抓取不能把预算吃穿。 */
export const HEALTH_CHECK_SAFETY_MARGIN_MS = 10_000;

/**
 * health_check 的协作式截止时间（0 表示不设截止）。
 *
 * `runWithBudget` 只能发出超时信号，handler 本身仍可能继续跑；分批巡检真正需要的
 * 是「在预算内主动停手，剩余顺延下一次」。余量必须覆盖最后一次抓取的最坏耗时
 * （fetch.timeoutMs），否则边界上仍会撞上外层硬预算。余量再按预算的 1/4 封顶，
 * 让很小的预算（测试）按比例缩小，不会算出早于起点的截止时间。
 */
export function healthCheckDeadline(
  attemptStartedAt: number,
  budgetMs: number,
  safetyMs = HEALTH_CHECK_SAFETY_MARGIN_MS,
): number {
  if (budgetMs <= 0) return 0;
  const margin = Math.min(safetyMs, Math.floor(budgetMs / 4));
  return attemptStartedAt + budgetMs - margin;
}

/**
 * 轮询间隔可配置：`NAVHUB_JOBS_INTERVAL_MS`（毫秒，默认 30000）。
 * 环境变量而不是 config 字段——它是 Runner 的运行参数，不进能力面。
 */

/** 要求 handler 停手的原因（决定 `cancelling` 最终收成哪个终态） */
export type JobAbortReason =
  /** 用户取消：本进程的路由直接中止，或别的实例改了库里的状态（由任务心跳发现） */
  | "cancelled"
  /** 单次执行预算到点 */
  | "budget"
  /** Runner 租约/advisory lock 已丢失：旧执行体必须停手，不能继续与新 Runner 双跑 */
  | "lock_lost"
  /** 进程优雅停机：stop() 中止在途任务，结算后收 cancelled（可 retryJob），不留 running 僵尸行 */
  | "shutdown";

/**
 * 交给 handler 的执行句柄。
 *
 * 为什么句柄而不是裸的 AbortSignal：长任务的停手条件有两种，而它们的处理方式不同——
 *   - `signal.aborted`（取消/超时）：**丢弃本轮剩余工作，且不要把剩余部分标失败**；
 *   - `deadlineAt` 到点（预算的协作式版本）：主动收手并把剩余顺延下一轮，任务算成功。
 * 只有 health_check 用得到 deadlineAt（分批巡检天然可顺延），其余 handler 只看 shouldStop。
 */
export interface JobRunHandle {
  readonly jobId: string;
  readonly runToken: string;
  readonly kind: JobKind;
  readonly signal: AbortSignal;
  /** 协作式截止时间（毫秒时间戳；0 = 不设截止） */
  readonly deadlineAt: number;
  /** 下一个分片边界该不该收手 */
  shouldStop(): boolean;
}

interface InFlightRun {
  jobId: string;
  runToken: string;
  kind: JobKind;
  /** 只中止属于当前 Runner 的执行体；同进程可以存在多个不同 holder 的 Runner。 */
  owner: symbol;
  controller: AbortController;
  startedAt: number;
  /** 已请求停手的原因；null = 还没人要求 */
  abortReason: JobAbortReason | null;
  /** 锁丢失后先尝试落 cancelling，handler 结算前等待它，避免旧 Runner 抢写终态。 */
  lockLossMarked: Promise<boolean> | null;
  /** 停机中止后先尝试落 cancelling，handler 结算前等待它，与 lockLossMarked 同理。 */
  shutdownMarked: Promise<boolean> | null;
}

/**
 * 本进程的执行中任务登记表。
 *
 * 它是「假取消」的另一半解药：库里的 `cancelling` 只能说明"要求过停手"，
 * 而重试入口要的是"上一次执行真的停了"。同进程内这张表就是那个事实——
 * 条目从执行体结算时才移除，所以 `isJobInFlight` 为真期间重试必然还在并发窗口里。
 * 跨实例那一侧靠 `cancelling` 不被 `retryJob` 接受来兜（最坏等 reaper 的 15 分钟）。
 */
const inFlightRuns = new Map<string, InFlightRun>();

// 执行中任务登记键：jobId + NUL + runToken
function inFlightKey(jobId: string, runToken: string): string {
  return jobId + "\u0000" + runToken;
}

/** 执行中任务读数（/metrics 与管理端共用；不暴露 handler 内部对象） */
export function inFlightRunsSnapshot(): Array<{ jobId: string; kind: string; runningMs: number; abortRequested: boolean }> {
  const now = Date.now();
  return [...inFlightRuns.values()].map((run) => ({
    jobId: run.jobId,
    kind: run.kind,
    runningMs: now - run.startedAt,
    abortRequested: run.abortReason !== null,
  }));
}

/** 本进程是否还在执行这个任务（含「已要求停手但 handler 未结算」的收尾窗口） */
export function isJobInFlight(jobId: string): boolean {
  for (const run of inFlightRuns.values()) {
    if (run.jobId === jobId) return true;
  }
  return false;
}

/**
 * 请求本地执行体停手；返回是否命中本进程的执行体。
 *
 * 与库状态改写（`repo.cancelJob`）刻意分开：「别的实例按了取消」这条路径根本没有
 * 本地执行体可中止，它靠任务心跳读到 `cancelling` 后自行中止（见 process 里的心跳）。
 */
export function requestJobAbort(jobId: string, reason: JobAbortReason, runToken?: string): boolean {
  let matched = false;
  for (const run of inFlightRuns.values()) {
    if (run.jobId !== jobId || (runToken !== undefined && run.runToken !== runToken)) continue;
    matched = true;
    // 用户取消覆盖先前记录的原因：终态应是 cancelled 而不是 failed
    if (reason === "cancelled" || run.abortReason === null) run.abortReason = reason;
    run.controller.abort();
  }
  return matched;
}

/* --------------------------- 执行统计（/metrics 用） --------------------------- */

interface JobKindStats {
  runs: number;
  durationMsTotal: number;
  failures: number;
  timeouts: number;
  cancels: number;
}

const jobStatsByKind = new Map<string, JobKindStats>();

// 取某类任务的统计对象，不存在时新建零值对象
function jobStatsOf(kind: string): JobKindStats {
  let s = jobStatsByKind.get(kind);
  if (!s) {
    s = { runs: 0, durationMsTotal: 0, failures: 0, timeouts: 0, cancels: 0 };
    jobStatsByKind.set(kind, s);
  }
  return s;
}

/** 本进程累计的任务执行统计（计数器只增不减；重启归零，与其余 navhub_* 计数器一致） */
export function jobStatsSnapshot(): Array<JobKindStats & { kind: string }> {
  return [...jobStatsByKind.entries()].map(([kind, s]) => ({ kind, ...s }));
}

/**
 * 清空本进程任务统计（仅供测试）。
 */
export function resetJobStatsForTest(): void {
  jobStatsByKind.clear();
}

/**
 * 轮询间隔可配置：`NAVHUB_JOBS_INTERVAL_MS`（毫秒，默认 30000）。
 * 环境变量而不是 config 字段——它是 Runner 的运行参数，不进能力面。
 */
function envInterval(): number {
  const raw = Number(process.env.NAVHUB_JOBS_INTERVAL_MS);
  return Number.isFinite(raw) && raw >= 1000 ? raw : 30_000;
}

/**
 * 计算第 attempt 次失败后的退避延迟（毫秒）。
 * 纯函数便于测试：1min → 2min → 4min，封顶 1h。
 */
export interface JobSchedulePolicy {
  /**
   * cron 别名（对应 CRON_EXPRS 的 5 段标准式）。
   *
   * 声明值，必须与 `DEFAULT_CRON_SCHEDULES.intervalMs` 一致：Runner 实际按 intervalMs
   * 到期入队，cronDue/scheduleCronOf 只用于管理端展示与测试。不在排期表里的 kind
   * 必须写 `NOT_SCHEDULED`（绝不自动入队）；手动专属（如 backup_restore）写 `MANUAL`。
   * 一致性由 upgrade-batch1.test.ts 的守卫锁定——别再写「声明 A、实际 B」的两套口径。
   */
  cron?: string;
  /**
   * 单次执行的预算（毫秒）。**自 2026-10-27 起由 Runner 强制执行**：
   * `process()` 在预算到点时把任务标成 `cancelling` 并通知执行体停手，等执行体
   * 在分片边界结算后才落 failed 终态（不自动重试，见 finalizeAbortedRun）。
   * 各 handler 内部的网络/LLM 调用仍各自带超时；这一层是兜底，不是替代。
   */
  timeoutMs?: number;
  /**
   * 按 kind 的最大并发数。**当前只在 PG 生效**（SKIP LOCKED + per-kind lane）；
   * SQLite 单写者，保持串行并把长任务排到队尾（见 DEFERRED_KINDS）。
   */
  maxConcurrency?: number;
}

/**
 * 各任务默认调度策略。
 *
 * `cron` 是**声明值**，必须与 `DEFAULT_CRON_SCHEDULES.intervalMs` 一致——实际到期判定
 * 只走 intervalMs，cronDue/scheduleCronOf 仅用于管理端展示与测试。此前两者长期矛盾
 * （health_check 声明 X5MIN、实际按天；token_audit 声明 HOURLY、实际 7 天；另有 3 个
 * kind 声明得像已排期、实际根本不在排期表），读声明会得到与运行时相反的结论。
 *
 * 一致性规则由 `test/upgrade-batch1.test.ts` 的「排期声明与实际间隔一致」守卫锁定：
 *   1h→HOURLY、4h→X4H、1d→DAILY（或 DAILY3AM / DAILY4AM / DAILY5AM）、7d→WEEKLY；
 *   不在排期表里的 kind 必须写 NOT_SCHEDULED（= 绝不自动入队），手动专属写 MANUAL。
 * 注意：DAILY3AM/4AM/5AM 里的小时是**名义值**——运行时按「距上次入队满 24h」触发，
 * 并不在固定时刻，保留别名只是为了管理端展示的可读性。
 */
export const DEFAULT_SCHEDULES: Record<JobKind, Required<JobSchedulePolicy>> = {
  health_check: { cron: "DAILY", timeoutMs: 240_000, maxConcurrency: 2 },
  refetch_metadata: { cron: "NOT_SCHEDULED", timeoutMs: 300_000, maxConcurrency: 1 },
  recompute_rank: { cron: "HOURLY", timeoutMs: 180_000, maxConcurrency: 1 },
  reindex: { cron: "NOT_SCHEDULED", timeoutMs: 600_000, maxConcurrency: 1 },
  site_self_healing: { cron: "NOT_SCHEDULED", timeoutMs: 300_000, maxConcurrency: 1 },
  token_audit: { cron: "WEEKLY", timeoutMs: 60_000, maxConcurrency: 1 },
  purge_trash: { cron: "DAILY3AM", timeoutMs: 120_000, maxConcurrency: 1 },
  taxonomy_audit: { cron: "DAILY3AM", timeoutMs: 300_000, maxConcurrency: 1 },
  data_retention: { cron: "DAILY4AM", timeoutMs: 600_000, maxConcurrency: 1 },
  plugin_governance: { cron: "X4H", timeoutMs: 120_000, maxConcurrency: 1 },
  plugin_url_health: { cron: "DAILY", timeoutMs: 300_000, maxConcurrency: 1 },
  user_data_audit: { cron: "DAILY5AM", timeoutMs: 300_000, maxConcurrency: 1 },
  /**
   * 备份恢复：**手动触发，绝不自动调度**。
   *
   * cron 只是声明值，真正入队看 DEFAULT_CRON_SCHEDULES 的 intervalMs —— 本 kind
   * 刻意不在那张表里，且由 MANUAL_ONLY_KINDS 与守卫测试双保险。注意「误加进
   * 排期表也不会触发」的说法是错的：入队不查 cronDue，加进去就会真跑。
   * 预算按 5 万条 + 分片写锁给到 30 分钟。
   */
  backup_restore: { cron: "MANUAL", timeoutMs: 1_800_000, maxConcurrency: 1 },
  /**
   * 定时全量备份：每日一份物理快照（VACUUM INTO / pg_dump）+ 校验 + 保留轮换。
   * 预算 10 分钟覆盖大库快照 + integrity_check 全量 + sha256；长任务排队尾。
   * 实际间隔可由 NAVHUB_BACKUP_INTERVAL_MS 覆盖，DAILY 是默认声明口径。
   */
  scheduled_backup: { cron: "DAILY", timeoutMs: 600_000, maxConcurrency: 1 },
  hotlist_refresh: { cron: "HOURLY", timeoutMs: 180_000, maxConcurrency: 1 },
  daily_brief: { cron: "DAILY5AM", timeoutMs: 300_000, maxConcurrency: 1 },
  drama_update_check: { cron: "DAILY", timeoutMs: 300_000, maxConcurrency: 1 },
  drama_calendar_refresh: { cron: "DAILY", timeoutMs: 300_000, maxConcurrency: 1 },
  drama_rankings_refresh: { cron: "DAILY", timeoutMs: 300_000, maxConcurrency: 1 },
  mcp_audit_reconciliation: { cron: "DAILY5AM", timeoutMs: 300_000, maxConcurrency: 1 },
  /**
   * 官方种子同步 / 订阅源同步：**手动触发，绝不自动调度**。
   * 与 backup_restore 同款 MANUAL 声明（见其上方注释）：两者都会向插件市场
   * 写库，误加进排期表就会真的自动跑。预算按 42 个种子 / 500 条订阅清单
   * 的逐条写库给到 5 分钟（开发栈实测全量种子同步约 34 秒，留足余量）。
   */
  plugin_seed_sync: { cron: "MANUAL", timeoutMs: 300_000, maxConcurrency: 1 },
  plugin_tap_sync: { cron: "MANUAL", timeoutMs: 300_000, maxConcurrency: 1 },
  screenshot_capture: { cron: "DAILY", timeoutMs: 900_000, maxConcurrency: 1 },
};

/**
 * 串行消费时排到队尾的长任务（见 ClaimJobOptions.deferKinds）。
 *
 * 被认领的任务会占满整个执行体：一条 reindex 默认预算 10 分钟，若它排在队首，
 * 后面 5 秒就能跑完的 health_check 要陪跑 10 分钟。反向等待（长任务排在巡检后）
 * 的代价只是一次巡检的时长，所以这个方向的排序永远不会更差。
 */
const DEFERRED_KINDS = ["reindex", "backup_restore", "scheduled_backup", "data_retention", "refetch_metadata", "site_self_healing", "plugin_seed_sync", "plugin_tap_sync"];

/** PG 并发的全局 lane 上限（每 kind 的 maxConcurrency 才是主约束，这是兜底） */
const CONCURRENT_SLOT_LIMIT = 4;

export interface JobLane {
  kind: string;
  lanes: number;
}

/**
 * 按 kind 分配并发 lane（纯函数，便于单测）。
 *
 * 规则：每个 kind 不超过 DEFAULT_SCHEDULES.maxConcurrency；待办数不足时不多开；
 * 总量不超过 slots。按待办数降序分配 —— 积压最多的 kind 先拿到 lane，避免
 * 「一个 20 条积压的巡检只开 1 条，同时 4 个各 1 条的 kind 各开 1 条」。
 */
export function planJobLanes(pending: Map<string, number>, slots = CONCURRENT_SLOT_LIMIT): JobLane[] {
  const out: JobLane[] = [];
  let left = Math.max(0, slots);
  const ordered = [...pending.entries()].sort((a, b) => b[1] - a[1]);
  for (const [kind, count] of ordered) {
    if (left <= 0) break;
    const cap = Math.max(1, DEFAULT_SCHEDULES[kind as JobKind]?.maxConcurrency ?? 1);
    const lanes = Math.min(cap, count, left);
    if (lanes <= 0) continue;
    out.push({ kind, lanes });
    left -= lanes;
  }
  return out;
}

/** 标准 5 段 cron 字面量（与 DEFAULT_SCHEDULES 别名一一对应，集中存放避免块注释提前闭合） */
const CRON_EXPRS = {
  X5MIN: "\u002a/5 \u002a \u002a \u002a \u002a",
  X30MIN: "\u002a/30 \u002a \u002a \u002a \u002a",
  HOURLY: "0 \u002a \u002a \u002a \u002a",
  X4H: "0 \u002a/4 \u002a \u002a \u002a",
  DAILY: "0 0 \u002a \u002a \u002a",
  DAILY3AM: "0 3 \u002a \u002a \u002a",
  DAILY4AM: "0 4 \u002a \u002a \u002a",
  DAILY5AM: "0 5 * * *",
  WEEKLY: "0 0 \u002a \u002a 0",
} as const;

/**
 * 取某任务的真实 cron 表达式。
 * 别名不在 CRON_EXPRS 里时原样返回——若原值不是 5 段，cronDue 会恒判 false
 * （任务看着已排期、实际永远不触发）。全量断言在 upgrade-batch1 的「cron 调度语义」。
 */
export function scheduleCronOf(kind: JobKind): string {
  const alias = DEFAULT_SCHEDULES[kind].cron as keyof typeof CRON_EXPRS;
  return CRON_EXPRS[alias] ?? alias;
}

/**
 * 最小 cron 匹配器（5 段：分 时 日 月 周；支持 *、步长、枚举与范围）。
 * 不引入 cron 依赖——调度精度到分钟级已满足全部任务类型。
 */
export function cronDue(cron: string, now: Date = new Date()): boolean {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return false;
  const vals = [now.getMinutes(), now.getHours(), now.getDate(), now.getMonth() + 1, now.getDay()];
  const match = (expr: string | undefined, v: number, min: number, max: number): boolean => {
    if (expr === undefined || expr === "" || expr === "*") return true;
    for (const seg of expr.split(",")) {
      const step = seg.match(/^\*\/(\d+)$/);
      if (step) {
        const n = Number(step[1]);
        if (n > 0 && v % n === 0) return true;
        continue;
      }
      const range = seg.match(/^(\d+)-(\d+)(?:\/(\d+))?$/);
      if (range) {
        const lo = Math.max(min, Number(range[1]));
        const hi = Math.min(max, Number(range[2]));
        const st = Number(range[3] ?? 1);
        for (let x = lo; x <= hi; x += st) if (x === v) return true;
        continue;
      }
      if (/^\d+$/.test(seg) && Number(seg) === v) return true;
    }
    return false;
  };
  const bounds: Array<[number, number]> = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]];
  return parts.every((p, i) => match(p, vals[i] ?? 0, bounds[i]![0], bounds[i]![1]));
}

/**
 * 计算第 attempt 次失败后的退避延迟：基数 60 秒指数增长，封顶 1 小时。
 * @param attempt 已失败次数（第 1 次起）
 * @returns 退避毫秒数
 */
export function backoffMs(attempt: number): number {
  const exp = Math.pow(2, Math.max(0, attempt - 1));
  return Math.min(BACKOFF_BASE_MS * exp, BACKOFF_CAP_MS);
}

/**
 * 恢复任务的分片大小。
 *
 * 默认 **1000**（原 2000）。依据 `scripts/bench-restore-chunk.ts` 实测
 * （`sites(url)` 索引已修、`getSite` 已改走主键之后）：
 *
 * | 片大小 | 10k（3 次中位） | 30k（3 次中位） |
 * |---:|---:|---:|
 * | 1000 | 2.16s | **8.86s** |
 * | 2000 | **1.78s** | 10.44s |
 * | 5000 | 2.07s | — |
 *
 * 两个量级差异都在 ±20% 内，没有压倒性的赢家。选 1000 的理由是**单次阻塞更短**
 * （30k：1.9s vs 3.0s，直接影响进度条与取消的响应）与更大库上的表现更好，
 * 不是吞吐。别用单次跑分去推翻它——这台机器单次测量能差 2 倍。
 *
 * 可用 `NAVHUB_RESTORE_CHUNK` 覆盖——这个开关主要为基准测试保留，生产不要设它。
 * 小于 100 视为误配并回落默认值：片太小会让「每片一个事务」的收益消失。
 */
/**
 * 恢复后「增量重建索引」的条数上限。超过就退回全量重建。
 *
 * 默认 5000。这个数字是「payload 大小」与「省下的工作量」的折中：
 *    · 5000 个 UUID ≈ 185KB 塞进 `jobs.payload`，尚可接受；
 *    · 而 5000 / 50001 时增量只比全量省不到 10%，多一层分支不值当。
 * 可用 `NAVHUB_REINDEX_INCREMENTAL_MAX` 覆盖（基准测试与极端场景用）。
 */
export function reindexIncrementalMax(): number {
  const raw = Number(process.env.NAVHUB_REINDEX_INCREMENTAL_MAX ?? 5000);
  if (!Number.isFinite(raw) || raw < 0) return 5000;
  return Math.floor(raw);
}

/**
 * 恢复任务的分片大小：默认 1000，可用 NAVHUB_RESTORE_CHUNK 覆盖；小于 100 视为误配回落默认值。
 * @returns 分片条数
 */
export function restoreChunkSize(): number {
  const raw = Number(process.env.NAVHUB_RESTORE_CHUNK ?? 1000);
  if (!Number.isFinite(raw) || raw < 100) return 1000;
  return Math.floor(raw);
}

/**
 * 判断候选 URL 是否已在库里（配合 `repo.findExistingSiteUrls` 用）。
 *
 * 口径必须与那支函数的探针集合一致：它除了原文和 canonical 形态，还会探
 * `canonical ± "/"`，并且返回的集合里同时装着库中原始写法与 canonical 写法。
 * 所以三种键都要试——少试一种就会把重复站点当新站插进去，而这正是要防的。
 */
export function stagedUrlExists(found: ReadonlySet<string>, url: string): boolean {
  if (!url) return true; // 空 URL 属于「不该写入」，按已存在处理最安全
  // 去重键命中（2026-12-02 去重 v4）：findExistingSiteUrls 以 `dedupe:<key>` 返回键命中
  const key = siteDedupeKey(url);
  if (key && found.has(`dedupe:${key}`)) return true;
  const canonical = canonicalizeUrl(url);
  if (found.has(url) || found.has(canonical)) return true;
  const alternate = canonical.endsWith("/") ? canonical.slice(0, -1) : canonical + "/";
  return found.has(alternate);
}

export interface JobRunnerOptions {
  /** 轮询间隔（默认取 NAVHUB_JOBS_INTERVAL_MS 或 30s） */
  intervalMs?: number;
  /** 单轮最多处理任务数（默认 10，防止一轮跑太久） */
  maxPerTick?: number;
  /** 持有者标识（多实例部署时可区分） */
  holder?: string;
  /** 是否在 tick 时检查并自动调度 Cron 周期任务（start() 启动后台时自动置为 true） */
  enableCron?: boolean;
  /**
   * SQLite 持锁心跳周期（毫秒，默认 LOCK_TTL/3 = 40s）。
   * 生产沿用默认即可；测试用小值，才能在单个任务里观察到续期。
   */
  lockHeartbeatMs?: number;
  /**
   * 执行中任务的心跳周期（毫秒，默认 60s）。reapStaleJobs 的僵尸判定是
   * updated_at < now-15min，取 1/15 周期给慢 SQLite 写/事件循环抖动留足余量。
   */
  jobHeartbeatMs?: number;
  /** 连续失败告警阈值（达到后 log.error 一次；测试可注入回调收集） */
  onAlert?: ((message: string, detail: { kind: string; attempts: number; error: string }) => void) | undefined;
  /** 覆盖单次执行预算（测试与本地演练用；生产沿用 DEFAULT_SCHEDULES） */
  budgetOverrides?: Partial<Record<JobKind, number>>;
}

export class JobRunner {
  private ctx: AppContext;
  private intervalMs: number;
  private maxPerTick: number;
  private holder: string;
  private readonly runnerId = Symbol("job-runner");
  private enableCron: boolean;
  private lockHeartbeatMs: number;
  private jobHeartbeatMs: number;
  private onAlert: JobRunnerOptions["onAlert"];
  private budgetOverrides: JobRunnerOptions["budgetOverrides"];
  private timer: ReturnType<typeof setInterval> | null = null;
  /** 独立排期定时器（与任务消费 tick 解耦，见 startCronTimer） */
  private cronTimer: ReturnType<typeof setInterval> | null = null;
  private cronChecking = false;
  private ticking = false;
  private lockHeld = false;
  /** 同一时刻最多一个心跳在写队列中，避免长事务前堆积重复续期。 */
  private lockRenewal: Promise<void> | null = null;
  /** 心跳发现锁已丢失（SQLite 被夺 / PG 连接断开）：本轮不再认领新任务 */
  private lockLost = false;
  /** PG advisory lock 持有期间独占的连接（解锁前不归还给池） */
  private pgClient: PgLockClient | null = null;
  public readonly taskRegistry: TaskRegistry;

  /**
   * 构造任务 Runner：装配轮询参数与任务注册表，14 个 kind 全部在此登记。
   * @param ctx 应用上下文
   * @param opts 轮询间隔、单轮上限、持有者标识等
   */
  constructor(ctx: AppContext, opts: JobRunnerOptions = {}) {
    this.ctx = ctx;
    this.intervalMs = opts.intervalMs ?? envInterval();
    this.maxPerTick = opts.maxPerTick ?? 10;
    this.holder = opts.holder ?? "runner-" + randomUUID();
    this.enableCron = opts.enableCron ?? false;
    this.lockHeartbeatMs = opts.lockHeartbeatMs ?? LOCK_HEARTBEAT_DEFAULT_MS;
    this.jobHeartbeatMs = opts.jobHeartbeatMs ?? JOB_HEARTBEAT_DEFAULT_MS;
    this.onAlert = opts.onAlert;
    this.budgetOverrides = opts.budgetOverrides;
    this.taskRegistry = new TaskRegistry();
    /**
     * 执行分派的**唯一**事实源（ARC-02 收口）：21 个 kind 全部在此登记。
     * 此前注册表只登记 4 个 kind，而 process() 另有一套 switch 覆盖 12 个分支——
     * 新增 kind 要改两处，漏改一处就会出现「注册了不执行」或「执行了没登记」的漂移。
     * 构造函数末尾的覆盖断言会把这种漂移变成启动即失败。
     */
    this.taskRegistry.register("health_check", async ({ payload, run }) => {
      await this.runHealthCheck((payload ?? {}) as { siteId?: string; limit?: number }, run);
    });
    this.taskRegistry.register("recompute_rank", async ({ run }) => {
      await this.runRecomputeRank(run);
    });
    this.taskRegistry.register("refetch_metadata", async ({ payload, run }) => {
      await this.runRefetch((payload ?? {}) as { siteId?: string; llm?: boolean }, run);
    });
    this.taskRegistry.register("reindex", async ({ payload, run }) => {
      await this.runReindex((payload ?? {}) as { siteId?: string; vectors?: boolean }, run);
    });
    this.taskRegistry.register("site_self_healing", async ({ payload }) => {
      await this.runSiteSelfHealing((payload ?? {}) as { siteId?: string });
    });
    this.taskRegistry.register("token_audit", async ({ payload, run }) => {
      await this.runTokenAudit((payload ?? {}) as { expiringDays?: number; dormantDays?: number }, run);
    });
    this.taskRegistry.register("purge_trash", async ({ payload }) => {
      await this.runPurgeTrash((payload ?? {}) as { olderThanDays?: number });
    });
    this.taskRegistry.register("taxonomy_audit", async ({ payload, run }) => {
      await this.runTaxonomyAudit((payload ?? {}) as { dryRun?: boolean; siteLimit?: number }, run);
    });
    this.taskRegistry.register("data_retention", async ({ payload, run }) => {
      await this.runDataRetention((payload ?? {}) as DataRetentionPayload, run);
    });
    this.taskRegistry.register("plugin_governance", async () => {
      await this.runPluginGovernance();
    });
    this.taskRegistry.register("plugin_url_health", async ({ run }) => {
      await this.runPluginUrlHealth(run);
    });
    this.taskRegistry.register("screenshot_capture", async ({ payload, run }) => {
      await this.runScreenshotCapture((payload ?? {}) as { siteId?: string; limit?: number }, run);
    });
    this.taskRegistry.register("user_data_audit", async ({ run }) => {
      await this.runUserDataAudit(run);
    });
    this.taskRegistry.register("mcp_audit_reconciliation", async ({ payload }) => {
      await runMcpAuditReconciliation(this.ctx, (payload ?? {}) as { windowStart?: number; windowEnd?: number });
    });
    this.taskRegistry.register("hotlist_refresh", async ({ run }) => {
      await this.runHotlistRefresh(run);
    });
    this.taskRegistry.register("daily_brief", async ({ run }) => {
      await this.runDailyBrief(run);
    });
    this.taskRegistry.register("drama_update_check", async ({ run }) => {
      await this.runDramaUpdateCheck(run);
    });
    this.taskRegistry.register("drama_calendar_refresh", async ({ run }) => {
      await this.runDramaCalendarRefresh(run);
    });
    this.taskRegistry.register("drama_rankings_refresh", async ({ run }) => {
      await this.runDramaRankingsRefresh(run);
    });
    this.taskRegistry.register("backup_restore", async ({ payload, run }) => {
      // jobId 由 Runner 通过执行句柄注入而不是放在 payload 里：入队时还拿不到 id
      // （enqueueJob 才生成），把 id 写进 payload 必然要「入队后再改 payload」这一趟额外写。
      await this.runBackupRestore((payload ?? {}) as { stagingPath?: string }, run);
    });
    this.taskRegistry.register("plugin_seed_sync", async ({ run }) => {
      await this.runPluginSeedSync(run);
    });
    this.taskRegistry.register("plugin_tap_sync", async ({ payload, run }) => {
      await this.runPluginTapSync((payload ?? {}) as { tapId?: string }, run);
    });
    this.taskRegistry.register("scheduled_backup", async ({ payload, run }) => {
      if (run.shouldStop()) {
        console.info("[navhub-job] scheduled_backup 执行前已被要求停手，未做备份", { jobId: run.jobId });
        return;
      }
      const summary = await runScheduledBackup(this.ctx, (payload ?? {}) as ScheduledBackupPayload);
      console.info("[navhub-job] scheduled_backup 完成", {
        jobId: run.jobId,
        file: summary.file,
        sizeBytes: summary.sizeBytes,
        integrity: summary.integrity,
        pruned: summary.pruned.length,
        warnings: summary.warnings.length,
      });
    });
    const unregistered = JOB_KINDS.filter((k) => !this.taskRegistry.has(k));
    if (unregistered.length > 0) {
      throw new Error("[navhub-job] TaskRegistry 未覆盖的任务类型：" + unregistered.join("、"));
    }
  }

  /** 当前轮询间隔（启动横幅与 /admin/jobs 展示用） */
  get interval(): number {
    return this.intervalMs;
  }

  // 启动轮询与排期定时器：带 ±20% 抖动，定时器不阻塞进程退出
  start(): void {
    if (this.timer) return;
    this.enableCron = true;
    // 引入 ±20% 抖动（jitter）：多实例部署时错开唤醒峰值，避免同时抢锁打满 DB
    const jitterMs = Math.max(200, Math.round(this.intervalMs * (0.8 + Math.random() * 0.4)));
    this.timer = setInterval(() => {
      void this.tick().catch(() => console.error("[navhub-job] 调度或通知持久化失败，将在后续周期恢复"));
    }, jitterMs);
    // 不阻塞启动：首个周期也交给定时器
    if (typeof this.timer.unref === "function") this.timer.unref();
    this.startCronTimer();
  }

  /**
   * 独立排期定时器（P1-4）：周期检查不再搭在任务消费的 tick 上。
   *
   * 旧行为是 tick 里、拿到全局锁之后才检查排期。一个长任务（reindex 默认预算
   * 10 分钟）会把整轮 tick 占住，到点的排期只能等它跑完——「排期到点」不该
   * 取决于「上一个任务跑完没有」。
   *
   * 去掉锁保护后的重复入队风险由 `repo.enqueueJobIfAbsent` 兜住：同 kind 已有
   * pending/running/retrying/cancelling 的行就跳过；多实例同时判定「没有」时最
   * 多多一条重复任务（与定时器引入之前的行为一致，不会更差）。tick 内的检查
   * 保留：测试与手动 `tick()` 仍要能推进排期，两条路都走同一个去重函数。
   */
  startCronTimer(intervalMs = CRON_TICK_DEFAULT_MS): void {
    if (this.cronTimer) return;
    this.enableCron = true;
    const jitterMs = Math.max(200, Math.round(intervalMs * (0.8 + Math.random() * 0.4)));
    this.cronTimer = setInterval(() => {
      void this.runCronCheck();
    }, jitterMs);
    if (typeof this.cronTimer.unref === "function") this.cronTimer.unref();
  }

  /** 单次排期检查；失败只告警，下一周期自然重试（不能拖垮 worker） */
  private async runCronCheck(): Promise<void> {
    if (this.stopping || this.cronChecking) return;
    this.cronChecking = true;
    try {
      await this.checkRecurringSchedules();
    } catch (err) {
      console.warn("[navhub-job] 排期检查失败，下一周期重试:", err);
    } finally {
      this.cronChecking = false;
    }
  }
  /** 优雅停机：stop() 后等待 in-flight tick 完成（最多等 stopTimeoutMs） */
  private stopping = false;
  private stopTimeoutMs = 30_000;


  // 停止轮询与排期定时器，标记停机中，并中止本 Runner 的在途任务
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.cronTimer) clearInterval(this.cronTimer);
    this.cronTimer = null;
    // 标记停机中：tick 入口会拒绝新一轮
    this.stopping = true;
    // 中止在途任务：旧实现只停定时器，长任务（600s/1800s 预算）会在 drain
    // 超时后被进程强杀、留 running 僵尸行等 lease 过期回收。停机中止与
    // 锁丢失同路：先落 cancelling 再发 AbortSignal，handler 在分片边界
    // 停手后由 settleRun 收 cancelled 终态（可 retryJob，不算失败）。
    for (const entry of inFlightRuns.values()) {
      if (entry.owner !== this.runnerId) continue;
      // 已有中止原因（用户取消/预算/锁丢失）时不覆盖：终态语义以先到者为准
      if (entry.abortReason === null) entry.abortReason = "shutdown";
      if (!entry.shutdownMarked && typeof this.ctx.repo.markJobCancelling === "function") {
        entry.shutdownMarked = this.ctx.repo
          .markJobCancelling(entry.jobId, "服务停机，任务已中止（可在任务管理重试）", entry.runToken)
          .catch((err: unknown) => {
            console.warn("[navhub-job] 停机后标记任务取消失败", { jobId: entry.jobId, err });
            return false;
          });
      }
      entry.controller.abort();
    }
  }

  /** 等待 in-flight tick 完成（main.ts 优雅停机用）；超时释放锁后返回不抛错 */
  async drain(timeoutMs?: number): Promise<void> {
    const deadline = Date.now() + (timeoutMs ?? this.stopTimeoutMs);
    while (this.ticking && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
    if (this.ticking) {
      // 超时仍有 handler 未结算（不响应 AbortSignal）：主动释放 PG advisory
      // lock / SQLite lease，让接管实例立即续跑，而不是等 lease TTL 过期。
      // releaseLock 对未持锁情形幂等返回；tick 的 finally 随后还会再调一次，
      // 条件释放保证不会误释放新持有者的租约。
      // 释放租约失败不应掩盖原始停机流程；租约 TTL 仍会兜底回收，tick finally 也会再次尝试。
      await this.releaseLock().catch(() => {
        // 释放失败不掩盖停机流程：租约 TTL 兜底回收，tick finally 还会再试一次
      });
    }
  }

  /** 手动跑一轮（测试 / 管理端点用） */
  async tick(): Promise<{ processed: number; skipped: boolean }> {
    // 停机中拒绝新一轮（drain 语义）；串行防重入保留
    if (this.ticking || this.stopping) return { processed: 0, skipped: true };
    this.ticking = true;
    try {
      const locked = await this.acquireLock();
      if (!locked) return { processed: 0, skipped: true };
      let processed = 0;
      // 锁心跳：只在「任务之间」续期是不够的。单个任务就可能跑过 LOCK_TTL——
      // health_check 默认巡检 100 个站点、串行抓取每次最长 10s，慢网络下轻松超过 120s。
      // TTL 一过，别的实例按 SQL 语义就是**合法**夺锁，于是两个实例同时跑同一批任务：
      // 重复抓取、重复写 health/rank、对目标站点翻倍施压。
      // 续期只匹配自己的 holder，锁真被夺走时不会反向顶掉新持有者。
      const heartbeat = setInterval(() => void this.renewLock(), this.lockHeartbeatMs);
      if (typeof heartbeat.unref === "function") heartbeat.unref();
      try {
        if (this.enableCron) {
          await this.checkRecurringSchedules().catch((err) => {
            console.warn("[navhub-job] 排期检查失败，下一周期重试:", err);
          });
        }
        if (typeof this.ctx.repo.reapStaleJobs === "function") {
          await this.ctx.repo.reapStaleJobs().catch((err) => {
            console.warn("[navhub-job] 过期任务回收失败，下一周期重试:", err);
          });
        }
        await this.relayNotificationsSafely();
        processed = await this.consumeJobs();
      } finally {
        clearInterval(heartbeat);
        await this.releaseLock();
      }
      return { processed, skipped: false };
    } finally {
      this.ticking = false;
    }
  }

  /**
   * 消费队列：SQLite 串行、PG 按 kind 并发。
   *
   * 为什么 SQLite 不并发：写锁只有一个。两个 handler 同时写只会互相等锁，
   * 还会把 SQLITE_BUSY 引到事务里；串行的瓶颈是任务时长，不是调度。
   * PG 上不同 kind 的任务互不相干（巡检读外链、索引重建写本地表），把
   * health_check 堵在 10 分钟的 reindex 后面纯属浪费。
   */
  private async consumeJobs(): Promise<number> {
    return this.ctx.db.dialect === "pg" ? this.consumePerKind() : this.consumeSerial();
  }

  /** 串行消费：长任务排到队尾，短任务先跑（见 DEFERRED_KINDS） */
  private async consumeSerial(): Promise<number> {
    let processed = 0;
    for (let i = 0; i < this.maxPerTick; i++) {
      // 心跳已发现锁丢失：停止认领，避免与合法新持有者双跑
      if (this.lockLost || !this.lockHeld) break;
      const job = await this.ctx.repo.claimNextJob({ deferKinds: DEFERRED_KINDS });
      if (!job) break;
      // claim 是异步的：等待期间锁可能已被夺走。认领成功后要再检查一次，
      // 不能把已经失去执行资格的 Runner 放进 handler。
      if (!this.hasLock()) {
        await this.returnClaimedJob(job);
        break;
      }
      await this.process(job.kind as JobKind, job.payload, job.id, job.attempts, job.runToken);
      processed++;
      await this.relayNotificationsSafely();
      if (this.lockLost) break;
    }
    return processed;
  }

  /**
   * PG 并发消费：每个 kind 开自己的 lane（上限 DEFAULT_SCHEDULES.maxConcurrency），
   * 认领走 FOR UPDATE SKIP LOCKED —— 多实例下每个 lane 拿到的行互不重叠。
   *
   * lane 数量在 tick 开始时按当时的待办快照分配：本 tick 中途新入队的任务
   * 留给下一轮（默认 30s 后），不在这里追赶，避免一轮 tick 被持续流入的任务拖住。
   */
  private async consumePerKind(): Promise<number> {
    // 仓储能力缺失（测试替身/裁剪过的实现）时退回串行：并发是优化，不是正确性前提
    if (typeof this.ctx.repo.pendingJobsByKind !== "function") return this.consumeSerial();
    const lanes = planJobLanes(await this.ctx.repo.pendingJobsByKind());
    if (lanes.length === 0) return 0;
    let remaining = this.maxPerTick;
    let processed = 0;
    const workers: Promise<void>[] = [];
    for (const { kind, lanes: count } of lanes) {
      for (let i = 0; i < count; i++) {
        workers.push(
          (async () => {
            while (!this.lockLost && this.lockHeld) {
              if (remaining <= 0) break;
              remaining -= 1;
              const job = await this.ctx.repo.claimNextJob({ kinds: [kind] });
              if (!job) {
                // 没认领到：把名额还回去，别的 lane 还能用
                remaining += 1;
                break;
              }
              if (!this.hasLock()) {
                await this.returnClaimedJob(job);
                break;
              }
              processed += 1;
              await this.process(job.kind as JobKind, job.payload, job.id, job.attempts, job.runToken);
              await this.relayNotificationsSafely();
            }
          })(),
        );
      }
    }
    await Promise.all(workers);
    return processed;
  }

  // 是否仍持有全局锁（未丢失）
  private hasLock(): boolean {
    return this.lockHeld && !this.lockLost;
  }

  /**
   * 认领后才发现锁丢失时，把尚未执行的 job 归还队列。
   * attempts 条件很重要：reaper 可能已把旧行重新排队并被新 Runner 再次认领，
   * 旧 Runner 不能仅凭 status='running' 就覆盖新执行体。
   */
  private async returnClaimedJob(job: ClaimedJob): Promise<void> {
    try {
      await this.ctx.repo.run(
        "UPDATE jobs SET status = 'pending', attempts = attempts - 1, run_token = NULL, next_run_at = NULL, updated_at = ? " +
          "WHERE id = ? AND status = 'running' AND attempts = ? AND run_token = ?",
        [Date.now(), job.id, job.attempts, job.runToken],
      );
    } catch (err) {
      // 归还失败由 reapStaleJobs 兜底；绝不能为了归还而覆盖新执行体。
      console.warn("[navhub-job] 锁丢失后归还认领任务失败", { jobId: job.id, err });
    }
  }

  /** 通知投递失败不应中断本轮任务消费：outbox 会在下一轮 tick 自动重试。 */
  private async relayNotificationsSafely(): Promise<void> {
    try {
      // 注入邮件发送器：此前 email 渠道入队即 deferred 且永不投递（静默失败），
      // 现在由 mail transport 真实发送；未配 SMTP 时退化为日志投递。
      const mail = this.ctx.mail;
      await this.ctx.repo.relayNotifications(50, {
      // 邮件发送：转发到注入的 mail transport
        send: (input) => mail.sendMail(input),
      });
    } catch (err) {
      console.error("[navhub-job] 通知投递失败，将在后续周期重试:", err);
    }
  }

  /** 检查内置 Cron 定时计划并在到期时入队任务（tick 与独立排期定时器共用） */
  private async checkRecurringSchedules(): Promise<void> {
    const now = Date.now();
    for (const schedule of DEFAULT_CRON_SCHEDULES) {
      const stateKey = `cron:last_run:${schedule.kind}`;
      const lastRun = await this.ctx.repo.getSystemState<number>(stateKey);
      // scheduled_backup 的生效间隔可由 NAVHUB_BACKUP_INTERVAL_MS 覆盖（部署方调备份频率）；
      // 其余 kind 一律走表内 intervalMs，保持「声明即实际」的单一事实源。
      const intervalMs =
        schedule.kind === "scheduled_backup" ? this.ctx.config.backup.intervalMs : schedule.intervalMs;
      if (!lastRun || now - lastRun >= intervalMs) {
        try {
          // 去重入队：多实例/双路径（tick + 单独定时器）同时到点时只认一条。
          // 返回 null = 同 kind 已有没跑完的任务，此刻也把水位推进——否则等那条
          // 跑完后下一分钟就会立刻再入一条，排期语义变成「跑完即重排」。
          await this.ctx.repo.enqueueJobIfAbsent(schedule.kind, schedule.payload ?? {});
          await this.ctx.repo.setSystemState(stateKey, now);
        } catch {
          // 忽略入队冲突或瞬时错误
        }
      }
    }
  }

  /* --------------------------- 单实例锁 --------------------------- */

  private async acquireLock(): Promise<boolean> {
    const db = this.ctx.db;
    if (db.dialect === "pg") {
      // 关键：advisory lock 是会话级的。必须在独占连接上加锁并一直持有到解锁，
      // 否则 unlock 落到池里另一个连接上会静默失败（返回 false），锁残留到连接关闭，
      // 造成其它实例永久抢不到锁。拿不到独占连接时直接放弃本轮。
      try {
        const connect = db.pg?.connect;
        if (typeof connect !== "function") return false;
        const client: PgLockClient = await connect.call(db.pg);
        let ok = false;
        let lockError: unknown;
        try {
          const res = await client.query("SELECT pg_try_advisory_lock($1) AS ok", [PG_LOCK_KEY]);
          ok = Boolean((res.rows[0] as { ok: boolean } | undefined)?.ok);
        } catch (err) {
          // 响应丢失时服务端可能已经加锁：必须销毁连接，不能正常回池。
          lockError = err;
        }
        if (!ok) {
          client.release(lockError);
          return false;
        }
        this.pgClient = client;
        this.lockHeld = true;
        this.lockLost = false;
        return true;
      } catch {
        return false;
      }
    }
    // SQLite：独立 sidecar 租约 + TTL，既不排队主库写门禁，也不被主库长事务物理阻塞。
    try {
      const acquired = await this.ctx.repo.acquireJobRunnerLease(this.holder, LOCK_TTL_MS);
      if (!acquired) return false;
      this.lockHeld = true;
      this.lockLost = false;
      return true;
    } catch {
      return false;
    }
  }

  // 释放全局锁：先等心跳结束，PG 在同一连接上解锁后归还，SQLite 按持有者条件释放租约
  private async releaseLock(): Promise<void> {
    // 心跳可能仍在途：先等它结束，避免 PG 连接在查询未完成时被归还/销毁。
    if (this.lockRenewal) {
      try {
        await this.lockRenewal;
      } catch (err) {
        // 心跳失败已经完成停手；释放阶段继续按旧 holder 条件清理租约。
        console.warn("[navhub-job] 等待锁心跳结束时失败", { holder: this.holder, err });
      }
    }
    // lockLost 时也要尝试条件释放；迟到旧 holder 删不掉新 holder 的租约。
    if (!this.lockHeld && !this.lockLost) return;
    const db = this.ctx.db;
    try {
      if (db.dialect === "pg") {
        // 在加锁的同一连接上解锁，再归还给池。
        const client = this.pgClient;
        this.pgClient = null;
        if (client) {
          let unlockError: unknown;
          try {
            await client.query("SELECT pg_advisory_unlock($1)", [PG_LOCK_KEY]);
          } catch (err) {
            // 解锁失败时会话仍可能持锁；release(error) 让池销毁连接而不是复用。
            unlockError = err;
          }
          client.release(unlockError);
        }
      } else {
        await this.ctx.repo.releaseJobRunnerLease(this.holder);
      }
    } catch {
      // 释放失败等 TTL 自然过期
    }
    this.lockHeld = false;
  }

  /**
   * 等中止标记（锁丢失/停机）落库完成；标记失败不阻止收尾，但留可诊断记录。
   * 结算路径必须先等它：标记没落库就收终态，CAS 会因行仍是 running 而空过，
   * 任务会停在 cancelling 无人收尾。
   */
  private async awaitAbortMarked(entry: InFlightRun): Promise<void> {
    for (const marked of [entry.lockLossMarked, entry.shutdownMarked]) {
      if (!marked) continue;
      await marked.catch((err: unknown) => {
        console.warn("[navhub-job] 等待中止标记失败", { jobId: entry.jobId, kind: entry.kind, err });
        return false;
      });
    }
  }

  /** 同步停手：立即阻止新认领，并中止本 Runner 自己的所有执行体。 */
  private markLockLost(): void {
    this.lockLost = true;
    this.lockHeld = false;
    for (const entry of inFlightRuns.values()) {
      if (entry.owner !== this.runnerId) continue;
      if (entry.abortReason === null) entry.abortReason = "lock_lost";
      if (!entry.lockLossMarked && typeof this.ctx.repo.markJobCancelling === "function") {
        entry.lockLossMarked = this.ctx.repo
          .markJobCancelling(entry.jobId, "JobRunner 锁已丢失，旧执行体正在停止", entry.runToken)
          .catch((err: unknown) => {
            console.warn("[navhub-job] 锁丢失后标记任务取消失败", { jobId: entry.jobId, err });
            return false;
          });
      }
      entry.controller.abort();
    }
  }

  /**
   * 锁心跳（tick 心跳调用）。
   *
   * SQLite：独立 sidecar 租约按 holder 条件续期，不经过主库 Repository 写门禁。
   * 若租约已被夺，续期命中 0 行，立即标记 lockLost 并中止当前 handler。
   *
   * PG：advisory lock 是会话级的，无需续期；但长任务期间连接可能被网络/服务端掐断，
   * 此时锁已随会话消失，另一实例可合法接管。心跳对独占连接做一次轻量查询，
   * 失败即认定锁丢失，并带错误销毁连接，避免坏会话回池。
   */
  private async renewLock(): Promise<void> {
    if (!this.hasLock() || this.lockRenewal) return;
    const renewal = this.performLockRenewal();
    this.lockRenewal = renewal;
    try {
      await renewal;
    } finally {
      if (this.lockRenewal === renewal) this.lockRenewal = null;
    }
  }

  // 续期全局锁：PG 探活独占连接，SQLite 续租约；失败即标记锁丢失
  private async performLockRenewal(): Promise<void> {
    if (this.ctx.db.dialect === "pg") {
      const client = this.pgClient;
      if (!client) {
        this.markLockLost();
        return;
      }
      try {
        await client.query("SELECT 1");
      } catch (err) {
        this.pgClient = null;
        this.markLockLost();
        try {
          client.release(err);
        } catch (releaseErr) {
          // 原查询已失败，连接本就不可复用；记录释放异常后继续停手。
          console.warn("[navhub-job] 释放失效 PostgreSQL 锁连接失败", { holder: this.holder, err: releaseErr });
        }
      }
      return;
    }
    try {
      const renewed = await this.ctx.repo.renewJobRunnerLease(this.holder);
      if (renewed === 0) this.markLockLost();
    } catch (err) {
      // 续期失败不能继续认领：宁可停一轮，也不能与合法新持有者双 Runner。
      console.warn("[navhub-job] SQLite 租约续期失败", { holder: this.holder, err });
      this.markLockLost();
    }
  }

  /* --------------------------- 任务执行 --------------------------- */

  private async process(kind: JobKind, payload: unknown, jobId: string, attempts: number, runToken: string): Promise<void> {
    jobEventBus.emitJobUpdate({
      jobId,
      kind,
      status: "running",
      attempts,
      timestamp: Date.now(),
    });
    /**
     * 执行中心跳，兼「停手探测器」。
     *
     * 两个用途：
     *  1. reapStaleJobs 以 updated_at 判定僵尸，没有心跳时任何超过 15 分钟的合法长任务
     *     都会被另一实例回收，造成同一任务并发执行。
     *  2. 心跳语句只在 `running`/`cancelling` 上命中，回的是**当前状态**——
     *     `cancelling` 说明有人（本进程或其他实例）按了取消，`null` 说明行已离开执行态
     *     （被 reaper 回收 / 已被接管 / 已落终态），继续跑就是双写。两种都要立刻中止。
     * 旧实现把返回值丢掉，于是这两种情况都要等到完成回写的 CAS 失败才被发现，
     * 而那时 handler 已经多写了几千行数据。
     */
    const jobHeartbeat =
      typeof this.ctx.repo.heartbeatJob === "function"
        ? setInterval(() => {
            void this.ctx.repo
              .heartbeatJob(jobId, runToken)
              .then((status) => {
                // 非 running = 要么有人要求停手（cancelling），要么行已离开执行态（null）。
                // 两者的收尾都是「让 handler 在下一个边界停」，区别只由库里当前状态决定：
                // 真的收成 cancelled 需要行仍是 cancelling，被 reaper 改走时 CAS 自然不命中。
                const entry = inFlightRuns.get(inFlightKey(jobId, runToken));
                if (status !== "running" && entry?.abortReason === null) {
                  requestJobAbort(jobId, "cancelled", runToken);
                }
              })
              .catch((err) => {
                console.warn("[navhub-job] 任务心跳失败，锁可能已过期", { jobId, err });
              });
          }, this.jobHeartbeatMs)
        : null;
    if (jobHeartbeat && typeof jobHeartbeat.unref === "function") jobHeartbeat.unref();
    /**
     * 计时起点：**从认领之后算**，不含排队等待。
     * 一次 tick 会连续消费多个任务，用 tick 的总时长去看「谁慢」永远看不出结论——
     * 上一轮就因为把 reindex 的时间算进恢复，得出了错误 30 倍的结论。
     */
    const attemptStartedAt = Date.now();
    /**
     * 单次执行预算（硬超时）。
     *
     * 旧实现只有声明值、从不执行：一个卡住的巡检会把整轮 tick 拖死，
     * 后续任务全部排队（tick 是串行）。这里用 Promise.race 在预算到点时
     * 发出停手信号，并等待执行体真正结算；AbortSignal 不能强杀 JS，
     * 所以超时**不重试**（见 catch 里的 JobBudgetExceededError 分支），
     * 避免同一任务被两个执行流并发处理。
     */
    const budgetMs = this.budgetOverrides?.[kind] ?? DEFAULT_SCHEDULES[kind]?.timeoutMs ?? 0;
    /**
     * 执行句柄：取消/超时都收敛成「让 handler 在下一个分片边界自己停」。
     *
     * 为什么不直接 kill：JS 没有安全的中断点，硬砍会把一个事务劈成半写；而分批
     * 任务本来就按分片设计（一片一个事务），边界处停手 = 已提交的分片保留、
     * 未开始的不写，取消语义与「撤销」无关（这一点界面也必须这么说）。
     */
    const controller = new AbortController();
    const entry: InFlightRun = {
      jobId,
      runToken,
      kind,
      owner: this.runnerId,
      controller,
      startedAt: attemptStartedAt,
      abortReason: null,
      lockLossMarked: null,
      shutdownMarked: null,
    };
    const key = inFlightKey(jobId, runToken);
    inFlightRuns.set(key, entry);
    const run: JobRunHandle = {
      jobId,
      runToken,
      kind,
      signal: controller.signal,
      deadlineAt:
        kind === "health_check"
          ? // 余量按 fetch 超时 + 2s 兑现，保证「最后一次抓取」也落在外层硬预算内
            healthCheckDeadline(attemptStartedAt, budgetMs, this.ctx.config.fetch.timeoutMs + 2_000)
          : 0,
      // 是否应停手：取消信号已触发，或健康检查的协作截止时间已到
      shouldStop: () => controller.signal.aborted || (run.deadlineAt > 0 && Date.now() >= run.deadlineAt),
    };
    /**
     * 执行体结算 = 「handler 确认已停手」的唯一时点，所以收尾（cancelling → 终态）
     * 挂在这里，而不是挂在 process 的 catch 上——预算到点时 catch 只发出停手信号，
     * 那一刻 handler 还可能继续写数据，提前写终态就是「假取消」。
     */
    let settlement: Promise<void> = Promise.resolve();
    const settleRun = (): void => {
      if (inFlightRuns.get(key) === entry) inFlightRuns.delete(key);
    // 执行体结算链：锁丢失先等取消标记落库，再收终态
      settlement = (async () => {
        // 锁丢失/停机路径先等 cancelling 落库，再收终态；避免完成回写与中止标记竞争。
        await this.awaitAbortMarked(entry);
        await this.finalizeAbortedRun(entry, attemptStartedAt, attempts);
      })().catch((err: unknown) => {
        console.error("[navhub-job] 中止收尾失败", { jobId, kind, err });
      });
    };
    /**
     * 执行分派：**只查 TaskRegistry**（handler 全部在构造函数登记）。
     *
     * 注意 health_check 的分批巡检靠 `run` 句柄做协作式截止（预算内主动停手、
     * 剩余顺延，不把整轮标失败），因此执行句柄必须原样透传给 handler——
     * 见 JobHandlerContext.run。
     */
    const execution = (async (): Promise<void> => {
      const handler = this.taskRegistry.get(kind);
      if (!handler) throw new Error("未知任务类型: " + kind);
      await handler({ ctx: this.ctx, run, jobId, payload });
    })();
    /**
     * 执行体结算后才收尾（见 settleRun）。`catch` 是必须的：这条分支与
     * `runWithBudget` 的观察是两回事，异常在 Runner 那条已经在处理，这里只是
     * 借结算时机做一次登记清理，不能再生成第二个未处理的 rejection。
     */
    execution.finally(settleRun).catch(() => {
      // 失败已在主链路处理：这里只防第二个未处理 rejection。
    });
    let executionCompleted = false;
    try {
      await runWithBudget(execution, budgetMs, kind);
      executionCompleted = true;
      if (entry.abortReason === "lock_lost") {
        await this.awaitAbortMarked(entry);
        console.warn("[navhub-job] 锁已丢失，放弃旧执行体的完成回写", { jobId, kind });
        return;
      }
      const durationMs = Date.now() - attemptStartedAt;
      const applied = await this.ctx.repo.withTransaction(async () => {
        const changed = await this.ctx.repo.completeJob(jobId, null, { durationMs, runToken });
        if (changed && kind === "data_retention") {
          const apply = (payload as DataRetentionPayload | null)?.apply === true;
          await this.ctx.repo.emitNotification({
            identity: ADMIN_NOTIFICATION_IDENTITY,
            idempotencyKey: `job:${jobId}:retention_completed`,
            kind: "retention_completed",
            title: apply ? "数据保留执行完成" : "数据保留预演完成（未删除数据）",
            body: `任务 ${jobId} 已完成。详细统计请查看任务与数据保留记录。`,
          });
        }
        return changed;
      });
      if (applied) {
        /**
         * 超过 10 秒就留一行日志。
         * 排查「这次 tick 为什么慢」时，这行日志比任何事后推测都直接：
         * 它同时给出 kind、耗时与 jobId，不必再去二分。
         */
        if (durationMs >= 10_000) {
          console.warn("[navhub-job] 长任务完成", { jobId, kind, durationMs });
        }
        jobEventBus.emitJobUpdate({
          jobId,
          kind,
          status: "completed",
          attempts,
          durationMs,
          timestamp: Date.now(),
        });
        jobStatsOf(kind).runs += 1;
        jobStatsOf(kind).durationMsTotal += durationMs;
      } else if (entry.abortReason !== null) {
        // 取消/超时导致的中途停下：终态由 settleRun 收尾，这里不是异常
      } else {
        // 执行期间任务被 reaper 回收 / 已被接管：结果只记日志，不改写终态
        console.warn("[navhub-job] 完成回写被忽略（任务已不在 running）", { jobId, kind });
      }
    } catch (err) {
      // 终态/通知持久化故障不能伪装成任务执行失败。
      if (executionCompleted) throw err;
      if (entry.abortReason === "lock_lost") {
        await this.awaitAbortMarked(entry);
        console.warn("[navhub-job] 锁已丢失，放弃旧执行体的失败回写", { jobId, kind });
        return;
      }
      if (entry.abortReason === "shutdown") {
        // 停机中止：handler 抛错多半是 AbortSignal 的连带结果，不是任务本身失败；
        // 终态由 settleRun 收 cancelled，这里不走失败重试回写（进程正在退出，
        // 写 retrying 只会让下一次启动误以为是普通失败）。
        await this.awaitAbortMarked(entry);
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      /**
       * 超时与普通失败分开处理：
       *  - 普通失败：按指数退避重试，attempts 耗尽后落 failed；
       *  - 预算超时：handler 可能仍在跑，**先中止、不写终态**——标成 `cancelling`
       *    并让 handler 在下一个分片边界收手，执行体结算后由 settleRun 落 failed。
       *    （旧实现直接写 failed：界面说「已失败」，代码还在写库，用户点重试就是
       *    两个执行流并发写同一批数据——审计报告里的「假取消」。）
       */
      const timedOut = err instanceof JobBudgetExceededError;
      const durationMs = Date.now() - attemptStartedAt;
      if (timedOut) {
        jobStatsOf(kind).timeouts += 1;
        console.warn("[navhub-job] 预算到点，请求停止", { jobId, kind, durationMs, error: message });
        // 先记录来源，再等待状态落库；执行体若恰好在这段等待中结算，
        // 收尾也必须知道这是预算失败，不能误落 cancelled。
        entry.abortReason = "budget";
        const marked = await this.ctx.repo.markJobCancelling(jobId, message, runToken).catch(() => {
          // 尽力而为的附带操作：失败不影响主流程。
          return false;
        });
        requestJobAbort(jobId, "budget", runToken);
        if (marked) {
          jobEventBus.emitJobUpdate({
            jobId,
            kind,
            status: "cancelling",
            attempts,
            error: message,
            durationMs,
            timestamp: Date.now(),
          });
        }
        // AbortSignal 无法强杀 JS 执行体；在它真正结算前保留心跳与 in-flight 登记，
        // 避免旧代次被误判僵尸后重新认领，或迟到写入覆盖新一代结果。
        await execution.catch(() => {
          // 失败已在主链路处理：预算中止的结论由上方 abortReason / markJobCancelling 落库，
          // 这里只等执行体结算，防第二个未处理 rejection，不再记第二遍日志。
        });
        await settlement;
        // 执行体可能在 markJobCancelling 等待期间恰好结算，首次收尾会因状态仍是
        // running 而空过；标记落库后按同一 token 再收一次，CAS 保证不会重复终态。
        const current = await this.ctx.repo.raw(
          "SELECT status FROM jobs WHERE id = ? AND run_token = ?",
          [jobId, runToken],
        );
        if (current[0]?.status === "cancelling") {
          await this.finalizeAbortedRun(entry, attemptStartedAt, attempts);
        }
        return;
      }
      const exhausted = attempts >= MAX_JOB_ATTEMPTS;
      const retryAt = exhausted ? null : Date.now() + backoffMs(attempts);
      if (durationMs >= 10_000) {
        console.warn("[navhub-job] 长任务失败", { jobId, kind, durationMs, error: message });
      }
      const applied = await this.ctx.repo.withTransaction(async () => {
        const changed = await this.ctx.repo.completeJob(jobId, message, { retryAt, exhausted, durationMs, runToken });
        if (changed && exhausted) {
          await this.ctx.repo.emitNotification({
            identity: ADMIN_NOTIFICATION_IDENTITY,
            idempotencyKey: `job:${jobId}:failed`,
            kind: kind === "backup_restore" ? "backup_failed" : "job_failed",
            title: kind === "backup_restore" ? "备份恢复任务失败" : `自动化任务失败：${kind}`,
            body: `任务 ${jobId} 已停止自动重试。请到任务管理查看详情并决定是否重试。`,
          });
        }
        return changed;
      });
      if (!applied) {
        console.warn("[navhub-job] 失败回写被忽略（任务已不在 running）", { jobId, kind, error: message });
        return;
      }
      jobEventBus.emitJobUpdate({
        jobId,
        kind,
        status: exhausted ? "failed" : "retrying",
        attempts,
        error: message,
        durationMs,
        timestamp: Date.now(),
      });
      if (exhausted) {
        jobStatsOf(kind).failures += 1;
        jobStatsOf(kind).durationMsTotal += durationMs;
        const detail = { kind, attempts, error: message };
        this.alert("任务 " + kind + " 连续失败 " + attempts + " 次，已停止重试：" + message, detail);
      }
    } finally {
      if (jobHeartbeat) clearInterval(jobHeartbeat);
    }
  }

  /**
   * 失败告警：默认 console.error（生产可见于进程输出/容器日志），可注入 onAlert 收集
   * （测试用）。**只在重试耗尽时触发一次**——不搞每次失败都喊的告警风暴。
   */
  private alert(message: string, detail: { kind: string; attempts: number; error: string }): void {
    try {
      console.error("[navhub-job-alert] " + message, detail);
    } catch { /* 日志失败不影响任务流 */ }
    try {
      this.onAlert?.(message, detail);
    } catch { /* 回调失败不影响任务流 */ }
  }

  /**
   * 中止收尾：把 `cancelling` 收成真正的终态（`cancelled` / `failed`）。
   *
   * 调用时机是**执行体已结算**（`settleRun`），也就是 handler 已确认停手的那一刻。
   * 这是整条状态机里唯一可靠的确认点：`process` 的 catch 在预算到点时只发停手信号，
   * 而那一刻 handler 可能还在写数据——在那里写终态正是审计报告说的「假取消」
   * （界面显示已取消，库里还在变）。
   *
   * 终态由中止原因决定，三种语义不同：
   *   - `cancelled`（用户按了取消）：是用户意图，收 `cancelled`，可 `retryJob`；
   *   - `budget`（单次预算到点）：本次执行确实没跑完且不自动重试，收 `failed`；
   *   - `lock_lost`（Runner 锁丢失）：旧执行体必须停手且不能与新 Runner 双跑，收 `failed`。
   *
   * 写入走仓储的 `settleCancellingJob`（CAS 要求 `cancelling`）：若期间行已被 reaper
   * 改成 pending/failed、或已被别的实例接管，CAS 自然不命中，迟到的收尾不会覆盖
   * 别人的状态。这一点必须复用那条路径，不能在本地另写一条 UPDATE —— 那会绕过
   * CAS，把「已经重新排队跑起来了」的任务又按回终态。
   */
  private async finalizeAbortedRun(
    entry: InFlightRun,
    attemptStartedAt: number,
    attempts: number,
  ): Promise<void> {
    const { jobId, kind } = entry;
    const reason = entry.abortReason;
    const durationMs = Date.now() - attemptStartedAt;
    /**
     * 终态由中止原因决定：
     *   - `cancelled`：用户按了取消，收 `cancelled`（可 `retryJob`）；
     *   - `budget`：单次预算到点，本次确实没跑完且**不自动重试**（handler 可能仍在
     *     后台跑，立刻重试会并发执行），因此收 failed —— 与 `runWithBudget` 超时
     *     分支落 failed 的口径一致。
     *   - `lock_lost`：旧 Runner 已失去执行资格，handler 停手后收 failed。
     *   - 无本地原因：见下面「为什么仍然要试一次」。
     */
    /**
     * 三条写入路径（缺一不可）：
     *  - 用户取消：路由/心跳调用 `requestJobAbort(..., "cancelled")`；
     *  - 预算超时：process 的 catch 先 `markJobCancelling` 再
     *    `requestJobAbort(..., "budget")`，**不再直接写 failed**——那一刻 handler
     *    可能还在写数据，写终态就是「假取消」。这里才是超时的终态出口。
     *  - 锁丢失：`markLockLost` 先尽力落 cancelling，再中止 handler；结算后收 failed。
     */
    const terminal: "cancelled" | "failed" = reason === "budget" || reason === "lock_lost" ? "failed" : "cancelled";
    const error =
      reason === "budget"
        ? "任务超出单次执行预算，执行体已在分片边界停手（不会自动重试）"
        : reason === "lock_lost"
          ? "JobRunner 锁已丢失，旧执行体已停止（不会自动重试）"
          : reason === "shutdown"
            ? "服务停机，任务已中止（可在任务管理重试）"
            : "任务已被取消，执行体在分片边界停手";

    /**
     * 写终态一律走 `settleCancellingJob`（CAS 要求 `cancelling`）而不是本地另写一条
     * UPDATE：那条 CAS 同时兜住「期间被 reaper 改成 pending/failed」与「已被别的实例
     * 接管」两种情况，迟到的收尾因此不可能覆盖别人的状态。
     *
     * 为什么 `reason` 为空也要试一次：本地原因只在路由/心跳取消等路径登记——
     * `requestJobAbort`。心跳是**间隔**触发的（`jobHeartbeatMs`），取消可能在两次心跳
     * 之间到达，于是 handler 已经因为「分片边界读到 cancelling」停手了，本地却还没
     * 登记原因。若这里直接 return，任务就永久停在 `cancelling`：既不被 claimNextJob
     * 认领、也不被 retryJob 接受，界面显示「正在收尾」永远不变——这就是另一种假取消。
     * 交给 CAS 判定即可：行不在 `cancelling`（正常结束、仍是 running）时自然不命中。
     */
    const applied = await this.ctx.repo.settleCancellingJob(jobId, terminal, { error, durationMs, runToken: entry.runToken });
    if (applied) {
      // 与正常/失败路径同口径：计数与事件都要能看到「这次是被中止收掉的」，
      // 否则 /metrics 上取消的任务既不计 cancels 也不计 failures，凭空消失。
      const stats = jobStatsOf(kind);
      stats.runs += 1;
      stats.durationMsTotal += durationMs;
      if (terminal === "cancelled") stats.cancels += 1;
      else if (reason === "budget") stats.timeouts += 1;
      else stats.failures += 1;
      jobEventBus.emitJobUpdate({
        jobId,
        kind,
        status: terminal,
        attempts,
        error,
        durationMs,
        timestamp: Date.now(),
      });
      if (terminal === "failed") {
        // 超时终态要与普通失败同口径地留通知 + 告警：否则「预算到点」会变成
        // 一条只存在于日志里的失败，管理端既没提醒也看不到重试入口。
        await this.ctx.repo
          .emitNotification({
            identity: ADMIN_NOTIFICATION_IDENTITY,
            idempotencyKey: `job:${jobId}:failed`,
            kind: kind === "backup_restore" ? "backup_failed" : "job_failed",
            title: kind === "backup_restore" ? "备份恢复任务失败" : `自动化任务失败：${kind}`,
            body: reason === "lock_lost"
              ? `任务 ${jobId} 因 JobRunner 锁丢失而停止，已确认不会自动重试。请到任务管理查看详情并决定是否重试。`
              : `任务 ${jobId} 超出单次执行预算，已确认停止且不会自动重试。请到任务管理查看详情并决定是否重试。`,
          })
          .catch(() => {
            // 尽力而为的附带操作：失败不影响主流程。
          });
        this.alert(
          reason === "lock_lost"
            ? "任务 " + kind + " 因 JobRunner 锁丢失而停止（不会自动重试）"
            : "任务 " + kind + " 超出单次执行预算，已确认停止（不会自动重试）",
          { kind, attempts, error: String(error) },
        );
      }
    } else if (reason) {
      // 明确要求过停手却没写上：行已离开 cancelling（被 reaper 回收 / 已被接管 /
      // 已被直接落终态）。与 process 里「完成回写被忽略」同款日志，排查时两边要对得上。
      // reason 为空时未命中属于正常结束（终态由 completeJob 写），不该刷警告。
      console.warn("[navhub-job] 中止收尾被忽略（任务已不在 cancelling）", { jobId, kind, reason });
    }
  }

  /**
   * 挑出本次该巡检的站点：未知（首轮补探）与已知（复核）**分开计量**。
   *
   * 演进史与两次真实缺陷：
   *   1. 最早是 `listSites({ limit })` —— 等价按 id 顺序取前 N 个，等于假设
   *      「失效风险与站点年龄无关」。改成 Weibull 风险模型后（按存活概率升序）。
   *   2. 2026-11-07 九维评审 4-2 实测出残留缺陷，两层：
   *      **① 候选池天花板（主因）**：`listSites({ limit: limit * 4 })` 只有 400 条，
   *        而 `listSites` 按 sort/trend_score 排序并硬钳 1000 —— 排序在 400 之后的
   *        站点**永远不可能成为候选**。实测库 4839 条活跃站点里 4258 条未探测，
   *        而 400 条池内只装得下 205 条未探测站点，覆盖率天花板 8.3%；
   *        池内那批探完之后，队列就只剩同一批 400 条在轮转。
   *      **② 未知状态被当成「年轻」**：`planPatrol` 在缺 `lastCheckedAt` 时退回
   *        `createdAt` 算年龄，于是刚批量导入的站点被判成「3 天大 = 存活概率高」
   *        排到已探测站点之后 —— 未探测集合没有年龄可算，套寿命模型本身无意义。
   *
   * 现在的口径：
   *   - 补探队列：`last_checked_at IS NULL`，SQL 层按「老站点优先」排，
   *     不再经过 `planPatrol`（未知状态没有年龄可算，套寿命模型是无意义的）；
   *   - 复核队列：已探测站点按最久未查排序，再过一遍 `planPatrol` 保留风险语义；
   *   - 两边各有配额，任一队列不足时把剩余名额让给另一边。
   *
   * 配额是显式的，因为两条 SLO 会互相挤占：已探测集合要在 7 天内轮完一遍，
   * 未知集合要被清空，两者都在同一个日预算里。`HEALTH_BACKFILL_SHARE`
   * 把这个取舍摆到明面上（见 scripts/check-health-coverage.mjs 的投影）。
   */
  private async patrolTargets(limit: number): Promise<PatrolSelection> {
    const quotaTotal = Math.max(1, Math.floor(limit));
    const backfillQuota = Math.min(quotaTotal, Math.round(quotaTotal * HEALTH_BACKFILL_SHARE));

    // 取数上限给 quotaTotal 而不是 quotaTotal * 4：这两条 SQL 的 ORDER BY **就是**
    // 优先级，多取的行不会改变结果，只是白拉整行（旧实现的 400 条池是天花板本身）。
    const [unchecked, stalest, depth] = await Promise.all([
      this.ctx.repo.listUncheckedSites(quotaTotal),
      this.ctx.repo.listStalestCheckedSites(quotaTotal),
      this.ctx.repo.countSitesByPatrolState(),
    ]);

    const backfill = unchecked.slice(0, backfillQuota);
    const byId = new Map(stalest.map((s) => [s.id, s]));
    const refresh = planPatrol(
      stalest.map((s) => ({
        siteId: s.id,
        lastCheckedAt: s.health?.lastCheckedAt ?? null,
        createdAt: s.createdAt ?? null,
      })),
    )
      .map((entry) => byId.get(entry.siteId))
      .filter((s): s is SiteRow => Boolean(s))
      .slice(0, quotaTotal - backfill.length);

    // 复核队列不够（新库/全部未探测）时把剩余名额让给补探；反之亦然。
    const shortfall = quotaTotal - backfill.length - refresh.length;
    if (shortfall > 0) {
      backfill.push(...unchecked.slice(backfillQuota, backfillQuota + shortfall));
    }

    return {
      // 补探排前面：时间预算触发 shouldStop() 时，先保证未知状态在下降。
      targets: [...backfill, ...refresh],
      quota: { backfill: backfillQuota, refresh: quotaTotal - backfillQuota },
      picked: { backfill: backfill.length, refresh: refresh.length },
      depth,
    };
  }

  /**
   * 健康巡检：与 MCP health_check 同一套抓取逻辑，但走仓储（双方言）（委派给 tasks/health-check.task.ts）。
   */
  private async runHealthCheck(payload: { siteId?: string; limit?: number }, run: JobRunHandle): Promise<void> {
    // B 方案：巡检专用 DNS（8.8.8.8 解析器 + 金丝雀自检）。只走这条 JobRunner 路径；
    // MCP health_check 与其它 guardedFetch 调用方不受影响。
    return handleHealthCheck(this.ctx, payload, run, (limit) => this.patrolTargets(limit), { patrolDns: true });
  }

  // 这里曾有一份 `private shouldBreak()`，与 jobs/tasks/health-check.task.ts 的
  // 导出同名函数逐字重复（巡检逻辑抽成任务时留下的）。它已无调用点，而两份
  // 「连续失败阈值」判定同时存在本身就是漂移源：改了一处、另一处照旧就会
  // 让「第 3 次才 broken」的语义在不同入口下不一致。2026-11-07 九维评审 4-2
  // 清理时确认无调用（HEAD 版本即无 `this.shouldBreak` 引用）后删除，
  // 判定逻辑只保留 health-check.task.ts 一处。

  /** 元数据刷新：默认只用启发式（不烧 LLM）；payload.llm=true 才走 LLM（委派给 tasks/metadata-refetch.task.ts） */
  private async runRefetch(payload: { siteId?: string; llm?: boolean }, run?: JobRunHandle): Promise<void> {
    return handleRefetchMetadata(this.ctx, payload, run);
  }

  /** 重算热度分：近 7 天点击 + 近 7 天收藏 − 年龄惩罚（委派给 tasks/rank-recompute.task.ts） */
  private async runRecomputeRank(run?: JobRunHandle): Promise<void> {
    return handleRecomputeRank(this.ctx, run);
  }

  // 热榜刷新：委派给 tasks/hotlist-refresh.task.ts
  private async runHotlistRefresh(run?: JobRunHandle): Promise<void> {
    return handleHotlistRefresh(this.ctx, run);
  }

  // 每日简报组版：委派给 tasks/daily-brief.task.ts
  private async runDailyBrief(run?: JobRunHandle): Promise<void> {
    return handleDailyBrief(this.ctx, { run });
  }

  // 短剧新集检查：委派给 tasks/drama-check.task.ts
  private async runDramaUpdateCheck(run?: JobRunHandle): Promise<void> {
    return handleDramaUpdateCheck(this.ctx, { run });
  }

  // 短剧开播日历刷新：委派给 tasks/drama-calendar.task.ts，结果由 handler 内部落库
  private async runDramaCalendarRefresh(run?: JobRunHandle): Promise<void> {
    // 任务只负责跑一轮并把结果记进事件流；summary 由 handler 内部落库，调用方不消费。
    await handleDramaCalendarRefresh(this.ctx, { run });
  }

  // 短剧真榜单刷新：委派给 tasks/drama-rankings.task.ts，结果由 handler 内部落库
  private async runDramaRankingsRefresh(run?: JobRunHandle): Promise<void> {
    // 与 runDramaCalendarRefresh 同口径：summary 由 handler 内部落库，调用方不消费。
    await handleDramaRankingsRefresh(this.ctx, { run });
  }

  /**
   * 重建索引：siteId 指定单个；否则全站。vectors=false 只重建拼音/FTS（快）。
   * targets 缺省 = ["sites"]（向后兼容）；包含 "plugins" 时同时重建插件语义向量。
   */
  private async runReindex(payload: {
    siteId?: string;
    /**
     * 只重建这些站点的索引（恢复任务用）。
     *
     * 为什么需要：全量 reindex 是 O(全库)，而恢复只动了库里的一个子集
     * （全新库）或几条（增量补录）。50k 库上全量要 148 秒，占「恢复 5 万条」
     * 完整体验的 87%——而其中绝大多数工作与本次恢复无关。
     */
    siteIds?: string[];
    vectors?: boolean;
    targets?: Array<"sites" | "plugins">;
    /**
     * 执行句柄：重建按 32 条一批推进，批与批之间是天然的安全停手点。
     * 到这里才停而不是每批都查库——`shouldStop()` 读的是进程内的 AbortSignal
     * 与截止时间，零 IO 成本，因此每批查一次不会比「只在开头查」更贵。
     */
  }, run: JobRunHandle): Promise<void> {
    const targets: Array<"sites" | "plugins"> =
      Array.isArray(payload.targets) && payload.targets.length > 0 ? payload.targets : ["sites"];
    if (targets.includes("plugins")) {
      await this.runReindexPlugins();
    }
    if (!targets.includes("sites")) return;

    // 全量重建 = 换代的时刻：先清掉旧模型/旧维度的向量残留。
    // 它们永远进不了 KNN（rehydrate 只灌当前模型/维度），却会永久占空间，
    // 并在「换回旧模型」时以陈旧语义悄悄复活。增量重建（siteId/siteIds）
    // 不动全表——不能替并行写入的其他站点做决定。
    // 只在 embedding 真的可用时清：没有模型就写不回向量，删了等于纯破坏。
    const isFullRebuild =
      payload.vectors !== false && !payload.siteId && !(Array.isArray(payload.siteIds) && payload.siteIds.length > 0);
    let stalePurged = 0;
    if (isFullRebuild && this.ctx.embedding && this.ctx.config.embedding.enabled) {
      const model = this.ctx.config.embedding.model;
      const dim = this.ctx.config.embedding.dim;
      const purgeParams = [model, dim];
      stalePurged = Number(
        (
          await this.ctx.repo.raw(
            "SELECT COUNT(*) AS c FROM embeddings WHERE model <> ? OR dim <> ?",
            purgeParams,
          )
        )[0]?.c ?? 0,
      );
      if (stalePurged > 0) {
        await this.ctx.repo.run("DELETE FROM embeddings WHERE model <> ? OR dim <> ?", purgeParams);
      }
    }
    // 重建索引需要 id/标题/描述/网址四列。全量分支不能走 listSites()：它默认
    // limit=100（给匿名搜索通道设的成本上限），会让"全站重建"静默只覆盖前 100
    // 条，事件里还照报 sites:100；也不能走 listAllSites()：那会为每行再做标签与
    // 分面两个关联子查询，重建索引根本用不到。
    type ReindexRow = { id: string; title: string; description: string | null; url: string };
    const sites: ReindexRow[] = [];
    if (Array.isArray(payload.siteIds) && payload.siteIds.length > 0) {
      /**
       * 按 id 批量取数。分块是因为 SQLite 的绑定变量上限（999），
       * `chunkList` 的 500 是仓库里既有的安全口径。
       *
       * `deleted_at IS NULL` 不能省：传进来的 id 可能在入队之后被删了，
       * 给已删除的站点重建索引只会把死数据塞回检索结果里。
       */
      for (const part of chunkList(payload.siteIds)) {
        const rows = await this.ctx.repo.raw(
          `SELECT id, title, description, url FROM sites WHERE deleted_at IS NULL AND id IN (${part
            .map(() => "?")
            .join(",")}) ORDER BY id`,
          part,
        );
        for (const r of rows) {
          sites.push({
            id: String(r.id),
            title: String(r.title ?? ""),
            description: r.description == null ? null : String(r.description),
            url: String(r.url ?? ""),
          });
        }
      }
    } else if (payload.siteId) {
      const one = await this.ctx.repo.getSite(payload.siteId);
      if (one) sites.push({ id: one.id, title: one.title, description: one.description ?? null, url: one.url });
    } else {
      const rows = await this.ctx.repo.raw(
        "SELECT id, title, description, url FROM sites WHERE deleted_at IS NULL ORDER BY id",
      );
      for (const r of rows) {
        sites.push({
          id: String(r.id),
          title: String(r.title ?? ""),
          description: r.description == null ? null : String(r.description),
          url: String(r.url ?? ""),
        });
      }
    }

    const BATCH_SIZE = 32;
    for (let i = 0; i < sites.length; i += BATCH_SIZE) {
      /**
       * 分片边界停手：已提交的批次保留，未开始的不再写。
       * 与体检巡检同一条语义——取消不等于撤销，只是不再前进。
       * 索引没重建完的站点仍可被检索到（旧索引还在），不会变成搜不到。
       */
      if (run.shouldStop()) {
        console.info("[navhub-job] reindex 在分片边界停手", { jobId: run.jobId, processed: i, total: sites.length });
        break;
      }
      const chunk = sites.slice(i, i + BATCH_SIZE);
      /**
       * 检索索引 **批量**重算：一条标签读 + 一条 CASE 批量 UPDATE，零回读。
       *
       * 原实现在事务里逐行 `updateSite`：每行 = 1 次 `getSite`（事务内快照读，带
       * 标签/分面两个相关子查询）+ 1 条 UPDATE + 1 次 `getSite` 整行回读。重建索引
       * 只需要「标题/描述/URL/标签 → 三个索引列」，回读整行与合并逻辑全是白付——
       * 50k 库按每行约 3 条语句算 15 万条往返，正是 148s 的主因。
       * 现在每 32 行 2 条语句，且不再经过 `getSite` 那两条相关子查询。
       */
      await this.ctx.repo.withTransaction(async () => {
        await this.ctx.repo.reindexSiteSearch(
          chunk.map((s) => ({ id: s.id, title: s.title, description: s.description ?? null, url: s.url })),
        );
      });
      if (payload.vectors !== false) {
        await indexSitesBatch(
          this.ctx,
          chunk.map((s) => ({
            id: s.id,
            title: s.title,
            description: s.description ?? null,
            url: s.url,
          }))
        );
      }
    }
    await this.ctx.repo
      .recordEvent("reindex", {
        meta: { sites: sites.length, vectors: payload.vectors !== false, staleEmbeddingsPurged: stalePurged },
      })
      .catch(() => {
        // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
      });
  }

  /** 重建插件语义索引：分页拉全量已上架插件，批量向量化（失败只记 notes，不中断） */
  private async runReindexPlugins(): Promise<void> {
    const PAGE = 100;
    let offset = 0;
    let total = 0;
    // 与站点侧同口径：全量重建前清旧模型/旧维度残留（只在 embedding 可用时）
    let stalePurged = 0;
    if (this.ctx.embedding && this.ctx.config.embedding.enabled) {
      const model = this.ctx.config.embedding.model;
      const dim = this.ctx.config.embedding.dim;
      const purgeParams = [model, dim];
      stalePurged = Number(
        (
          await this.ctx.repo.raw(
            "SELECT COUNT(*) AS c FROM plugin_embeddings WHERE model <> ? OR dim <> ?",
            purgeParams,
          )
        )[0]?.c ?? 0,
      );
      if (stalePurged > 0) {
        await this.ctx.repo.run("DELETE FROM plugin_embeddings WHERE model <> ? OR dim <> ?", purgeParams);
      }
    }
    for (;;) {
      const res = await this.ctx.repo.listPlugins({ status: "published", limit: PAGE, offset });
      if (res.items.length === 0) break;
      await indexPluginsBatch(
        this.ctx,
        res.items.map((p) => indexItemFromManifest(p.slug, p.manifest)),
      );
      total += res.items.length;
      offset += res.items.length;
      if (res.items.length < PAGE) break;
    }
    await this.ctx.repo
      .recordEvent("reindex", { meta: { plugins: total, stalePluginEmbeddingsPurged: stalePurged } })
      .catch(() => {
        // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
      });
  }

  /** AI 自动自愈：对 broken/失效站点执行 Wayback 归档解析与同图谱健康替代推荐 */
  private async runSiteSelfHealing(payload: { siteId?: string }): Promise<void> {
    if (!payload.siteId) throw new Error("site_self_healing 需要 siteId");
    const site = await this.ctx.repo.getSite(payload.siteId);
    if (!site) throw new Error("站点不存在: " + payload.siteId);

    const peers = await this.ctx.repo.listSites({ categoryId: site.categoryId, status: "active", limit: 20 });
    const report = runAutonomousHealing({
      siteId: site.id,
      url: site.url,
      title: site.title,
      categoryId: site.categoryId,
      tags: site.tags,
      availablePeers: peers,
    });

    await this.ctx.repo.audit({
      actor: "system:job-runner",
      actorKind: "job",
      action: "site.heal",
      target: site.id,
      diff: {
        diagnosis: report.diagnosis,
        recommendedAction: report.recommendedAction,
        waybackFallbackUrl: report.waybackFallbackUrl,
        topReplacement: report.suggestedReplacements[0]?.url,
      },
    });

    await this.ctx.repo.recordEvent("site_healing", {
      siteId: site.id,
      meta: { action: report.recommendedAction, autoResolvable: report.autoResolvable },
    }).catch(() => {
      // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
    });
  }

  /**
   * 凭据治理巡检：扫描临期、过期、长期闲置的凭据并落审计。
   *
   * 解决痛点：凭据过期与泄露往往是静默发生的，运维不可能天天盯列表。
   * 定期运行 token_audit 可以在凭据失效前预警、在僵尸凭据存在时提醒吊销。
   */
  private async runTokenAudit(options: { expiringDays?: number; dormantDays?: number } = {}, run?: JobRunHandle): Promise<void> {
    const tokens = await this.ctx.repo.listApiTokens();
    const now = Date.now();
    const DAY = 86_400_000;
    const expiringThresholdMs = (options.expiringDays ?? 14) * DAY;
    const dormantThresholdMs = (options.dormantDays ?? 90) * DAY;

    const expired: string[] = [];
    const expiring: string[] = [];
    const dormant: string[] = [];

    for (const t of tokens) {
      // 停手边界：令牌量大时逐条查信号零成本，停机不把整表扫完才收手
      if (run?.shouldStop()) return;
      if (t.revokedAt != null) continue; // 已吊销的不重复告警
      if (t.expiresAt != null) {
        if (t.expiresAt <= now) {
          expired.push(t.id);
        } else if (t.expiresAt - now <= expiringThresholdMs) {
          expiring.push(t.id);
        }
      }
      const lastActive = t.lastUsedAt ?? t.createdAt;
      if (now - lastActive >= dormantThresholdMs) {
        dormant.push(t.id);
      }
    }

    if (expired.length > 0 || expiring.length > 0 || dormant.length > 0) {
      await this.ctx.repo.audit({
        actor: "system:job-runner",
        actorKind: "job",
        action: "token.audit",
        diff: {
          totalChecked: tokens.length,
          expiredCount: expired.length,
          expiringCount: expiring.length,
          dormantCount: dormant.length,
          expiredIds: expired,
          expiringIds: expiring,
          dormantIds: dormant,
        },
      });
      if (expiring.length > 0) {
        console.warn(`[navhub-token-audit] 发现 ${expiring.length} 条凭据即将过期`);
      }
      if (expired.length > 0) {
        console.warn(`[navhub-token-audit] 发现 ${expired.length} 条凭据已过期且尚未吊销`);
      }
    }
  }

  /** 回收站定时清除：彻底物理清理超过指定天数（默认 30 天）的软删除站点及关联索引 */
  private async runPurgeTrash(payload: { olderThanDays?: number } = {}): Promise<void> {
    const days = Math.max(1, payload.olderThanDays ?? 30);
    const ms = days * 86_400_000;
    // 仓储返回被物理清掉的站点 id：向量表由 API 层的 vector store 持有，
    // 不在 purgeSite 的事务里，因此这里按 id 同步删除，避免向量继续占 KNN 的 top-N 名额。
    const { purged, ids } = await this.ctx.repo.purgeExpiredDeletedSites(ms);
    if (ids.length > 0 && this.ctx.vectors) {
      await this.ctx.vectors.remove(ids).catch((err) => {
        console.warn("[navhub-job] 回收站清理后同步删除向量失败", {
          count: ids.length,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }
    await this.ctx.repo.recordEvent("purge_trash", { meta: { days, purged } }).catch(() => {
      // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
    });
  }

  /**
   * 备份恢复（异步）：从 staging 文件读规范化后的计划，分片写入。
   *
   * 为什么分片而不是单事务：单事务 5 万条会持写锁 30 秒以上，期间所有读请求
   * 排队。分片的代价是「失败时可能已提交前几片」——由**恢复本身的幂等性**兜住
   * （`insertSitesBulk` 的 URL 去重只认 `deleted_at IS NULL`，重跑会跳过已导入的）。
   *
   * staging 的读取放在任务里而不是请求里：请求内只做校验与写文件，
   * 这样请求时长与数据量解耦（这正是异步化的目的）。
   *
   * 失败时**不删** staging：运维要能拿它复盘或直接重跑（JobRunner 会按退避重试）。
   *
   * jobId 取自执行句柄而不是第二个字符串参数：入队时还拿不到 id（`enqueueJob`
   * 才生成），把 id 塞进 payload 必然要「入队后再改 payload」这一趟额外写。
   * 由 Runner 通过句柄注入就没有这趟写，也不必让每个 handler 各自去猜 id 从哪来。
   */
  private async runBackupRestore(payload: { stagingPath?: string }, run: JobRunHandle): Promise<void> {
    const { stagingPath } = payload;
    const jobId = run.jobId;
    if (!stagingPath) {
      throw new Error("backup_restore 缺少 stagingPath（端点应在入队前把规范化计划落到 staging 文件）");
    }

    interface StagedSite {
      id?: string;
      newId?: string;
      url: string;
      title?: string;
      description?: string | null;
      categoryId?: string | null;
      subCategoryId?: string | null;
      tags?: string[];
      icon?: string | null;
      iconKey?: string | null;
      enabled?: boolean;
      status?: string;
      sort?: number;
      featured?: boolean;
      source?: string | null;
      titleEn?: string | null;
      descriptionEn?: string | null;
      screenshotKey?: string | null;
      popularityScore?: number;
      popularitySource?: string | null;
      popularityPin?: boolean;
      actions?: unknown[];
      facets?: Record<string, string[]>;
      workspaces?: string[];
      createdAt?: number;
    }
    interface StagedPlan {
      mode?: "merge" | "replace";
      categories?: Array<{
        id: string; title: string; description?: string | null; sort?: number;
        targetParentId?: string | null; slug?: string; titleEn?: string | null;
        icon?: string | null; enabled?: boolean; altLabels?: string[];
        relatedCategories?: string[]; source?: string | null;
      }>;
      sites?: StagedSite[];
      siteIdMap?: Array<[string, string]>;
      domains?: {
        relations?: unknown[];
        tags?: unknown[];
        tagAliases?: unknown[];
        collections?: unknown[];
        plugins?: unknown[];
        systemStates?: unknown[];
      };
    }

    // 只读 staging 目录内的文件：入队来源不止端点，payload 里的路径不可信。
    // 校验放在 try 外，越界路径要报自己的错，不能被当成「文件已被清理」。
    const stagingFile = assertRestoreStagingPath(stagingPath);
    const stagingInfo = await stat(stagingFile).catch(() => {
      // 可选读取：读不到按缺省值处理，调用方已处理空值。
      return null;
    });
    if (stagingInfo && stagingInfo.size > RESTORE_STAGING_MAX_BYTES) {
      throw new Error(
        `backup_restore staging 文件超过上限（${stagingInfo.size} > ${RESTORE_STAGING_MAX_BYTES} 字节），拒绝读取`,
      );
    }

    let plan: StagedPlan;
    try {
      plan = JSON.parse(await readFile(stagingFile, "utf8")) as StagedPlan;
    } catch (err) {
      // 文件不在 = 已被处理过或过期清理；明确失败，不要当成功（否则 status 会谎报完成）
      throw new Error("读取恢复 staging 失败（可能已被处理或过期）：" + String((err as Error)?.message ?? "unknown"));
    }

    const categories = plan.categories ?? [];
    const sites = plan.sites ?? [];
    /** 包内站点 id → 落库 id（关系/合集改指用）；旧 staging 无映射时由 newId 兜底 */
    const siteIdMap = new Map<string, string>(plan.siteIdMap ?? []);
    for (const site of sites) {
      if (site.id && site.newId && !siteIdMap.has(site.id)) siteIdMap.set(site.id, site.newId);
    }

    /**
     * 取消检查：只在分片边界做。
     *
     * 取消（`POST /api/jobs/:id/cancel`）把 `jobs.status` 改成 `cancelled`，但执行中的
     * 函数不会自己停下来——不检查就会「界面显示已取消，实际还在往库里写」，
     * 而用户看到已取消会立刻重新提交，正好制造两组分片并发写。
     *
     * 为什么只在分片边界查：分片是不可中断的最小单位（一个事务），
     * 中途喊停没有意义；每片查一次的成本是一条按主键的 SELECT，可以忽略。
     *
     * 取消后**不删 staging**：`retryJob` 允许把 cancelled 的任务重新排队，
     * 删了文件那次重试就必然失败。残留由 `sweepStaleStaging` 按 24 小时清。
     */
    const isCancelled = async (): Promise<boolean> => {
      /**
       * 先看执行句柄：取消由 Runner 经 AbortSignal 下发（任务心跳读到 `cancelling`
       * 后调用 `requestJobAbort`），这是零 IO 的本地事实，且覆盖「别的实例按了取消、
       * 本进程靠心跳才发现」这条跨实例路径。
       *
       * 再查库里的状态：`cancelling` 必须一并算作已取消——新状态机里 running 被取消
       * 后停在 `cancelling`（真正的 `cancelled` 由 Runner 在 handler 结算后写入），
       * 只读 `cancelled` 会让「已取消」在收尾前根本读不到，于是分片照写不误。
       */
      if (run.shouldStop()) return true;
      const rows = await this.ctx.repo.raw(
        "SELECT status FROM jobs WHERE id = ? AND run_token = ? LIMIT 1",
        [jobId, run.runToken],
      );
      const status = String(rows[0]?.status ?? "");
      return !rows[0] || status === "cancelled" || status === "cancelling";
    };
    if (await isCancelled()) {
      console.info("[navhub-job] 恢复任务在执行前已被取消，未写入任何数据", { jobId });
      return;
    }

    /**
     * 分类必须先建，且 categoryId 必须已由端点解析成真实 id。
     * 任务侧不做「兜底塞进未分类」——那会让一条脏数据静默改变用户的分类结构，
     * 而恢复这种操作应该「要么正确，要么明确失败」。
     */
    const missingCategory = sites.find((site) => !site.categoryId);
    if (missingCategory) {
      throw new Error(`staging 里有站点缺少 categoryId（例如 ${missingCategory.url}）：端点应在入队前完成分类解析`);
    }

    /**
     * 分类按 id 幂等：重试时这些分类已经存在，直接跳过。
     *
     * 不这样做的后果比「多建一次」严重得多：`createCategory` 会先做同级同名检查，
     * 第二次必然抛「同级下已存在名为 X 的类目」——于是**任何带分类的备份在第一次
     * 失败之后，剩下两次自动重试都会卡在第一步**，根本没机会走到站点写入。
     * 这也是为什么「重试幂等」必须先于「站点去重」修，否则改了后者也验证不到。
     */
    /**
     * replace：先留底再清空。留底失败即中止（没有回滚路径的覆盖还原不许执行）；
     * 留底在执行时刻生成（不是提交时刻），覆盖的正是将被清掉的状态。
     * 断点续跑时不再重复清空：startIndex>0 说明前置尝试已清空并写过一部分，
     * 再次清空会把已写入的分片一并抹掉。
     */
    let preRestoreSnapshotPath: string | null = null;
    const progressBefore = await this.ctx.repo.raw(
      "SELECT progress_done FROM jobs WHERE id = ? AND run_token = ? LIMIT 1",
      [jobId, run.runToken],
    );
    const alreadyStarted = Number(progressBefore[0]?.progress_done ?? 0) > 0;
    if (plan.mode === "replace" && !alreadyStarted) {
      const { writePreReplaceSnapshot } = await import("./routes/backup.ts");
      preRestoreSnapshotPath = await writePreReplaceSnapshot(this.ctx);
      await this.ctx.repo.withTransaction(async () => {
        await this.ctx.repo.clearPlatformDomain();
      });
      console.info("[navhub-job] replace 恢复：已留底并清空平台域", { jobId, preRestoreSnapshotPath });
    }

    await this.ctx.repo.restoreBackupCategories(
      categories.map((category) => ({
        id: category.id,
        title: category.title,
        slug: category.slug,
        description: category.description ?? null,
        sort: category.sort ?? 0,
        targetParentId: category.targetParentId ?? null,
        titleEn: category.titleEn ?? null,
        icon: category.icon ?? null,
        enabled: category.enabled,
        altLabels: category.altLabels ?? [],
        relatedCategories: category.relatedCategories ?? [],
        source: category.source ?? null,
      })),
    );

    const CHUNK = restoreChunkSize();

    /**
     * 本次真正插入的站点 id（分片提交成功后才记录）。
     *
     * 收尾时把它交给 `reindex`，让索引只重建这一批——全量重建是 O(全库)，
     * 而恢复动的往往只是子集。50k 库上全量要 148 秒，占「恢复 5 万条」
     * 完整体验的 87%，其中绝大多数工作与本次恢复无关。
     *
     * 为什么不在 `insertSitesBulk` 的返回值里取：它在 `hydrate: false` 时
     * 直接返回 `{ count, sites: [] }`（不为恢复场景多查一遍库），
     * 而 id 本来就是这里生成的，顺手记下来比让仓储层回查便宜。
     */
    const insertedIds: string[] = [];

    /**
     * 断点续跑：`progress_done` 记的是「已处理的计划条数」，按分片对齐后从这里继续。
     *
     * 从 0 重来在正确性上已经安全（下一段的分片级去重会跳掉已存在的），
     * 但白跑几十秒没有意义，而且会让重试期间的用户看到进度从 100% 退回 0%。
     */
    const progressRows = await this.ctx.repo.raw(
      "SELECT progress_done FROM jobs WHERE id = ? AND run_token = ? LIMIT 1",
      [jobId, run.runToken],
    );
    const doneBefore = Math.max(0, Number(progressRows[0]?.progress_done ?? 0));
    const startIndex = Math.min(sites.length, doneBefore - (doneBefore % CHUNK));

    let processed = startIndex;
    // 先把 total 报上去：否则前端在第一批写完之前只能显示「正在准备恢复计划」
    await this.ctx.repo.updateJobProgress(jobId, { done: processed, total: sites.length }, run.runToken);

    for (let i = startIndex; i < sites.length; i += CHUNK) {
      /**
       * 让出一次事件循环。
       *
       * `better-sqlite3` 是**同步**驱动：一片 2000 条会把事件循环独占几秒。
       * 在这几秒里，跑在同一个进程里的 HTTP 处理完全停摆——
       *   · 前端的进度查询会卡住（用户看到的是「进度条不动」而不是慢）；
       *   · 取消请求根本进不来（即使下面的检查写了也永远读不到 cancelled）。
       * `setImmediate` 落在 check 阶段，正好在「上一个分片写完」与「下一个分片开始」之间，
       * 让待处理的定时器（轮询）与 IO（取消请求）先跑一轮。
       */
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (await isCancelled()) {
        console.info("[navhub-job] 恢复任务已取消，停在分片边界", {
          jobId,
          processed,
          total: sites.length,
        });
        return;
      }
      const slice = sites.slice(i, i + CHUNK);

      /**
       * 分片级去重：写入前按 URL 过滤掉库里已有的。
       *
       * 这是「重试不会写出重复站点」的唯一保证。staging 是**请求时算出的冻结快照**，
       * 而任务可能因为失败被重放（`MAX_JOB_ATTEMPTS = 3`），也可能在「预演 → 执行」
       * 之间被别人插入了同一个 URL。`insertSitesBulk` 是裸 `INSERT`，`sites.url`
       * 又没有唯一约束——不去重就会静默写出重复行：不报错、不拦截，
       * 用户只会在导航页看到两张一样的卡片，而且此后任何恢复都会把它们判成「已存在」
       * 而永久保留。
       */
      const existingUrls = await this.ctx.repo.findExistingSiteUrls(slice.map((site) => site.url));
      const fresh =
        existingUrls.size === 0 ? slice : slice.filter((site) => !stagedUrlExists(existingUrls, site.url));

      if (fresh.length > 0) {
        const rows = fresh.map((site) => ({
          // 落库 id 由计划层分配（merge 为新 UUID，replace 保包内 id）；
          // 旧 staging 无 newId 时回退随机 UUID（merge 旧语义）
          id: site.newId ?? randomUUID(),
          url: site.url,
          title: site.title,
          description: site.description ?? null,
          categoryId: site.categoryId as string,
          subCategoryId: site.subCategoryId ?? null,
          tags: site.tags ?? [],
          iconKey: site.iconKey ?? site.icon ?? null,
          // 停用态必须原样恢复，否则恢复会把隐藏内容批量上线
          enabled: site.enabled !== false,
          status: (["active", "pending", "broken", "archived"].includes(site.status ?? "")
            ? site.status
            : site.enabled === false
              ? "archived"
              : "active") as "active" | "pending" | "broken" | "archived",
          sort: site.sort ?? 0,
          featured: site.featured ?? false,
          source: site.source ?? "import",
          actions: site.actions as never,
          workspaces: site.workspaces,
          createdAt: site.createdAt,
        }));
        const bulk = await this.ctx.repo.withTransaction(async () =>
          this.ctx.repo.insertSitesBulk(rows, { hydrate: false }),
        );
        // 事务提交成功才记：回滚的话这些 id 在库里根本不存在；
        // 被去重守卫跳过的行同样不在库里，必须扣掉（否则收尾补索引会对不存在的 id 建向量）
        const skippedIds = new Set(bulk.skipped.map((s) => s.id));
        for (const row of rows) if (!skippedIds.has(row.id)) insertedIds.push(row.id);
        // 资产字段补写（titleEn/popularity/facets…）：与分片同事务边界外执行，
        // 失败只影响字段保真不影响站点存在性；续跑重放时幂等覆盖。
        await this.ctx.repo.applyRestoredSiteFields(
          fresh
            .filter((site) => !skippedIds.has(site.newId ?? ""))
            .map((site) => ({
              id: site.newId as string,
              titleEn: site.titleEn ?? null,
              descriptionEn: site.descriptionEn ?? null,
              screenshotKey: site.screenshotKey ?? null,
              popularityScore: site.popularityScore ?? 0,
              popularitySource: site.popularitySource ?? null,
              popularityPin: site.popularityPin ?? false,
              actions: site.actions,
              facets: site.facets,
              workspaces: site.workspaces,
            }))
            .filter((row) => row.id),
        );
        // 去重跳过的行：id 映射改指已存在行，关系/合集才不会指向不存在的 id
        for (const skip of bulk.skipped) {
          if (!skip.existingSiteId) continue;
          for (const [backupId, mapped] of siteIdMap) {
            if (mapped === skip.id) siteIdMap.set(backupId, skip.existingSiteId);
          }
        }
      }

      // 进度记「已处理」而不是「已写入」：续跑要对齐分片边界，而实际写入数
      // 可能因去重略少于本片条数（并发插入或重放已提交分片时）。
      processed = i + slice.length;
      await this.ctx.repo.updateJobProgress(jobId, { done: processed, total: sites.length }, run.runToken);
    }

    /**
     * 收尾：为**本次写入的站点**补索引（恢复只写 sites/site_tags，不建向量）。
     *
     * 三种情况分开处理，因为它们的正确性与代价完全不同：
     *
     *   1. `insertedIds` 为空 —— 本次一条都没写（重跑、或全是已存在的）。
     *      不入队。以前无条件入队一次全库 reindex，5 万条的库上要白跑 148 秒。
     *   2. 条数 ≤ 阈值 —— 增量：只重建这批 id。
     *   3. 条数 > 阈值 —— 退回全量。增量此时已经覆盖库里大半，省不下多少，
     *      而 payload 里塞几万个 id 反而是负担（阈值可配，见 reindexIncrementalMax）。
     *
     * ⚠️ **断点续跑时强制全量**：`startIndex > 0` 说明上一次尝试已经写过
     * `startIndex` 条却失败了。那批站点从未被索引（reindex 只在任务成功后才入队），
     * 而它们的 id 已经随失败进程丢失（staging 里存的是计划，不是生成的 UUID）。
     * 只重建本次写入的 id 会**留下一批没有索引的站点**——而且不会有任何报错。
     *
     * ⚠️ 行为变化：全量 reindex 过去还顺带修复了历史脏行（早期写入时
     * fts_tokens/拼音过期的那批）。增量不做这件事，因为它不是恢复的职责。
     * 需要全库修复时显式入队：`POST /api/jobs {kind:"reindex", payload:{vectors:true}}`。
     */
    if (sites.length > 0 || plan.mode === "replace") {
      const resuming = startIndex > 0;
      if (insertedIds.length === 0 && plan.mode !== "replace") {
        console.info("[navhub-job] 本次恢复没有新增站点，跳过 reindex", { jobId });
      } else if (resuming) {
        console.info("[navhub-job] 断点续跑，改为全量 reindex（前置尝试写入的站点 id 已丢失）", {
          jobId,
          resumedFrom: startIndex,
          insertedNow: insertedIds.length,
        });
        await this.ctx.repo.enqueueJob("reindex", { vectors: true });
      } else if (insertedIds.length <= reindexIncrementalMax()) {
        await this.ctx.repo.enqueueJob("reindex", { siteIds: insertedIds, vectors: true });
      } else {
        await this.ctx.repo.enqueueJob("reindex", { vectors: true });
      }
    }

    // 扩展域（关系/标签/合集/插件/白名单配置）：站点全部落库后重建，
    // 关系与合集成员靠 siteIdMap 改指；域内写入幂等，续跑重放安全。
    let domainCounts: Awaited<ReturnType<AppContext["repo"]["restoreBackupDomains"]>> | null = null;
    if (plan.domains) {
      domainCounts = await this.ctx.repo.restoreBackupDomains(
        {
          version: "1.1",
          generator: "山羊胡 2026 Sovereign Backup Engine",
          exportedAt: 0,
          categories: [],
          sites: [],
          relations: (plan.domains.relations ?? []) as never,
          tags: (plan.domains.tags ?? []) as never,
          tagAliases: (plan.domains.tagAliases ?? []) as never,
          collections: (plan.domains.collections ?? []) as never,
          plugins: (plan.domains.plugins ?? []) as never,
          systemStates: (plan.domains.systemStates ?? []) as never,
          stats: { categoryCount: 0, siteCount: 0 },
        },
        siteIdMap,
      );
    }

    // 成功才删 staging（失败保留供重跑/复盘）。
    // 删的是归一化后的 stagingFile（assertRestoreStagingPath），不是 payload
    // 原始路径——payload 可携带 ../ 变体，原样 unlink 会错删（P2-4）。
    await unlink(stagingFile).catch(() => {
      // 尽力而为的附带操作：失败不影响主流程。
    });
    await this.ctx.repo
      .recordEvent("backup_restore", {
        meta: {
          categories: categories.length,
          sites: sites.length,
          mode: plan.mode ?? "merge",
          ...(preRestoreSnapshotPath ? { preRestoreSnapshotPath } : {}),
          ...(domainCounts ? { domains: domainCounts } : {}),
        },
      })
      .catch(() => {
        // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
      });
  }

  /**
   * 数据保留 / 明细聚合（`events` 与 `audit_logs` 两张只增不删的表）。
   *
   * 与 `scripts/data-retention.mjs` 的分工：脚本是给人跑的（能写 gzip 冷归档、能
   * `--vacuum` 整理空间、有人盯着确认）；任务是给调度器跑的（拿不到可靠的归档落点，
   * 也没人当场确认）。因此任务里两条路的权限不同：
   *   - `rollup`：聚合先写进 `events_daily` / `audit_daily` 再删明细 —— 统计在库内兜底，
   *     不依赖任何外部文件，允许 `apply`（但定时调度默认 dry-run，见 DEFAULT_CRON_SCHEDULES）；
   *   - `cleanup`：删的是"唯一留底在归档文件里"的原样明细，任务里没有可靠的归档目标，
   *     **一律拒绝 apply** —— 要真删请用 CLI，别让调度器替人做这个决定。
   */
  /**
   * 插件治理巡检：待审超 SLA、插件被举报、评价被举报。
   * 只写审计与日志，不自动下架/隐藏——治理动作必须由人做，避免误伤。
   */
  private async runPluginGovernance(): Promise<void> {
    const alerts = await this.ctx.repo.getPluginGovernanceAlerts();
    if (alerts.length === 0) return;
    await this.ctx.repo.audit({
      actor: "system",
      actorKind: "system",
      action: "plugin.governance.alert",
      target: "plugin_governance",
      diff: {
        count: alerts.length,
        alerts: alerts.slice(0, 20).map((a) => ({ kind: a.kind, slug: a.slug, value: a.value, detail: a.detail })),
      },
    });
    console.warn(`[jobs] plugin_governance: ${alerts.length} 条告警待处理`);
  }

  /**
   * 搜索包 URL 健康探活（P1-4 前缀引擎登录墙化）：每天对 5 个 search-pack 种子的
   * 全部外部检索 URL 探活一次，只记事件与审计，不自动下架（委派给
   * tasks/plugin-url-health.task.ts）。手动触发：POST /api/jobs
   * { "kind": "plugin_url_health", "payload": {} }。
   */
  private async runPluginUrlHealth(run: JobRunHandle): Promise<void> {
    await handlePluginUrlHealth(this.ctx, run);
  }

  /**
   * 官方种子同步（B3 异步化，见 tasks/plugin-seed-sync.task.ts）。
   * 执行体与旧同步路由逐字同义，只是不再绑在请求生命周期上。
   */
  private async runPluginSeedSync(run: JobRunHandle): Promise<void> {
    await handlePluginSeedSync(this.ctx, run);
  }

  /**
   * 订阅源同步（B3 异步化，见 tasks/plugin-tap-sync.task.ts）。
   * tapId 由入队 payload 携带（路由入队前已校验订阅源存在）。
   */
  private async runPluginTapSync(payload: { tapId?: string }, run: JobRunHandle): Promise<void> {
    await handlePluginTapSync(this.ctx, run, payload);
  }

  /**
   * 站点截图采集（U-5）：按到期口径逐站截首屏，成功写 key、失败只登记
   * （委派给 tasks/screenshot-capture.task.ts）。手动触发：POST /api/jobs
   * { "kind": "screenshot_capture", "payload": { "limit": 100 } }。
   */
  private async runScreenshotCapture(payload: { siteId?: string; limit?: number }, run: JobRunHandle): Promise<void> {
    await handleScreenshotCapture(this.ctx, payload, run);
  }

  /**
   * 用户数据质量巡检（T24）：全库统计「孤儿收藏夹引用 / 站点已不存在的收藏」，
   * 只写审计与行为事件，不修复不删除。检测逻辑与 /api/me/diagnostics 的自动修复
   * 同源；批量同步通道按设计允许站点缺失行（本地 href 兜底渲染），这里是把它们
   * 从「静默存在」变成「可被看见」。
   */
  private async runUserDataAudit(run?: JobRunHandle): Promise<void> {
    // 阶段边界停手：本审计是只读报告，停机时直接收手、不落半份报告
    if (run?.shouldStop()) return;
    const danglingFolderRefs = Number(
      (
        await this.ctx.repo.raw(
          "SELECT COUNT(*) AS c FROM favorites WHERE deleted_at IS NULL AND folder_id IS NOT NULL AND folder_id NOT IN (SELECT id FROM favorite_folders)",
        )
      )[0]?.c ?? 0,
    );
    const favoritesMissingSite = Number(
      (
        await this.ctx.repo.raw(
          "SELECT COUNT(*) AS c FROM favorites WHERE deleted_at IS NULL AND site_id NOT IN (SELECT id FROM sites)",
        )
      )[0]?.c ?? 0,
    );
    if (run?.shouldStop()) return;
    const summary: Record<string, number | string> = { danglingFolderRefs, favoritesMissingSite };

    /**
     * 站点侧的完整性核对（2026-10-24 增补）。
     *
     * 这三项是备份恢复与批量导入的「静默后果」：恢复只写 sites / site_tags，
     * 不建向量；批量写入如果标签解析失败就会留下悬空关联。它们都不影响页面
     * 渲染，所以只会在「搜不到」「点开是空类目」这种间接抱怨里暴露。
     *
     * 只报不动：与现有巡检口径一致，清理交给运营决定。
     */
    // 悬空关联：关联行指向已不存在的站点或标签
    summary.orphanSiteTags = Number(
      (
        await this.ctx.repo.raw(
          `SELECT COUNT(*) AS c FROM site_tags st
           WHERE NOT EXISTS (SELECT 1 FROM sites s WHERE s.id = st.site_id)
              OR NOT EXISTS (SELECT 1 FROM tags t WHERE t.id = st.tag_id)`,
        )
      )[0]?.c ?? 0,
    );
    // 向量缺口只在启用本地 embedding 时有意义：lite 模式默认关闭，
    // 关闭时「每条都缺」是预期状态，报出来只会变成每日噪音。
    // 判据用 config.enabled 而不是 `ctx.embedding` 是否存在：service 对象在关闭时
    // 仍会被构造（供 /api/health 如实上报能力），非 null 不代表真的会写向量。
    if (this.ctx.embedding && this.ctx.config.embedding.enabled) {
      // 覆盖面必须按「当前模型 + 当前维度」判定，不能只看 site_id 是否存在：
      // 换模型/维度后旧向量仍留在表里，只判存在会把「没重灌的站点」报成已覆盖，
      // 而它们在内核里一条向量都没有（rehydrate 只灌当前模型/维度）。
      const model = this.ctx.config.embedding.model;
      const dim = this.ctx.config.embedding.dim;
      summary.embeddingModel = model;
      summary.embeddingDim = dim;
      summary.sitesMissingEmbedding = Number(
        (
          await this.ctx.repo.raw(
            `SELECT COUNT(*) AS c FROM sites s
             WHERE s.deleted_at IS NULL
               AND NOT EXISTS (
                 SELECT 1 FROM embeddings e
                  WHERE e.site_id = s.id AND e.model = ? AND e.dim = ?
               )`,
            [model, dim],
          )
        )[0]?.c ?? 0,
      );
      summary.orphanEmbeddings = Number(
        (
          await this.ctx.repo.raw(
            "SELECT COUNT(*) AS c FROM embeddings e WHERE NOT EXISTS (SELECT 1 FROM sites s WHERE s.id = e.site_id)",
          )
        )[0]?.c ?? 0,
      );
      // 旧模型/旧维度的残留：下次全量 reindex 会被清掉，在那之前先让它可见
      summary.staleEmbeddings = Number(
        (
          await this.ctx.repo.raw(
            "SELECT COUNT(*) AS c FROM embeddings WHERE model <> ? OR dim <> ?",
            [model, dim],
          )
        )[0]?.c ?? 0,
      );
    }
    // 备份超期提醒（T13）：有收藏但 30 天内没有导出过的身份 → 一条通知（7 天去重）。
    // 「先看见再动」同样适用：这里只提醒，不代替用户导出。
    try {
      const BATCH = 500;
      const owners = await this.ctx.repo.raw(
        "SELECT DISTINCT user_id FROM favorites WHERE deleted_at IS NULL LIMIT ?",
        [BATCH],
      );
      const now3 = Date.now();
      const THIRTY_DAYS = 30 * 86_400_000;
      const SEVEN_DAYS = 7 * 86_400_000;
      let reminded = 0;
      /**
       * N+1 消除（P9）：旧实现每人两次查询（audit_logs MAX + hasRecentNotification），
       * 500 人 = 1000 次往返。改成两次批量查询：
       *  ① 每人最近一次导出时间：一次 GROUP BY；
       *  ② 7 天内已提醒过的身份集合：notifications 与 outbox 各一次 IN 查询
       *     （与 hasRecentNotification 同口径：outbox 里已 emit 未 relay 的也算提醒过）。
       * 逐人循环只剩内存查表 + 需要时才写通知。
       */
      const identities = owners.map((row) => String(row.user_id));
      const lastExportByIdentity = new Map<string, number>();
      const recentlyReminded = new Set<string>();
      if (identities.length > 0) {
        const placeholders = identities.map(() => "?").join(",");
        const lastExports = (await this.ctx.repo.raw(
          `SELECT target, MAX(created_at) AS m FROM audit_logs WHERE action = 'user.export' AND target IN (${placeholders}) GROUP BY target`,
          identities,
        )) as unknown as Array<{ target: string; m: number | null }>;
        for (const row of lastExports) {
          lastExportByIdentity.set(String(row.target), Number(row.m ?? 0));
        }
        const cutoff = now3 - SEVEN_DAYS;
        const remindedRows = (await this.ctx.repo.raw(
          `SELECT identity FROM notifications WHERE kind = ? AND created_at >= ? AND identity IN (${placeholders}) ` +
            `UNION SELECT identity FROM notification_outbox WHERE kind = ? AND created_at >= ? AND identity IN (${placeholders})`,
          ["backup_due", cutoff, ...identities, "backup_due", cutoff, ...identities],
        )) as unknown as Array<{ identity: string }>;
        for (const row of remindedRows) {
          recentlyReminded.add(String(row.identity));
        }
      }
      for (const identity of identities) {
        const lastAt = lastExportByIdentity.get(identity) ?? 0;
        if (lastAt > now3 - THIRTY_DAYS) continue;
        if (recentlyReminded.has(identity)) continue;
        await this.ctx.repo.emitNotification({
          identity,
          idempotencyKey: `backup_due:${Math.floor(now3 / SEVEN_DAYS)}`,
          kind: "backup_due",
          title: "该备份数据了",
          body: "你的收藏已经超过 30 天没有导出备份。到「用户中心 → 数据与隐私」一键导出 JSON 或加密金库，防患于未然。",
        });
        reminded += 1;
      }
      if (reminded > 0) {
        summary.backupReminders = reminded;
      }
    } catch (err) {
      // 提醒失败不影响巡检主结论
      summary.backupRemindersError = String((err as Error)?.message ?? "unknown");
    }

    await this.ctx.repo.audit({
      actor: "system:user_data_audit",
      actorKind: "system",
      action: "user_data.audit",
      target: "global",
      diff: summary,
    }).catch(() => {
      // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
    });
    await this.ctx.repo.recordEvent("user_data_audit", { meta: summary }).catch(() => {
      // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
    });
    if (danglingFolderRefs > 0 || favoritesMissingSite > 0) {
      console.warn(`[jobs] user_data_audit: 孤儿夹引用 ${danglingFolderRefs}，站点缺失收藏 ${favoritesMissingSite}（只报不动）`);
    }
  }

  /**
   * 数据保留 / 明细聚合。执行句柄在这里用于「开始前已被要求停手就不跑」：
   * rollup 与 cleanup 都按天推进且由仓储层自持事务，handler 侧没有安全的
   * 中途切分点——半途停会留下「压了一半的日统计」，比跑完一次更难解释。
   */
  private async runDataRetention(payload: DataRetentionPayload = {}, run: JobRunHandle): Promise<void> {
    if (run.shouldStop()) {
      console.info("[navhub-job] data_retention 执行前已被要求停手，未做任何聚合/清理", { jobId: run.jobId });
      return;
    }
    const mode = payload.mode === "cleanup" ? "cleanup" : "rollup";
    if (mode === "cleanup" && payload.apply === true) {
      throw new Error(
        "cleanup 模式在任务里只允许 dry-run：原样明细的唯一留底是归档文件，而任务没有可靠的归档落点。" +
          "要真正删除请用 CLI：node scripts/data-retention.mjs --apply（先 gzip 归档再删，删完可 --vacuum）。",
      );
    }
    const apply = payload.apply === true;
    const summary = await runRetentionMainPhase(this.ctx, payload, apply);
    const sideEffects = apply
      ? await applyRetentionSideEffects(this.ctx, payload)
      : await previewRetentionSideEffects(this.ctx, payload);
    Object.assign(summary, sideEffects);
    await this.ctx.repo.recordEvent("data_retention", { meta: summary }).catch(() => {
      // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
    });
  }

  /**
   * 分类与标签体系智能治理审计。
   *
   * 执行句柄在本次实现里只用于「审计开始前已被要求停手就别浪费一次全站扫描」：
   * 审计是一次 `runTaxonomyAudit` 的仓储调用（内部自分片），handler 侧没有可
   * 让出的边界，所以不在中途切分——宁可让它跑完一次，也不在半途写出半份提案。
   */
  private async runTaxonomyAudit(
    payload: { dryRun?: boolean; siteLimit?: number } = {},
    run: JobRunHandle,
  ): Promise<void> {
    if (run.shouldStop()) {
      console.info("[navhub-job] taxonomy_audit 执行前已被要求停手，未扫描", { jobId: run.jobId });
      return;
    }
    const res = await this.ctx.repo.runTaxonomyAudit({
      dryRun: payload.dryRun ?? false,
      siteLimit: payload.siteLimit ?? 500,
    });
    const byKind = Object.entries(res.byKind)
      .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))
      .map(([kind, count]) => `${kind}:${count}`)
      .join(" / ");
    // 日报口径：一行里同时出现总数与分类型分布，运营不必再点进队列才知道「今天多了什么」
    console.info(
      `[navhub-taxonomy-audit] 审计完成：${res.proposalsCount} 条提案（${byKind || "无"}）`,
    );
    // dryRun 是演练，不落审计日志，避免污染运营时间线
    if (!payload.dryRun) {
      await this.ctx.repo.audit({
        actor: "system:job-runner",
        actorKind: "job",
        action: "taxonomy.audit.daily",
        target: "taxonomy",
        diff: { proposalsCount: res.proposalsCount, byKind: res.byKind },
      });
    }
  }

  /* --------------------------- 底层执行 --------------------------- */

}
