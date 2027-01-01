/**
 * 播种零分叉（2026-12-29 类目父级分叉守卫，CI 层 c）：
 * 全新内存库 seedCategoryRegistry 后，逐叶 parentId 必须恰为
 * reg-<注册表父级>、id 恰为 reg-<slug>——证明生产 13 叶父级分叉 +
 * 4 叶 UUID id 分叉只来自生产历史数据，播种逻辑不制造新分叉。
 * 白名单本体与生产恰好相等比对见 packages/core/src/category-parent-forks.ts
 * 与 scripts/check-category-parent-forks.mjs。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CATEGORY_REGISTRY, registryId } from "@navhub/core";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";

describe("播种零分叉：全新库父级与 id 逐条等于注册表", () => {
  let db: Db;
  let repo: Repository;

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
  });

  afterAll(async () => {
    await db.close();
  });

  it("seedCategoryRegistry 全量成功，逐根逐叶 parentId/id 与注册表恰好相等", async () => {
    const result = await repo.seedCategoryRegistry();
    expect(result.failed).toEqual([]);
    expect(result.total).toBe(CATEGORY_REGISTRY.length);

    const rows = await repo.listCategories();
    const bySlug = new Map(rows.map((r) => [r.slug, r]));
    for (const entry of CATEGORY_REGISTRY) {
      const row = bySlug.get(entry.slug);
      expect(row, `播种后缺类目 ${entry.slug}`).toBeDefined();
      expect(row!.id, `${entry.slug} 播种 id 必须是 reg-<slug>`).toBe(registryId(entry.slug));
      const expectedParent = entry.parentSlug ? registryId(entry.parentSlug) : null;
      expect(row!.parentId ?? null, `${entry.slug} 播种父级与注册表分叉`).toBe(expectedParent);
    }
  });

  it("重复播种幂等：第二次零新建、父级仍零分叉", async () => {
    const again = await repo.seedCategoryRegistry();
    expect(again.failed).toEqual([]);
    expect(again.created).toBe(0);
    const rows = await repo.listCategories();
    const bySlug = new Map(rows.map((r) => [r.slug, r]));
    const forks = CATEGORY_REGISTRY.filter((entry) => {
      const row = bySlug.get(entry.slug);
      const expectedParent = entry.parentSlug ? registryId(entry.parentSlug) : null;
      return !row || row.id !== registryId(entry.slug) || (row.parentId ?? null) !== expectedParent;
    });
    expect(forks.map((f) => f.slug)).toEqual([]);
  });
});
