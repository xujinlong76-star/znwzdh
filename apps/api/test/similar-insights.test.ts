import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  extractDecisionAttributes,
  extractHtmlPageMetadata,
  formatSiteDisplayTarget,
  looksLikeExternalDomainQuery,
  parseConstrainedSimilarQuery,
  resolveSiteByLookupQuery,
} from "@navhub/core";
import { createContext, type AppContext } from "../src/context.ts";
import { buildServer } from "../src/server.ts";
import type { FastifyInstance } from "fastify";
import { loadConfig } from "../src/config.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-expect-error ESM script without .d.ts
import { auditSiteDescription } from "../../../scripts/check-site-metadata-quality.mjs";

describe("SimilarSites 级多信号相似站点 API (/api/sites/:id/similar-insights & /api/similar/lookup)", () => {
  let dir: string;
  let ctx: AppContext;
  let app: FastifyInstance;
  let doubanId = "";

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-similar-test-"));
    const cfg = loadConfig({
      mode: "lite",
      sqlitePath: join(dir, "similar.db"),
      embedding: { model: "none", endpoint: "", dtype: "q8", dim: 512, cacheDir: join(dir, "models"), enabled: false },
      corsOrigins: ["*"],
    });
    ctx = await createContext(cfg);
    app = await buildServer(ctx);

    const ent = await ctx.repo.createCategory({ title: "测试影音娱乐", anchor: "test-ent", parentId: null, enabled: true, sort: 1 });
    const rating = await ctx.repo.createCategory({ title: "测试影视评分", anchor: "test-ent/rating", parentId: ent.id, enabled: true, sort: 1 });
    const dev = await ctx.repo.createCategory({ title: "测试代码托管", anchor: "test-dev/git", parentId: null, enabled: true, sort: 2 });

    const douban = await ctx.repo.createSite({
      title: "豆瓣 · 影视评分",
      url: "https://movie.douban.com/",
      categoryId: rating.id,
      description: "电影电视剧评分、影评社区与观影记录",
      tags: ["影视评分", "影评", "观影记录"],
      status: "active",
      enabled: true,
    });
    doubanId = douban.id;

    const letterboxd = await ctx.repo.createSite({
      title: "Letterboxd",
      url: "https://letterboxd.com/",
      categoryId: rating.id,
      description: "国际影迷观影日记与影评评分社区",
      tags: ["影视评分", "影评", "观影记录"],
      status: "active",
      enabled: true,
    });
    await ctx.repo.createSite({
      title: "IMDb",
      url: "https://www.imdb.com/",
      categoryId: rating.id,
      description: "全球影视数据库与观众评分",
      tags: ["影视评分", "影评"],
      status: "active",
      enabled: true,
    });
    await ctx.repo.createSite({
      title: "GitHub",
      url: "https://github.com/",
      categoryId: dev.id,
      description: "开源代码托管平台",
      tags: ["开源", "代码托管"],
      status: "active",
      enabled: true,
    });

    await ctx.repo.setSiteRelations(douban.id, [
      {
        targetSiteId: letterboxd.id,
        targetTitle: letterboxd.title,
        targetUrl: letterboxd.url,
        relationType: "alternative",
        note: "国际影迷平替",
      },
    ]);
  });

  afterAll(async () => {
    await app.close();
    await ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("GET /api/sites/:id/similar-insights 返回相似度百分比、维度拆解、排名与理由", async () => {
    const res = await app.inject({ method: "GET", url: `/api/sites/${doubanId}/similar-insights` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.target.site.id).toBe(doubanId);
    expect(body.target.totalActiveSites).toBe(4);
    expect(body.items.length).toBe(2);
    expect(body.items[0].site.title).toBe("Letterboxd");
    expect(body.items[0].similarityPercent).toBeGreaterThanOrEqual(75);
    expect(body.items[0].breakdown.graph).toBe(100);
    expect(body.items[0].sharedTags).toContain("影视评分");
    expect(body.summary.sameCategoryCount).toBe(2);
  });

  it("GET /api/similar/lookup 支持按域名/URL 精确查找与未收录主题词兜底", async () => {
    const byDomain = await app.inject({ method: "GET", url: "/api/similar/lookup?q=douban.com" });
    expect(byDomain.statusCode).toBe(200);
    expect(byDomain.json().target.site.id).toBe(doubanId);
    expect(byDomain.json().items.length).toBeGreaterThanOrEqual(2);

    const byTopic = await app.inject({
      method: "GET",
      url: `/api/similar/lookup?q=${encodeURIComponent("开源代码托管")}`,
    });
    expect(byTopic.statusCode).toBe(200);
    expect(byTopic.json().matchType).toBe("topic-discovery");
    expect(byTopic.json().items[0].site.title).toBe("GitHub");
  });

  it("GET /api/similar/suggestions 返回场景分组、子产品标识与高分平替预览", async () => {
    const res = await app.inject({ method: "GET", url: "/api/similar/suggestions?limit=6" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.totalActiveSites).toBe(4);
    expect(body.items.length).toBeGreaterThanOrEqual(3);
    expect(body.items[0].displayTarget).toBeTruthy();
    expect(body.items[0].scenarioGroup).toBeTruthy();
    expect(body.items[0].decision).toBeDefined();
    expect(Array.isArray(body.items[0].topAlternatives)).toBe(true);
  });

  it("GET /api/similar/lookup 支持自然语言约束型找平替并输出决策标签与生态搭配", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/api/similar/lookup?q=${encodeURIComponent("类似 豆瓣 的免费中文平替")}`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.target.site.id).toBe(doubanId);
    expect(body.appliedConstraints).toBeTruthy();
    expect(body.appliedConstraints.baseQuery).toBe("豆瓣");
    expect(body.appliedConstraints.freeOnly).toBe(true);
    expect(body.appliedConstraints.zhNativeOnly).toBe(true);
    expect(body.items[0].matchSummary).toBeTruthy();
    expect(body.items[0].decision).toBeDefined();
    expect(body.items[0].displayTarget).toBe("letterboxd.com");
    expect(Array.isArray(body.ecosystemItems)).toBe(true);
  });

  it("子产品粒度区分：同主域多子产品按路径精确匹配不串台", () => {
    expect(formatSiteDisplayTarget("https://www.apple.com/apple-tv/")).toBe("apple.com/apple-tv");
    expect(formatSiteDisplayTarget("https://cloud.baidu.com/product/sugar.html")).toBe("cloud.baidu.com/product/sugar");
    expect(formatSiteDisplayTarget("https://chatgpt.com/")).toBe("chatgpt.com");

    const now = Date.now();
    const mockSites = [
      {
        id: "apple-main",
        title: "Apple 官网",
        url: "https://www.apple.com/cn/",
        categoryId: "c1",
        status: "active" as const,
        enabled: true,
        sort: 1,
        weight: 10,
        featured: false,
        tags: [],
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "apple-tv",
        title: "Apple TV+",
        url: "https://www.apple.com/apple-tv/",
        categoryId: "c2",
        status: "active" as const,
        enabled: true,
        sort: 2,
        weight: 5,
        featured: false,
        tags: [],
        createdAt: now,
        updatedAt: now,
      },
    ];
    const hitTv = resolveSiteByLookupQuery("apple.com/apple-tv", mockSites);
    expect(hitTv?.site.id).toBe("apple-tv");
    const hitMain = resolveSiteByLookupQuery("apple.com", mockSites);
    expect(hitMain?.site.id).toBe("apple-main");
  });

  it("自然语言约束解析、HTML 元数据提取、决策属性与脏文案质检单测", () => {
    const nl1 = parseConstrainedSimilarQuery("类似 Cursor 的免费国产平替");
    expect(nl1?.baseQuery).toBe("Cursor");
    expect(nl1?.freeOnly).toBe(true);
    expect(nl1?.cnDirectOnly).toBe(true);
    expect(nl1?.zhNativeOnly).toBe(true);

    const nl2 = parseConstrainedSimilarQuery("类似 Notion 但开源免登录");
    expect(nl2?.baseQuery).toBe("Notion");
    expect(nl2?.openSourceOnly).toBe(true);
    expect(nl2?.noLoginOnly).toBe(true);

    expect(parseConstrainedSimilarQuery("github.com")).toBeNull();
    expect(looksLikeExternalDomainQuery("unlisted-cool-tool.dev")).toBe("https://unlisted-cool-tool.dev/");
    expect(looksLikeExternalDomainQuery("localhost")).toBeNull();

    const meta = extractHtmlPageMetadata(
      '<html><head><title>Awesome AI &amp; Code</title><meta name="description" content="Fast local IDE"></head></html>',
    );
    expect(meta.title).toBe("Awesome AI & Code");
    expect(meta.description).toBe("Fast local IDE");

    const dec = extractDecisionAttributes({
      id: "ds",
      title: "DeepSeek 深度求索",
      url: "https://www.deepseek.com/",
      categoryId: "ai",
      description: "国产开源大模型，免登录体验免费对话",
      tags: ["开源", "免费"],
      trendScore: 3.2,
      status: "active",
      enabled: true,
      sort: 1,
      weight: 10,
      featured: true,
      createdAt: 0,
      updatedAt: 0,
    });
    expect(dec.cnDirect).toBe(true);
    expect(dec.pricing).toBe("open-source");
    expect(dec.noLogin).toBe(true);
    expect(dec.zhNative).toBe(true);
    expect(dec.isTrending).toBe(true);

    const dirtyChatGpt = auditSiteDescription({
      title: "ChatGPT",
      url: "https://chatgpt.com",
      description: "OpenAI 助手，国内生态集成不是强项。SuperGrok 与普通版分层，按需求选。",
    });
    expect(dirtyChatGpt.issues.some((i: { type: string }) => i.type === "brand-leak")).toBe(true);
    expect(dirtyChatGpt.cleaned).not.toContain("SuperGrok");

    const legitMultiModel = auditSiteDescription({
      title: "Bearly",
      url: "https://bearly.ai/",
      description: "集成 Claude、GPT、Gemini 与 SuperGrok 的私密客户端。",
    });
    expect(legitMultiModel.issues.length).toBe(0);
  });
});
