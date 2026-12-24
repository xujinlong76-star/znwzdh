import type { Repository } from "../repository.ts";
import type {
  DailyBriefRecord,
  HotlistEntryRecord,
  HotlistSourceRecord,
} from "./records.ts";
import { rowToDailyBrief, rowToHotlistEntry, rowToHotlistSource } from "./dialect.ts";

/**
 * 全网热榜缓存 + 每日简报的仓储层。
 *
 * 口径：
 * - 热榜只存标题 + 链接 + 热度值（各源口径不同，只并列展示、绝不跨源混算）
 *   + 来源侧摘要原文（现阶段仅知乎官方接口返回 Summary，属来源字段、
 *   不是爬来的正文），不存正文、不存图片；每源整表替换（一次抓取 = 一份完整榜单），
 *   抓取失败时**不动**已有条目，只把源状态标 failed —— 前端据此展示
 *   「上次成功缓存 + 已过期」而不是拿空榜冒充实时。
 * - 简报按天一行（date 主键），生成即落库，读时直接取缓存，
 *   不在请求路径上现算；个性化部分（在追提醒）不进这张表，按用户现算。
 */

/**
 * 标题/hotLabel 码点上限（写入纵深，线137 brief §1C）：与采集层
 * apps/api/src/hotlist/sources.ts 同名常量各一份，数值由 parity 守卫
 * 钉住防漂移（G6）。任一写入路径绕过 finish() 时这里再截一次；
 * summary 不截（口径待点选，不预设）。
 */
export const HOTLIST_TITLE_MAX_CODEPOINTS = 200;
export const HOTLIST_LABEL_MAX_CODEPOINTS = 32;

function truncateHotText(s: string, maxCodePoints: number): string {
  const normalized = s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const points = Array.from(normalized);
  if (points.length <= maxCodePoints) return normalized;
  return `${points.slice(0, maxCodePoints).join("")}…`;
}

/**
 * 一次成功抓取后整表替换该源的条目，并把源状态置 ok。
 *
 * 缩水守卫（F2-10）：部分解析成功（条目骤减）此前整表替换标 ok，
 * 好榜被半截榜覆盖。存量 ≥10 条且新榜 <50% 时抛错，调用方标
 * failed 保留旧榜；空榜同理。单调守卫：fetchedAt 早于现 last_ok_at
 * 的并发旧刷新直接跳过，不覆盖新榜。返回是否真正落盘。
 */
export async function replaceHotlistSource(
  repo: Repository,
  source: string,
  items: Array<Omit<HotlistEntryRecord, "source" | "fetchedAt">>,
  fetchedAt: number,
): Promise<boolean> {
  if (items.length === 0) {
    throw new Error(`热榜源 ${source} 解析出 0 条，拒绝整表替换`);
  }
  let applied = false;
  await repo.withTransaction(async () => {
    const existing = (await repo.raw(
      "SELECT status, last_ok_at, item_count FROM hotlist_sources WHERE source = ? LIMIT 1",
      [source],
    ))[0];
    const existingCount = Number(existing?.item_count ?? 0);
    const lastOkAt = existing?.last_ok_at == null ? null : Number(existing.last_ok_at);
    if (lastOkAt !== null && fetchedAt < lastOkAt) return;
    if (existingCount >= 10 && items.length < existingCount * 0.5) {
      throw new Error(
        `热榜源 ${source} 条目缩水 ${existingCount}→${items.length}（<50%），疑似部分解析，保留旧榜`,
      );
    }
    applied = true;
    await repo.run("DELETE FROM hotlist_entries WHERE source = ?", [source]);
    for (const item of items) {
      await repo.run(
        `INSERT INTO hotlist_entries (source, rank, title, url, hot_value, hot_label, summary, fetched_at)
         VALUES (?,?,?,?,?,?,?,?)`,
        [
          source,
          item.rank,
          truncateHotText(item.title, HOTLIST_TITLE_MAX_CODEPOINTS),
          item.url,
          item.hotValue,
          item.hotLabel ? truncateHotText(item.hotLabel, HOTLIST_LABEL_MAX_CODEPOINTS) || null : null,
          item.summary ?? null,
          fetchedAt,
        ],
      );
    }
    await repo.run(
      `INSERT INTO hotlist_sources (source, status, last_ok_at, last_attempt_at, last_error, item_count)
       VALUES (?, 'ok', ?, ?, NULL, ?)
       ON CONFLICT(source) DO UPDATE SET
         status = 'ok', last_ok_at = excluded.last_ok_at,
         last_attempt_at = excluded.last_attempt_at, last_error = NULL,
         item_count = excluded.item_count`,
      [source, fetchedAt, fetchedAt, items.length],
    );
  });
  return applied;
}

/** 抓取失败：条目原样保留（降级读缓存），只更新源状态与失败原因 */
export async function markHotlistSourceFailed(
  repo: Repository,
  source: string,
  error: string,
  attemptedAt: number,
): Promise<void> {
  await repo.run(
    `INSERT INTO hotlist_sources (source, status, last_ok_at, last_attempt_at, last_error, item_count)
     VALUES (?, 'failed', NULL, ?, ?, 0)
     ON CONFLICT(source) DO UPDATE SET
       status = 'failed', last_attempt_at = excluded.last_attempt_at,
       last_error = excluded.last_error
     WHERE excluded.last_attempt_at >= hotlist_sources.last_attempt_at`,
    [source, attemptedAt, error.slice(0, 500)],
  );
}

// 列全部热榜源状态（按源名排序）
export async function listHotlistSources(repo: Repository): Promise<HotlistSourceRecord[]> {
  const rows = await repo.raw("SELECT * FROM hotlist_sources ORDER BY source ASC");
  return rows.map(rowToHotlistSource);
}

// 列某源的热榜条目（按 rank 升序）
export async function listHotlistEntries(repo: Repository, source: string): Promise<HotlistEntryRecord[]> {
  const rows = await repo.raw(
    "SELECT * FROM hotlist_entries WHERE source = ? ORDER BY rank ASC",
    [source],
  );
  return rows.map(rowToHotlistEntry);
}

/** 全部源的条目一次取回（按源分组在调用方做），供热榜页与简报组版共用 */
export async function listAllHotlistEntries(repo: Repository): Promise<HotlistEntryRecord[]> {
  const rows = await repo.raw("SELECT * FROM hotlist_entries ORDER BY source ASC, rank ASC");
  return rows.map(rowToHotlistEntry);
}

// 保存 / 更新当日简报（按 date UPSERT，单调守卫 F2-09）：并发组版
// 时旧 generatedAt 不得覆盖新版（此前无守卫，先完成的新版会被后
// 落盘的旧版倒退覆盖）。
export async function upsertDailyBrief(repo: Repository, brief: DailyBriefRecord): Promise<void> {
  await repo.run(
    `INSERT INTO daily_briefs (date, generated_at, opening, opening_mode, payload)
     VALUES (?,?,?,?,?)
     ON CONFLICT(date) DO UPDATE SET
       generated_at = excluded.generated_at, opening = excluded.opening,
       opening_mode = excluded.opening_mode, payload = excluded.payload
     WHERE excluded.generated_at >= daily_briefs.generated_at`,
    [brief.date, brief.generatedAt, brief.opening, brief.openingMode, brief.payload],
  );
}

// 取某日简报；没有返回 null
export async function getDailyBrief(repo: Repository, date: string): Promise<DailyBriefRecord | null> {
  const row = (await repo.raw("SELECT * FROM daily_briefs WHERE date = ? LIMIT 1", [date]))[0];
  return row ? rowToDailyBrief(row) : null;
}

/**
 * 历史简报列表：按 date DESC 分页，date 游标严格早于 beforeDate（不含当日）。
 * 契约 R3：本函数只读 daily_briefs 表，绝不查 hotlist_entries（那张表只有当前快照、无跨日历史）。
 * limit 由调用方按契约截断并多取 1 条判 hasMore；本层按原值 LIMIT。
 */
export async function listDailyBriefs(
  repo: Repository,
  opts: { limit: number; beforeDate?: string | undefined },
): Promise<DailyBriefRecord[]> {
  const limit = Math.max(1, Math.floor(opts.limit));
  if (opts.beforeDate) {
    const rows = await repo.raw(
      "SELECT * FROM daily_briefs WHERE date < ? ORDER BY date DESC LIMIT ?",
      [opts.beforeDate, limit],
    );
    return rows.map((row) => rowToDailyBrief(row));
  }
  const rows = await repo.raw(
    "SELECT * FROM daily_briefs ORDER BY date DESC LIMIT ?",
    [limit],
  );
  return rows.map((row) => rowToDailyBrief(row));
}

/** 最近一份简报（今天还没生成时，前端拿它并如实标注日期，不冒充今日） */
export async function getLatestDailyBrief(repo: Repository): Promise<DailyBriefRecord | null> {
  const row = (await repo.raw("SELECT * FROM daily_briefs ORDER BY date DESC LIMIT 1"))[0];
  return row ? rowToDailyBrief(row) : null;
}
