/**
 * 分面过滤覆盖索引 + sqlite_stat1 统计刷新守卫（2026-12-25 W884/W896）。
 *
 * 证据来源：W884《SQLite慢查询与索引审计-1225.md》在真库副本上的
 * EXPLAIN QUERY PLAN + warm 实测：
 * - Q14 `SELECT DISTINCT site_id FROM site_facets WHERE facet_key=? AND
 *   facet_value IN (...)`：原 site_facets_key_val_idx(facet_key,facet_value)
 *   需 6353 次回表；补尾列 site_id 后走 COVERING INDEX，warm 12.656→3.863ms。
 * - Q02/Q06：sqlite_stat1 中 site_facets 记 9751 行 vs 实际 21112 行（2.16x），
 *   导致 planner 放弃既有 idx_sites_cat_status；ANALYZE 后 Q02 warm 7.293→0.641ms，
 *   Q06 warm 4.874→0.384ms 且 GROUP BY 临时表消失。
 *
 * 本文件钉住：版本/checksum 注册、双方言 DDL、迁移幂等、统计刷新、
 * 真实 Q14 计划走覆盖索引且结果集等价、以及 ANALYZE 后 Q02/Q06 改走
 * idx_sites_cat_status（不钉字面量类名，断的是计划结构关系）。
 */
import { describe, expect, it } from "vitest";
import { DDL, openDb } from "../src/driver.ts";
import { migrateFacetFilterCoveringIndex } from "../src/migrate.ts";
import { BUILTIN_MIGRATIONS, expectedMigrationChecksum } from "../src/migrations/schema-migrations.ts";

const VERSION = "20261225_facet_filter_cover_analyze";
const INDEX_SQL = "CREATE INDEX IF NOT EXISTS site_facets_key_val_site_idx ON site_facets(facet_key, facet_value, site_id)";

async function seedSites(db: Awaited<ReturnType<typeof openDb>>, count: number, categories = 1) {
  const sqlite = db.sqlite!;
  const ins = sqlite.prepare(
    "INSERT INTO sites (id, url, title, category_id, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1, 1)",
  );
  sqlite.transaction(() => {
    for (let i = 0; i < count; i++) {
      const id = `facet-cover-${i}`;
      ins.run(id, `https://facet-cover-${i}.example.com`, `FacetCover ${i}`, `cat-${i % categories}`);
    }
  })();
}

describe("分面过滤覆盖索引与 ANALYZE 统计刷新", () => {
  it("版本化迁移注册、静态 checksum 与 SQLite/PG 双方言 DDL 在位", () => {
    const entry = BUILTIN_MIGRATIONS.find((m) => m.version === VERSION);
    expect(entry).toBeDefined();
    expect(entry!.checksum).toMatch(/^v\d_/);
    expect(expectedMigrationChecksum(entry!)).toBe(entry!.checksum);
    expect(DDL.sqlite).toContain(INDEX_SQL);
    expect(DDL.pg).toContain(INDEX_SQL);
  });

  it("覆盖索引迁移幂等，且刷新 sqlite_stat1 到真实行数", async () => {
    const db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    try {
      await seedSites(db, 200, 1);
      const sqlite = db.sqlite!;
      sqlite.prepare("INSERT INTO site_facets (site_id, facet_key, facet_value) VALUES (?, ?, ?)")
        .run("facet-cover-0", "access", "cn_direct");
      // 故意写入过期统计，验证 ANALYZE 确实刷新
      sqlite.prepare("INSERT OR REPLACE INTO sqlite_stat1 (tbl, idx, stat) VALUES ('site_facets', 'site_facets_key_val_idx', '1')").run();
      const before = sqlite.prepare("SELECT stat FROM sqlite_stat1 WHERE tbl='site_facets' AND idx='site_facets_key_val_idx'").get() as { stat: string } | undefined;
      expect(before?.stat).toBe("1");

      await expect(migrateFacetFilterCoveringIndex(db)).resolves.toBeUndefined();
      await expect(migrateFacetFilterCoveringIndex(db)).resolves.toBeUndefined();

      const names = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='site_facets'").all() as Array<{ name: string }>;
      expect(names.map((r) => r.name)).toContain("site_facets_key_val_site_idx");
      const after = sqlite.prepare("SELECT stat FROM sqlite_stat1 WHERE tbl='site_facets' AND idx='site_facets_key_val_idx'").get() as { stat: string } | undefined;
      expect(Number(after?.stat.split(" ")[0])).toBeGreaterThanOrEqual(1);
      expect(after?.stat).not.toBe("1");
    } finally {
      await db.close();
    }
  });

  it("Q14 filterSiteIdsByFacets 走覆盖索引且结果集等价", async () => {
    const db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    try {
      await seedSites(db, 3000, 1);
      const sqlite = db.sqlite!;
      const ins = sqlite.prepare("INSERT INTO site_facets (site_id, facet_key, facet_value) VALUES (?, ?, ?)");
      sqlite.transaction(() => {
        for (let i = 0; i < 3000; i++) {
          ins.run(`facet-cover-${i}`, "access", i % 2 ? "cn_direct" : "global");
          ins.run(`facet-cover-${i}`, "pricing", i % 3 ? "free" : "paid");
        }
      })();
      await migrateFacetFilterCoveringIndex(db);
      const sql = "SELECT DISTINCT site_id FROM site_facets WHERE facet_key = ? AND facet_value IN (SELECT value FROM json_each(?))";
      const params = ["access", JSON.stringify(["cn_direct"])];
      const plan = (sqlite.prepare("EXPLAIN QUERY PLAN " + sql).all(...params) as Array<{ detail: string }>)
        .map((r) => r.detail).join("\n");
      expect(plan).toContain("COVERING INDEX site_facets_key_val_site_idx");
      const rows = sqlite.prepare(sql).all(...params) as Array<{ site_id: string }>;
      expect(rows).toHaveLength(1500);
      expect(new Set(rows.map((r) => r.site_id)).size).toBe(1500);
    } finally {
      await db.close();
    }
  });

  it("ANALYZE 后 Q02/Q06 改走既有 idx_sites_cat_status（统计不过期不误导规划器）", async () => {
    const db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    try {
      const sqlite = db.sqlite!;
      // 模拟生产库上已存在的分面分类复合索引（见 W884 真库 sqlite_master）
      sqlite.exec("CREATE INDEX IF NOT EXISTS idx_sites_cat_status ON sites(category_id, status)");
      // 60 个分类分摊 3000 站，单分类 50 行，贴近真库分类选择性
      await seedSites(db, 3000, 60);
      const q02 = "SELECT s.* FROM sites s WHERE s.deleted_at IS NULL AND s.category_id = ? AND s.status = 'active' ORDER BY s.popularity_score DESC, s.sort ASC, s.trend_score DESC, s.id ASC LIMIT ? OFFSET ?";
      const q06 = "SELECT category_id, COUNT(*) AS c FROM sites WHERE category_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL AND status = 'active' AND enabled = ? GROUP BY category_id";
      const planOf = (sql: string, params: unknown[]) =>
        (sqlite.prepare("EXPLAIN QUERY PLAN " + sql).all(...params) as Array<{ detail: string }>)
          .map((r) => r.detail).join("\n");
      await migrateFacetFilterCoveringIndex(db);
      expect(planOf(q02, ["cat-0", 100, 0])).toContain("idx_sites_cat_status");
      const plan06 = planOf(q06, [JSON.stringify(["cat-0"]), 1]);
      expect(plan06).toContain("idx_sites_cat_status");
      expect(plan06).not.toContain("USE TEMP B-TREE FOR GROUP BY");
      const rows = sqlite.prepare(q06).all(JSON.stringify(["cat-0"]), 1) as Array<{ c: number }>;
      expect(rows).toEqual([{ category_id: "cat-0", c: 50 }]);
    } finally {
      await db.close();
    }
  });
});
