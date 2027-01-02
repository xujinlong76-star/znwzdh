interface SceneSqliteRunner {
  exec(sql: string): unknown | PromiseLike<unknown>;
  prepare(sql: string): {
    all(...params: unknown[]): unknown | PromiseLike<unknown>;
    run(...params: unknown[]): unknown | PromiseLike<unknown>;
  };
}

interface ScenePgRunner {
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
}

interface SceneDb {
  dialect: string;
  sqlite?: SceneSqliteRunner;
  pg?: ScenePgRunner;
}

type SceneRow = Record<string, unknown>;

function isRecord(value: unknown): value is SceneRow {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

function rowsFromUnknown(value: unknown): SceneRow[] {
  if (!Array.isArray(value) || !value.every(isRecord)) {
    throw new TypeError("数据库查询未返回对象行数组");
  }
  return value;
}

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
export async function migrateSceneGenerated(db: SceneDb): Promise<void> {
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
      const result = db.sqlite.exec(sql);
      if (isThenable(result)) await result;
    }
  }
}

/** 匿名行默认保留天数（总管定的保守默认；可配，仅缩小/放大窗口，不影响用户行）。 */
export const DEFAULT_ANONYMOUS_SCENE_TTL_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
/** 分批删除：避免长事务锁库（与 retention.ts 的「小批量删除」同款思路）。 */
const CLEAN_BATCH = 200;

export interface SceneGeneratedCleanupResult {
  dryRun: boolean;
  keepDays: number;
  /** 命中的匿名旧行数（dryRun 与实删同口径） */
  matched: number;
  /** 实际删除行数（dryRun 恒 0） */
  deleted: number;
}

/**
 * W342：只清匿名生成场景（created_by IS NULL）中超过 TTL 的旧行。
 *
 * 用户行（created_by 非空）是产品数据，**永不删除**——谓词写死 `created_by IS NULL`，
 * 不提供任何开关绕开。默认 dryRun=true：只统计不删，与 retention.ts 的默认口径一致。
 *
 * 影响窗口：匿名分享链 `/api/scenes/g/:id` 在 TTL（默认 30 天）后返回 404；
 * 这是设计接受的窗口，兼容策略（是否留哈希映射）由总管裁定，本函数不实现映射。
 *
 * 复杂度：O(R/D) 批 × O(log N) 主键删除（R=命中行数、D=批大小、N=表行数）；
 * 空间 O(D) 每批只取 id 列表。
 */
export async function cleanExpiredAnonymousGeneratedScenes(
  db: SceneDb,
  options: { keepDays?: number; dryRun?: boolean; now?: number } = {},
): Promise<SceneGeneratedCleanupResult> {
  const keepDays = Number.isFinite(options.keepDays) && (options.keepDays ?? 0) > 0
    ? Math.trunc(options.keepDays!)
    : DEFAULT_ANONYMOUS_SCENE_TTL_DAYS;
  const dryRun = options.dryRun !== false;
  const cutoff = (options.now ?? Date.now()) - keepDays * DAY_MS;
  const isPg = db.dialect === "pg";
// 把 ? 占位符按顺序换成 PG 的 $1..$n
  const toPg = (sql: string) => sql.replace(/\?/g, (() => { let i = 0; return () => "$" + ++i; })());
  let matched = 0;
  let deleted = 0;
  let lastId = ""; // 游标：ORDER BY id 单调，dryRun 与实删都靠它推进，不会重复选中同一批

  for (;;) {
    const selectSql =
      "SELECT id FROM scene_generated WHERE created_by IS NULL AND created_at < ? AND id > ? ORDER BY id ASC LIMIT ?";
    let ids: string[];
    if (isPg) {
      if (!db.pg) throw new Error("[scene-cleanup] PG 方言缺少 pg 连接");
      const res = await db.pg.query(toPg(selectSql), [cutoff, lastId, CLEAN_BATCH]);
      ids = rowsFromUnknown(res.rows).map((r) => String(r.id));
    } else {
      if (!db.sqlite) throw new Error("[scene-cleanup] SQLite 方言缺少 sqlite 连接");
      const raw = db.sqlite.prepare(selectSql).all(cutoff, lastId, CLEAN_BATCH);
      ids = rowsFromUnknown(isThenable(raw) ? await raw : raw).map((r) => String(r.id));
    }
    if (ids.length === 0) break;
    matched += ids.length;
    lastId = ids[ids.length - 1]!;
    if (!dryRun) {
      const inList = ids.map(() => "?").join(",");
      const deleteSql = `DELETE FROM scene_generated WHERE id IN (${inList}) AND created_by IS NULL AND created_at < ?`;
      if (isPg) {
        if (!db.pg) throw new Error("[scene-cleanup] PG 方言缺少 pg 连接");
        await db.pg.query(toPg(deleteSql), [...ids, cutoff]);
      } else {
        // better-sqlite3 的 exec() 不接受绑定参数，必须用 prepare().run()
        if (!db.sqlite) throw new Error("[scene-cleanup] SQLite 方言缺少 sqlite 连接");
        const result = db.sqlite.prepare(deleteSql).run(...ids, cutoff);
        if (isThenable(result)) await result;
      }
      deleted += ids.length;
    }
    if (ids.length < CLEAN_BATCH) break;
  }
  return { dryRun, keepDays, matched, deleted };
}
