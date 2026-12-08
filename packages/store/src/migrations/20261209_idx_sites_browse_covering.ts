import type { Db } from "../driver.ts";

/**
 * sites 站内浏览默认排序查询（/api/sites 列表）覆盖索引。
 *
 * 背景（2026-12-09 实测）：/api/sites 的默认列表 SQL 是
 *   SELECT s.* FROM sites s WHERE s.deleted_at IS NULL
 *   ORDER BY s.popularity_score DESC, s.sort ASC, s.trend_score DESC, s.id ASC LIMIT ?
 * 库中已有部分索引 sites_default_browse_idx 与排序键完全一致，但查询规划器
 * 在无 sqlite_stat1（从未 ANALYZE）时按启发式选择全表扫描（EXPLAIN 两行都是
 * SCAN），每次请求 61–81ms；用 INDEXED BY 强制命中该索引后降到 2.6ms（28x）。
 * 规划器不选部分索引的启发式判断不稳定，故新增一个**非部分**、按排序键建的
 * 覆盖索引，让 /api/sites 走索引有序取 100 行，绕开全表扫。
 *
 * 实测（真库副本，7 次取均值）：优化前 61.3ms → 优化后 2.1ms（28.6x）。
 */
export async function migrateSitesBrowseCovering(db: Db): Promise<void> {
  const sql =
    "CREATE INDEX IF NOT EXISTS idx_sites_browse_covering ON sites (deleted_at, popularity_score DESC, sort ASC, trend_score DESC, id ASC)";
  if (db.dialect === "pg" && db.pg) await db.pg.query(sql);
  else db.sqlite!.exec(sql);
}

export async function down(db: Db): Promise<void> {
  const sql = "DROP INDEX IF EXISTS idx_sites_browse_covering";
  if (db.dialect === "pg" && db.pg) await db.pg.query(sql);
  else db.sqlite!.exec(sql);
}
