/**
 * 整包回落停用分类整族剔除守卫。
 *
 * findDocCategoryHitByRef 是 proxy 存在性闸（detail-gate）与分类页
 * （category-board）共用的整包定位：两处都直接用 hit 判定/渲染、
 * 不再查根 enabled。此前叶循环查子叶 enabled 却漏根——停用根、以及
 * 停用根下的子叶，都能经整包回落复活成可索引分类页；根 hit.items
 * 还混入停用子叶条目，与 docHitSiteTotal 的计数口径自相矛盾。
 * 与视频停用分类整族剔除（#1799/#1800）同口径。
 */
import { describe, expect, it } from "vitest";

import { docHitSiteTotal, findDocCategoryHitByRef } from "../src/lib/seo/doc-category";
import type { NavigationData } from "../src/types/navigation";

const doc = {
  navigationItems: [
    {
      id: "dead-root",
      title: "停用根",
      enabled: false,
      items: [{ id: "s1", title: "站1", url: "https://a.example.com" }],
      subCategories: [
        {
          id: "dead-leaf",
          title: "停用根下的叶",
          items: [{ id: "s2", title: "站2", url: "https://b.example.com" }],
        },
      ],
    },
    {
      id: "live-root",
      title: "活根",
      items: [{ id: "s3", title: "站3", url: "https://c.example.com" }],
      subCategories: [
        {
          id: "live-leaf",
          title: "活叶",
          items: [{ id: "s4", title: "站4", url: "https://d.example.com" }],
        },
        {
          id: "off-leaf",
          title: "停用叶",
          enabled: false,
          items: [{ id: "s5", title: "站5", url: "https://e.example.com" }],
        },
      ],
    },
  ],
} as unknown as NavigationData;

describe("findDocCategoryHitByRef：停用分类整族剔除", () => {
  it("停用根不命中（整包回落不复活）", () => {
    expect(findDocCategoryHitByRef(doc, "dead-root")).toBeNull();
  });

  it("停用根下的子叶不命中（叶本身 enabled 也不放行）", () => {
    expect(findDocCategoryHitByRef(doc, "dead-leaf")).toBeNull();
  });

  it("活根命中且 items 不含停用子叶条目，与计数口径一致", () => {
    const hit = findDocCategoryHitByRef(doc, "live-root");
    expect(hit).not.toBeNull();
    expect(hit!.items.map((i) => i.id)).toEqual(["s3", "s4"]);
    expect(docHitSiteTotal(hit!)).toBe(2);
  });

  it("活叶命中、停用叶不命中、不存在不命中（既有口径不变）", () => {
    expect(findDocCategoryHitByRef(doc, "live-leaf")?.category.id).toBe("live-leaf");
    expect(findDocCategoryHitByRef(doc, "off-leaf")).toBeNull();
    expect(findDocCategoryHitByRef(doc, "nope")).toBeNull();
  });
});
