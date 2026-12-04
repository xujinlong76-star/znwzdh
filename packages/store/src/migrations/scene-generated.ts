/**
 * AI 生成场景包的持久化（2026-12-04）。
 *
 * 为什么需要：生成结果原先只在进程内 Map 缓存 10 分钟，刷新即丢、也无法分享。
 * 落库后给每个生成清单一个稳定 id（/scenes/g/{id}），站点仍在打开时按当时的
 * 检索词重新召回——存的是「步骤 + 检索词」而不是站点快照，避免把过期链接
 * 当成永久推荐。
 *
 * 口径：只存用户提交的一句话与模型拆出的步骤；不存站点 id/URL。
 */
export async function migrateSceneGenerated(db: {
  dialect: string;
  sqlite?: { exec: (sql: string) => void };
  pg?: { query: (sql: string) => Promise<unknown> };
}): Promise<void> {
  const time = db.dialect === "pg" ? "BIGINT" : "INTEGER";
  const stmts = [
    `CREATE TABLE IF NOT EXISTS scene_generated (
      id TEXT PRIMARY KEY,
      query TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      steps TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'local',
      created_by TEXT,
      created_at ${time} NOT NULL
    )`,
    "CREATE INDEX IF NOT EXISTS scene_generated_created_idx ON scene_generated(created_at)",
  ];
  for (const sql of stmts) {
    if (db.dialect === "pg" && db.pg) {
      await db.pg.query(sql);
    } else if (db.sqlite) {
      db.sqlite.exec(sql);
    }
  }
}
