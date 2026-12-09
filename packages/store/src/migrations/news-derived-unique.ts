/**
 * 2026-12-08：快讯派生批次数据库级原子性——补唯一索引（新增迁移，不改既有历史迁移）。
 *
 * 背景（契约文档 §6 附注 1 / 存储评审-快讯栏目-2026-12-07）：原 `insertDerivedNewsBatch`
 * 是「应用层先 COUNT 后插」，两个独立进程并发跑同一批次会都读到 COUNT=0 而重复写批。
 * 本迁移补数据库级强约束，让 `INSERT ... ON CONFLICT DO NOTHING` 具备原子幂等。
 *
 * 唯一索引的键为什么是 `(derived_from, 主站点 site_ids[0])` 而不是裸 `(derived_from)`：
 * `derived_from` 在两种语义下都会出现多行共享同一个值——`recordNewSiteNews`
 * （apps/api/src/news.ts:36）对每个新收录站点都写 `derivedFrom:'new-site'`，同一
 * 值可对应任意多行；因此裸 `(derived_from)` 唯一索引会让第二条 `new-site` 单条写入
 * 直接冲突，破坏既有单条派生管道。批次级幂等由 `(derived_from, 主站点)` 实现：
 * 同批重跑时同一批主站点全部命中唯一索引、整批 conflict；批内每个主站点至多一行，
 * 跨批同站（如不同日的 new-site 批）天然不同键。
 *
 * 双方言不能共用一条表达式唯一索引（架构师 W358 已裁：site_ids 是 JSON TEXT 列）：
 *   - SQLite：`json_extract(site_ids,'$[0]')`；
 *   - PG：`((site_ids::jsonb)->>0)`。
 * 故本迁移按方言分支写，这是仓内既有迁移模式（scene-favorites.ts 同款）。
 * 谓词 `WHERE derived_from IS NOT NULL`：人工行（derived_from IS NULL）互不互斥。
 *
 * 纯索引、无损、可回滚（DROP INDEX IF EXISTS 即回滚）。
 */
import type { Db } from "../driver.ts";

/** SQLite 分支：表达式部分唯一索引 (derived_from, site_ids 首元素)。 */
const UNIQUE_DDL_SQLITE =
  "CREATE UNIQUE INDEX IF NOT EXISTS news_items_derived_uniq " +
  "ON news_items(derived_from, json_extract(site_ids, '$[0]')) " +
  "WHERE derived_from IS NOT NULL";

/** PG 分支：同义 jsonb 表达式部分唯一索引。 */
const UNIQUE_DDL_PG =
  "CREATE UNIQUE INDEX IF NOT EXISTS news_items_derived_uniq " +
  "ON news_items(derived_from, ((site_ids::jsonb)->>0)) " +
  "WHERE derived_from IS NOT NULL";

/**
 * 建 news_items 派生批次唯一索引（幂等 IF NOT EXISTS）。
 * 失败直接抛出：唯一索引未建成时绝不能把版本写成 applied（同仓内迁移纪律）。
 */
export async function migrateNewsDerivedUnique(db: Db): Promise<void> {
  // 连接守卫：先于去重/建索引给出友好错误（测试钉「缺少 pg/sqlite 连接」）
  if (db.dialect === "pg" && !db.pg) throw new Error("缺少 pg 连接");
  if (db.dialect !== "pg" && !db.sqlite) throw new Error("缺少 sqlite 连接");
  // 2026-12-09 加固（全站扫描 P0-9）：建唯一索引前先清理存量重复行。
  // 否则库里已有重复 (derived_from, site_ids[0]) 时 CREATE UNIQUE INDEX 直接失败，
  // 迁移永久红、启动崩溃。去重口径：同键保留 id 最小的一行（created_at 相同则 id 定序）。
  if (db.dialect === "pg") {
    await db.pg!.query(
      `DELETE FROM news_items a USING news_items b
        WHERE a.derived_from IS NOT NULL AND b.derived_from IS NOT NULL
          AND a.derived_from = b.derived_from
          AND (a.site_ids::jsonb->>0) = (b.site_ids::jsonb->>0)
          AND a.ctid > b.ctid`,
    );
  } else {
    await db.sqlite!.exec(
      `DELETE FROM news_items
        WHERE derived_from IS NOT NULL
          AND id NOT IN (
            SELECT MIN(id) FROM news_items
            WHERE derived_from IS NOT NULL
            GROUP BY derived_from, json_extract(site_ids, '$[0]')
          )`,
    );
  }
  if (db.dialect === "pg") {
    if (!db.pg) throw new Error("[news-derived-unique] PG 方言缺少 pg 连接");
    await db.pg.query(UNIQUE_DDL_PG);
    return;
  }
  if (!db.sqlite) throw new Error("[news-derived-unique] SQLite 方言缺少 sqlite 连接");
  db.sqlite.exec(UNIQUE_DDL_SQLITE);
}

/** 回滚：仅删本迁移新建的唯一索引，不触碰任何数据。 */
export async function rollbackNewsDerivedUnique(db: Db): Promise<void> {
  if (db.dialect === "pg") {
    await db.pg?.query("DROP INDEX IF EXISTS news_items_derived_uniq");
    return;
  }
  db.sqlite?.exec("DROP INDEX IF EXISTS news_items_derived_uniq");
}
