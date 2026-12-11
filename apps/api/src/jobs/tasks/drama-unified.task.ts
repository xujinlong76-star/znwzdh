/**
 * 短剧统一快照刷新任务（drama_unified_refresh）。
 *
 * 职责：每天跑一轮（DEFAULT_CRON_SCHEDULES intervalMs 86_400_000，
 * 与 drama_calendar_refresh / drama_rankings_refresh 同频），把两路
 * DB 快照（开播日历 + 真榜单）经视图层组装、与热门剧静态文件一起
 * 走统一清洗管线（drama/adapt.ts，唯一清洗源），原子写出
 * dramas.unified.json 供 GET /api/drama/unified 下发。
 *
 * 背景（M1）：此前统一快照只有手工 CLI 能重生成，DB 快照每日更新
 * 却喂不到页面，/drama 数据停在 2026-11-30。本任务补上这条管线。
 *
 * 失败口径（与 drama_calendar_refresh 一致）：榜单与日历均无可用
 * 条目、停机信号或写盘失败时只记事件、保留现有统一快照，绝不写
 * 空文件覆盖好数据；本任务永不抛错——失败本身就是要记录的状态。
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { AppContext } from "../../context.ts";
import type { JobRunHandle } from "../../jobs.ts";
import {
  buildDramaCalendarView,
  DRAMA_CALENDAR_SNAPSHOT_KEY,
  shanghaiDateKey,
  type DramaCalendarSnapshot,
} from "../../drama/calendar.ts";
import {
  buildDramaRankingsView,
  DRAMA_RANKINGS_SNAPSHOT_KEY,
  type DramaRankingsSnapshot,
} from "../../drama/ranking-lists.ts";
import { loadDramaFeaturedForCheck } from "../../drama/featured.ts";
import { buildRawInputs } from "../../drama/raw-inputs.ts";
import { adaptAndCleanDramas } from "../../drama/adapt.ts";
import { resolveDramaUnifiedOutputPath } from "../../drama/unified-path.ts";

export interface DramaUnifiedDeps {
  now?: () => number;
  /** 执行句柄：停机/取消时不写统一快照 */
  run?: JobRunHandle;
  /** 输出路径覆盖（测试注入）；缺省走 unified-path 解析 */
  outputPath?: string;
  /** 热门剧文件路径覆盖（测试注入）；缺省走 featured.ts 解析 */
  featuredPath?: string;
}

export interface DramaUnifiedSummary {
  ok: boolean;
  snapshotDate?: string;
  total?: number;
  rawCounts?: { charts: number; calendar: number; hot: number };
  outputPath?: string;
  calendarFetchedAt?: number | null;
  rankingsFetchedAt?: number | null;
  featuredCount?: number;
  featuredError?: string;
  error?: string;
}

async function loadSnapshot<T>(ctx: AppContext, key: string): Promise<T | null> {
  try {
    return await ctx.repo.getSystemState<T>(key);
  } catch {
    return null;
  }
}

/** 原子写 JSON：先写同目录临时文件再 rename，读侧永远看到完整文件。 */
function writeJsonAtomic(filePath: string, payload: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`;
  try {
    writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    renameSync(tmpPath, filePath);
  } catch (error) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // 临时文件清理尽力而为，不掩盖原始写盘错误。
    }
    throw error;
  }
}

/**
 * 短剧统一快照刷新：由 DB 快照 + 热门剧重生成 dramas.unified.json。
 * @param ctx 应用上下文
 * @param deps.now 可注入的时钟，outputPath/featuredPath 可注入的路径（测试用）
 * @returns 本轮摘要（snapshotDate、条目数、三路原始计数与错误）
 */
export async function handleDramaUnifiedRefresh(
  ctx: AppContext,
  deps: DramaUnifiedDeps = {},
): Promise<DramaUnifiedSummary> {
  const now = (deps.now ?? Date.now)();
  const outputPath =
    deps.outputPath ?? resolveDramaUnifiedOutputPath(ctx.config.sqlitePath);
  let summary: DramaUnifiedSummary;
  try {
    if (deps.run?.shouldStop()) {
      throw new Error("停机中止，未生成统一快照");
    }
    const calendarSnapshot = await loadSnapshot<DramaCalendarSnapshot>(
      ctx,
      DRAMA_CALENDAR_SNAPSHOT_KEY,
    );
    const rankingsSnapshot = await loadSnapshot<DramaRankingsSnapshot>(
      ctx,
      DRAMA_RANKINGS_SNAPSHOT_KEY,
    );
    const featured = loadDramaFeaturedForCheck(
      deps.featuredPath ? { featuredPath: deps.featuredPath } : {},
    );
    const raw = buildRawInputs(
      buildDramaRankingsView(rankingsSnapshot),
      buildDramaCalendarView(calendarSnapshot, now),
      { dramas: featured.dramas },
    );
    const calendarRawCount =
      (raw.calendarPayload.upcoming?.length ?? 0) +
      (raw.calendarPayload.rescheduled?.length ?? 0) +
      (raw.calendarPayload.justLaunched?.length ?? 0);
    const rawCounts = {
      charts: raw.charts.length,
      calendar: calendarRawCount,
      hot: raw.hot.length,
    };
    if (rawCounts.charts + rawCounts.calendar === 0) {
      throw new Error("短剧快照尚未就绪（榜单与日历均无可用条目），保留现有统一快照");
    }
    const snapshotDate = shanghaiDateKey(now);
    const { dramas } = adaptAndCleanDramas({
      charts: raw.charts,
      calendar: raw.calendarPayload,
      hot: raw.hot,
      todayISO: snapshotDate,
    });
    if (dramas.length === 0) {
      throw new Error("短剧快照尚未就绪（清洗后无可用条目），保留现有统一快照");
    }
    if (deps.run?.shouldStop()) {
      throw new Error("停机中止，未生成统一快照");
    }
    writeJsonAtomic(outputPath, {
      snapshotDate,
      total: dramas.length,
      items: dramas,
    });
    summary = {
      ok: true,
      snapshotDate,
      total: dramas.length,
      rawCounts,
      outputPath,
      calendarFetchedAt: calendarSnapshot?.fetchedAt ?? null,
      rankingsFetchedAt: rankingsSnapshot?.fetchedAt ?? null,
      featuredCount: featured.dramas.length,
      ...(featured.error ? { featuredError: featured.error } : {}),
    };
  } catch (error) {
    summary = {
      ok: false,
      outputPath,
      error: error instanceof Error ? error.message : String(error),
    };
  }
  await ctx.repo
    .recordEvent("drama_unified_refresh", { meta: summary })
    .catch(() => {
      // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
    });
  return summary;
}
