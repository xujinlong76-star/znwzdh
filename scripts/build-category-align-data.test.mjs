import { describe, expect, it } from "vitest";
import { buildCategoryAlignData, parseBuildCategoryAlignArgs } from "./build-category-align-data.mjs";

/**
 * 类目对齐数据生成器校验测试：逐站目标根/叶 slug+标题、id 唯一、
 * 根下直挂站叶=根、空 slug 报错。
 */

function navDoc() {
  return {
    navigationItems: [
      {
        id: "reg-learning",
        title: "学习成长",
        items: [{ id: "nav-root-item", href: "https://root.example" }],
        subCategories: [
          {
            id: "reg-exam-prep",
            title: "考试备考",
            items: [{ id: "nav-yanzhao", href: "https://yz.example" }],
          },
        ],
      },
    ],
  };
}

describe("buildCategoryAlignData", () => {
  it("正常编译：叶站带根/叶 slug+标题，根下直挂站叶=根", () => {
    const { errors, data } = buildCategoryAlignData(navDoc(), { version: "v1", generatedAt: "2026-12-02" });
    expect(errors).toEqual([]);
    expect(data.entries).toEqual([
      {
        id: "nav-root-item",
        url: "https://root.example",
        rootSlug: "learning",
        rootTitle: "学习成长",
        leafSlug: "learning",
        leafTitle: "学习成长",
      },
      {
        id: "nav-yanzhao",
        url: "https://yz.example",
        rootSlug: "learning",
        rootTitle: "学习成长",
        leafSlug: "exam-prep",
        leafTitle: "考试备考",
      },
    ]);
  });

  it("id 重复报错", () => {
    const doc = navDoc();
    doc.navigationItems[0].subCategories[0].items.push({ id: "nav-yanzhao", href: "https://dup.example" });
    const { errors, data } = buildCategoryAlignData(doc, { version: "v1", generatedAt: "2026-12-02" });
    expect(data).toBeNull();
    expect(errors.some((e) => e.includes("重复"))).toBe(true);
  });

  it("url 为空报错", () => {
    const doc = navDoc();
    doc.navigationItems[0].subCategories[0].items[0].href = "";
    const { errors, data } = buildCategoryAlignData(doc, { version: "v1", generatedAt: "2026-12-02" });
    expect(data).toBeNull();
    expect(errors.some((e) => e.includes("url 为空"))).toBe(true);
  });
});

describe("parseBuildCategoryAlignArgs 参数 fail-closed", () => {
  it("默认与合法形式（空格/等号）照常解析", () => {
    expect(parseBuildCategoryAlignArgs([])).toEqual({ version: "2026-12-02.1", date: "2026-12-02", check: false });
    expect(parseBuildCategoryAlignArgs(["--version", "v2", "--date=2027-01-01", "--check"]))
      .toEqual({ version: "v2", date: "2027-01-01", check: true });
  });

  it("未知/拼错、缺值、空值、重复、带值 --check 一律抛错，不落入写盘", () => {
    for (const argv of [
      ["--chek"], ["--version"], ["--version="], ["--date", "--check"],
      ["--check=true"], ["--check", "--check"], ["--version", "a", "--version=b"],
      ["positional"], ["--unknown=1"],
    ]) {
      expect(() => parseBuildCategoryAlignArgs(argv), argv.join(" ")).toThrow();
    }
  });

  it("非法日期（非真实日历日/格式错）抛错", () => {
    expect(() => parseBuildCategoryAlignArgs(["--date", "2027-02-30"])).toThrow();
    expect(() => parseBuildCategoryAlignArgs(["--date=2027/01/01"])).toThrow();
  });
});
