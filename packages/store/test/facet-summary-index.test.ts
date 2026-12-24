/**
 * 分面汇总慢查询索引守卫（2026-12-24 治慢 A 步）。
 *
 * 背景：生产 2 核/1.7G，listFacetsSummary 主查询
 *   SELECT LOWER(sf.facet_key), LOWER(sf.facet_value), COUNT(DISTINCT s.id)
 *     FROM site_facets sf JOIN sites s ON s.id = sf.site_id
 *    WHERE s.deleted_at IS NULL AND s.enabled = 1
 *    GROUP BY LOWER(sf.facet_key), LOWER(sf.facet_value)
 * 实测约 1410ms。根因两处：
 *  1. GROUP BY 带 LOWER() 表达式，现有 site_facets_key_val_idx(facet_key,
 *     facet_value) 对不上键序，planner 只能全表扫 site_facets + 临时
 *     B-tree 做 GROUP BY（合成 8000 站/42092 分面行 EXPLAIN 实证）；
 *  2. JOIN sites 按主键回宽表行（metadata 等大列）逐行判 deleted/enabled，
 *     42092 次随机回表。
 * 修法（加索引 + 无过滤时 CROSS JOIN 连接序栅栏，结果集逐字等价）：
 *  - site_facets_lower_key_val_site_idx(LOWER(facet_key), LOWER(facet_value), site_id)
 *    表达式覆盖索引：GROUP BY 键序与索引一致，顺序扫免临时 B-tree；
 *  - sites_elig_cover_idx(id, deleted_at, enabled, category_id) 覆盖索引：
 *    JOIN 资格判定（含 categoryId 过滤）只读索引、不回宽表；
 *  - 仅加索引不够：真实 schema 下 planner 仍从 sites_patrol_idx 驱动、
 *    不选新索引（合成量级 EXPLAIN 实证），无类目/标签过滤时用
 *    CROSS JOIN 强制 site_facets 先行（有过滤时 sites 驱动本就快，
 *    不加栅栏）。
 * 本文件钉住：索引建得上、planner 真的选上、迁移幂等、且含存量大写
 * 分面行/禁用/软删/未标注桶时汇总计数不变（等价性）。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";

const indexNames = async (repo: Repository, table: string): Promise<string[]> => {
  const rows = await repo.raw(
    "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ?",
    [table],
  );
  return rows.map((r) => String(r.name));
};

const planDetail = async (repo: Repository, sql: string): Promise<string> => {
  const rows = await repo.raw("EXPLAIN QUERY PLAN " + sql);
  return rows.map((r) => String(r.detail ?? "")).join("\n");
};

describe("分面汇总慢查询覆盖索引", () => {
  let db: Db;
  let repo: Repository;

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
  });

  afterAll(async () => {
    await db.close();
  });

  it("两条覆盖索引建得上，且迁移可重复执行（幂等）", async () => {
    expect(await indexNames(repo, "site_facets")).toContain(
      "site_facets_lower_key_val_site_idx",
    );
    expect(await indexNames(repo, "sites")).toContain("sites_elig_cover_idx");

    const { migrateFacetSummaryIndexes } = await import("../src/migrate.ts");
    await expect(migrateFacetSummaryIndexes(db)).resolves.toBeUndefined();
    await expect(migrateFacetSummaryIndexes(db)).resolves.toBeUndefined();
    expect(await indexNames(repo, "site_facets")).toContain(
      "site_facets_lower_key_val_site_idx",
    );
    expect(await indexNames(repo, "sites")).toContain("sites_elig_cover_idx");
  });

  it("listFacetsSummary 主查询走两条覆盖索引，不再临时 B-tree 做 GROUP BY", async () => {
    const cat = await repo.createCategory({ title: "分面索引回归分类" });
    // planner 选型依赖量级：几十行时它宁可从 sites 巡检索引驱动，
    // 生产量级（数千站/数万分面行）才选表达式索引——按量级种数据，
    // 否则守卫测的是小表选型、不是慢查询的真实计划。
    const sqlite = db.sqlite!;
    const insSite = sqlite.prepare(
      "INSERT INTO sites (id, url, title, category_id, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1, 1)",
    );
    const insFacet = sqlite.prepare(
      "INSERT INTO site_facets (site_id, facet_key, facet_value) VALUES (?, ?, ?)",
    );
    sqlite.transaction(() => {
      for (let i = 0; i < 3000; i++) {
        const id = `facet-idx-${i}`;
        insSite.run(id, `https://facet-idx-${i}.example.com`, `FacetIdx ${i}`, cat.id);
        insFacet.run(id, "pricing", i % 2 ? "free" : "paid");
        insFacet.run(id, "platform", "web");
        insFacet.run(id, "scene", i % 3 ? "dev" : "ai");
        insFacet.run(id, "language", "zh");
      }
    })();
    await repo.raw("ANALYZE").catch(() => undefined);
    // 捕获 listFacetsSummary 真实发出的主查询再 EXPLAIN——守卫绑真实
    // SQL，不绑手抄副本（查询改形而守卫不红是最坏的假绿）。
    const captured: string[] = [];
    const origRaw = repo.raw.bind(repo);
    repo.raw = (async (sqlText: string, params?: unknown[]) => {
      captured.push(sqlText);
      return origRaw(sqlText, params);
    }) as typeof repo.raw;
    try {
      await repo.listFacetsSummary();
    } finally {
      repo.raw = origRaw;
    }
    const mainSql = captured.find(
      (s) => s.includes("GROUP BY LOWER(sf.facet_key), LOWER(sf.facet_value)"),
    );
    expect(mainSql).toBeDefined();
    const detail = await planDetail(repo, mainSql!);
    expect(detail).toContain("site_facets_lower_key_val_site_idx");
    expect(detail).toContain("sites_elig_cover_idx");
    expect(detail).not.toContain("USE TEMP B-TREE FOR GROUP BY");
  });

  it("等价性：存量大写分面行、禁用、软删、未标注桶计数不变", async () => {
    const cat = await repo.createCategory({ title: "分面等价分类" });
    const a = await repo.createSite({
      url: "https://example.com/facet-eq-a",
      title: "FacetEq A",
      categoryId: cat.id,
      facets: { pricing: ["free"] },
    });
    const b = await repo.createSite({
      url: "https://example.com/facet-eq-b",
      title: "FacetEq B",
      categoryId: cat.id,
    });
    const disabled = await repo.createSite({
      url: "https://example.com/facet-eq-disabled",
      title: "FacetEq Disabled",
      categoryId: cat.id,
      facets: { pricing: ["free"] },
    });
    const deleted = await repo.createSite({
      url: "https://example.com/facet-eq-deleted",
      title: "FacetEq Deleted",
      categoryId: cat.id,
      facets: { pricing: ["paid"] },
    });
    // 存量大写行（写侧现已归一小写，但老库可能残留）：与小写同站同值，
    // COUNT(DISTINCT) 下只能算一次——这正是不能把 DISTINCT 改 COUNT(*) 的原因。
    await repo.run(
      "INSERT INTO site_facets (site_id, facet_key, facet_value) VALUES (?, 'PRICING', 'FREE')",
      [a.id],
    );
    await repo.run(
      "INSERT INTO site_facets (site_id, facet_key, facet_value) VALUES (?, 'Pricing', 'Paid')",
      [b.id],
    );
    await repo.run("UPDATE sites SET enabled = 0 WHERE id = ?", [disabled.id]);
    await repo.run("UPDATE sites SET deleted_at = 1 WHERE id = ?", [deleted.id]);

    const summary = await repo.listFacetsSummary({ categoryId: cat.id });
    const pricing = summary.find((f) => f.key === "pricing")!;
    // eligible 只有 a、b 两站：free=1（a，大写行不重复计）、paid=1（b 大写行归一）
    expect(pricing.options.find((o) => o.value === "free")?.count).toBe(1);
    expect(pricing.options.find((o) => o.value === "paid")?.count).toBe(1);
    expect(pricing.options.find((o) => o.value === "__missing")?.count).toBe(0);
  });
});
