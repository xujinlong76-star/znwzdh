/**
 * 结果页总条数（SearchResult.total）的口径回归（P1-⑨）。
 *
 * total 是**词法匹配总数**（与最终召回同一条件的 exact 通道 UNION +
 * 前过滤），即用户实际能翻到的结果数。不是融合池大小——池子按页放大、
 * 每通道各封顶 50，拿它当 total 会随翻页变化且低报（q=AI 时词法候选
 * 592、池子只有约 200）。
 *
 * 种子设计：3 个标题含 "ai" 的站点 + 1 个无关站点；描述与标签里都不放
 * "ai"，让总数只由标题决定，便于独立断言。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { SearchEngine } from "../src/search.ts";

describe("搜索总条数 total", () => {
  let db: Db;
  let repo: Repository;
  let search: SearchEngine;

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
    search = new SearchEngine({ db, fts: null, vectors: null });
    const cat = await repo.createCategory({ title: "总条数回归分类" });
    for (const [key, title] of [
      ["notion", "Notion AI"],
      ["airbnb", "Airbnb Design"],
      ["snake", "AI Snake Oil"],
    ] as const) {
      await repo.createSite({
        url: `https://total.example.com/${key}`,
        title,
        categoryId: cat.id,
      });
    }
    await repo.createSite({
      url: "https://total.example.com/other",
      title: "Unrelated Tool",
      categoryId: cat.id,
    });
  });

  afterAll(async () => {
    await db.close();
  });

  it("total 是词法匹配总数，不随 limit/offset 变化", async () => {
    const page1 = await search.search({ q: "AI", limit: 2, offset: 0 });
    expect(page1.total).toBe(3);
    expect(page1.hits).toHaveLength(2);
    const page2 = await search.search({ q: "AI", limit: 2, offset: 2 });
    expect(page2.total).toBe(3);
    expect(page2.hits).toHaveLength(1);
  });

  it("零结果时 total 为 0", async () => {
    const result = await search.search({ q: "不存在的词xyz", limit: 10 });
    expect(result.total).toBe(0);
    expect(result.hits).toHaveLength(0);
  });

  it("浏览模式（空查询）下 total 为过滤后的全集数", async () => {
    const result = await search.search({ q: "", limit: 2, offset: 0 });
    expect(result.total).toBe(4);
    expect(result.hits).toHaveLength(2);
  });
});
