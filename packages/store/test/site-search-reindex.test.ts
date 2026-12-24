import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { SearchEngine } from "../src/search.ts";

/**
 * W285：防御式一键重算 reindexAllSiteSearch。
 *
 * 更正（实证）：`insertSitesBulk({hydrate:false})` 在 sites.ts:716 的 INSERT 已写入
 * fts_tokens/pinyin_*，hydrate:false 只跳过回读（:759），**不会**造成空索引。
 * 本测试不再假设「hydrate:false → 空索引」，改为直接模拟「索引列被意外清空」
 * （迁移遗漏、手工改库、跨进程异常等），验证防御入口能修且幂等。
 */
describe("reindexAllSiteSearch 防御式重算", () => {
  let db: Db;
  let repo: Repository;
  let categoryId: string;

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
    categoryId = (await repo.createCategory({ title: "重算测试" })).id;
  });

  afterAll(async () => {
    await db.close();
  });

  it("insertSitesBulk(hydrate:false) 其实已写入索引列（更正 W277 假设）", async () => {
    const { count } = await repo.insertSitesBulk([
      { id: "reindex-1", url: "https://reindex-1.example.com", title: "防御重算测试站", categoryId },
    ], { hydrate: false });
    expect(count).toBe(1);
    const rows = await repo.raw("SELECT fts_tokens, pinyin_full FROM sites WHERE id = 'reindex-1'");
    expect(String(rows[0]?.fts_tokens ?? "")).not.toBe("");
    expect(String(rows[0]?.pinyin_full ?? "")).not.toBe("");
  });

  it("模拟索引被清空后，reindexAllSiteSearch 只修活跃空索引站点", async () => {
    // 手工清空三列，模拟迁移遗漏/跨进程异常（hydrate:false 本身不会造成此状态）
    await repo.run(
      "UPDATE sites SET fts_tokens = '', pinyin_full = '', pinyin_initials = '' WHERE id = 'reindex-1'",
    );
    const rows = await repo.raw("SELECT fts_tokens FROM sites WHERE id = 'reindex-1'");
    expect(String(rows[0]?.fts_tokens ?? "")).toBe("");

    const n = await repo.reindexAllSiteSearch();
    expect(n).toBeGreaterThanOrEqual(1);
    const after = await repo.raw("SELECT fts_tokens, pinyin_full FROM sites WHERE id = 'reindex-1'");
    expect(String(after[0]?.fts_tokens ?? "")).not.toBe("");
    expect(String(after[0]?.pinyin_full ?? "")).not.toBe("");
  });

  it("幂等：第二遍返回 0，结果不变", async () => {
    const before = await repo.raw("SELECT fts_tokens, pinyin_full FROM sites WHERE id = 'reindex-1'");
    const n2 = await repo.reindexAllSiteSearch();
    expect(n2).toBe(0);
    const after = await repo.raw("SELECT fts_tokens, pinyin_full FROM sites WHERE id = 'reindex-1'");
    expect(after).toEqual(before);
  });

  it("重算后搜索能召回", async () => {
    const search = new SearchEngine({ db, fts: null, vectors: null, repo });
    const result = await search.search({ q: "防御重算测试站", limit: 10, disableSemantic: true });
    expect(result.hits.some((h) => h.siteId === "reindex-1")).toBe(true);
  });

  it("活跃判定：软删/停用站点的空索引不参与重算", async () => {
    await repo.insertSitesBulk([
      { id: "reindex-deleted", url: "https://del.example.com", title: "软删站", categoryId },
      { id: "reindex-disabled", url: "https://dis.example.com", title: "停用站", categoryId },
    ], { hydrate: false });
    await repo.run("UPDATE sites SET deleted_at = ? WHERE id = 'reindex-deleted'", [Date.now()]);
    await repo.run("UPDATE sites SET enabled = 0 WHERE id = 'reindex-disabled'");
    await repo.run(
      "UPDATE sites SET fts_tokens = '', pinyin_full = '', pinyin_initials = '' WHERE id IN ('reindex-deleted','reindex-disabled')",
    );
    const n = await repo.reindexAllSiteSearch();
    expect(n).toBe(0); // 两条非活跃站点的空索引被跳过
    const rows = await repo.raw(
      "SELECT id, fts_tokens FROM sites WHERE id IN ('reindex-deleted','reindex-disabled')",
    );
    expect(rows.every((r) => String(r.fts_tokens ?? "") === "")).toBe(true);
  });

  it("reindexSiteSearch 不碰 updated_at：全量重建不顶 sitemap lastmod、不短路 refetch", async () => {
    await repo.insertSitesBulk([
      { id: "reindex-updated-at", url: "https://reindex-updated-at.example.com", title: "回拨守卫站", categoryId },
    ], { hydrate: false });
    const stale = Date.now() - 40 * 86_400_000; // 超 metadata-refetch 的 30 天超期线
    // 清空索引 + 回拨时钟一步到位：重算必须真的写回三列，但不许顺手顶 updated_at
    await repo.run(
      "UPDATE sites SET fts_tokens = '', pinyin_full = '', pinyin_initials = '', updated_at = ? WHERE id = 'reindex-updated-at'",
      [stale],
    );
    const n = await repo.reindexSiteSearch([
      { id: "reindex-updated-at", title: "回拨守卫站", description: null, url: "https://reindex-updated-at.example.com" },
    ]);
    expect(n).toBe(1);
    const rows = await repo.raw(
      "SELECT fts_tokens, pinyin_full, updated_at FROM sites WHERE id = 'reindex-updated-at'",
    );
    expect(String(rows[0]?.fts_tokens ?? "")).not.toBe(""); // 索引真的重算了
    expect(String(rows[0]?.pinyin_full ?? "")).not.toBe("");
    expect(Number(rows[0]?.updated_at)).toBe(stale); // 旧代码此处 = 重算时刻，必红
  });

});
