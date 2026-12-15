/**
 * 分类页正文模块（2026-12-15）的边界契约。
 *
 * 背景：分类页此前只有站点列表，属目录站典型薄内容。本轮补「介绍 + FAQ」，
 * 但文案只能来自页面已有的真实数字，不能变成模板空话或 SEO 断言。
 *
 * 这里锁四条：
 *   1. 数字与分类名必须来自入参，不编造；
 *   2. total <= 0 时不出文案（不写「0 个」）；
 *   3. 不出现「最好 / 第一 / 排名 / 评分」这类无数据支撑的断言；
 *   4. FAQ 固定 3 条，答案长度可控（百度建议 50 字内，这里放宽到 70）。
 */
import { describe, expect, it } from "vitest";
import { categoryFaqs, categoryIntroParagraphs } from "../src/lib/seo/category-copy";

const base = {
  name: "AI 工具",
  parentName: "人工智能",
  total: 337,
  childNames: ["AI 写作", "AI 绘图", "AI 编程"],
  siblingNames: ["AI 学习", "AI 语音"],
  topSiteTitles: ["DeepSeek", "Kimi", "通义千问"],
  topTags: ["免费额度", "智能体"],
};

describe("分类页正文文案", () => {
  it("介绍段落用真实数字与分类名，且不出现绝对化断言", () => {
    const paragraphs = categoryIntroParagraphs(base);
    expect(paragraphs.length).toBeGreaterThanOrEqual(2);

    const text = paragraphs.join("");
    expect(text).toContain("AI 工具");
    expect(text).toContain("337");
    expect(text).toContain("DeepSeek");
    expect(text).toContain("AI 写作");

    for (const banned of ["最好", "第一", "排名", "评分", "顶级", "100%"]) {
      expect(text).not.toContain(banned);
    }
  });

  it("根分类有子分类时写子分类，叶子页写父级归属", () => {
    const root = categoryIntroParagraphs({ ...base, parentName: null });
    expect(root.join("")).not.toContain("属于「");

    const leaf = categoryIntroParagraphs({ ...base, childNames: [] });
    expect(leaf.join("")).toContain("属于「人工智能」");
  });

  it("total 为 0 或分类名为空时不出文案", () => {
    expect(categoryIntroParagraphs({ ...base, total: 0 })).toEqual([]);
    expect(categoryFaqs({ ...base, total: 0 })).toEqual([]);
    expect(categoryIntroParagraphs({ ...base, name: "  " })).toEqual([]);
  });

  it("FAQ 固定 3 条，答案长度受控且带真实数字", () => {
    const faqs = categoryFaqs(base);
    expect(faqs).toHaveLength(3);
    expect(faqs[0]!.answer).toContain("337");
    for (const faq of faqs) {
      expect(faq.question.endsWith("？")).toBe(true);
      expect(faq.answer.length).toBeLessThanOrEqual(70);
    }
  });
});