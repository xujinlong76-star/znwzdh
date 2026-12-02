/**
 * 类目对齐回填（2026-12-02 全集打分线）：
 *  - alignSiteCategories：id 优先、规范化 URL 次之；只写 sites.category_id；
 *    错类站迁回种子策展叶；已对齐站不写（幂等重放 moved=0）；
 *    目标叶缺失时经权威树补齐并记入回滚快照；
 *    目标为一级根的条目跳过（站点归属边界）；未匹配条目逐项报告；
 *    写后 data_version 递增（触发器）。
 *  - restoreSiteCategories：迁回原类目并删除已空的新建类目。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CATEGORY_REGISTRY_ROOTS, registryId } from "@navhub/core";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { readNavDataVersion } from "../src/repository/nav-version.ts";

describe("类目对齐回填", () => {
  let db: Db;
  let repo: Repository;
  const root = CATEGORY_REGISTRY_ROOTS.find((r) => r.leaves.length >= 2)!;
  const leafA = root.leaves[0]!;
  const leafB = root.leaves[1]!;
  const entryFor = (id: string, url: string, leaf = leafA) => ({
    id,
    url,
    rootSlug: root.slug,
    rootTitle: root.title,
    leafSlug: leaf.slug,
    leafTitle: leaf.title,
  });

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
    await repo.seedCategoryRegistry();
  });

  afterAll(async () => {
    await db.close();
  });

  it("错类站按 id 与 URL 两种命中迁回策展叶；已对齐站不写；只改 category_id", async () => {
    const wrongById = await repo.createSite({ url: "https://align-id.example.com", title: "错类ID", categoryId: registryId(leafB.slug) });
    const wrongByUrl = await repo.createSite({ url: "https://align-url.example.com/path", title: "错类URL", categoryId: registryId(leafB.slug) });
    const aligned = await repo.createSite({ url: "https://align-ok.example.com", title: "已对齐", categoryId: registryId(leafA.slug) });
    await repo.run("UPDATE sites SET sort = 9, popularity_score = 55 WHERE id = ?", [wrongById.id]);

    const versionBefore = await readNavDataVersion(repo);
    const result = await repo.alignSiteCategories([
      entryFor(wrongById.id, "https://align-id.example.com"),
      // id 不在库里，靠规范化 URL 命中（尾斜杠差异由 canonicalizeUrl 吸收）
      entryFor("nav-not-in-db", "https://align-url.example.com/path/"),
      entryFor(aligned.id, "https://align-ok.example.com"),
      entryFor("nav-ghost", "https://ghost.example.com"),
    ]);
    expect(result.matchedById).toBe(2);
    expect(result.matchedByUrl).toBe(1);
    expect(result.unmatchedEntryIds).toEqual(["nav-ghost"]);
    expect(result.moved).toBe(2);
    expect(result.alreadyAligned).toBe(1);
    expect(result.createdCategoryIds).toEqual([]);
    expect(result.skippedRootTargets).toEqual([]);

    const s1 = await repo.getSite(wrongById.id);
    expect(s1?.categoryId).toBe(registryId(leafA.slug));
    // 不动其他字段
    expect(s1?.title).toBe("错类ID");
    expect(s1?.sort).toBe(9);
    expect(s1?.popularityScore).toBe(55);
    expect((await repo.getSite(wrongByUrl.id))?.categoryId).toBe(registryId(leafA.slug));
    expect((await repo.getSite(aligned.id))?.categoryId).toBe(registryId(leafA.slug));

    const versionAfter = await readNavDataVersion(repo);
    expect(versionAfter!).toBeGreaterThan(versionBefore!);

    // 幂等重放：moved=0、无回滚行
    const replay = await repo.alignSiteCategories([
      entryFor(wrongById.id, "https://align-id.example.com"),
      entryFor("nav-not-in-db", "https://align-url.example.com/path/"),
    ]);
    expect(replay.moved).toBe(0);
    expect(replay.alreadyAligned).toBe(2);
    expect(replay.rollback.rows).toEqual([]);

    // 回滚：迁回原类目
    const restored = await repo.restoreSiteCategories(result.rollback);
    expect(restored).toBe(2);
    expect((await repo.getSite(wrongById.id))?.categoryId).toBe(registryId(leafB.slug));
    expect((await repo.getSite(wrongByUrl.id))?.categoryId).toBe(registryId(leafB.slug));
  });

  it("目标叶缺失时经权威树补齐；回滚后新建类目被删除", async () => {
    const leafC = root.leaves[2] ?? leafB;
    await repo.deleteCategory(registryId(leafC.slug));
    expect(await repo.getCategory(registryId(leafC.slug))).toBeNull();

    const site = await repo.createSite({ url: "https://align-create.example.com", title: "待迁", categoryId: registryId(leafB.slug) });
    const result = await repo.alignSiteCategories([entryFor(site.id, "https://align-create.example.com", leafC)]);
    expect(result.moved).toBe(1);
    expect(result.createdCategoryIds).toContain(registryId(leafC.slug));
    expect((await repo.getSite(site.id))?.categoryId).toBe(registryId(leafC.slug));
    const created = await repo.getCategory(registryId(leafC.slug));
    expect(created?.parentId).toBe(registryId(root.slug));

    const restored = await repo.restoreSiteCategories(result.rollback);
    expect(restored).toBe(1);
    expect((await repo.getSite(site.id))?.categoryId).toBe(registryId(leafB.slug));
    // 新建类目已空 → 删除；根类目（播种已有）不受影响
    expect(await repo.getCategory(registryId(leafC.slug))).toBeNull();
    expect(await repo.getCategory(registryId(root.slug))).not.toBeNull();
  });

  it("目标为一级根的条目跳过不迁站（站点归属边界）", async () => {
    const site = await repo.createSite({ url: "https://align-root.example.com", title: "根目标", categoryId: registryId(leafB.slug) });
    const result = await repo.alignSiteCategories([
      { id: site.id, url: "https://align-root.example.com", rootSlug: root.slug, rootTitle: root.title, leafSlug: root.slug, leafTitle: root.title },
    ]);
    expect(result.moved).toBe(0);
    expect(result.skippedRootTargets).toEqual([site.id]);
    expect((await repo.getSite(site.id))?.categoryId).toBe(registryId(leafB.slug));
  });
});
