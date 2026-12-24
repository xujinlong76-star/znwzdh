/**
 * 短剧统一快照刷新任务（drama_unified_refresh）。
 *
 * 职责：每天跑一轮（DEFAULT_CRON_SCHEDULES intervalMs 86_400_000，
 * 与 drama_calendar_refresh / drama_rankings_refresh 同频），把两路
 * DB 快照（开播日历 + 真榜单）经视图层组装、与热门剧静态文件一起
 * 走统一清洗管线（drama/adapt.ts，唯一清洗源），原子写出
 * dramas.unified.json 供 GET /api/drama/unified 下发。上游两任务
 * 成功落快照后还会链式入队本任务（enqueueJobIfAbsent 去重），
 * 不依赖同 tick 的偶然顺序。
 *
 * 背景（M1）：此前统一快照只有手工 CLI 能重生成，DB 快照每日更新
 * 却喂不到页面，/drama 数据停在 2026-11-30。本任务补上这条管线。
 *
 * 失败口径：
 *  - 数据日期口径：snapshotDate = 两路 fetchedAt 较旧者的上海日期
 *    （数据日期），generatedAt 才是生成时刻；陈旧数据不冒充今日快照。
 *  - 单边归零/快照缺失/featured 读取失败时，只要现有统一快照还有
 *    条目就拒绝落盘（单边归零同样是数据回退）；无现有文件时单边
 *    可用也先产出（好过整页为空），双空才拒绝。
 *  - 拒绝落盘时记事件后抛错，走任务重试退避（上游刷新或链式入队
 *    后下一轮即可成功），而不是记 done 等 24 小时。
 *  - 停机信号只记事件返回，不抛错（停机不是失败）。
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { AppContext } from "../../context.ts";
import type { JobRunHandle } from "../../jobs.ts";
import {
  buildDramaCalendarView,
  DRAMA_CALENDAR_SNAPSHOT_KEY,
  shanghaiDateKey,
  YUYUE_SOURCE_NAME,
  YUYUE_URL,
  type DramaCalendarSnapshot,
} from "../../drama/calendar.ts";
import {
  buildDramaRankingsView,
  DRAMA_RANKINGS_SNAPSHOT_KEY,
  RANKING_LISTS,
  type DramaRankingsSnapshot,
} from "../../drama/ranking-lists.ts";
import { loadDramaFeaturedForCheck } from "../../drama/featured.ts";
import { buildRawInputs } from "../../drama/raw-inputs.ts";
import { adaptAndCleanDramas } from "../../drama/adapt.ts";
import {
  resolveDramaUnifiedOutputPath,
  resolveDramaUnifiedReadPaths,
} from "../../drama/unified-path.ts";

export interface DramaUnifiedDeps {
  now?: () => number;
  /** 执行句柄：停机/取消时不写统一快照 */
  run?: JobRunHandle;
  /** 输出路径覆盖（测试注入）；缺省走 unified-path 解析 */
  outputPath?: string;
  /** 热门剧文件路径覆盖（测试注入）；缺省走 featured.ts 解析 */
  featuredPath?: string;
  /** 现有好文件候选覆盖（测试注入）；缺省为输出路径 + 读侧候选 */
  readPaths?: string[];
  /** 单边缺失时等待上游的轮询上限 ms（测试注入 0 关闭）；缺省 40s */
  pollWaitMs?: number;
  /** 睡眠注入（测试用） */
  sleep?: (ms: number) => Promise<void>;
}

export interface DramaUnifiedSummary {
  ok: boolean;
  /** 数据日期：两路 fetchedAt 较旧者的上海日期（不是生成日） */
  snapshotDate?: string;
  /** 生成时刻（ISO） */
  generatedAt?: string;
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

/** 读现有统一快照的条目数与数据日期；缺失/损坏返回 null（按无好文件处理）。 */
function readExistingUnified(filePath: string): { total: number; snapshotDate: string | null } | null {
  if (!existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as {
      snapshotDate?: unknown;
      items?: unknown;
    };
    if (!Array.isArray(parsed.items)) return null;
    return {
      total: parsed.items.length,
      snapshotDate: typeof parsed.snapshotDate === "string" ? parsed.snapshotDate : null,
    };
  } catch {
    return null;
  }
}

/**
 * 「现有好文件」按读侧口径判定：输出文件与仓库基线任一在服务
 * （条目数 > 0）即算有好文件——新卷上输出缺失而基线在服务时，
 * 单边首写不得以退化快照遮蔽基线（N3）。
 */
function readExistingUnifiedAny(
  candidates: string[],
): { total: number; snapshotDate: string | null } | null {
  for (const candidate of candidates) {
    const found = readExistingUnified(candidate);
    if (found && found.total > 0) return found;
  }
  return null;
}

/**
 * 榜单数据时刻：顶层 fetchedAt 在全部榜单抓取失败时仍推进到 now，
 * 不能当数据日期用；取有条目榜单的 lastOkAt 最小值（失败榜单的
 * lastOkAt 停在上次成功时刻），无可用榜单时回退顶层 fetchedAt（N2）。
 */
function rankingsDataAt(snapshot: DramaRankingsSnapshot | null): number | null {
  if (!snapshot) return null;
  const okAts = Object.values(snapshot.lists)
    .filter((list) => list.entries.length > 0)
    .map((list) => list.lastOkAt ?? list.fetchedAt)
    .filter((v): v is number => typeof v === "number" && v > 0);
  return okAts.length > 0 ? Math.min(...okAts) : snapshot.fetchedAt;
}

/**
 * 短剧统一快照刷新：由 DB 快照 + 热门剧重生成 dramas.unified.json。
 * @param ctx 应用上下文
 * @param deps.now 可注入的时钟，outputPath/featuredPath 可注入的路径（测试用）
 * @returns 本轮摘要；数据未就绪/单边归零时记事件后抛错（走任务重试）
 */
export async function handleDramaUnifiedRefresh(
  ctx: AppContext,
  deps: DramaUnifiedDeps = {},
): Promise<DramaUnifiedSummary> {
  const now = (deps.now ?? Date.now)();
  const outputPath =
    deps.outputPath ?? resolveDramaUnifiedOutputPath(ctx.config.sqlitePath);
  let summary: DramaUnifiedSummary;
  let failure: Error | null = null;
  try {
    if (deps.run?.shouldStop()) {
      summary = { ok: false, outputPath, error: "停机中止，未生成统一快照" };
      await recordSummary(ctx, summary);
      return summary;
    }
    const readInputs = async () => {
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
      const missingSides: string[] = [];
      if (rawCounts.charts === 0) missingSides.push("榜单");
      // 日历「在场」按快照条目判定，不按 14 天窗口内计数：条目全在
      // 窗口外（远期开播）时窗口计数为 0，但日历并未缺失，不应连带
      // 冻结榜单更新。
      if (!calendarSnapshot || calendarSnapshot.entries.length === 0) missingSides.push("日历");
      return { calendarSnapshot, rankingsSnapshot, featured, raw, rawCounts, missingSides };
    };
    let inputs = await readInputs();
    // 上游同 tick 刷新可能只差几十秒：单边缺失时先短轮询等上游落快照，
    // 避免重试耗尽后给管理员发假警报（N8）；超时仍缺失才抛错走重试。
    const pollWaitMs = deps.pollWaitMs ?? 40_000;
    const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    let waitedMs = 0;
    while (inputs.missingSides.length > 0 && waitedMs < pollWaitMs && !deps.run?.shouldStop()) {
      await sleep(5_000);
      waitedMs += 5_000;
      inputs = await readInputs();
    }
    const { calendarSnapshot, rankingsSnapshot, featured, raw, rawCounts, missingSides } = inputs;
    const existing = readExistingUnifiedAny(
      deps.readPaths ?? [outputPath, ...resolveDramaUnifiedReadPaths(ctx.config.sqlitePath)],
    );
    const hasGoodExisting = (existing?.total ?? 0) > 0;
    if (rawCounts.charts + rawCounts.calendar === 0) {
      throw new Error("短剧快照尚未就绪（榜单与日历均无可用条目），保留现有统一快照");
    }
    if (hasGoodExisting && missingSides.length > 0) {
      throw new Error(
        `单边快照缺失（${missingSides.join("、")}无可用条目），保留现有统一快照，等待上游刷新后重试`,
      );
    }
    if (hasGoodExisting && featured.error) {
      throw new Error(`热门剧文件读取失败（${featured.error}），保留现有统一快照`);
    }
    // 数据日期 = 两路数据时刻的较旧者；榜单侧取 per-list lastOkAt
    // 最小值（顶层 fetchedAt 全失败时仍推进，不能当数据日期，N2）。
    // 任一路缺失时取另一路（无好文件时的单边首产）。
    const rankingsAt = rankingsDataAt(rankingsSnapshot);
    const fetchedAts = [calendarSnapshot?.fetchedAt, rankingsAt].filter(
      (v): v is number => typeof v === "number" && v > 0,
    );
    if (fetchedAts.length === 0) {
      throw new Error("短剧快照尚未就绪（两路快照均无可用数据时刻），保留现有统一快照");
    }
    const dataDate = shanghaiDateKey(Math.min(...fetchedAts));
    // 日期倒退守卫只认合法日期：畸形 snapshotDate（如 9999-99-99/abc）
    // 字符串比较恒大于本轮日期会永久阻断全部轮次（N8）；畸形按无日期处理。
    const existingDateValid =
      !!existing?.snapshotDate &&
      /^\d{4}-\d{2}-\d{2}$/.test(existing.snapshotDate) &&
      Number.isFinite(Date.parse(existing.snapshotDate));
    if (existingDateValid && existing!.snapshotDate! > dataDate) {
      throw new Error(
        `快照数据日期倒退（现有 ${existing.snapshotDate} > 本轮 ${dataDate}），保留现有统一快照`,
      );
    }
    const { dramas } = adaptAndCleanDramas({
      charts: raw.charts,
      calendar: raw.calendarPayload,
      hot: raw.hot,
      todayISO: shanghaiDateKey(now),
    });
    if (dramas.length === 0) {
      throw new Error("短剧快照尚未就绪（清洗后无可用条目），保留现有统一快照");
    }
    // 非零塌陷守卫：现有快照条目骤降过半多半是上游解析退化，
    // 拒绝覆盖好文件（F2 残留：200→1 条此前无守卫）。
    // 陈旧逃生口（R6）：现有快照数据日期已落后本轮 ≥7 天时放行——
    // 上游真缩量（数据源下线/开播聚集过期）不应被永久阻断，
    // 陈旧好文件不如新鲜的缩量快照。
    // 现有快照无日期或日期畸形时无法证明其新鲜度，按陈旧处理放行，
    // 避免遗留/损坏文件永久阻断真缩量（S7）；畸形日期也不得绕过守卫。
    const existingMs = existing?.snapshotDate ? Date.parse(existing.snapshotDate) : NaN;
    const dataMs = Date.parse(dataDate);
    const existingStaleDays =
      existing && (!Number.isFinite(existingMs) || !Number.isFinite(dataMs))
        ? Number.POSITIVE_INFINITY
        : existing && dataMs > existingMs
          ? Math.round((dataMs - existingMs) / 86_400_000)
          : 0;
    if (
      existing &&
      existing.total >= 20 &&
      dramas.length < existing.total * 0.5 &&
      existingStaleDays < 7
    ) {
      throw new Error(
        `统一快照条目塌陷（现有 ${existing.total} → 本轮 ${dramas.length}），保留现有统一快照`,
      );
    }
    if (deps.run?.shouldStop()) {
      summary = { ok: false, outputPath, error: "停机中止，未生成统一快照" };
      await recordSummary(ctx, summary);
      return summary;
    }
    const generatedAt = new Date(now).toISOString();
    writeJsonAtomic(outputPath, {
      snapshotDate: dataDate,
      generatedAt,
      calendarFetchedAt: calendarSnapshot?.fetchedAt ?? null,
      rankingsFetchedAt: rankingsAt,
      total: dramas.length,
      items: dramas,
      // 来源标注（PR1）：恰 4 条，name=sourceName、顺序
      // rebo→reso→shoucang→calendar，引现有常量零新字面量；
      // 前端据此渲染可见来源，旧快照无此字段时前端回落常量。
      sources: [
        ...RANKING_LISTS.map((config) => ({
          kind: "rankings" as const,
          name: config.sourceName,
          url: config.url,
        })),
        { kind: "calendar" as const, name: YUYUE_SOURCE_NAME, url: YUYUE_URL },
      ],
    });
    summary = {
      ok: true,
      snapshotDate: dataDate,
      generatedAt,
      total: dramas.length,
      rawCounts,
      outputPath,
      calendarFetchedAt: calendarSnapshot?.fetchedAt ?? null,
      rankingsFetchedAt: rankingsAt,
      featuredCount: featured.dramas.length,
      ...(featured.error ? { featuredError: featured.error } : {}),
    };
  } catch (error) {
    failure = error instanceof Error ? error : new Error(String(error));
    summary = { ok: false, outputPath, error: failure.message };
  }
  await recordSummary(ctx, summary);
  // 数据未就绪/单边缺失抛错走任务重试退避：上游同 tick 刷新完成后
  // 下一轮重试即可成功，而不是记 done 干等 24 小时（F3）。
  if (failure) throw failure;
  return summary;
}

async function recordSummary(ctx: AppContext, summary: DramaUnifiedSummary): Promise<void> {
  await ctx.repo
    .recordEvent("drama_unified_refresh", { meta: summary })
    .catch(() => {
      // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
    });
}
