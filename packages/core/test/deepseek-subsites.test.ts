import { describe, expect, it } from "vitest";
import { directSubLinks } from "../../../apps/web-overlay/src/lib/site-sub-links.ts";
import { getEnhancedSiteData } from "../src/ecosystem.ts";

const home = "https://chat.deepseek.com";

describe("DeepSeek 官网子站", () => {
  it.each([home, home + "/"])("%s 去掉自链后展示开放平台与中文 API 文档", (selfUrl) => {
    const { actions = [] } = getEnhancedSiteData(selfUrl);
    const visible = directSubLinks(actions, { selfUrl });
    expect(visible.map((link) => link.urlTemplate)).toEqual([
      "https://www.deepseek.com/platform/",
      "https://api-docs.deepseek.com/zh-cn/",
    ]);
    expect(new Set(actions.map((action) => action.id)).size).toBe(actions.length);
    expect(new Set(actions.map((action) => action.urlTemplate)).size).toBe(actions.length);
  });

  it("保留新会话微动作，但不把母站列为子站", () => {
    const { actions = [] } = getEnhancedSiteData(home);
    expect(actions).toContainEqual(expect.objectContaining({ id: "chat", urlTemplate: home }));
    expect(directSubLinks(actions, { selfUrl: home }).some((link) => link.id === "chat")).toBe(false);
  });

  it.each([home + ".evil.test", home + "/a/chat"])("%s 不继承首页动作", (selfUrl) => {
    const { actions = [] } = getEnhancedSiteData(selfUrl);
    expect(actions).toEqual([]);
    expect(directSubLinks(actions, { selfUrl })).toEqual([]);
  });
});
