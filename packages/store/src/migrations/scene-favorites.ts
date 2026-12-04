/**
 * 场景收藏同步（2026-12-04）：把本机 localStorage 收藏升级为账号域数据。
 *
 * 为什么要建表：收藏入口先上本机是权宜（场景只有 24 个），但换设备就丢；
 * 场景数量随 AI 生成/UGC 增长后，收藏必须跟着账号走。
 *
 * 口径：
 * - 以 (identity, scene_id) 为主键，重复收藏幂等，不做软删墓碑（收藏是可重建的
 *   轻数据，直接删行；与站点收藏的同步游标模型不同，这里不做增量水位）。
 * - identity 与站点收藏同口径（canonical userId / anonId），由 BFF 注入签名。
 * - 不存标题/分类：场景清单刷新后标题会变，存 id 即可。
 */
export async function migrateSceneFavorites(db: {
  dialect: string;
  sqlite?: { exec: (sql: string) => void };
  pg?: { query: (sql: string) => Promise<unknown> };
}): Promise<void> {
  const time = db.dialect === "pg" ? "BIGINT" : "INTEGER";
  const stmts = [
    `CREATE TABLE IF NOT EXISTS scene_favorites (
      identity TEXT NOT NULL,
      scene_id TEXT NOT NULL,
      created_at ${time} NOT NULL,
      PRIMARY KEY (identity, scene_id)
    )`,
    "CREATE INDEX IF NOT EXISTS scene_favorites_identity_idx ON scene_favorites(identity, created_at)",
  ];
  for (const sql of stmts) {
    if (db.dialect === "pg" && db.pg) {
      await db.pg.query(sql);
    } else if (db.sqlite) {
      db.sqlite.exec(sql);
    }
  }
}
