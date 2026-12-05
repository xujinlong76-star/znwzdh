/**
 * 快讯栏目试点（SPEC-NEWS-PILOT-2026-12-04 §2，U2 Schema 已冻结）。
 *
 * 冻结字段（不得增删，要改先报总管）：
 *   id/title/summary/source_url/published_at/tags/status/derived_from/site_ids/created_at/updated_at
 *   + INDEX news_items_published_idx ON (status, published_at DESC)
 * status 复用 scene_submissions 三态 pending/approved/rejected，DEFAULT 'pending'。
 * tags/site_ids 为 JSON 数组列（TEXT），双方言同口径。
 *
 * 保留期（W354 裁定）：只清派生行（derived_from IS NOT NULL）90 天前内容，
 * 人工行（derived_from IS NULL）是产品数据、永不删除——参照 W342 用户行哲学。
 * 清理入口 cleanExpiredDerivedNewsItems 与建表同文件，调度接线归后端批。
 */
import type { Db } from "../driver.ts";

const INDEX_DDL = "CREATE INDEX IF NOT EXISTS news_items_published_idx ON news_items(status, published_at DESC)";

function tableDdl(dialect: string): string {
  const time = dialect === "pg" ? "BIGINT" : "INTEGER";
  return `CREATE TABLE IF NOT EXISTS news_items (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    source_url TEXT,
    published_at ${time} NOT NULL,
    tags TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'pending',
    derived_from TEXT,
    site_ids TEXT NOT NULL DEFAULT '[]',
    created_at ${time} NOT NULL,
    updated_at ${time} NOT NULL
  )`;
}

async function execDdl(db: Db, sql: string): Promise<void> {
  if (db.dialect === "pg") {
    if (!db.pg) throw new Error("[news-items] PG 方言缺少 pg 连接");
    await db.pg.query(sql);
    return;
  }
  if (!db.sqlite) throw new Error("[news-items] SQLite 方言缺少 sqlite 连接");
  db.sqlite.exec(sql);
}

/**
 * 建 news_items 表与发布时间索引（幂等 IF NOT EXISTS）。
 * dryRun=true 时只校验连接与 DDL 可执行性判定（不真正建表）——与仓内
 * dryRun 双态纪律一致：默认不落库，显式 dryRun:false 才建。
 */
export async function migrateNewsItems(db: Db, options: { dryRun?: boolean } = {}): Promise<{ dryRun: boolean; created: boolean }> {
  const dryRun = options.dryRun !== false;
  // 连接校验在 dryRun 下也执行：让「dry-run 能跑通」真实反映方言可用性
  if (db.dialect === "pg" && !db.pg) throw new Error("[news-items] PG 方言缺少 pg 连接");
  if (db.dialect !== "pg" && !db.sqlite) throw new Error("[news-items] SQLite 方言缺少 sqlite 连接");
  if (dryRun) return { dryRun: true, created: false };
  await execDdl(db, tableDdl(db.dialect));
  await execDdl(db, INDEX_DDL);
  return { dryRun: false, created: true };
}

/** 派生行默认保留天数（W354 总管裁定，可配；人工行不受此值影响）。 */
export const DEFAULT_DERIVED_NEWS_TTL_DAYS = 90;

/**
 * 非 approved 派生行的默认数量上限（W359，SPEC §9③ 数量上限半边）。
 *
 * 为什么需要第二道闸：TTL 90 天只管「老」，不管「同质堆积」——C 管道若每天
 * 派生同批站点，90 天内仍可堆进上限量级的重复内容。上限只收 pending/rejected
 * （派生写入直接 approved，但审核退回/后续状态变化会留下非 approved 派生行）；
 * **approved 派生行豁免**：公开列表不因条数上限突然缺条目，它们仍由 90 天 TTL 兜底。
 */
export const DEFAULT_DERIVED_NEWS_MAX_ROWS = 500;
const DAY_MS = 24 * 60 * 60 * 1000;
const CLEAN_BATCH = 200;

export interface NewsCleanupResult {
  dryRun: boolean;
  keepDays: number;
  /** 命中的派生旧行数（dryRun 与实删同口径） */
  matched: number;
  /** 实际删除行数（dryRun 恒 0） */
  deleted: number;
}

/**
 * W354：只清派生快讯（derived_from IS NOT NULL）中超过 TTL 的旧行。
 *
 * 人工行（derived_from IS NULL）是编辑内容/产品数据，**永不删除**——谓词写死
 * `derived_from IS NOT NULL`，不提供任何开关绕开。默认 dryRun=true（W342 同款）。
 * 分批 200 + id 游标推进（dryRun 也能统计全量），DELETE 双保险防并发期间
 * 行被改成人工内容。双方言：? → $n。
 *
 * 复杂度：O(R/D) 批 × O(log N) 主键删（R=命中行、D=批大小、N=表行）；空间 O(D)。
 */
export async function cleanExpiredDerivedNewsItems(
  db: Db,
  options: { keepDays?: number; dryRun?: boolean; now?: number } = {},
): Promise<NewsCleanupResult> {
  const keepDays = Number.isFinite(options.keepDays) && (options.keepDays ?? 0) > 0
    ? Math.trunc(options.keepDays!)
    : DEFAULT_DERIVED_NEWS_TTL_DAYS;
  const dryRun = options.dryRun !== false;
  const cutoff = (options.now ?? Date.now()) - keepDays * DAY_MS;
  const isPg = db.dialect === "pg";
  // 循环外先收窄连接（TS 无法跨 if 分支收窄 db.pg/db.sqlite），也避免每批重复判空
  const pg = isPg ? db.pg : undefined;
  const sqlite = isPg ? undefined : db.sqlite;
  if (isPg && !pg) throw new Error("[news-cleanup] PG 方言缺少 pg 连接");
  if (!isPg && !sqlite) throw new Error("[news-cleanup] SQLite 方言缺少 sqlite 连接");
  const toPg = (sql: string) => sql.replace(/\?/g, (() => { let i = 0; return () => "$" + ++i; })());
  let matched = 0;
  let deleted = 0;
  let lastId = "";

  for (;;) {
    const selectSql =
      "SELECT id FROM news_items WHERE derived_from IS NOT NULL AND published_at < ? AND id > ? ORDER BY id ASC LIMIT ?";
    let ids: string[];
    if (isPg) {
      const res = await pg!.query(toPg(selectSql), [cutoff, lastId, CLEAN_BATCH]);
      ids = (res.rows as Array<{ id: unknown }>).map((r) => String(r.id));
    } else {
      ids = (sqlite!.prepare(selectSql).all(cutoff, lastId, CLEAN_BATCH) as Array<{ id: unknown }>).map((r) => String(r.id));
    }
    if (ids.length === 0) break;
    matched += ids.length;
    lastId = ids[ids.length - 1]!;
    if (!dryRun) {
      const inList = ids.map(() => "?").join(",");
      const deleteSql = `DELETE FROM news_items WHERE id IN (${inList}) AND derived_from IS NOT NULL AND published_at < ?`;
      if (isPg) {
        await pg!.query(toPg(deleteSql), [...ids, cutoff]);
      } else {
        sqlite!.prepare(deleteSql).run(...ids, cutoff);
      }
      deleted += ids.length;
    }
    if (ids.length < CLEAN_BATCH) break;
  }
  return { dryRun, keepDays, matched, deleted };
}

export interface NewsOverflowResult {
  dryRun: boolean;
  maxRows: number;
  /** 非 approved 派生行当前总数（诊断用；dryRun 与实删同口径） */
  total: number;
  /** 超出上限、应清理的行数 = max(0, total - maxRows) */
  matched: number;
  /** 实际删除行数（dryRun 恒 0） */
  deleted: number;
}

/**
 * W359：非 approved 派生快讯的数量上限清理（SPEC §9③ 的「数量上限」半边）。
 *
 * 与 TTL 互补：TTL 管「老」（published_at 超 90 天），本函数管「多」（超出 maxRows 的最老行）。
 * 谓词写死 `derived_from IS NOT NULL AND status <> 'approved'`：
 *   - 人工行（derived_from IS NULL）永不删；
 *   - approved 派生行豁免（公开列表不被条数上限突然抽走），仍由 TTL 兜底。
 * 不提供任何开关绕开这两个条件。
 *
 * 排序 `published_at DESC, id DESC` 保留最新 maxRows 条，从第 maxRows+1 条起删
 * （keyset/offset 混合：因保留段固定，OFFSET maxRows 在删除过程中稳定）。
 * dryRun 不进入删除循环（避免「不删→同一批反复选中」的死循环），直接用 COUNT 得出
 * 与实删同口径的 matched；实删分批 200，DELETE 带同谓词双保险（防并发被改判为 approved）。
 *
 * 复杂度：COUNT O(N)；实删 O(K/D) 批 × O(D log N)（K=超量行、D=200、N=表行）；空间 O(D)。
 * 零 Schema 变更、零新索引（复用主键与既有数据）。
 */
export async function cleanOverflowDerivedNewsItems(
  db: Db,
  options: { maxRows?: number; dryRun?: boolean; now?: number } = {},
): Promise<NewsOverflowResult> {
  const maxRows = Number.isFinite(options.maxRows) && (options.maxRows ?? 0) > 0
    ? Math.trunc(options.maxRows!)
    : DEFAULT_DERIVED_NEWS_MAX_ROWS;
  const dryRun = options.dryRun !== false;
  const isPg = db.dialect === "pg";
  // 循环外收窄连接（同 TTL 实现），避免每批重复判空
  const pg = isPg ? db.pg : undefined;
  const sqlite = isPg ? undefined : db.sqlite;
  if (isPg && !pg) throw new Error("[news-overflow] PG 方言缺少 pg 连接");
  if (!isPg && !sqlite) throw new Error("[news-overflow] SQLite 方言缺少 sqlite 连接");
  const toPg = (sql: string) => sql.replace(/\?/g, (() => { let i = 0; return () => "$" + ++i; })());
  const PREDICATE = "derived_from IS NOT NULL AND status <> 'approved'";

  const countSql = `SELECT COUNT(*) AS c FROM news_items WHERE ${PREDICATE}`;
  const total = isPg
    ? Number(((await pg!.query(countSql)).rows[0] as { c?: number } | undefined)?.c ?? 0)
    : Number((sqlite!.prepare(countSql).get() as { c?: number } | undefined)?.c ?? 0);
  const matched = Math.max(0, total - maxRows);
  if (dryRun || matched === 0) {
    return { dryRun, maxRows, total, matched, deleted: 0 };
  }

  let deleted = 0;
  for (;;) {
    // 保留最新 maxRows 条（published_at DESC, id DESC），从第 maxRows+1 条起取一批
    const selectSql =
      `SELECT id FROM news_items WHERE ${PREDICATE} ORDER BY published_at DESC, id DESC LIMIT ? OFFSET ?`;
    let ids: string[];
    if (isPg) {
      const res = await pg!.query(toPg(selectSql), [CLEAN_BATCH, maxRows]);
      ids = (res.rows as Array<{ id: unknown }>).map((r) => String(r.id));
    } else {
      ids = (sqlite!.prepare(selectSql).all(CLEAN_BATCH, maxRows) as Array<{ id: unknown }>).map((r) => String(r.id));
    }
    if (ids.length === 0) break;
    const inList = ids.map(() => "?").join(",");
    // DELETE 带同谓词双保险：并发期间被改成 approved 的行不会被误删
    const deleteSql = `DELETE FROM news_items WHERE id IN (${inList}) AND ${PREDICATE}`;
    if (isPg) {
      await pg!.query(toPg(deleteSql), [...ids]);
    } else {
      sqlite!.prepare(deleteSql).run(...ids);
    }
    deleted += ids.length;
    if (ids.length < CLEAN_BATCH) break;
  }
  return { dryRun, maxRows, total, matched, deleted };
}
