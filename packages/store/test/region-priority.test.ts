import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { SearchEngine } from "../src/search.ts";

describe("store 地区优先排序端到端（INT-09）", () => {
  let db: Db;
  let repo: Repository;
  let search: SearchEngine;
  let catId: string;

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
    search = new SearchEngine({ db, fts: null, vectors: null });
    const cat = await repo.createCategory({ title: "地区排序测试类", slug: "region-sort-test" });
    catId = cat.id;

    const mk = async (
      url: string,
      title: string,
      pop: number,
      opts: { pin?: boolean; languages?: string[] } = {},
    ) => {
      const s = await repo.createSite({ url, title, description: "region demo tool", categoryId: catId });
      db.sqlite!.prepare(
        "UPDATE sites SET popularity_score = ?, popularity_pin = ? WHERE id = ?",
      ).run(pop, opts.pin ? 1 : 0, s.id);
      if (opts.languages?.length) {
        await repo.setSiteFacets(s.id, { language: opts.languages });
      }
      return s;
    };

    await mk("https://pinned.jp", "PinnedJP", 0, { pin: true });
    await mk("https://giant.com", "GiantGlobal", 85);
    await mk("https://mid-cn.cn", "MidCN", 45);
    await mk("https://mid-unk.com", "MidUnk", 48);
    await mk("https://eq-jp.jp", "EqJP", 20);
    await mk("https://eq-unk.com", "EqUnk", 20);
    await mk("https://eq-cn.cn", "EqCN", 20);
    await mk("https://en-doc.example.com", "EnDoc", 20, { languages: ["en"] });
    await mk("https://zh-only.cn", "ZhOnly", 20, { languages: ["zh"] });
  });

  afterAll(async () => {
    await db.close();
  });

  it("无地区参数保持既有知名度全序不变（pin > 85 > 48 > 45）", async () => {
    const res = await search.search({ q: "", categoryId: catId, limit: 20 });
    const titles = (await Promise.all(res.hits.map((h) => repo.getSite(h.siteId)))).map((s) => s?.title);
    expect(titles.slice(0, 4)).toEqual(["PinnedJP", "GiantGlobal", "MidUnk", "MidCN"]);
  });

  it("CN 模式 browse：pin 第一、85 高知名度 unknown 兜底、45 CN 反超 48 unknown、20 CN > unknown > JP", async () => {
    const res = await search.search({
      q: "",
      categoryId: catId,
      limit: 20,
      region: { country: "CN", lang: "zh" },
    });
    const titles = (await Promise.all(res.hits.map((h) => repo.getSite(h.siteId)))).map((s) => s?.title);
    expect(titles.slice(0, 4)).toEqual(["PinnedJP", "GiantGlobal", "MidCN", "MidUnk"]);
    expect(titles.indexOf("EqCN")).toBeLessThan(titles.indexOf("EqUnk"));
    expect(titles.indexOf("EqUnk")).toBeLessThan(titles.indexOf("EqJP"));
  });

  it("/en 模式 browse：英文/国际站优先于 unknown 与纯中文 .cn，高知名度 unknown 仍兜底", async () => {
    const res = await search.search({
      q: "",
      categoryId: catId,
      limit: 20,
      region: { country: null, lang: "en" },
    });
    const titles = (await Promise.all(res.hits.map((h) => repo.getSite(h.siteId)))).map((s) => s?.title);
    expect(titles.slice(0, 2)).toEqual(["PinnedJP", "GiantGlobal"]);
    expect(titles.indexOf("EnDoc")).toBeLessThan(titles.indexOf("EqUnk"));
    expect(titles.indexOf("EqUnk")).toBeLessThan(titles.indexOf("ZhOnly"));
  });

  it("关键词搜索启用 CN 地区优先：注入可解释 contributions.region 且 channelsUsed 含 region", async () => {
    const res = await search.search({
      q: "region demo",
      categoryId: catId,
      limit: 20,
      region: { country: "CN", lang: "zh" },
    });
    expect(res.channelsUsed).toContain("region");
    const hitsWithSite = await Promise.all(
      res.hits.map(async (h) => ({ hit: h, site: await repo.getSite(h.siteId) })),
    );
    const cnHit = hitsWithSite.find((x) => x.site?.title === "EqCN")?.hit;
    const jpHit = hitsWithSite.find((x) => x.site?.title === "EqJP")?.hit;
    expect(cnHit?.contributions.region?.value).toBeGreaterThan(0);
    expect(jpHit?.contributions.region?.value).toBeLessThan(0);
  });
});
