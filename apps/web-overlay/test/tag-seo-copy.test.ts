/**
 * 标签页正文模块（2026-12-16）的边界契约。
 *
 * 背景：标签页 hero 之外只有站点卡片，属目录站薄内容。本轮补「介绍 + FAQ」，
 * 文案只能来自页面已有的真实数字，不能变成模板空话或 SEO 断言。
 *
 * 这里锁五条：
 *   1. 数字、标签名、代表站点必须来自入参，不编造；
 *   2. total <= 0 时不出文案（不写「0 个」）；
 *   3. 不出现「最好 / 第一 / 排名 / 评分」这类无数据支撑的断言；
 *   4. 截断（hasMore）时如实写「可能还有更多」，不报假总数；
 *   5. FAQ 固定 3 条，答案长度受控（≤70 字）。
 */
import { describe, expect, it } from "vitest";
import { tagFaqs, tagIntroParagraphs } from "../src/lib/seo/tag-copy";

const base = {
  name: "AI 编程",
  total: 48,
  truncated: false,
  topSiteTitles: ["Cursor", "GitHub Copilot", "通义灵码"],
  related: [
    { name: "AI 工具", sharedSites: 30 },
    { name: "代码助手", sharedSites: 22 },
    { name: "智能体", sharedSites: 12 },
  ],
};

describe("标签页正文文案", () => {
  it("介绍段落用真实数字与标签名，且不出现绝对化断言", () => {
    const paragraphs = tagIntroParagraphs(base);
    expect(paragraphs.length).toBeGreaterThanOrEqual(2);

    const text = paragraphs.join("");
    expect(text).toContain("AI 编程");
    expect(text).toContain("48");
    expect(text).toContain("Cursor");
    expect(text).toContain("AI 工具");

    for (const banned of ["最好", "第一", "排名", "评分", "顶级", "100%"]) {
      expect(text).not.toContain(banned);
    }
  });

  it("截断时如实写「可能还有更多」，不截断时写「当前收录」", () => {
    const truncated = tagIntroParagraphs({ ...base, truncated: true }).join("");
    expect(truncated).toContain("可能还有更多");

    const full = tagIntroParagraphs(base).join("");
    expect(full).toContain("当前收录");
    expect(full).not.toContain("可能还有更多");
  });

  it("无相关标签时不写空话，仍给出浏览路径", () => {
    const text = tagIntroParagraphs({ ...base, related: [] }).join("");
    expect(text).not.toContain("等标签一起出现");
    expect(text).toContain("页内筛选");
  });

  it("total 为 0 或标签名为空时不出文案", () => {
    expect(tagIntroParagraphs({ ...base, total: 0 })).toEqual([]);
    expect(tagFaqs({ ...base, total: 0 })).toEqual([]);
    expect(tagIntroParagraphs({ ...base, name: "  " })).toEqual([]);
  });

  it("FAQ 固定 3 条，答案长度受控且带真实数字", () => {
    const faqs = tagFaqs(base);
    expect(faqs).toHaveLength(3);
    expect(faqs[0]!.answer).toContain("48");
    for (const faq of faqs) {
      expect(faq.question.endsWith("？")).toBe(true);
      expect(faq.answer.length).toBeLessThanOrEqual(70);
    }
  });
});