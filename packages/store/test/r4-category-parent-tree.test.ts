/**
 * R4 回归锁：类目子树检索必须按 parent_id 遍历（与前端 descendantSiteCounts 同源），
 * 不再信任可能漂移的物化路径 anchor 前缀。
 *
 * 复现真实 navhub.db 生产隐患（2026-12-22）：
 * - ai-tools 子叶 reg-prompt-engineering(32) / reg-inference-and-deployment(29)
 *   的 anchor 漏了 `reg-` 前缀 → 聚合计数 1233，分页查询 1172（精确差 61）；
 * - backend-and-cloud / consumer-life / entertainment / learning-growth 子叶
 *   为平铺 anchor → 根页漏 165–355 站；
 * - content-creation / entertainment 下已迁入子叶保留旧 anchor
 *   reg-news-and-media/* / reg-short-drama/* → 旧根串入 270 / 17 站。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { SearchEngine } from "../src/search.ts";

describe("R4：类目子树检索以 parent_id 为唯一树源", () => {
  let db: Db;
  let repo: Repository;
  let search: SearchEngine;

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
    search = new SearchEngine({ db, fts: null, vectors: null });
    const now = new Date().toISOString();
    const insertCat = (id: string, anchor: string, parentId: string | null, title: string, slug: string) =>
      db.sqlite!
        .prepare(
          `INSERT INTO categories (id, anchor, parent_id, title, slug, sort, enabled, source, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, 1, 'test', ?, ?)`,
        )
        .run(id, anchor, parentId, title, slug, now, now);

    await insertCat("reg-root-a", "reg-root-a", null, "根类 A", "root-a");
    await insertCat("reg-root-b", "reg-root-b", null, "根类 B", "root-b");
    // 1. 缺 reg- 前缀（ai-tools/prompt-engineering 同形）
    await insertCat("reg-child-slug-anchor", "root-a/child-slug", "reg-root-a", "子叶斜杠锚点", "child-slug");
    // 2. 平铺锚点（backend-and-cloud / consumer-life 同形）
    await insertCat("reg-child-flat-anchor", "reg-child-flat-anchor", "reg-root-a", "子叶平铺锚点", "child-flat");
    // 3. 迁树后残留旧根锚点（news-and-media → content-creation 同形）
    await insertCat("reg-child-moved", "reg-root-b/reg-child-moved", "reg-root-a", "子叶旧根锚点", "child-moved");
    // 4. 正常后代（属于 root-b）
    await insertCat("reg-child-b-real", "reg-root-b/reg-child-b-real", "reg-root-b", "B 真实子叶", "child-b-real");
    // 5. 脏环节点（防无限循环）
    await insertCat("reg-cyc-1", "reg-cyc-1", "reg-cyc-2", "环1", "cyc-1");
    await insertCat("reg-cyc-2", "reg-cyc-2", "reg-cyc-1", "环2", "cyc-2");

    const addSite = (title: string, url: string, categoryId: string) =>
      repo.createSite({ title, url, description: `${title} 描述`, categoryId, status: "active", enabled: true });

    await addSite("SlugAnchorSite", "https://slug-anchor.example.com", "reg-child-slug-anchor");
    await addSite("FlatAnchorSite", "https://flat-anchor.example.com", "reg-child-flat-anchor");
    await addSite("MovedAnchorSite", "https://moved-anchor.example.com", "reg-child-moved");
    await addSite("RealBSite", "https://real-b.example.com", "reg-child-b-real");
    await addSite("CycleSite1", "https://cyc1.example.com", "reg-cyc-1");
  });

  afterAll(async () => {
    await db.close();
  });

  it("根类 A 包含所有 parent_id 归属子叶（缺前缀/平铺/旧根锚点均不漏）", async () => {
    const res = await search.search({ q: "", categoryId: "root-a", statuses: ["active"], limit: 50, offset: 0 });
    const sites = await repo.getSitesByIds(res.hits.map((h) => h.siteId));
    const titles = [...sites.values()].map((s) => s.title).sort();
    expect(titles).toEqual(["FlatAnchorSite", "MovedAnchorSite", "SlugAnchorSite"]);
    expect(res.hasMore).toBe(false);
  });

  it("根类 B 不再被已迁走子叶的旧 anchor 串入", async () => {
    const res = await search.search({ q: "", categoryId: "root-b", statuses: ["active"], limit: 50, offset: 0 });
    const sites = await repo.getSitesByIds(res.hits.map((h) => h.siteId));
    const titles = [...sites.values()].map((s) => s.title).sort();
    expect(titles).toEqual(["RealBSite"]);
  });

  it("parent_id 成环时不死循环且能正常返回", async () => {
    const res = await search.search({ q: "", categoryId: "cyc-1", statuses: ["active"], limit: 50, offset: 0 });
    expect(res.hits.length).toBe(1);
  });
});
