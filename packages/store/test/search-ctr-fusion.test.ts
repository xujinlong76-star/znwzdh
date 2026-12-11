/**
 * CTR 先验融合接入守卫（P1-1 1e 融合层）。
 *
 * 真实缺陷（改动前）：聚合层已产出 query_site_ctr 先验分，但 fuse()
 * 没有 ctr 通道——合成点击流灌入并聚合后，同 query 排序逐字不变，
 * 点击信号在 query→site 层面依然零提权（只有 LinUCB 通道权重）。
 *
 * 锁四件事（全部走真实库 + 真实 SearchEngine）：
 *   1. 合成点击流（某站多次被点）聚合后，同 query 该站上升且
 *      contributions.ctr 可见（可观测，与 personal 同口径）；
 *   2. 幅度有界：ctr 贡献 ≤ 权重上限 0.5 的 RRF 顶格值，不能把
 *      相关性弱的站顶到强相关站之前（防「热门压相关」）；
 *   3. 冷启动保护：clicks<3 的站无 ctr 贡献；无点击数据的 query
 *      排序与 disableCtr 时逐字一致（无先验 = 现状行为）；
 *   4. ctr 只重排已召回站：有点击但未被召回的站不进结果。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { SearchEngine } from "../src/search.ts";

describe("CTR 先验作为有界信号通道接入融合排序", () => {
  let db: Db;
  let repo: Repository;
  let search: SearchEngine;
  let strongId: string; // 相关性强（标题精确含查询词）
  let weakId: string; // 相关性弱（仅描述含查询词），但点击多
  let midId: string; // 与 strong 同级召回、点击中等
  let ghostId: string; // 有点击但查询召回不到

  const base = { q: "工具", disableSemantic: true, disableCorrection: true, disablePersonal: true, limit: 60 };

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
    search = new SearchEngine({ db, fts: null, vectors: null, repo });
    const category = await repo.createCategory({ title: "CTR 融合测试" });
    // 标题与查询词精确相等 → exact 分档 0、恒 rank1（不靠随机 id 排序的运气）
    strongId = (await repo.createSite({
      url: "https://strong.example.com", title: "工具", categoryId: category.id,
      description: "工具 工具 工具",
    })).id;
    midId = (await repo.createSite({
      url: "https://mid.example.com", title: "工具中站", categoryId: category.id,
    })).id;
    weakId = (await repo.createSite({
      url: "https://weak.example.com", title: "弱站", categoryId: category.id,
      description: "一个工具站",
    })).id;
    ghostId = (await repo.createSite({
      url: "https://ghost.example.com", title: "幽灵站", categoryId: category.id,
      description: "与查询无关的内容",
    })).id;
    // 填充站把 weak 压到 exact 深名次：rank1 与 rank~48 的 RRF 差距
    // （1.4/61−1.4/108≈0.0100）大于 ctr 顶格贡献（0.5/61≈0.0082），
    // 于是「有界」可证伪地表现为：weak 上升但顶不过 strong。
    for (let i = 0; i < 45; i++) {
      await repo.createSite({
        url: `https://filler-${i}.example.com`, title: `工具填充${i}`, categoryId: category.id,
      });
    }

    // 合成点击流：weak 被点 9 次、mid 被点 3 次、ghost 被点 9 次（但召回不到）
    for (let i = 0; i < 12; i++) await repo.recordEvent("search", { query: "工具" });
    for (let i = 0; i < 9; i++) await repo.recordEvent("click", { siteId: weakId, query: "工具" });
    for (let i = 0; i < 3; i++) await repo.recordEvent("click", { siteId: midId, query: "工具" });
    for (let i = 0; i < 9; i++) await repo.recordEvent("click", { siteId: ghostId, query: "工具" });
    for (const id of [strongId, midId, weakId, ghostId]) {
      for (let i = 0; i < 10; i++) {
        await repo.recordEvent("impression", { siteId: id, query: "工具", meta: { position: 1 } });
      }
    }
    await repo.aggregateSearchCtr(Date.now());
  });

  afterAll(async () => {
    await db.close();
  });

  it("聚合后同 query：高点击站上升且 ctr 贡献可见", async () => {
    const plain = await search.search({ ...base, disableCtr: true });
    const withCtr = await search.search(base);
    const plainIds = plain.hits.map((h) => h.siteId);
    const ctrIds = withCtr.hits.map((h) => h.siteId);
    // 基线：weak 相关性最弱，应排在 strong/mid 之后
    expect(plainIds.indexOf(weakId)).toBeGreaterThan(plainIds.indexOf(strongId));
    // 接入后：weak 上升（至少越过 mid），ctr 贡献可观测
    expect(ctrIds.indexOf(weakId)).toBeLessThan(plainIds.indexOf(weakId));
    const weakHit = withCtr.hits.find((h) => h.siteId === weakId);
    expect(weakHit?.contributions.ctr).toBeDefined();
    expect(weakHit!.contributions.ctr!.value).toBeGreaterThan(0);
    expect(withCtr.channelsUsed).toContain("ctr");
  });

  it("幅度有界：ctr 贡献不超过权重上限，且不把弱相关站顶过强相关站", async () => {
    const withCtr = await search.search(base);
    for (const hit of withCtr.hits) {
      const ctr = hit.contributions.ctr;
      if (ctr) expect(ctr.value).toBeLessThanOrEqual(0.5 / 61 + 1e-9);
    }
    const ids = withCtr.hits.map((h) => h.siteId);
    expect(ids.indexOf(strongId)).toBeLessThan(ids.indexOf(weakId));
  });

  it("冷启动保护：无点击数据的 query 排序逐字不变；clicks<3 无贡献", async () => {
    const a = await search.search({ ...base, q: "中站", disableCtr: true });
    const b = await search.search({ ...base, q: "中站" });
    expect(b.hits.map((h) => h.siteId)).toEqual(a.hits.map((h) => h.siteId));
    expect(b.hits.every((h) => h.contributions.ctr === undefined)).toBe(true);
    // strong 站在「工具」query 下 clicks=0：不得有 ctr 贡献（不被压、不被抬）
    const withCtr = await search.search(base);
    expect(withCtr.hits.find((h) => h.siteId === strongId)?.contributions.ctr).toBeUndefined();
  });

  it("ctr 只重排已召回站：有点击但未召回的站不进结果", async () => {
    const withCtr = await search.search(base);
    expect(withCtr.hits.some((h) => h.siteId === ghostId)).toBe(false);
  });
});
