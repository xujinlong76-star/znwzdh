/**
 * 知名度回填与排序键（方案 A，2026-12-01）：
 *  - applyPopularityScores：id 优先、规范化 URL 次之；只写 popularity 三列；
 *    幂等重放 changed=0；未匹配站保持 0/空源；回滚快照可恢复；
 *    写后 data_version 递增（触发器，非手工改版本号）。
 *  - S5 listSites 新键（popularity DESC, sort ASC, trend DESC, id ASC）下
 *    keyset 游标翻页无重复无漏行。
 *  - S6 browse 新键（pin, popularity, featured, trend, sort）：
 *    pin 站排在高分非 pin 站之前。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { encodeKeysetCursor, siteKeysetValues } from "../src/index.ts";
import { SearchEngine } from "../src/search.ts";
import { readNavDataVersion } from "../src/repository/nav-version.ts";

describe("知名度回填与排序键", () => {
  let db: Db;
  let repo: Repository;
  let search: SearchEngine;

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
    search = new SearchEngine({ db, fts: null, vectors: null });
  });

  afterAll(async () => {
    await db.close();
  });

  it("迁移后 popularity 三列与 v2 浏览索引存在", async () => {
    const cols = (await repo.raw("PRAGMA table_info(sites)")).map((r) => String(r.name));
    expect(cols).toContain("popularity_score");
    expect(cols).toContain("popularity_source");
    expect(cols).toContain("popularity_pin");
    const idx = (await repo.raw("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='sites'")).map((r) => String(r.name));
    expect(idx).toContain("sites_browse_idx_v2");
  });

  it("回填：id 命中、URL 命中、未匹配保持 0；只改 popularity 三列", async () => {
    const cat = await repo.createCategory({ title: "回填分类" });
    const byId = await repo.createSite({ url: "https://by-id.example.com", title: "ById", categoryId: cat.id });
    const byUrl = await repo.createSite({ url: "https://by-url.example.com/path", title: "ByUrl", categoryId: cat.id });
    const untouched = await repo.createSite({ url: "https://untouched.example.com", title: "Untouched", categoryId: cat.id });
    await repo.run("UPDATE sites SET sort = 7 WHERE id = ?", [byId.id]);

    const versionBefore = await readNavDataVersion(repo);
    const result = await repo.applyPopularityScores([
      { id: byId.id, url: "https://by-id.example.com", score: 88.5, tier: "T2", source: "tranco:X", pin: true },
      // id 不在库里，靠规范化 URL 命中（尾斜杠差异由 canonicalizeUrl 吸收）
      { id: "nav-not-in-db", url: "https://by-url.example.com/path/", score: 42, source: "majestic:Y" },
      { id: "nav-ghost", url: "https://ghost.example.com", score: 99, source: "tranco:Z" },
      // 无证据站：score 0、source 空 → source 落 NULL
      { id: untouched.id, url: "https://untouched.example.com", score: 0, source: "" },
    ]);
    expect(result.matchedById).toBe(2);
    expect(result.matchedByUrl).toBe(1);
    expect(result.matchedByLoose).toBe(0);
    expect(result.matchedByHost).toBe(0);
    expect(result.matchedByParent).toBe(0);
    expect(result.unmatchedEntryIds).toEqual(["nav-ghost"]);
    expect(result.changed).toBe(2); // untouched 本就是 0/NULL，不写

    const s1 = await repo.getSite(byId.id);
    expect(s1?.popularityScore).toBe(88.5);
    expect(s1?.popularitySource).toBe("tranco:X");
    expect(s1?.popularityPin).toBe(true);
    // 不动其他字段
    expect(s1?.title).toBe("ById");
    expect(s1?.sort).toBe(7);
    expect(s1?.categoryId).toBe(cat.id);

    const s2 = await repo.getSite(byUrl.id);
    expect(s2?.popularityScore).toBe(42);
    const s3 = await repo.getSite(untouched.id);
    expect(s3?.popularityScore).toBe(0);
    expect(s3?.popularitySource).toBeNull();

    // 写后 data_version 递增（sites UPDATE 触发器，快照缓存失效靠它）
    const versionAfter = await readNavDataVersion(repo);
    expect(versionBefore).not.toBeNull();
    expect(versionAfter).not.toBeNull();
    expect(versionAfter!).toBeGreaterThan(versionBefore!);

    // 幂等重放：同一批条目再跑，changed=0、无回滚行
    const replay = await repo.applyPopularityScores([
      { id: byId.id, url: "https://by-id.example.com", score: 88.5, tier: "T2", source: "tranco:X", pin: true },
      { id: "nav-not-in-db", url: "https://by-url.example.com/path/", score: 42, source: "majestic:Y" },
    ]);
    expect(replay.changed).toBe(0);
    expect(replay.rollback).toEqual([]);

    // 回滚：按快照恢复到回填前（0/NULL/false）
    const restored = await repo.restorePopularityScores(result.rollback);
    expect(restored).toBe(2);
    const r1 = await repo.getSite(byId.id);
    expect(r1?.popularityScore).toBe(0);
    expect(r1?.popularitySource).toBeNull();
    expect(r1?.popularityPin).toBe(false);
  });

  it("宽松键兜底：剥 www/scheme 的形态差救回；同键多站歧义跳过不猜", async () => {
    const cat = await repo.createCategory({ title: "宽松键分类" });
    // site=http://www.loose-target... vs entry=https://loose-target...：canonicalizeUrl 不剥 www/scheme，只能靠宽松键命中
    const looseSite = await repo.createSite({ url: "http://www.loose-target.example.com/", title: "Loose", categoryId: cat.id });
    const result = await repo.applyPopularityScores([
      { id: "nav-loose-not-in-db", url: "https://loose-target.example.com", score: 44, source: "tranco:L" },
      // 同宽松键的第二条条目：候选站已被前一条认领 → 不得二次认领（歧义跳过）
      { id: "nav-loose-second", url: "http://loose-target.example.com/", score: 55, source: "tranco:L" },
    ]);
    expect(result.matchedByLoose).toBe(1);
    expect(result.matchedById).toBe(0);
    expect(result.matchedByUrl).toBe(0);
    expect(result.unmatchedEntryIds).toContain("nav-loose-second");
    const s = await repo.getSite(looseSite.id);
    expect(s?.popularityScore).toBe(44);
  });

  it("同 host 回退：多条目取中位条目并标 host-match:；平台托管页不套用", async () => {
    const cat = await repo.createCategory({ title: "同 host 分类" });
    const deepWrite = await repo.createSite({ url: "https://www.deep.example.com/en/write", title: "Deep Write", categoryId: cat.id });
    const cline = await repo.createSite({ url: "https://github.com/cline/cline", title: "Cline", categoryId: cat.id });
    const result = await repo.applyPopularityScores([
      { id: "nav-other-path", url: "https://www.deep.example.com/translator", score: 55, source: "tranco:D" },
      { id: "nav-deep-high", url: "https://www.deep.example.com/high", score: 90, source: "tranco:D" },
      { id: "nav-deep-root", url: "https://www.deep.example.com/", score: 40, source: "tranco:D" },
      { id: "nav-github-repo", url: "https://github.com/other/repo", score: 50.33, source: "tranco:G" },
    ]);
    expect(result.matchedByHost).toBe(1);
    const s = await repo.getSite(deepWrite.id);
    // 三条同 host 分数 40/55/90 → 中位条目 55（不是最高分 90）
    expect(s?.popularityScore).toBe(55);
    expect(s?.popularitySource).toBe("host-match:tranco:D");
    expect(s?.popularityPin).toBe(false);
    // 平台托管页（github.com）不套 host 分
    const c = await repo.getSite(cline.id);
    expect(c?.popularityScore).toBe(0);
    expect(c?.popularitySource).toBeNull();
    expect(result.unmatchedEntryIds).toContain("nav-github-repo");
  });

  it("父域回退：唯一父域且唯一未认领条目才命中；歧义跳过不猜", async () => {
    const cat = await repo.createCategory({ title: "父域分类" });
    const gitlab = await repo.createSite({ url: "https://about.gitlab.example.com/", title: "GitLab", categoryId: cat.id });
    const ambiguous = await repo.createSite({ url: "https://sub.ambig.example.org/", title: "Ambig", categoryId: cat.id });
    const result = await repo.applyPopularityScores([
      { id: "nav-gitlab-parent", url: "https://gitlab.example.com/", score: 59.55, source: "tranco:G" },
      { id: "nav-ambig-p1", url: "https://ambig.example.org/", score: 30, source: "tranco:A" },
      { id: "nav-ambig-p2", url: "https://www.ambig.example.org/", score: 31, source: "tranco:A" },
    ]);
    expect(result.matchedByParent).toBe(1);
    const s = await repo.getSite(gitlab.id);
    expect(s?.popularityScore).toBe(59.55);
    expect(s?.popularitySource).toBe("parent-domain:tranco:G");
    // 父域有多条未认领条目 → 歧义跳过
    expect((await repo.getSite(ambiguous.id))?.popularityScore).toBe(0);
    expect(result.unmatchedEntryIds).toContain("nav-ambig-p1");
    expect(result.unmatchedEntryIds).toContain("nav-ambig-p2");
  });

  it("S5：popularity 压 sort；keyset 游标翻页无重复无漏行", async () => {
    const cat = await repo.createCategory({ title: "列表排序分类" });
    const made: Array<{ id: string; pop: number; sort: number; trend: number }> = [];
    // 构造同分并列（pop 相同靠 sort/trend/id 决胜）以压测游标边界
    const specs = [
      { pop: 90, sort: 5, trend: 1 },
      { pop: 90, sort: 5, trend: 9 },
      { pop: 90, sort: 2, trend: 0 },
      { pop: 50, sort: 0, trend: 100 },
      { pop: 50, sort: 0, trend: 100 },
      { pop: 0, sort: 0, trend: 0 },
      { pop: 0, sort: 1, trend: 0 },
      { pop: 10, sort: 9, trend: 0 },
    ];
    for (let i = 0; i < specs.length; i++) {
      const s = await repo.createSite({
        url: `https://list-${i}.example.com`,
        title: `List ${i}`,
        categoryId: cat.id,
      });
      await repo.run("UPDATE sites SET sort = ? WHERE id = ?", [specs[i]!.sort, s.id]);
      made.push({ id: s.id, ...specs[i]! });
    }
    await repo.applyPopularityScores(
      made.map((m, i) => ({ id: m.id, url: `https://list-${i}.example.com`, score: m.pop, source: "test" })),
    );
    await repo.setTrendScores(made.map((m) => ({ id: m.id, trendScore: m.trend })));

    const full = await repo.listSites({ categoryId: cat.id, limit: 100 });
    expect(full.map((s) => s.id)).toHaveLength(specs.length);
    // 期望序：pop90 组 sort ASC（sort2 先）→ sort5 组 trend DESC；pop50 组 id 决胜；pop10；pop0 组 sort ASC
    const expected = [...made]
      .sort((a, b) => b.pop - a.pop || a.sort - b.sort || b.trend - a.trend || (a.id < b.id ? -1 : 1))
      .map((m) => m.id);
    expect(full.map((s) => s.id)).toEqual(expected);
    // popularity 压 sort 的直观证据：pop50/sort0 排在 pop10/sort9 之前，且 pop90/sort5 排在 pop50 之前
    expect(full[0]!.popularityScore).toBe(90);

    // keyset 翻页：每页 3 条，拼起来必须与全量一致（无重复、无漏行）
    const paged: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const rows = await repo.listSites({ categoryId: cat.id, limit: 3, cursor });
      if (rows.length === 0) break;
      paged.push(...rows.map((s) => s.id));
      cursor = encodeKeysetCursor(siteKeysetValues(rows[rows.length - 1]!));
      if (rows.length < 3) break;
    }
    expect(paged).toEqual(expected);
    expect(new Set(paged).size).toBe(paged.length);
  });

  it("S6 browse：pin 站排在高分非 pin 站之前，featured 次于 popularity", async () => {
    const cat = await repo.createCategory({ title: "浏览排序分类" });
    const official = await repo.createSite({ url: "https://official.example.gov", title: "官方入口", categoryId: cat.id });
    const famous = await repo.createSite({ url: "https://famous.example.com", title: "高知名度", categoryId: cat.id });
    const featuredLow = await repo.createSite({ url: "https://featured.example.com", title: "精选低分", categoryId: cat.id });
    await repo.run("UPDATE sites SET featured = 1 WHERE id = ?", [featuredLow.id]);
    await repo.applyPopularityScores([
      { id: official.id, url: "https://official.example.gov", score: 15, source: "test", pin: true },
      { id: famous.id, url: "https://famous.example.com", score: 95, source: "test" },
      { id: featuredLow.id, url: "https://featured.example.com", score: 30, source: "test" },
    ]);
    const result = await search.search({ q: "", categoryId: cat.id, limit: 10 });
    const ids = result.hits.map((h) => h.siteId);
    expect(ids).toEqual([official.id, famous.id, featuredLow.id]);
  });
});
