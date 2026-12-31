import { describe, expect, it } from "vitest";
import { summarizeShortDescriptions } from "./seo-short-descriptions.mjs";

/**
 * 截断冒充全量守卫：旧版先 slice(--limit) 再计数，--limit=100 时
 * 待补总数与分类分布都被低报成前 100 条的子集；5000 条扫描封顶
 * 被截断时也无任何声明。pending/byCategory 必须始终是全量，
 * 展示条数走 shown，扫描截断走 truncated。
 */

const categoryNames = new Map([["ai", "AI 工具"]]);

function site(id, overrides = {}) {
  return {
    id,
    title: `站点${id}`,
    url: `https://example.com/${id}`,
    categoryId: "ai",
    visitCount: 0,
    description: "短",
    ...overrides,
  };
}

describe("seo-short-descriptions 截断不冒充全量", () => {
  it("--limit 只截断展示，pending 与 byCategory 仍是全量", () => {
    const report = summarizeShortDescriptions({
      sites: [site("a"), site("b"), site("c")],
      categoryNames,
      limit: 1,
      truncated: false,
    });
    expect(report.pending).toBe(3);
    expect(report.shown).toBe(1);
    expect(report.items).toHaveLength(1);
    expect(report.byCategory).toEqual({ "AI 工具": 3 });
    expect(report.truncated).toBe(false);
  });

  it("扫描封顶截断状态透传，不当全量", () => {
    const report = summarizeShortDescriptions({
      sites: [site("a")],
      categoryNames,
      limit: Infinity,
      truncated: true,
    });
    expect(report.truncated).toBe(true);
    expect(report.activeSites).toBe(1);
    expect(report.pending).toBe(1);
    expect(report.shown).toBe(1);
  });

  it("描述达标站点不计入待补，无 limit 时 shown 等于 pending", () => {
    const report = summarizeShortDescriptions({
      sites: [site("a"), site("b", { description: "这是一段足够长的站点描述文字用于测试达标过滤逻辑是否正确工作" })],
      categoryNames,
      limit: Infinity,
      truncated: false,
    });
    expect(report.pending).toBe(1);
    expect(report.shown).toBe(1);
    expect(report.items[0].id).toBe("a");
  });
});
