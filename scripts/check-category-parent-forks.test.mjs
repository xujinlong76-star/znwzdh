import { describe, expect, it } from "vitest";
import { assessCategoryParentForks, loadRegistryAndForks } from "./check-category-parent-forks.mjs";

/**
 * 类目父级分叉生产核对判据单测（R7 证伪形态）：
 * 合成生产行 = 注册表投影 + 已登记的 13 父级分叉 + 4 UUID id 分叉 +
 * 未分类根，应恰好相等判绿；白名单故意删 inference-and-deployment
 * 一条（审计设计指定的证伪）必须判红，收敛未删登记、新分叉同样判红。
 * 注册表/白名单走脚本同款零依赖文本解析，不 import core TS（牵 pinyin-pro）。
 */
const { registry, parentForks, idForks } = loadRegistryAndForks();
const registryId = (slug) => `reg-${slug}`;

function prodRows() {
  const parentFork = new Map(parentForks.map((f) => [f.slug, f.prodParent]));
  const idFork = new Map(idForks.map((f) => [f.slug, f.prodId]));
  const rows = registry.map((entry) => ({
    id: idFork.get(entry.slug) ?? registryId(entry.slug),
    slug: entry.slug,
    parentId: entry.parentSlug
      ? registryId(parentFork.get(entry.slug) ?? entry.parentSlug)
      : null,
  }));
  rows.push({ id: "cat-uncategorized", slug: "uncategorized", parentId: null });
  return rows;
}

const assess = (rows, parents = parentForks, ids = idForks) =>
  assessCategoryParentForks(rows, registry, parents, ids);

describe("check-category-parent-forks 判据", () => {
  it("注册表解析出 14 根 242 叶，白名单恰 13+4", () => {
    expect(registry.filter((e) => !e.parentSlug)).toHaveLength(14);
    expect(registry.filter((e) => e.parentSlug)).toHaveLength(242);
    expect(parentForks).toHaveLength(13);
    expect(idForks).toHaveLength(4);
  });

  it("生产分叉恰为白名单 13+4 时判绿", () => {
    const result = assess(prodRows());
    expect(result.problems).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.actualParentForks).toHaveLength(13);
    expect(result.actualIdForks).toHaveLength(4);
  });

  it("R7 证伪：白名单故意删 inference-and-deployment 一条判红", () => {
    const shrunk = parentForks.filter((f) => f.slug !== "inference-and-deployment");
    const result = assess(prodRows(), shrunk);
    expect(result.ok).toBe(false);
    expect(result.problems.join("\n")).toContain("inference-and-deployment");
  });

  it("搬叶收敛后登记未删判红（提示删登记）", () => {
    const rows = prodRows();
    rows.find((r) => r.slug === "tech-news").parentId = registryId("news-and-media");
    const result = assess(rows);
    expect(result.ok).toBe(false);
    expect(result.problems.join("\n")).toContain("tech-news");
    expect(result.problems.join("\n")).toContain("已收敛");
  });

  it("新父级分叉未登记判红", () => {
    const rows = prodRows();
    rows.find((r) => r.slug === "chat-assistants").parentId = registryId("entertainment");
    const result = assess(rows);
    expect(result.ok).toBe(false);
    expect(result.problems.join("\n")).toContain("chat-assistants");
  });

  it("新 UUID id 分叉与注册表叶缺失判红", () => {
    const rows = prodRows().filter((r) => r.slug !== "chat-assistants");
    rows.find((r) => r.slug === "ai-search-knowledge").id =
      "00000000-0000-4000-8000-000000000001";
    const result = assess(rows);
    expect(result.ok).toBe(false);
    expect(result.problems.join("\n")).toContain("chat-assistants");
    expect(result.problems.join("\n")).toContain("ai-search-knowledge");
  });
});
