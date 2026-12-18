/**
 * 数据保留与滚动归档任务（data_retention）。
 *
 * 职责：
 * 1. rollup 模式：将历史明细事件按天聚合入 daily 统计表后清理明细；
 * 2. cleanup 模式：在任务内仅支持 dry-run；
 * 3. 遥测日志清理：修剪超期 health_checks 与 llm_usage；
 * 4. 用户搜索历史自定义保留策略执行。
 */

import {
  DEFAULT_RETENTION_TARGETS,
  DEFAULT_ROLLUP_TARGETS,
  OPERATIONAL_RETENTION_TARGETS,
  runRetention,
  runRollup,
  cleanExpiredAnonymousGeneratedScenes,
  type RetentionAdapter,
} from "@navhub/store";
import type { AppContext } from "../../context.ts";
import type { DataRetentionPayload, JobRunHandle } from "../../jobs.ts";

// 判定是否为 PG 序列化冲突（错误码 40001），可重试
function isSerializationFailure(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  return (err as { code?: unknown }).code === "40001";
}

/**
 * 构造保留任务的存储适配器：占位符、查询与执行转调仓库，PG 事务按 SERIALIZABLE 重试最多 3 次。
 * @param ctx 应用上下文
 * @returns 保留适配器
 */
export function createRetentionAdapter(ctx: AppContext): RetentionAdapter {
  return {
    // 占位符：PG / SQLite 都用 ?
    placeholder: () => "?",
    // 查询：转调仓库 raw
    select: async (sql: string, params: readonly unknown[]) => ctx.repo.raw(sql, [...params]),
    // 执行写 SQL：转调仓库 runCount，返回影响行数
    execute: async (sql: string, params: readonly unknown[]) => ctx.repo.runCount(sql, [...params]),
    transaction: async <T>(fn: () => Promise<T>) => {
      const maxAttempts = ctx.db.dialect === "pg" ? 3 : 1;
      for (let attempt = 1; ; attempt++) {
        try {
          return await ctx.repo.withTransaction(async () => {
            if (ctx.db.dialect === "pg") {
              // READ COMMITTED 仍可能把聚合后插入的幻行删掉；SERIALIZABLE 会让冲突事务回滚重试。
              await ctx.repo.run("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE");
            }
            return fn();
          });
        } catch (err) {
          if (ctx.db.dialect !== "pg" || !isSerializationFailure(err) || attempt >= maxAttempts) throw err;
          await new Promise((resolve) => setTimeout(resolve, 25 * 2 ** (attempt - 1)));
        }
      }
    },
  };
}

/**
 * 保留任务主阶段：rollup 聚合历史明细后清理，cleanup 只做 dry-run；匿名生成场景过期行随任务回收。
 * @param ctx 应用上下文
 * @param payload 保留任务参数
 * @param apply 是否真实执行（false 为 dry-run）
 * @returns 各表聚合 / 清理汇总
 */
export async function runRetentionMainPhase(
  ctx: AppContext,
  payload: DataRetentionPayload,
  apply: boolean
): Promise<Record<string, unknown>> {
  const adapter = createRetentionAdapter(ctx);
  const mode = payload.mode === "cleanup" ? "cleanup" : "rollup";
  // W342-S2 接线：匿名生成清单的过期行（created_by IS NULL 且 >30 天）随保留任务回收。
  // dryRun:!apply —— preview 接口与 cleanup 模式任务（apply 恒 false）只统计不删，
  // 只有显式 apply=true 的真实执行才实删（与 rollup 分支同款形态）。
  const sceneGenerated = await cleanExpiredAnonymousGeneratedScenes(ctx.db, { dryRun: !apply });
  if (mode === "rollup") {
    const res = await runRollup(adapter, {
      targets: DEFAULT_ROLLUP_TARGETS.map((target) => ({ spec: target.spec, keepDays: target.keepDays })),
      dialect: ctx.db.dialect === "pg" ? "postgres" : "sqlite",
      maxDaysPerRun: payload.maxDays ?? 30,
      maxGroupsPerDay: payload.maxGroups ?? 5000,
      dryRun: !apply,
    });
    return {
      mode,
      apply,
      sceneGenerated,
      days: res.tables.map((table) => table.days),
      groups: res.tables.reduce((sum, table) => sum + table.groups, 0),
      rows: res.tables.reduce((sum, table) => sum + table.rows, 0),
      deleted: res.tables.reduce((sum, table) => sum + table.deleted, 0),
      skippedDays: res.tables.reduce((sum, table) => sum + table.skippedDays, 0),
      truncated: res.tables.map((table) => table.truncated),
    };
  }

  const res = await runRetention(adapter, {
    targets: DEFAULT_RETENTION_TARGETS,
    maxScan: payload.maxScan ?? 200_000,
    dryRun: true,
  });
  return {
    mode,
    apply: false,
    sceneGenerated,
    reason: "cleanup 在任务里只做 dry-run，真正删除请用 CLI",
    scanned: res.tables.reduce((sum, table) => sum + table.scanned, 0),
    truncated: res.tables.map((table) => table.truncated),
  };
}

/**
 * 运营耗材 TTL 的宽限天数（与 OPERATIONAL_RETENTION_TARGETS 的 keepDays 对齐的
 * 两项走仓储专用 prune：auth_tokens 按 expires_at 过期+7d、jobs 终态 7d）。
 */
const AUTH_TOKEN_GRACE_DAYS = 7;
const JOBS_PRUNE_DAYS = 7;
/** 运营耗材分批删除的批大小：切碎锁粒度，避免单条大 DELETE 长事务锁库。 */
const OPERATIONAL_BATCH_SIZE = 500;

/**
 * 预览运营耗材清理：将删行数逐表计数（dry-run 游标扫描，不删不归档）。
 * auth_tokens/jobs 走各自 prune 的同口径 COUNT，与 apply 删除集合一致。
 */
async function previewOperationalRetention(ctx: AppContext): Promise<Record<string, unknown>> {
  const adapter = createRetentionAdapter(ctx);
  const res = await runRetention(adapter, {
    targets: OPERATIONAL_RETENTION_TARGETS,
    batchSize: OPERATIONAL_BATCH_SIZE,
    dryRun: true,
  });
  const tables: Record<string, number> = {};
  for (const t of res.tables) tables[t.table] = (tables[t.table] ?? 0) + t.scanned;
  const authCutoff = Date.now() - AUTH_TOKEN_GRACE_DAYS * 86_400_000;
  const authTokens = await adapter.select(
    `SELECT COUNT(*) AS count FROM auth_tokens WHERE expires_at < ${adapter.placeholder(1)}`,
    [authCutoff],
  );
  const jobsCutoff = Date.now() - JOBS_PRUNE_DAYS * 86_400_000;
  const jobs = await adapter.select(
    `SELECT COUNT(*) AS count FROM jobs WHERE status IN ('done', 'failed', 'cancelled') AND updated_at <= ${adapter.placeholder(1)} AND kind <> 'kv'`,
    [jobsCutoff],
  );
  return {
    dryRun: true,
    tables,
    authTokens: Number(authTokens[0]?.count ?? 0),
    jobs: Number(jobs[0]?.count ?? 0),
  };
}

/**
 * 执行运营耗材清理：runRetention 分批直删（无归档——运营耗材无用户可见价值），
 * auth_tokens 接 pruneAuthTokens（expires_at 口径）、jobs 接 pruneJobs(7)。
 * 返回逐表删除数；单项失败不阻断其余项，失败记入 errors 供运维看见。
 */
async function applyOperationalRetention(ctx: AppContext): Promise<Record<string, unknown>> {
  const adapter = createRetentionAdapter(ctx);
  const tables: Record<string, number> = {};
  const errors: Record<string, string> = {};
  try {
    const res = await runRetention(adapter, {
      targets: OPERATIONAL_RETENTION_TARGETS,
      batchSize: OPERATIONAL_BATCH_SIZE,
      dryRun: false,
    });
    for (const t of res.tables) tables[t.table] = (tables[t.table] ?? 0) + t.deleted;
  } catch (err) {
    errors.retention = String((err as Error)?.message ?? "unknown");
  }
  let authTokens = 0;
  try {
    authTokens = await ctx.repo.pruneAuthTokens(Date.now() - AUTH_TOKEN_GRACE_DAYS * 86_400_000);
  } catch (err) {
    errors.authTokens = String((err as Error)?.message ?? "unknown");
  }
  // jobs 清理失败必须上抛交 job 框架：吞成 errors.jobs 会让任务标 done 且不再重试，
  // 于是 jobs 表静默膨胀（实测 24h 新增 ~144 条、可剪 ~2452 条）。framework 的
  // attempts/timeout 重试与 job_failures 指标才是这些故障该走的路径。
  const jobs = (await ctx.repo.pruneJobs(JOBS_PRUNE_DAYS)).pruned;
  return { dryRun: false, tables, authTokens, jobs, ...(Object.keys(errors).length ? { errors } : {}) };
}

/**
 * 预览保留副作用：统计超期遥测行与按自定义保留策略应删的搜索历史，只统计不删除。
 * @param ctx 应用上下文
 * @param payload 保留任务参数
 * @returns 遥测与用户保留预览
 */
export async function previewRetentionSideEffects(
  ctx: AppContext,
  payload: DataRetentionPayload
): Promise<Record<string, unknown>> {
  const adapter = createRetentionAdapter(ctx);
  const telemetryDays = Math.max(1, payload.telemetryDays ?? 90);
  const since = Date.now() - telemetryDays * 86_400_000;
  const health = await adapter.select(
    `SELECT COUNT(*) AS count FROM health_checks WHERE checked_at < ${adapter.placeholder(1)}`,
    [since]
  );
  const usage = await adapter.select(
    `SELECT COUNT(*) AS count FROM llm_usage WHERE created_at < ${adapter.placeholder(1)}`,
    [since]
  );
  const operational = await previewOperationalRetention(ctx);

  let usersAffected = 0;
  let rowsDeleted = 0;
  try {
    const custom = await ctx.repo.listCustomHistoryRetention();
    const now = Date.now();
    for (const { identity, retentionDays } of custom) {
      const cutoff = now - retentionDays * 86_400_000;
      const rows = await adapter.select(
        `SELECT COUNT(*) AS count FROM search_history WHERE user_id = ${adapter.placeholder(1)} AND created_at < ${adapter.placeholder(2)}`,
        [identity, cutoff]
      );
      const count = Number(rows[0]?.count ?? 0);
      if (count > 0) {
        usersAffected += 1;
        rowsDeleted += count;
      }
    }
    return {
      telemetry: {
        days: telemetryDays,
        healthChecks: Number(health[0]?.count ?? 0),
        llmUsage: Number(usage[0]?.count ?? 0),
      },
      operational,
      userRetention: { usersAffected, rowsDeleted },
    };
  } catch (err) {
    return {
      telemetry: {
        days: telemetryDays,
        healthChecks: Number(health[0]?.count ?? 0),
        llmUsage: Number(usage[0]?.count ?? 0),
      },
      operational,
      userRetention: { error: String((err as Error)?.message ?? "unknown") },
    };
  }
}

/**
 * 执行保留副作用：真实删除超期遥测行与按自定义保留策略过期的搜索历史，并记审计。
 * @param ctx 应用上下文
 * @param payload 保留任务参数
 * @returns 遥测与用户保留执行结果
 */
export async function applyRetentionSideEffects(
  ctx: AppContext,
  payload: DataRetentionPayload
): Promise<Record<string, unknown>> {
  const telemetryDays = Math.max(1, payload.telemetryDays ?? 90);
  const since = Date.now() - telemetryDays * 86_400_000;
  const telemetry = {
    days: telemetryDays,
    healthChecks: await ctx.repo.pruneHealthChecks(since),
    llmUsage: await ctx.repo.pruneLlmUsage(since),
  };
  const operational = await applyOperationalRetention(ctx);

  try {
    const custom = await ctx.repo.listCustomHistoryRetention();
    let usersAffected = 0;
    let rowsDeleted = 0;
    const now = Date.now();
    for (const { identity, retentionDays } of custom) {
      const cutoff = now - retentionDays * 86_400_000;
      const deleted = await ctx.repo.deleteSearchHistoryBefore(identity, cutoff);
      if (deleted > 0) {
        usersAffected += 1;
        rowsDeleted += deleted;
        await ctx.repo.audit({
          actor: "system:data_retention",
          actorKind: "system",
          action: "user.search_history_expired",
          target: identity,
          diff: { retentionDays, deleted },
        }).catch(() => {
          // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
        });
      }
    }
    return { telemetry, operational, userRetention: { usersAffected, rowsDeleted } };
  } catch (err) {
    return { telemetry, operational, userRetention: { error: String((err as Error)?.message ?? "unknown") } };
  }
}

/**
 * 数据保留任务入口：cleanup 带 apply 时拒绝执行（只许 dry-run，真正删除走 CLI）；主阶段与副作用完成后记事件。
 * @param ctx 应用上下文
 * @param payload 保留任务参数
 * @param run 执行句柄（协作式停手）
 */
export async function handleDataRetention(
  ctx: AppContext,
  payload: DataRetentionPayload = {},
  run: JobRunHandle
): Promise<void> {
  if (run.shouldStop()) {
    console.info("[navhub-job] data_retention 执行前已被要求停手，未做任何聚合/清理", { jobId: run.jobId });
    return;
  }
  const mode = payload.mode === "cleanup" ? "cleanup" : "rollup";
  if (mode === "cleanup" && payload.apply === true) {
    throw new Error(
      "cleanup 模式在任务里只允许 dry-run：原样明细的唯一留底是归档文件，而任务没有可靠的归档落点。" +
        "要真正删除请用 CLI：node scripts/data-retention.mjs --apply（先 gzip 归档再删，删完可 --vacuum）。"
    );
  }
  const apply = payload.apply === true;
  // DS-09 灰度：applyScope="telemetry" 只对副作用开真删（超期遥测 +
  // 用户自定义保留删除），主阶段（rollup 删 events 明细、匿名场景/派生
  // 快讯回收）保持 dry-run。真删不可逆：遥测与搜索历史删后无法恢复，
  // 但它们都不是业务原数据（events 明细仍在，待下一步灰度再定）。
  // cleanup 模式的守卫只拦 apply=true；applyScope=telemetry 配 cleanup
  // 也放行，因为主阶段在 cleanup 下本就恒为 dry-run。
  const applySide = apply || payload.applyScope === "telemetry";
  const summary = await runRetentionMainPhase(ctx, payload, apply);
  const sideEffects = applySide
    ? await applyRetentionSideEffects(ctx, payload)
    : await previewRetentionSideEffects(ctx, payload);
  // 落盘口径：applyScope=none 全预演 / telemetry 仅副作用真删 / all 全真删。
  summary.applyScope = apply ? "all" : applySide ? "telemetry" : "none";
  Object.assign(summary, sideEffects);
  if (apply) {
    // 删行只把页放进 freelist，-wal 不回收会持续膨胀（recon-p14 §7）：
    // apply 后做 TRUNCATE checkpoint 把 wal 截回，结果并入 summary 供运维核对。
    // checkpointWal 本身不抛错（失败回 ok:false），失败不阻断任务收尾。
    summary.walCheckpoint = await ctx.repo.checkpointWal("truncate");
  }
  await ctx.repo.recordEvent("data_retention", { meta: summary }).catch(() => {
    // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
  });
}

/**
 * 预览数据保留：强制 dry-run，返回主阶段与副作用预览。
 * @param ctx 应用上下文
 * @param payload 保留任务参数
 * @returns 预览汇总
 */
export async function previewDataRetention(
  ctx: AppContext,
  payload: DataRetentionPayload = {}
): Promise<Record<string, unknown>> {
  // 预览强制全 dry-run：applyScope 也剥掉，免得预览接口被人当成删除入口。
  const preview = { ...payload, apply: false, applyScope: undefined };
  const summary = await runRetentionMainPhase(ctx, preview, false);
  Object.assign(summary, await previewRetentionSideEffects(ctx, preview));
  return summary;
}
