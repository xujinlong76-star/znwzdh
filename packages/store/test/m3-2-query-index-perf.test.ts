import { getTableConfig, SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DDL, openDb, type Db } from "../src/driver.ts";
import { BUILTIN_MIGRATIONS, runVersionedMigrations } from "../src/migrations/schema-migrations.ts";
import { Repository } from "../src/repository.ts";
import { rowToSite } from "../src/repository/dialect.ts";
import { sites } from "../src/schema.ts";

let db: Db;
let repo: Repository;

beforeAll(async () => {
  db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
  repo = new Repository(db);
});
afterAll(async () => db.close());

// 只捕获被测调用，EXPLAIN 使用原绑定值，避免把手写的等价 SQL 当作线上计划。
async function capture<T>(action: () => Promise<T>) {
  const spy = vi.spyOn(repo, "raw");
  try {
    return { result: await action(), calls: spy.mock.calls.slice() };
  } finally {
    spy.mockRestore();
  }
}

async function plan(sql: string, params: unknown[] = []) {
  const rows = await repo.raw("EXPLAIN QUERY PLAN " + sql, params);
  return rows.map((r) => r.detail).join(" | ");
}

describe("M3-2 榜单批量装配", () => {
  beforeAll(async () => {
    const categoryId = (await repo.createCategory({ title: "榜单" })).id;
    for (const [id, trend, visits, popularity, sort, created, status, enabled, deleted] of [
      ["a", 2, 1, 40, 1, 1, "active", 1, null],
      ["b", 2, 1, 40, 1, 3, "active", 1, null],
      ["c", 2, 1, 60, 2, 3, "active", 1, null],
      ["d", 2, 2, 10, 2, 2, "active", 1, null],
      ["e", 3, 0, 10, 0, 1, "active", 1, null],
      ["f", 2, 1, 40, 0, 1, "active", 1, null],
      ["broken", 9, 9, 99, 0, 9, "broken", 1, null],
      ["pending", 9, 9, 99, 0, 9, "pending", 1, null],
      ["disabled", 9, 9, 99, 0, 9, "active", 0, null],
      ["deleted", 9, 9, 99, 0, 9, "active", 1, 1],
    ] as const) {
      await repo.run(`INSERT INTO sites (id, title, url, category_id, trend_score, visit_count, popularity_score,
        sort, created_at, updated_at, status, enabled, deleted_at) VALUES (?,?,?,?,?,?,?,?,?,1,?,?,?)`,
      [id, id, `https://${id}.example.org`, categoryId, trend, visits, popularity, sort, created, status, enabled, deleted]);
    }
    await repo.setSiteTags("c", ["zulu", "alpha"]);
    await repo.setSiteFacets("c", { pricing: ["free"], language: ["zh", "en"] });
    await repo.setSiteFacets("d", { scene: ["dev", "efficiency"] });
  });

  it.each([
    ["hotSites", "s.trend_score DESC, s.visit_count DESC, s.popularity_score DESC, s.sort ASC, s.id ASC", "edcfab"],
    ["newestSites", "s.created_at DESC, s.id ASC", "bcdaef"],
  ] as const)("%s 与旧投影逐字段一致、无相关标量子查询", async (method, order, ids) => {
    const legacy = repo.selectSitesSql() + " WHERE s.enabled = 1 AND s.status = 'active' AND s.deleted_at IS NULL ORDER BY " + order + " LIMIT ?";
    const expected = (await repo.raw(legacy, [10])).map(rowToSite);
    const { result, calls } = await capture(() => repo[method](10));
    expect(result.map((s) => s.id).join("")).toBe(ids);
    expect(result).toStrictEqual(expected);
    expect(result.find((s) => s.id === "c")).toMatchObject({ tags: ["alpha", "zulu"], facets: { language: ["en", "zh"], pricing: ["free"] } });
    expect(await repo[method](2)).toStrictEqual(expected.slice(0, 2));
    const main = calls.find(([sql]) => sql.includes("FROM sites s"))!;
    const detail = await plan(...main);
    console.info(method, detail);
    expect(detail).not.toMatch(/CORRELATED SCALAR SUBQUERY/i);
    expect(calls.filter(([sql]) => /FROM site_(tags|facets)\b/.test(sql))).toHaveLength(2);
  });
});

describe("M3-2 分类热门索引", () => {
  const indexName = "sites_cat_pop_idx";
  const ddl = "CREATE INDEX IF NOT EXISTS sites_cat_pop_idx ON sites(deleted_at, enabled, category_id, popularity_score DESC)";

  it("双库 DDL、Drizzle 键序和已记账库补建一致，第二次迁移跳过", async () => {
    for (const sql of [DDL.sqlite, DDL.pg]) expect(sql.includes(ddl)).toBe(true);
    const idx = getTableConfig(sites).indexes.find((i) => i.config.name === indexName)!;
    const dialect = new SQLiteSyncDialect();
    expect(idx.config.columns.map((c) => "name" in c ? c.name : dialect.sqlToQuery(c).sql)).toEqual([
      "deleted_at", "enabled", "category_id", '"sites"."popularity_score" desc',
    ]);
    const migration = BUILTIN_MIGRATIONS.find((m) => m.version.endsWith("_sites_cat_pop_idx"))!;
    const query = vi.fn(async () => ({ rows: [], rowCount: 0 }));
    await migration.up({ dialect: "pg", pg: { query } } as unknown as Db);
    expect(query).toHaveBeenCalledWith(ddl);
    await repo.run("DROP INDEX sites_cat_pop_idx");
    await repo.run("DELETE FROM _schema_migrations WHERE version = ?", [migration.version]);
    expect((await runVersionedMigrations(db)).applied).toContain(migration.version);
    expect((await runVersionedMigrations(db)).skipped).toContain(migration.version);
    db.sqlite!.exec("ANALYZE sites_cat_pop_idx"); // DROP 也删除了该索引的统计信息
    const keys = (await repo.raw("PRAGMA index_xinfo(sites_cat_pop_idx)")).filter((r) => r.key);
    expect(keys.map((r) => [r.name, r.desc])).toEqual([["deleted_at", 0], ["enabled", 0], ["category_id", 0], ["popularity_score", 1]]);
  });

  beforeAll(async () => {
    const tagId = await repo.upsertTag("API", "api");
    const sqlite = db.sqlite!;
    const otherTag = sqlite.prepare("INSERT INTO tags (id, name, slug, created_at) VALUES (?,?,?,1)");
    await repo.run("INSERT INTO tag_aliases (alias, tag_id, created_at) VALUES ('接口', ?, 1), ('接口服务', ?, 1)", [tagId, tagId]);
    const site = sqlite.prepare(`INSERT INTO sites (id, title, url, category_id, enabled, popularity_score, created_at, updated_at)
      VALUES (?, '工具', ?, ?, ?, ?, 1, 1)`);
    const facet = sqlite.prepare("INSERT INTO site_facets VALUES (?, 'pricing', 'free')");
    const tag = sqlite.prepare("INSERT INTO site_tags VALUES (?, ?)");
    sqlite.transaction(() => {
      for (let i = 0; i < 40; i++) otherTag.run(`tag-${i}`, `Tag ${i}`, `tag-${i}`);
      for (let i = 0; i < 1600; i++) {
        const id = `cat-site-${i}`;
        site.run(id, `https://${id}.example.org`, `cat-${i % 40}`, i % 7 ? 1 : 0, i % 101);
        facet.run(id);
        tag.run(id, `tag-${i % 40}`);
        if (i % 3 === 0) tag.run(id, tagId);
      }
    })();
    sqlite.exec("ANALYZE");
  });

  it("按可见分类取热门站点，无站点全表扫描和临时排序", async () => {
    const detail = await plan(`SELECT id FROM sites WHERE deleted_at IS NULL AND enabled = 1 AND category_id = ?
      ORDER BY popularity_score DESC LIMIT ?`, ["cat-1", 20]);
    console.info("category popularity", detail);
    expect(detail).toContain(indexName);
    expect(detail).not.toMatch(/SCAN sites\b|USE TEMP B-TREE/);
  });

  it.each([{ categoryId: "cat-1" }, { categoryId: "cat-1", tag: "API" }, { tag: "API" }])(
    "分面过滤 %j：主查询、总数和覆盖数都索引查站", async (filter) => {
      const { calls, result } = await capture(() => repo.listFacetsSummary(filter));
      const expected = Array.from({ length: 1600 }, (_, i) => i).filter((i) =>
        i % 7 !== 0 && (!filter.categoryId || i % 40 === 1) && (!filter.tag || i % 3 === 0));
      expect(result.find((f) => f.key === "pricing")?.options.find((o) => o.value === "free")?.count).toBe(expected.length);
      if (filter.tag) expect(await repo.listFacetsSummary({ ...filter, tag: "接口" })).toEqual(result);
      expect(calls).toHaveLength(3);
      for (const call of calls) {
        const detail = await plan(...call);
        console.info(filter, detail);
        expect(detail).toMatch(/SEARCH s USING/);
        expect(detail).not.toMatch(/SCAN (?:sites|s)\b/);
        if (filter.categoryId) expect(detail).toContain(indexName);
        else expect(detail).toContain("site_tags_tag_idx");
      }
    },
  );
});

describe("M3-2 分面批写", () => {
  it("存量大写键、探测后被手改的 scene 都整键跳过", async () => {
    await repo.run("INSERT INTO site_facets VALUES ('a', 'PRICING', 'PAID'), ('a', 'scene', 'design')");
    expect(await repo.fillSiteFacetsBatch([
      { siteId: "a", facetKey: "pricing", values: ["free"] },
      { siteId: "a", facetKey: "scene", values: ["ai"], healLegacyScene: true },
    ])).toEqual([0, 0]);
    expect(await repo.getSiteFacets("a")).toEqual({ PRICING: ["PAID"], scene: ["design"] });
  });

  it("PG 驱动按站锁定、参数化写入，按 RETURNING 的键归属计数", async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const query = async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      // 模拟 pg 返回乱序、部分值冲突未写入，不能按待写数组长度计数。
      const rows = sql.startsWith("INSERT") ? [{ site_id: "a", facet_key: "pricing" }, { site_id: "b", facet_key: "form" }] : [];
      return { rows, rowCount: rows.length };
    };
    const pg = new Repository({ dialect: "pg", pg: { query } } as unknown as Db);
    expect(await pg.fillSiteFacetsBatch([
      { siteId: "b", facetKey: "form", values: ["api", "cli"] },
      { siteId: "a", facetKey: "pricing", values: ["free"] },
    ])).toEqual([1, 1]);
    expect(calls[0]?.sql).toBe("BEGIN");
    expect(calls[1]?.sql).toContain("ORDER BY id FOR UPDATE");
    expect(calls.at(-1)?.sql).toBe("COMMIT");
    const insert = calls.find((c) => c.sql.startsWith("INSERT"))!;
    expect(insert.sql).toContain("ON CONFLICT DO NOTHING RETURNING");
    expect(insert.sql.match(/\$\d+/g)).toEqual(insert.params.map((_, i) => `$${i + 1}`));
    expect(insert.params).toEqual(["b", "form", "api", "b", "form", "cli", "a", "pricing", "free"]);
  });
});
