import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { WeatherPage } from "../src/app/weather/weather-page";
import { TagResultsBoard } from "../src/components/tag-results-board";
import type { HubSite } from "../src/lib/navhub-api/types";

/**
 * BUG 猎杀 G 线渲染守卫（#651）：移动端输入框字号 text-base（16px，防 iOS
 * 聚焦自动放大）+ sm 档回落小字号。此前只有源码字面量守卫，组件从未被
 * 真实渲染执行，patch 覆盖 5/13=38.46% 低于 50% floor。本文件用
 * renderToString 真渲染两个常驻/条件输入框，断言渲染 HTML 里的
 * aria-label 与字号类令牌（精确分词，子串蒙混不命中）。
 */

function classTokens(html: string): Set<string> {
  const tokens = new Set<string>();
  const re = /class="([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    for (const t of m[1].split(/\s+/)) if (t) tokens.add(t);
  }
  return tokens;
}

function site(id: string, title: string): HubSite {
  return {
    id,
    url: `https://${id}.example.com/`,
    title,
    description: `${title} 的简介`,
    tags: ["ai"],
    categoryId: "ai-tools",
    status: "active",
  };
}

describe("WeatherPage 城市搜索框渲染契约", () => {
  it("首帧（loading）即渲染搜索框，移动端 16px 防 iOS 聚焦放大", () => {
    const html = renderToString(createElement(WeatherPage));
    expect(html).toContain('aria-label="搜索城市"');
    expect(html).toContain("搜索城市（中文或拼音，如 南京 / nanjing）");
    const tokens = classTokens(html);
    expect(tokens.has("text-base")).toBe(true);
    expect(tokens.has("sm:text-sm")).toBe(true);
  });
});

describe("TagResultsBoard 标签内筛选框渲染契约", () => {
  it("站点 ≥4 时渲染筛选框（16px 防放大）+ 站点内链与匹配计数", () => {
    const sites = [site("a1", "甲站"), site("a2", "乙站"), site("a3", "丙站"), site("a4", "丁站")];
    const html = renderToString(
      createElement(TagResultsBoard, { slug: "ai", initialSites: sites, degraded: false }),
    );
    expect(html).toContain('aria-label="在标签ai内筛选站点"');
    const tokens = classTokens(html);
    expect(tokens.has("text-base")).toBe(true);
    expect(tokens.has("sm:text-xs")).toBe(true);
    // SSR 内链与计数：爬虫首轮能抓到 /site/{id}，匹配数与总数同口径
    for (const s of sites) {
      expect(html).toContain(`href="/site/${s.id}"`);
      expect(html).toContain(s.title);
    }
    expect(html).toContain("匹配");
  });

  it("站点 <4 时不渲染筛选框；空列表走空态而非假筛选", () => {
    const few = renderToString(
      createElement(TagResultsBoard, {
        slug: "ai",
        initialSites: [site("a1", "甲站")],
        degraded: false,
      }),
    );
    expect(few).not.toContain('aria-label="在标签ai内筛选站点"');
    expect(few).toContain('href="/site/a1"');

    const empty = renderToString(
      createElement(TagResultsBoard, { slug: "ai", initialSites: [], degraded: false }),
    );
    expect(empty).toContain("该标签下暂无收录站点");
    expect(empty).not.toContain('aria-label="在标签ai内筛选站点"');
  });
});
