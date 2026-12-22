/**
 * R4 目录数据一致性守卫（2026-12-22 公网实测复现）。
 *
 * 症状：ai-tools 分类页标称 1276，21 页分页去重只有 1215，差 61。
 * 根因：计数侧 descendantSiteCounts 按 parentId 树聚合，浏览侧
 * categoryWithDescendants 按 anchor 物化路径前缀展开；生产库 62 个类目
 * anchor 与 parentId 树不一致（如 prompt-engineering 32 站 +
 * inference-and-deployment 29 站 = 61），这些叶子被计数算入、被分页漏掉。
 *
 * 契约：同一时点同一快照下，分类 active 聚合计数 == 完整分页集合大小，
 * 末页之后 hasMore=false 且越界页为空。子树展开的单一源是 parentId 树，
 * anchor 只是物化缓存，漂移时不得改变可见集合。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { SearchEngine } from "../src/search.ts";

describe("R4：分类聚合计数与分页集合同源", () => {
  let db: Db;
  let repo: Repository;
  let search: SearchEngine;
  let rootId: string;
  const expectedIds = new Set<string>();

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
    search = new SearchEngine({ db, fts: null, vectors: null });

    const root = await repo.createCategory({ title: "R4根类目" });
    rootId = root.id;
    const leafA = await repo.createCategory({ title: "R4正常叶", parentId: root.id });
    const leafB = await repo.createCategory({ title: "R4漂移叶", parentId: root.id });
    const grand = await repo.createCategory({ title: "R4漂移孙", parentId: leafB.id });
    // 模拟生产存量：anchor 停留在旧 slug 路径，与 parentId 树不一致
    await repo.run("UPDATE categories SET anchor = ? WHERE id = ?", ["legacy-root/legacy-leaf", leafB.id]);
    await repo.run("UPDATE categories SET anchor = ? WHERE id = ?", ["legacy-root/legacy-leaf/legacy-grand", grand.id]);

    let n = 0;
    for (const cat of [leafA, leafB, grand]) {
      for (let i = 0; i < 3; i++) {
        const s = await repo.createSite({
          url: `https://r4-${n}.example.com`,
          title: `R4站点${n}`,
          categoryId: cat.id,
        });
        expectedIds.add(s.id);
        n += 1;
      }
    }
    // 非 active / 停用站点：计数与分页都不得算入
    const broken = await repo.createSite({
      url: "https://r4-broken.example.com",
      title: "R4坏站",
      categoryId: leafB.id,
    });
    await repo.run("UPDATE sites SET status = 'broken' WHERE id = ?", [broken.id]);
    const disabled = await repo.createSite({
      url: "https://r4-disabled.example.com",
      title: "R4停用站",
      categoryId: leafB.id,
    });
    await repo.run("UPDATE sites SET enabled = 0 WHERE id = ?", [disabled.id]);
  });

  afterAll(async () => {
    await db.close();
  });

  it("聚合计数（parentId 子树）== 完整分页集合，末页越界为空", async () => {
    // 计数侧：categorySiteCounts 原始行 + parentId 子树聚合（与 web descendantSiteCounts 同口径）
    const cats = await repo.listCategories();
    const raw = new Map((await repo.categorySiteCounts()).map((r) => [r.categoryId, r.sites]));
    const children = new Map<string, string[]>();
    for (const c of cats) {
      if (!c.parentId) continue;
      children.set(c.parentId, [...(children.get(c.parentId) ?? []), c.id]);
    }
    const subtree = new Set<string>();
    const walk = (id: string) => {
      if (subtree.has(id)) return;
      subtree.add(id);
      for (const k of children.get(id) ?? []) walk(k);
    };
    walk(rootId);
    const aggregate = [...subtree].reduce((sum, id) => sum + (raw.get(id) ?? 0), 0);
    expect(aggregate).toBe(expectedIds.size);

    // 分页侧：逐页收集，集合必须与计数同源
    const seen: string[] = [];
    let offset = 0;
    for (;;) {
      const page = await search.search({ q: "", statuses: ["active"], categoryId: rootId, limit: 4, offset } as never);
      seen.push(...page.hits.map((h) => h.siteId));
      if (!page.hasMore) break;
      offset += 4;
      expect(offset).toBeLessThan(100);
    }
    expect(new Set(seen).size).toBe(seen.length);
    expect(new Set(seen)).toEqual(expectedIds);
    expect(seen.length).toBe(aggregate);

    const beyond = await search.search({ q: "", statuses: ["active"], categoryId: rootId, limit: 4, offset: 100 } as never);
    expect(beyond.hits).toHaveLength(0);
    expect(beyond.hasMore).toBe(false);
  });
});
