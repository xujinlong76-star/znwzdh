/**
 * 无用功能整删（2026-12-11，William 批准）：删表与删种子合集。
 *
 * 范围：
 * - news_items（快讯栏目 #37）：表与索引一并删除。部署前须先跑
 *   export-news-items.mjs 导出存档（见 verify-logs/delete-useless-1211/news-backup/），
 *   本迁移不做数据搬迁——快讯内容随功能一并退役，导出文件即回滚凭据。
 * - exam_follows（考试关注 #34）：表与索引一并删除。考试关注是同步型轻数据
 *   （客户端本机仍有 localStorage 副本），服务端行随功能退役删除；
 *   用户数据导出包里已不再包含 examFollows 域。
 * - exam-sprint 合集（考试专区配套种子合集）：删除合集行与其站位行。
 *   合集站位只是指向站点的引用，站点本身不受影响。
 *
 * 双方言同口径：DROP TABLE IF EXISTS 对不存在的表是 no-op，
 * 新库（从未建过这些表）与存量库都可安全执行；重复执行（force 重跑）同样无害。
 * 顺序：先删合集站位再删合集（collection_items 引用 collections），
 * 删表无外键依赖（两表均无入站 FK）。
 */
import type { Db } from "../driver.ts";

async function execSql(db: Db, sql: string): Promise<void> {
  if (db.dialect === "pg") {
    if (!db.pg) throw new Error("[drop-useless-20261211] PG 方言缺少 pg 连接");
    await db.pg.query(sql);
    return;
  }
  if (!db.sqlite) throw new Error("[drop-useless-20261211] SQLite 方言缺少 sqlite 连接");
  db.sqlite.exec(sql);
}

/** 快讯表存在性探测（删表前留痕用：迁移日志可据此区分「真删了表」与「本就没有」）。 */
async function tableExists(db: Db, table: string): Promise<boolean> {
  if (db.dialect === "pg") {
    if (!db.pg) throw new Error("[drop-useless-20261211] PG 方言缺少 pg 连接");
    const res = await db.pg.query("SELECT to_regclass($1) AS t", [`public.${table}`]);
    const row = res.rows[0] as { t: string | null } | undefined;
    return Boolean(row?.t);
  }
  if (!db.sqlite) throw new Error("[drop-useless-20261211] SQLite 方言缺少 sqlite 连接");
  const row = db.sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table) as { name?: string } | undefined;
  return Boolean(row?.name);
}

export interface DropUseless20261211Result {
  newsItemsDropped: boolean;
  examFollowsDropped: boolean;
  examSprintCollectionDeleted: boolean;
}

/**
 * 执行 20261211 无用功能删表迁移。幂等：表/合集不存在时对应项为 false、不抛错。
 */
export async function dropUseless20261211(db: Db): Promise<DropUseless20261211Result> {
  const newsItemsDropped = await tableExists(db, "news_items");
  await execSql(db, "DROP TABLE IF EXISTS news_items");

  const examFollowsDropped = await tableExists(db, "exam_follows");
  await execSql(db, "DROP TABLE IF EXISTS exam_follows");

  // exam-sprint 合集：先删站位行再删合集行。collections 表在所有部署都存在
  // （driver DDL 建），但仍按存在性守卫，避免极端裸库下整迁移失败。
  let examSprintCollectionDeleted = false;
  if (await tableExists(db, "collections")) {
    if (await tableExists(db, "collection_items")) {
      await execSql(
        db,
        "DELETE FROM collection_items WHERE collection_id IN (SELECT id FROM collections WHERE slug = 'exam-sprint')",
      );
    }
    if (db.dialect === "pg") {
      const res = await db.pg!.query("DELETE FROM collections WHERE slug = 'exam-sprint'");
      examSprintCollectionDeleted = Number(res.rowCount ?? 0) > 0;
    } else {
      const info = db.sqlite!.prepare("DELETE FROM collections WHERE slug = 'exam-sprint'").run() as { changes?: number };
      examSprintCollectionDeleted = (info.changes ?? 0) > 0;
    }
  }

  return { newsItemsDropped, examFollowsDropped, examSprintCollectionDeleted };
}
