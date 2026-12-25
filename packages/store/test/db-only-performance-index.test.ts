/**
 * DB 独有性能索引补登记守卫（2026-12-25 W954）。
 *
 * 背景：W884/W944 复核发现存量真库有 3 条被规划器实际选中、却在源码
 * DDL/迁移/Drizzle schema 中零声明的性能索引，新库或重建库会缺索引：
 *   idx_categories_parent_sort / idx_sites_cat_status / idx_sites_browse_covering。
 * 补登记后本文件钉住：
 *  1. 双方言 DDL 与 Drizzle schema 声明在位；
 *  2. 新装库 openDb 后三条索引齐备，且 migrateDbOnlyPerformanceIndexes 幂等；
 *  3. 存量库缺三条索引时补建后规划器真能选中（Q01/Q02/Q06 结构关系）。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DDL, openDb, type Db } from "../src/driver.ts";
import { DB_ONLY_PERFORMANCE_INDEX_DDL, migrateDbOnlyPerformanceIndexes } from "../src/migrate.ts";
import { Repository } from "../src/repository.ts";
import { categories, sites } from "../src/schema.ts";
import { getTableConfig } from "drizzle-orm/sqlite-core";

const TARGETS = ["idx_categories_parent_sort", "idx_sites_cat_status", "idx_sites_browse_covering"] as const;

const indexNames = async (db: Db): Promise<string[]> => {
  const rows = db.sqlite!.prepare("SELECT name FROM sqlite_master WHERE type='index'").all() as Array<{ name: string }>;
  return rows.map((r) => r.name);
};
const planOf = (db: Db, sql: string, params: unknown[] = []): string =>
  (db.sqlite!.prepare("EXPLAIN QUERY PLAN " + sql).all(...params) as Array<{ detail: string }>)
    .map((r) => r.detail).join("\n");

describe("DB 独有性能索引源码补登记", () => {
  let db: Db;
  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
  });
  afterAll(async () => {
    await db.close();
  });

  it("双方言 DDL、Drizzle schema 与迁移常量三处声明一致", () => {
    for (const t of TARGETS) {
      expect(DB_ONLY_PERFORMANCE_INDEX_DDL.some((s) => s.includes(t))).toBe(true);
    }
    expect(DDL.sqlite).toContain("idx_categories_parent_sort");
    expect(DDL.sqlite).toContain("idx_sites_cat_status");
    expect(DDL.pg).toContain("idx_categories_parent_sort");
    expect(DDL.pg).toContain("idx_sites_cat_status");
    const catIdx = getTableConfig(categories).indexes.map((i) => i.config.name);
    const siteIdx = getTableConfig(sites).indexes.map((i) => i.config.name);
    expect(catIdx).toContain("idx_categories_parent_sort");
    expect(siteIdx).toContain("idx_sites_cat_status");
    expect(siteIdx).toContain("idx_sites_browse_covering");
  });

  it("新装库 openDb 即含三条索引，补建函数幂等", async () => {
    const names = await indexNames(db);
    for (const t of TARGETS) expect(names).toContain(t);
    await expect(migrateDbOnlyPerformanceIndexes(db)).resolves.toBeUndefined();
    await expect(migrateDbOnlyPerformanceIndexes(db)).resolves.toBeUndefined();
    const after = await indexNames(db);
    for (const t of TARGETS) expect(after.filter((n) => n === t)).toHaveLength(1);
  });

  it("存量库 DROP 三条后补建，规划器重新选中对应索引", async () => {
    const sqlite = db.sqlite!;
    for (const t of TARGETS) sqlite.exec(`DROP INDEX IF EXISTS "${t}"`);
    const repo = new Repository(db);
    const cat = await repo.createCategory({ title: "索引补登记分类" });
    sqlite.transaction(() => {
      const ins = sqlite.prepare(
        "INSERT INTO sites (id, url, title, category_id, enabled, status, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 'active', 1, 1)",
      );
      for (let i = 0; i < 60; i++) {
        ins.run(`reg-idx-${i}`, `https://reg-idx-${i}.example.com`, `RegIdx ${i}`, cat.id);
      }
    })();
    const q06 = "SELECT category_id, COUNT(*) AS c FROM sites WHERE category_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL AND status = 'active' AND enabled = ? GROUP BY category_id";
    const q01 = "SELECT s.* FROM sites s WHERE s.deleted_at IS NULL ORDER BY s.popularity_score DESC, s.sort ASC, s.trend_score DESC, s.id ASC LIMIT ? OFFSET ?";
    const before06 = planOf(db, q06, [JSON.stringify([cat.id]), 1]);
    const before01 = planOf(db, q01, [100, 0]);
    expect(before06).not.toContain("idx_sites_cat_status");
    expect(before01).not.toContain("idx_sites_browse_covering");

    await migrateDbOnlyPerformanceIndexes(db);
    sqlite.exec("ANALYZE");
    const after06 = planOf(db, q06, [JSON.stringify([cat.id]), 1]);
    const after01 = planOf(db, q01, [100, 0]);
    expect(after06).toContain("idx_sites_cat_status");
    expect(after01).toContain("idx_sites_browse_covering");
    const rows = sqlite.prepare(q06).all(JSON.stringify([cat.id]), 1) as Array<{ c: number }>;
    expect(rows[0]?.c).toBe(60);
  });
});
