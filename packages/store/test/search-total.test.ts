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
 *
 * A3（走查）：分面也须进 total 口径——/search?q=AI&f_pricing=open_source
 * 状态行曾写不过滤的总数（真库 587），列表与分面 chips 却只有交集（69）。
 * 3 个含 ai 站点里 2 个开源、1 个付费，便于断言交集数。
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
    for (const [key, title, pricing] of [
      ["notion", "Notion AI", "open_source"],
      ["airbnb", "Airbnb Design", "paid"],
      ["snake", "AI Snake Oil", "open_source"],
    ] as const) {
      await repo.createSite({
        url: `https://total.example.com/${key}`,
        title,
        categoryId: cat.id,
        facets: { pricing: [pricing] },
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

  it("分面过滤时 total 是查询与分面的交集数（A3）", async () => {
    // 走查：/search?q=AI&f_pricing=open_source 状态行写 587（不过滤的总数），
    // 列表与分面 chips 却只有 69 条交集。total 须跟分面走。
    const openSource = await search.search({ q: "AI", facets: { pricing: ["open_source"] }, limit: 10 });
    expect(openSource.total).toBe(2);
    expect(openSource.hits).toHaveLength(2);
    const paid = await search.search({ q: "AI", facets: { pricing: ["paid"] }, limit: 10 });
    expect(paid.total).toBe(1);
    expect(paid.hits).toHaveLength(1);
    // 不带分面口径不变
    const all = await search.search({ q: "AI", limit: 10 });
    expect(all.total).toBe(3);
  });

  it("分面过滤后翻页不跳号（A3）", async () => {
    // 旧行为：recall 按未过滤的池子放大，通道 LIMIT 之后的过滤把后页命中
    // 截掉——open_source 交集 2 条，limit=1 时第 2 页应仍有 1 条。
    const page1 = await search.search({ q: "AI", facets: { pricing: ["open_source"] }, limit: 1, offset: 0 });
    expect(page1.total).toBe(2);
    expect(page1.hits).toHaveLength(1);
    const page2 = await search.search({ q: "AI", facets: { pricing: ["open_source"] }, limit: 1, offset: 1 });
    expect(page2.total).toBe(2);
    expect(page2.hits).toHaveLength(1);
    expect(page2.hits[0]!.siteId).not.toBe(page1.hits[0]!.siteId);
  });

  it("分面无交集时放宽兜底仍返回结果并标明被放宽的条件（A3）", async () => {
    // 交集为 0 时第 1 级放宽丢掉分面重试：total 回到不过滤的词法总数，
    // 前端靠 fallback + relaxedFacets 点名提示「已放宽筛选」。
    const res = await search.search({ q: "AI", facets: { pricing: ["no_such_value"] }, limit: 10 });
    expect(res.fallback).toBe("filter");
    expect(res.relaxedFacets).toEqual({ pricing: ["no_such_value"] });
    expect(res.total).toBe(3);
    expect(res.hits.length).toBeGreaterThan(0);
  });

  it("浏览模式（空查询）下分面 total 同样是交集数（A3 回归）", async () => {
    // browse() 早已把分面算进 COUNT(*)，这里钉死口径不回退。
    const res = await search.search({ q: "", facets: { pricing: ["open_source"] }, limit: 10 });
    expect(res.total).toBe(2);
    expect(res.hits).toHaveLength(2);
  });
});
