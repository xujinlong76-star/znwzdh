/**
 * 分类排序回填（数据线 2026-12-02）：
 *  - registryCategorySortTargets：根 = 根 sort×1000，叶 = 根量纲 + 叶声明序；
 *    目标覆盖全部注册表根/叶且单调不重（根间、叶间相对序与注册表一致）。
 *  - applyCategorySortOrder：只写注册表类目的 sort；用户类目不动；
 *    幂等重放 changed=0；回滚快照可恢复；写后 data_version 递增。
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

  it("回填只改注册表类目 sort，幂等且可回滚", async () => {
    // 播种后先把量纲打乱：注册表叶写全局计数、用户类目写任意值
    const root = CATEGORY_REGISTRY_ROOTS[0];
    const leaf = root.leaves[0];
    await repo.run("UPDATE categories SET sort = 999 WHERE id = ?", [registryId(root.slug)]);
    await repo.run("UPDATE categories SET sort = 5 WHERE id = ?", [registryId(leaf.slug)]);
    const userCat = await repo.createCategory({ title: "用户自建类目" });
    await repo.run("UPDATE categories SET sort = 42 WHERE id = ?", [userCat.id]);

    const versionBefore = await readNavDataVersion(repo);
    const applied = await repo.applyCategorySortOrder();
    expect(applied.changed).toBeGreaterThan(0);
    expect(applied.unmatchedSlugs).toEqual([]);

    const rootAfter = await repo.getCategory(registryId(root.slug));
    const leafAfter = await repo.getCategory(registryId(leaf.slug));
    const userAfter = await repo.getCategory(userCat.id);
    expect(rootAfter?.sort).toBe(root.sort * 1000);
    expect(leafAfter?.sort).toBe(root.sort * 1000 + 1);
    expect(userAfter?.sort).toBe(42);
    expect(await readNavDataVersion(repo)).toBeGreaterThan(versionBefore);

    // 幂等：重放 changed=0
    const replay = await repo.applyCategorySortOrder();
    expect(replay.changed).toBe(0);
    expect(replay.rollback).toEqual([]);

    // 回滚：恢复打乱前的值
    const restored = await repo.restoreCategorySortOrder(applied.rollback);
    expect(restored).toBe(applied.rollback.length);
    expect((await repo.getCategory(registryId(root.slug)))?.sort).toBe(999);
    expect((await repo.getCategory(registryId(leaf.slug)))?.sort).toBe(5);
  });
});
