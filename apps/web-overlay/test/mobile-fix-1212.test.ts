import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { CollectionBoard } from "../src/components/collection-board";
import { CategorySiteFilterBar } from "../src/components/category-site-filter-bar";
import { AccountCard } from "../src/components/user-center/dashboard/account-card";
import type { HubCollection } from "../src/lib/navhub-api/collections";

/**
 * 2026-12-12 手机端实测修复的渲染守卫：
 *   1) 合集列表隐藏 siteCount 明确为 0 的空专题（计数未知保留），
 *      统计只算可见专题，文案不再写死「四个方向」；
 *   2) 分类筛选条计数标注「本页」，不再把本页条数冒充分类总数；
 *   3) 账号卡匿名 ID 服务端首帧只占位，挂载后才显示真值（水合一致）。
 */

function collection(partial: Partial<HubCollection>): HubCollection {
  return {
    id: "c1",
    slug: "demo",
    title: "演示专题",
    description: "演示简介",
    kind: "topic",
    sort: 1,
    enabled: true,
    createdAt: 0,
    updatedAt: 0,
    ...partial,
  };
}

describe("合集列表：空专题不上公开列表", () => {
  it("siteCount=0 隐藏、未知保留，统计与文案同步", () => {
    const html = renderToString(
      createElement(CollectionBoard, {
        initialCollections: [
          collection({ id: "c1", slug: "ai-video-toolkit", title: "AI 视频生成工具", siteCount: 0 }),
          collection({ id: "c2", slug: "ai-agents", title: "AI 智能体精选", siteCount: 12 }),
          collection({ id: "c3", slug: "design", title: "设计工具箱", siteCount: undefined }),
        ],
      }),
    );
    expect(html).not.toContain("AI 视频生成工具");
    expect(html).toContain("AI 智能体精选");
    expect(html).toContain("设计工具箱");
    expect(html).toMatch(/2\s*(<!-- -->)?\s*个专题/);
    expect(html).not.toContain("四个方向");
    expect(html).toContain("每个专题都给出挑选理由");
  });
});

describe("分类筛选条：计数标注本页", () => {
  it("placeholder 与显示行都明说本页，不冒充分类总数", () => {
    const html = renderToString(
      createElement(CategorySiteFilterBar, {
        totalCount: 60,
        categoryName: "对话助手",
        totalAcrossPages: 65,
        categorySlug: "chat-assistants",
      }),
    );
    expect(html).toContain("本页 60 个站点");
    expect(html).toContain("本页显示");
    expect(html).not.toContain("收录的 60 个站点");
  });
});

describe("账号卡：匿名 ID 水合安全", () => {
  it("服务端首帧只占位，不渲染 localStorage 真值", () => {
    const html = renderToString(
      createElement(AccountCard, {
        user: null,
        anonId: "anon-123456789",
        favoritesCount: 0,
        anonymous: true,
      }),
    );
    expect(html).toMatch(/ID:\s*(<!-- -->)?…/);
    expect(html).not.toContain("anon-12345");
  });
});
