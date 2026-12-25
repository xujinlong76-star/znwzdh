import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { SearchEngine } from "../src/search.ts";

/**
 * 单41 地区优先排序先红守卫：
 * 站点无 site_facets.language 行、仅有 site_tags 显式语言标签（English vs 中文）时，
 * browse()（空查询）与关键词检索在 region=GLOBAL&lang=en 下均须按 tags 正确识别并排序。
 */
describe("单41 SearchEngine 地区优先读取 site_tags 显式语言信号", () => {
  let db: Db;
  let repo: Repository;
  let search: SearchEngine;
  let enSiteId: string;
  let zhSiteId: string;

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
    search = new SearchEngine({ db, fts: null, vectors: null, repo });
    const category = await repo.createCategory({ title: "国际排序测试" });
    zhSiteId = (
      await repo.createSite({
        url: "https://zh-first.example.com",
        title: "Alpha Tool",
        description: "tool for testing",
        categoryId: category.id,
        tags: ["中文"],
        sort: 1,
      })
    ).id;
    enSiteId = (
      await repo.createSite({
        url: "https://en-second.example.com",
        title: "Beta Tool",
        description: "tool for testing",
        categoryId: category.id,
        tags: ["English"],
        sort: 2,
      })
    ).id;
  });

  afterAll(async () => {
    await db.close();
  });

  it("browse（空查询）lang=en 下显式 English 标签站点排在显式中文标签站点之前", async () => {
    const res = await search.search({
      q: "",
      status: "active",
      disableSemantic: true,
      region: { country: null, lang: "en" },
    } as Parameters<SearchEngine["search"]>[0]);
    const ids = res.hits.map((h) => h.siteId);
    expect(ids.indexOf(enSiteId)).toBeGreaterThan(-1);
    expect(ids.indexOf(zhSiteId)).toBeGreaterThan(-1);
    expect(ids.indexOf(enSiteId)).toBeLessThan(ids.indexOf(zhSiteId));
  });

  it("关键词检索 lang=en 下显式 English 标签站点高于显式中文标签站点并写 region 贡献", async () => {
    const res = await search.search({
      q: "tool",
      disableSemantic: true,
      disableCorrection: true,
      disablePersonal: true,
      region: { country: null, lang: "en" },
    });
    const ids = res.hits.map((h) => h.siteId);
    expect(ids.indexOf(enSiteId)).toBeGreaterThan(-1);
    expect(ids.indexOf(zhSiteId)).toBeGreaterThan(-1);
    expect(ids.indexOf(enSiteId)).toBeLessThan(ids.indexOf(zhSiteId));
    expect(res.hits.find((h) => h.siteId === enSiteId)?.contributions.region?.value).toBeGreaterThan(0);
  });
});
