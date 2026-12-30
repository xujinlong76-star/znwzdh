/**
 * 场景收藏（账号域）——SQLite/PG 双方言最小实现。
 *
 * 只做 list/add/remove 三条路径；不做同步水位与软删：收藏是轻量可重建数据，
 * 直接删行即可（与站点收藏的墓碑/游标模型刻意不同，别把两套语义混用）。
 */
import type { Repository } from "@navhub/store";

/**
 * 单身份场景收藏上限：静态场景包只有 24+ 个，200 已是 8 倍余量，
 * 足够容纳将来收藏已保存的生成场景；没有上限时登录身份可按限流
 * 240/min 持续注入垃圾行，且 GET/POST/DELETE 全量回传列表随行数
 * 无界放大。存量超限行不自动删（用户数据），上限只约束新增。
 */
export const MAX_SCENE_FAVORITES_PER_IDENTITY = 200;

type SqliteLike = {
  prepare: (sql: string) => { run: (...args: unknown[]) => unknown; all: (...args: unknown[]) => unknown[] };
};

// 取仓库的 SQLite 句柄；非 SQLite 方言返回 null
function sqliteOf(repo: Repository): SqliteLike | null {
  const db = repo.db as unknown as { dialect?: string; sqlite?: SqliteLike };
  return db.dialect === "sqlite" && db.sqlite ? db.sqlite : null;
}

/**
 * 列出某身份收藏的场景 id：按收藏时间倒序。
 * @param repo 仓库
 * @param identity 用户身份
 * @returns 场景 id 列表
 */
export async function listSceneFavorites(repo: Repository, identity: string): Promise<string[]> {
  const sqlite = sqliteOf(repo);
  if (sqlite) {
    const rows = sqlite
      .prepare("SELECT scene_id FROM scene_favorites WHERE identity = ? ORDER BY created_at DESC, scene_id ASC")
      .all(identity) as Array<{ scene_id?: string }>;
    return rows.map((r) => String(r.scene_id ?? "")).filter(Boolean);
  }
  const db = repo.db as unknown as {
    dialect?: string;
    pg?: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> };
  };
  if (db.dialect === "pg" && db.pg) {
    const res = await db.pg.query(
      "SELECT scene_id FROM scene_favorites WHERE identity = $1 ORDER BY created_at DESC, scene_id ASC",
      [identity],
    );
    return res.rows.map((r) => String(r.scene_id ?? "")).filter(Boolean);
  }
  return [];
}

/**
 * 收藏场景：created_at 用同身份最大值 +1 保证严格递增，已收藏时静默跳过。
 * 已达单身份上限且该场景未收藏时不落库并返回 false（调用方回 400）；
 * 已收藏的幂等重加不受上限影响。计数与插入非同一原子语句，并发连点
 * 理论上可小幅越界——上限是防滥用边界而非精确不变量，限流已兜底。
 * @param repo 仓库
 * @param identity 用户身份
 * @param sceneId 场景 id
 * @returns 是否已收藏（含此前已收藏）；因上限被拒时为 false
 */
export async function addSceneFavorite(repo: Repository, identity: string, sceneId: string): Promise<boolean> {
  const existing = await listSceneFavorites(repo, identity);
  if (existing.includes(sceneId)) return true;
  if (existing.length >= MAX_SCENE_FAVORITES_PER_IDENTITY) return false;
  const now = Date.now();
  const sqlite = sqliteOf(repo);
  if (sqlite) {
    // created_at 既做时间戳也做同身份内的插入序：同一毫秒内连点两次收藏，
    // 单靠 Date.now() 会得到相同值，DESC 排序退化成按 scene_id 字母序，
    // 「最近收藏」顺序就乱了。用单条 SQL 取该身份当前最大值 +1，原子地
    // 保证每次新增都严格大于上一条（并发插入也只会得到两个不同值）。
    sqlite
      .prepare(
        `INSERT INTO scene_favorites (identity, scene_id, created_at)
         VALUES (?, ?, MAX(?, COALESCE((SELECT MAX(created_at) FROM scene_favorites WHERE identity = ?), 0) + 1))
         ON CONFLICT DO NOTHING`,
      )
      .run(identity, sceneId, now, identity);
    return true;
  }
  const db = repo.db as unknown as {
    dialect?: string;
    pg?: { query: (sql: string, params?: unknown[]) => Promise<unknown> };
  };
  if (db.dialect === "pg" && db.pg) {
    await db.pg.query(
      `INSERT INTO scene_favorites (identity, scene_id, created_at)
       VALUES ($1, $2, GREATEST($3, COALESCE((SELECT MAX(created_at) FROM scene_favorites WHERE identity = $1), 0) + 1))
       ON CONFLICT (identity, scene_id) DO NOTHING`,
      [identity, sceneId, now],
    );
    return true;
  }
  // 未知方言：没落库就不谎报已收藏，调用方按上限被拒同口径回 400
  return false;
}

/**
 * 取消收藏场景：直接删行，无同步水位与软删。
 * @param repo 仓库
 * @param identity 用户身份
 * @param sceneId 场景 id
 */
export async function removeSceneFavorite(repo: Repository, identity: string, sceneId: string): Promise<void> {
  const sqlite = sqliteOf(repo);
  if (sqlite) {
    sqlite.prepare("DELETE FROM scene_favorites WHERE identity = ? AND scene_id = ?").run(identity, sceneId);
    return;
  }
  const db = repo.db as unknown as {
    dialect?: string;
    pg?: { query: (sql: string, params?: unknown[]) => Promise<unknown> };
  };
  if (db.dialect === "pg" && db.pg) {
    await db.pg.query("DELETE FROM scene_favorites WHERE identity = $1 AND scene_id = $2", [identity, sceneId]);
  }
}
