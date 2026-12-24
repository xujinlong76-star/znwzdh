/**
 * 类目权威树快照漂移守卫（2026-11-30 C 线）。
 *
 * 快照（lib/category-registry-snapshot.ts）是 @navhub/core 的生成副本；
 * web 运行时不得 import @navhub/core（生产镜像里没有 packages/core，
 * 直接 import 会让 docker build 报 Module not found: Can't resolve
 * '@navhub/core'）。所以快照必须与 core 逐项一致——本测试在仓库内
 * （测试期可解析 core，见 vitest.config.ts 的 alias）逐项核对。
 * 快照过期时：node scripts/generate-category-registry-snapshot.mjs 重新生成。
 */
import { describe, expect, it } from "vitest";
import { CATEGORY_REGISTRY, CATEGORY_REGISTRY_ROOTS, registryId } from "@navhub/core";
import {
  CATEGORY_REGISTRY_ROOT_SLUGS,
  CATEGORY_REGISTRY_SNAPSHOT,
  REGISTRY_BY_SLUG_SNAPSHOT,
  registryId as snapshotRegistryId,
} from "@/lib/category-registry-snapshot";

describe("category-registry-snapshot 与 @navhub/core 一致", () => {
  it("条数与顺序与 CATEGORY_REGISTRY 相同", () => {
    expect(CATEGORY_REGISTRY_SNAPSHOT.map((c) => c.slug)).toEqual(
      CATEGORY_REGISTRY.map((c) => c.slug),
    );
  });

  it("每条的 titleEn/icon/sort/legacyTitles 与 core 逐项一致", () => {
    for (const coreEntry of CATEGORY_REGISTRY) {
      const snap = REGISTRY_BY_SLUG_SNAPSHOT.get(coreEntry.slug);
      expect(snap, `快照缺 ${coreEntry.slug}`).toBeDefined();
      expect(snap?.titleEn).toBe(coreEntry.titleEn);
      expect(snap?.icon).toBe(coreEntry.icon ?? null);
      expect(snap?.sort).toBe(coreEntry.sort);
      expect(snap?.legacyTitles).toEqual([...(coreEntry.legacyTitles ?? [])]);
    }
  });

  it("根 slug 与 CATEGORY_REGISTRY_ROOTS 一致，registryId 同款", () => {
    expect([...CATEGORY_REGISTRY_ROOT_SLUGS]).toEqual(
      CATEGORY_REGISTRY_ROOTS.map((r) => r.slug),
    );
    for (const slug of CATEGORY_REGISTRY_ROOT_SLUGS) {
      expect(snapshotRegistryId(slug)).toBe(registryId(slug));
    }
  });
});
