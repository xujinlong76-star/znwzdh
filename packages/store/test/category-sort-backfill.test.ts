/**
 * 分类排序回填（数据线 2026-12-02）：
 *  - registryCategorySortTargets：根 = 根 sort×1000，叶 = 根量纲 + 叶声明序；
 *    目标覆盖全部注册表根/叶且单调不重（根间、叶间相对序与注册表一致）。
 *  - applyCategorySortOrder：注册表类目写单量纲 sort；非注册表类目推到尾量纲
 *    （2026-12-02 全集线：旧断言「用户类目不动」按新行为改写——sort=42/999 这类
 *    小值在单量纲下会排到注册表根（1000 起）之前，相对序全靠巧合；尾量纲保留
 *    非注册表类目彼此的相对序）；幂等重放 changed=0；回滚快照可恢复；
 *    写后 data_version 递增。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CATEGORY_REGISTRY_ROOTS, registryId } from "@navhub/core";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { registryCategorySortTargets } from "../src/repository/category-sort.ts";
import { readNavDataVersion } from "../src/repository/nav-version.ts";

describe("分类排序回填", () => {
  let db: Db;
  let repo: Repository;

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
    await repo.seedCategoryRegistry();
  });

  afterAll(async () => {
    await db.close();
  });

  it("目标单量纲：根 sort×1000、叶紧随其根且按声明序递增", () => {
    const targets = registryCategorySortTargets();
    const bySlug = new Map(targets.map((t) => [t.slug, t.sort]));
    expect(targets.length).toBe(CATEGORY_REGISTRY_ROOTS.reduce((n, r) => n + 1 + r.leaves.length, 0));
    const sorts = targets.map((t) => t.sort);
    expect(new Set(sorts).size).toBe(sorts.length);
    for (const root of CATEGORY_REGISTRY_ROOTS) {
      expect(bySlug.get(root.slug)).toBe(root.sort * 1000);
      root.leaves.forEach((leaf, i) => {
        expect(bySlug.get(leaf.slug)).toBe(root.sort * 1000 + i + 1);
      });
    }
  });

  it("回填改注册表类目 sort 并把非注册表类目推到尾量纲，幂等且可回滚", async () => {
    // 播种后先把量纲打乱：注册表叶写全局计数、非注册表类目写小值
    const root = CATEGORY_REGISTRY_ROOTS[0];
    const leaf = root.leaves[0];
    await repo.run("UPDATE categories SET sort = 999 WHERE id = ?", [registryId(root.slug)]);
    await repo.run("UPDATE categories SET sort = 5 WHERE id = ?", [registryId(leaf.slug)]);
    const userCat = await repo.createCategory({ title: "用户自建类目" });
    await repo.run("UPDATE categories SET sort = 42 WHERE id = ?", [userCat.id]);
    const uncat = await repo.createCategory({ title: "未分类" });
    await repo.run("UPDATE categories SET sort = 999 WHERE id = ?", [uncat.id]);

    const versionBefore = await readNavDataVersion(repo);
    const applied = await repo.applyCategorySortOrder();
    expect(applied.changed).toBeGreaterThan(0);
    expect(applied.unmatchedSlugs).toEqual([]);

    const rootAfter = await repo.getCategory(registryId(root.slug));
    const leafAfter = await repo.getCategory(registryId(leaf.slug));
    const userAfter = await repo.getCategory(userCat.id);
    const uncatAfter = await repo.getCategory(uncat.id);
    expect(rootAfter?.sort).toBe(root.sort * 1000);
    expect(leafAfter?.sort).toBe(root.sort * 1000 + 1);
    // 尾量纲：非注册表类目排在全部注册表量纲之后，且彼此相对序保留（42 在 999 前）
    const maxRegistrySort = Math.max(...registryCategorySortTargets().map((t) => t.sort));
    expect(userAfter?.sort).toBeGreaterThan(maxRegistrySort);
    expect(uncatAfter?.sort).toBeGreaterThan(userAfter!.sort);
    expect(await readNavDataVersion(repo)).toBeGreaterThan(versionBefore);

    // 幂等：重放 changed=0
    const replay = await repo.applyCategorySortOrder();
    expect(replay.changed).toBe(0);
    expect(replay.rollback).toEqual([]);

    // 回滚：恢复打乱前的值（含尾量纲行）
    const restored = await repo.restoreCategorySortOrder(applied.rollback);
    expect(restored).toBe(applied.rollback.length);
    expect((await repo.getCategory(registryId(root.slug)))?.sort).toBe(999);
    expect((await repo.getCategory(registryId(leaf.slug)))?.sort).toBe(5);
    expect((await repo.getCategory(userCat.id))?.sort).toBe(42);
    expect((await repo.getCategory(uncat.id))?.sort).toBe(999);
  });
});
