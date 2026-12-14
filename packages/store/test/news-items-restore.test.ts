/**
 * 20261214_news_items_restore：修线上 GET /api/news 500。
 *
 * 线上实况（2026-12-14 只读核查）：物理表 news_items 不存在，但
 * `_schema_migrations` 里 20261204_news_items 与 20261208_news_derived_unique
 * 都记着 applied —— 后续某次删表迁移把表删了，老迁移不会重跑，于是首页
 * 每次加载并行调 /api/news 都打一条 500（no such table: news_items）。
 *
 * 这条测试复刻那个状态：先跑完全部迁移 → 手动删表删索引并把三条台账一起抹掉
 * → 再跑一次迁移。断言：表回来了、派生唯一索引回来了、列表查询返回空而不是抛错。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { runVersionedMigrations } from "../src/migrations/schema-migrations.ts";
import { listNewsItems } from "../src/repository/news.ts";

let db: Db;
let repo: Repository;

async function tableExists(name: string): Promise<boolean> {
  const rows = await repo.raw("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", [name]);
  return rows.length === 1;
}

async function indexExists(name: string): Promise<boolean> {
  const rows = await repo.raw("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?", [name]);
  return rows.length === 1;
}

beforeAll(async () => {
  db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
  repo = new Repository(db);
});

afterAll(async () => {
  await db.close();
});

describe("20261214_news_items_restore", () => {
  it("新迁移在干净库上把表与派生唯一索引建好", async () => {
    expect(await tableExists("news_items")).toBe(true);
    expect(await indexExists("news_items_derived_uniq")).toBe(true);
    const applied = await repo.raw("SELECT version FROM _schema_migrations WHERE version = '20261214_news_items_restore'");
    expect(applied).toHaveLength(1);
  });

  it("台账残留 applied 但表被删后，重跑迁移能把表补回来（复刻线上）", async () => {
    await repo.run("DROP INDEX IF EXISTS news_items_derived_uniq");
    await repo.run("DROP TABLE IF EXISTS news_items");
    // 线上是「表没了、台账还在」：老两条记录同样存在，这里一并还原成那个形态
    await repo.run(
      "DELETE FROM _schema_migrations WHERE version IN ('20261204_news_items','20261208_news_derived_unique','20261214_news_items_restore')",
    );
    expect(await tableExists("news_items")).toBe(false);

    const result = await runVersionedMigrations(db);
    expect(result.applied).toContain("20261214_news_items_restore");

    expect(await tableExists("news_items")).toBe(true);
    expect(await indexExists("news_items_derived_uniq")).toBe(true);
  });

  it("表恢复后列表查询返回空数组，不再抛 no such table", async () => {
    const items = await listNewsItems(repo, { status: "approved", limit: 20 });
    expect(items).toEqual([]);
  });
});