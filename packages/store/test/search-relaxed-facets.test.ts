/**
 * A3 静默放宽修复（SearchResult.relaxedFacets）：
 * 用户筛「免费」归零时，中枢仍会放宽给结果（不让页面开天窗），但必须点名
 * 被丢弃的付费条件——旧行为是静默放宽，用户看到收费站还以为筛选生效。
 *  1. 只有收费短剧站时搜「免费短剧」：fallback=filter 且 relaxedFacets
 *     点名 pricing=[free, freemium]（裸「免费」推断已展开，见 query-intent）；
 *  2. 补一个真免费短剧站后：严格命中，只出免费站、无 fallback/relaxedFacets。
 *  3. Q06：搜「免费抠图去背景」时 freemium 的 Remove.bg 应在首轮严格命中，
 *     不触发放宽（推断展开后 freemium 已在过滤集合内）。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { SearchEngine } from "../src/search.ts";

describe("搜索放宽点名 relaxedFacets", () => {
  let db: Db;
  let repo: Repository;
  let search: SearchEngine;
  let paidDramaId: string;
  let freeDramaId: string;

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
    search = new SearchEngine({ db, fts: null, vectors: null, repo });
    const cat = await repo.createCategory({ title: "短剧" });
    const paid = await repo.createSite({
      url: "https://paid-drama.example.com",
      title: "付费短剧站",
      description: "热门短剧连看，会员解锁全集",
      categoryId: cat.id,
      facets: { pricing: ["paid"] },
    });
    paidDramaId = paid.id;
  });

  afterAll(async () => {
    await db.close();
  });

  it("免费短剧归零放宽：点名 pricing=[free, freemium] 被丢弃", async () => {
    const res = await search.search({ q: "免费短剧" });
    expect(res.fallback).toBe("filter");
    expect(res.relaxedFacets?.pricing).toEqual(["free", "freemium"]);
    // 放宽后确实给了结果（收费站），但带着点名标记，不再静默
    expect(res.hits.map((h) => h.siteId)).toContain(paidDramaId);
  });

  it("有真免费站时严格命中：只出免费站、无放宽标记", async () => {
    const cat = (await repo.listCategories())[0];
    const free = await repo.createSite({
      url: "https://free-drama.example.com",
      title: "免费短剧屋",
      description: "看广告免费看全集的短剧平台",
      categoryId: cat.id,
      facets: { pricing: ["free"] },
    });
    freeDramaId = free.id;
    const res = await search.search({ q: "免费短剧" });
    const ids = res.hits.map((h) => h.siteId);
    expect(ids).toContain(freeDramaId);
    expect(ids).not.toContain(paidDramaId);
    expect(res.fallback).toBeUndefined();
    expect(res.relaxedFacets).toBeUndefined();
  });

  it("Q06：搜「免费抠图去背景」时 freemium 的 Remove.bg 首轮严格命中", async () => {
    const cat = (await repo.listCategories())[0];
    const removeBg = await repo.createSite({
      url: "https://www.remove.bg",
      title: "Remove.bg",
      description: "AI 一键抠图去背景",
      categoryId: cat.id,
      facets: { pricing: ["freemium"] },
    });
    const paidCutout = await repo.createSite({
      url: "https://paid-cutout.example.com",
      title: "付费抠图站",
      description: "专业抠图去背景，按次付费",
      categoryId: cat.id,
      facets: { pricing: ["paid"] },
    });
    const res = await search.search({ q: "免费抠图去背景" });
    const ids = res.hits.map((h) => h.siteId);
    expect(ids).toContain(removeBg.id);
    // 付费站不在 free/freemium 过滤集合内
    expect(ids).not.toContain(paidCutout.id);
    // 推断已展开为 [free, freemium]，首轮即命中，不触发放宽、不点名
    expect(res.fallback).toBeUndefined();
    expect(res.relaxedFacets).toBeUndefined();
    // Photopea/Canva 在本 harness 无词法命中（描述无「抠图」词、vectors 为 null
    // 故无语义通道），不在此断言；合入后以线上实测复核语义召回。
  });

  it("显式 facets 参数归零放宽同样点名", async () => {
    const res = await search.search({ q: "短剧", facets: { pricing: ["open_source"] } });
    expect(res.fallback).toBe("filter");
    expect(res.relaxedFacets?.pricing).toEqual(["open_source"]);
  });
});
