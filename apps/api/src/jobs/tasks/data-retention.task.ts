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
  runRetention,
  runRollup,
  cleanExpiredAnonymousGeneratedScenes,
  cleanExpiredDerivedNewsItems,
  cleanOverflowDerivedNewsItems,
  type RetentionAdapter,
} from "@navhub/store";
import type { AppContext } from "../../context.ts";
import type { DataRetentionPayload, JobRunHandle } from "../../jobs.ts";
import { CACHE_STORE_KEY_PREFIX } from "../../cache-store.ts";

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
  // W355/W354：派生快讯（derived_from 非空，90 天）同款 apply 驱动回收；
  // 人工快讯永不删除。预览与 cleanup 任务（apply=false）只统计不删。
  const derivedNews = await cleanExpiredDerivedNewsItems(ctx.db, { dryRun: !apply });
  // W359：非 approved 派生快讯的数量上限（默认 500）——TTL 管「老」，这里管「多」；
  // approved 派生行豁免（公开列表不被上限抽走），仍由上面的 90 天 TTL 兜底。
  const derivedNewsOverflow = await cleanOverflowDerivedNewsItems(ctx.db, { dryRun: !apply });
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
      derivedNews,
      derivedNewsOverflow,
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
    derivedNews,
    derivedNewsOverflow,
    reason: "cleanup 在任务里只做 dry-run，真正删除请用 CLI",
    scanned: res.tables.reduce((sum, table) => sum + table.scanned, 0),
    truncated: res.tables.map((table) => table.truncated),
  };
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
  const expiredCacheRows = await ctx.repo
    .countExpiredSystemStates(CACHE_STORE_KEY_PREFIX, Date.now())
    .catch(() => 0);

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
      ephemeralCache: { expiredRows: expiredCacheRows },
      userRetention: { usersAffected, rowsDeleted },
    };
  } catch (err) {
    return {
      telemetry: {
        days: telemetryDays,
        healthChecks: Number(health[0]?.count ?? 0),
        llmUsage: Number(usage[0]?.count ?? 0),
      },
      ephemeralCache: { expiredRows: expiredCacheRows },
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
  // Wave 1 §1.1：定时清扫 DbKvCacheStore 写入 system_states 的过期 cache:v1:* 限流桶与临时缓存，防表无限膨胀
  const ephemeralCache = {
    prunedRows: await ctx.repo
      .pruneExpiredSystemStates(CACHE_STORE_KEY_PREFIX, Date.now())
      .catch(() => 0),
  };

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
    return { telemetry, ephemeralCache, userRetention: { usersAffected, rowsDeleted } };
  } catch (err) {
    return { telemetry, ephemeralCache, userRetention: { error: String((err as Error)?.message ?? "unknown") } };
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
  const summary = await runRetentionMainPhase(ctx, payload, apply);
  const sideEffects = apply
    ? await applyRetentionSideEffects(ctx, payload)
    : await previewRetentionSideEffects(ctx, payload);
  Object.assign(summary, sideEffects);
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
  const preview = { ...payload, apply: false };
  const summary = await runRetentionMainPhase(ctx, preview, false);
  Object.assign(summary, await previewRetentionSideEffects(ctx, preview));
  return summary;
}
