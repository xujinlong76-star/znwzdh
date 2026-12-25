/**
 * sites.slug 回填与回滚（2026-12-24 SEO slug 化）。
 * 独立成文件：migrate.ts 受行数棘轮冻结，新迁移实现放 migrations/（同
 * crawl-tasks-indexes / events-replay 先例），migrate.ts 只转出。
 */
import { siteSlugBase } from "@navhub/core";
import { toPgSql } from "../repository/dialect.ts";
import type { DbRow } from "../driver.ts";
import type { MigrationDb } from "../migrate.ts";

async function readRows(db: MigrationDb, sql: string, params: unknown[] = []): Promise<DbRow[]> {
  if (db.dialect !== "pg" && db.sqlite) {
    const raw: unknown = db.sqlite.prepare(sql).all(...params);
    return (raw && typeof (raw as Promise<unknown>).then === "function" ? await raw : raw) as DbRow[];
  }
  if (db.pg) return (await db.pg.query(toPgSql(sql), params)).rows as DbRow[];
  throw new Error("数据迁移需要可用的 SQLite 或 PostgreSQL 连接");
}

async function writeRow(db: MigrationDb, sql: string, params: unknown[]): Promise<void> {
  if (db.dialect !== "pg" && db.sqlite) {
    const raw: unknown = db.sqlite.prepare(sql).run(...params);
    if (raw && typeof (raw as Promise<unknown>).then === "function") await raw;
    return;
  }
  if (!db.pg) throw new Error("数据迁移需要可用的 SQLite 或 PostgreSQL 连接");
  await db.pg.query(toPgSql(sql), params);
}

async function execSql(db: MigrationDb, sqlText: string): Promise<void> {
  if (db.dialect !== "pg" && db.sqlite) {
    const raw: unknown = db.sqlite.exec(sqlText);
    if (raw && typeof (raw as Promise<unknown>).then === "function") await raw;
    return;
  }
  if (!db.pg) throw new Error("数据迁移需要可用的 SQLite 或 PostgreSQL 连接");
  await db.pg.query(sqlText);
}

/**
 * 回填 sites.slug —— 详情 URL 从 UUID 换成可读 slug（2026-12-24 SEO slug 化）。
 *
 * 口径（与 migrateCategorySlugs 同族，差异点名）：
 * - **只填 slug IS NULL 的行**。slug 一旦发布就是 URL 资产，启动期重写已有值
 *   等于把已收录的 /site/{slug} 全部打成 404；改名/改 URL 同样不重写。
 * - **含软删行**：回收站站点恢复后 URL 必须不变，slug 不能被新站抢占；
 *   唯一索引因此覆盖全表（部分索引 WHERE slug IS NOT NULL）。
 * - **全局唯一、确定性消解**：待补行按 created_at ASC, id ASC 扫描，
 *   先到者拿裸 slug，后到者补 -2/-3（同库重跑结果一致）。
 * - **每次启动都跑**（driver openDb）：站点有多个插入路径（快照写回、
 *   插件包、脚本直插），不全走 createSite 的 slug 分配；本函数只扫
 *   slug IS NULL，无待补行时一条索引查询即返回，近似零成本。
 *   版本化迁移 20261224_site_slugs 另行记账（审计 + 回滚登记）。
 * - 唯一索引创建失败（人工改库造出重复 slug）只告警不绑架启动：
 *   可用性优先，getSite 按 slug 查询带确定性排序兜底，重复需人工清理。
 *
 * @returns 本次补齐的行数
 */
async function hasSiteColumn(db: MigrationDb, column: string): Promise<boolean> {
  if (db.dialect !== "pg" && db.sqlite) {
    const cols = await readRows(db, "PRAGMA table_info(sites)");
    return cols.some((c) => String(c.name) === column);
  }
  if (!db.pg) throw new Error("数据迁移需要可用的 SQLite 或 PostgreSQL 连接");
  const rows = await readRows(
    db,
    "SELECT 1 FROM information_schema.columns WHERE table_name = 'sites' AND column_name = ? LIMIT 1",
    [column],
  );
  return rows.length > 0;
}

export async function migrateSiteSlugs(db: MigrationDb): Promise<number> {
  // 旧库（无 title_en 列）启动保护：DDL 只在新建库带 title_en，存量老表
  // 缺该列时直查会抛 "no such column: title_en" 阻断迁移与 openDb（store.test.ts:1134）。
  const hasTitleEn = await hasSiteColumn(db, "title_en");
  const selectSql = hasTitleEn
    ? "SELECT id, title, title_en, url FROM sites WHERE slug IS NULL ORDER BY created_at ASC, id ASC"
    : "SELECT id, title, NULL AS title_en, url FROM sites WHERE slug IS NULL ORDER BY created_at ASC, id ASC";
  const pending = await readRows(db, selectSql);
  let written = 0;
  if (pending.length > 0) {
    const used = new Set<string>(
      (await readRows(db, "SELECT slug FROM sites WHERE slug IS NOT NULL")).map((r) => String(r.slug)),
    );
    for (const row of pending) {
      const base = siteSlugBase({
        title: typeof row.title === "string" ? row.title : "",
        titleEn: typeof row.title_en === "string" ? row.title_en : null,
        url: typeof row.url === "string" ? row.url : "",
      });
      let candidate = base;
      for (let i = 2; used.has(candidate); i += 1) candidate = `${base}-${i}`;
      used.add(candidate);
      await writeRow(db, "UPDATE sites SET slug = ? WHERE id = ? AND slug IS NULL", [candidate, String(row.id)]);
      written += 1;
    }
  }
  try {
    await execSql(db, "CREATE UNIQUE INDEX IF NOT EXISTS sites_slug_idx ON sites(slug) WHERE slug IS NOT NULL");
  } catch (err) {
    console.warn("[migrate] sites_slug_idx 创建失败（存量重复 slug 需人工清理），slug 查询走确定性排序兜底:", err instanceof Error ? err.message : String(err));
  }
  return written;
}

/**
 * 回滚 sites.slug（20261224_site_slugs 的逆操作）：清全部 slug + 摘唯一索引。
 * 列保留——旧代码忽略该列即可运行，删列在 SQLite/PG 都要重写表，不值得。
 * 注意：回滚后下次启动版本化迁移会重新回填（台账注销语义，见
 * rollbackMigration）；真要退回 UUID 形态须先部署旧代码再回滚。
 *
 * @returns 清掉 slug 的行数（近似：回滚前非空行数）
 */
export async function rollbackSiteSlugs(db: MigrationDb): Promise<number> {
  const rows = await readRows(db, "SELECT COUNT(*) AS n FROM sites WHERE slug IS NOT NULL");
  const count = Number(rows[0]?.n ?? 0);
  await execSql(db, "DROP INDEX IF EXISTS sites_slug_idx");
  await writeRow(db, "UPDATE sites SET slug = NULL WHERE slug IS NOT NULL", []);
  return count;
}

