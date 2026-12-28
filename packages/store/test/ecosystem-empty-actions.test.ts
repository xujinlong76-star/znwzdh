import { describe, expect, it } from "vitest";
import { rowToSite } from "../src/repository/dialect.ts";

/**
 * 空数组陷阱守卫（2026-12-29 详情页子站根因）：
 * metadata.actions=[] 时旧实现 Array.isArray 为真，策展兜底永不触发，
 * 生态大站详情页子站区恒为空。本测试在旧实现上必红（actions 长度 0）。
 */
describe("rowToSite 空数组不遮蔽策展兜底", () => {
  const base = {
    id: "baidu-1",
    slug: "baidu-home",
    url: "https://www.baidu.com/",
    title: "百度",
    status: "active",
    enabled: 1,
    created_at: 1791819092397,
    updated_at: 1791819092397,
  };

  it("metadata.actions=[] 时回落百度策展 13 条", () => {
    const site = rowToSite({ ...base, metadata: JSON.stringify({ actions: [] }) });
    expect(site.actions?.length).toBe(13);
  });

  it("metadata.actions 非空时以库内为准", () => {
    const custom = [{ id: "x", label: "自定义", urlTemplate: "https://example.com/" }];
    const site = rowToSite({ ...base, metadata: JSON.stringify({ actions: custom }) });
    expect(site.actions).toEqual(custom);
  });

  it("metadata.relations=[] 时回落策展 relations（ChatGPT 3 条平替）", () => {
    const site = rowToSite({
      ...base,
      id: "chatgpt-1",
      slug: "chatgpt",
      url: "https://chatgpt.com",
      title: "ChatGPT",
      metadata: JSON.stringify({ actions: [], relations: [] }),
    });
    expect(site.relations?.length).toBe(3);
    // ChatGPT 子站第二批首站：10 条验活子站同轮挂接
    expect(site.actions?.length).toBe(10);
  });

  it("metadata.relations 非空时以库内为准", () => {
    const custom = [{ targetTitle: "X", targetUrl: "https://example.com/", relationType: "alternative" }];
    const site = rowToSite({
      ...base,
      url: "https://chatgpt.com",
      title: "ChatGPT",
      metadata: JSON.stringify({ relations: custom }),
    });
    expect(site.relations).toEqual(custom);
  });
});
