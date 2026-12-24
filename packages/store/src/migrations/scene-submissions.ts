/**
 * 场景包 UGC 投稿（2026-12-04，P2 增长项）。
 *
 * 背景：场景页此前只有编辑维护的 24 个包，用户遇到没被覆盖的事只能自己拼
 * 网站清单，站方拿不到任何结构化的需求信号。本表先做最小闭环：
 * 用户提交「标题 + 一句话说明 + 步骤名」，落库并计入投稿经验（+200/条）。
 *
 * 口径纪律：
 * - 只存投稿文本与归属身份，不存站点 id / URL：站点由编辑复核后另行配置，
 *   避免用户输入被直接当成召回源（越权写入内容面）。
 * - 身份可为匿名（anonId）；P1-3 起匿名行随身份合并迁移（合并只发生在
 *   同一浏览器匿名身份并入其登录账号时，投稿记回本人名下，不会记到别人头上），
 *   策略见 data-inventory.ts 的 sceneSubmissions 域。
 * - 不写审核状态机：status 只有 pending/approved/rejected，默认 pending；
 *   前端只展示「已提交、待复核」，不承诺一定上线。
 */
export async function migrateSceneSubmissions(db: {
  dialect: string;
  sqlite?: { exec: (sql: string) => void };
  pg?: { query: (sql: string) => Promise<unknown> };
}): Promise<void> {
  const time = db.dialect === "pg" ? "BIGINT" : "INTEGER";
  const stmts = [
    `CREATE TABLE IF NOT EXISTS scene_submissions (
      id TEXT PRIMARY KEY,
      identity TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      steps TEXT NOT NULL DEFAULT '[]',
      scene_id TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      xp_awarded ${time} NOT NULL DEFAULT 0,
      created_at ${time} NOT NULL
    )`,
    "CREATE INDEX IF NOT EXISTS scene_submissions_identity_idx ON scene_submissions(identity, created_at)",
    "CREATE INDEX IF NOT EXISTS scene_submissions_scene_idx ON scene_submissions(scene_id)",
  ];
  for (const sql of stmts) {
    if (db.dialect === "pg" && db.pg) {
      await db.pg.query(sql);
    } else if (db.sqlite) {
      db.sqlite.exec(sql);
    }
  }
}
