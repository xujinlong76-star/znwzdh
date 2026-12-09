import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CrawlProbePreviewResponse, MeCrawlConfigsResponse, MeCrawlRunResponse } from "@navhub/core";
import { loadConfig } from "../src/config.ts";
import { createContext, type AppContext } from "../src/context.ts";
import {
  discoverFeedsFromHtml,
  probeCrawlUrl,
  resetCrawlRobotsCacheForTests,
  runUserStatelessCrawl,
  type CrawlFetchImpl,
} from "../src/crawl-engine.ts";
import { buildServer } from "../src/server.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

const USER_HEADERS = { "x-navhub-user-id": "github:crawl-user-1" };

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-me-crawl-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "me-crawl.db"),
    embedding: { model: "none", endpoint: "", dtype: "q8", dim: 512, cacheDir: join(dir, "models"), enabled: false },
    llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
    fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubMeCrawlTest/0.1" },
    corsOrigins: ["*"],
  });
  ctx = await createContext(config);
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  resetCrawlRobotsCacheForTests();
});

describe("用户中心个人采集 API（配置云端保存 + 结果严格不写服务端库）", () => {
  it("匿名请求 GET/POST /api/me/crawl-configs 与 POST /api/me/crawl/run 一律返回 401", async () => {
    const r1 = await app.inject({ method: "GET", url: "/api/me/crawl-configs" });
    expect(r1.statusCode).toBe(401);

    const r2 = await app.inject({ method: "POST", url: "/api/me/crawl-configs", payload: { items: [] } });
    expect(r2.statusCode).toBe(401);

    const r3 = await app.inject({
      method: "POST",
      url: "/api/me/crawl/run",
      payload: { url: "https://example.com/rss.xml", kind: "rss" },
    });
    expect(r3.statusCode).toBe(401);
  });

  it("云端保存与读取采集配置满足 MeCrawlConfigsResponse 契约，且与其他个人设置互不覆盖", async () => {
    // 先保存其他设置
    const setRes = await app.inject({
      method: "PATCH",
      url: "/api/me/settings",
      headers: USER_HEADERS,
      payload: { cardDensity: "compact" },
    });
    expect(setRes.statusCode).toBe(200);

    // 保存采集配置到云端
    const saveRes = await app.inject({
      method: "POST",
      url: "/api/me/crawl-configs",
      headers: USER_HEADERS,
      payload: {
        items: [
          {
            id: "cfg-hn",
            name: "Hacker News 官方 RSS",
            url: "https://news.ycombinator.com/rss",
            kind: "rss",
            maxUrls: 8,
            intervalMinutes: 120,
            enabled: true,
            tags: ["tech"],
            includeKeywords: ["AI", "Rust"],
            excludeKeywords: ["招聘"],
          },
        ],
      },
    });
    expect(saveRes.statusCode).toBe(200);
    const savedBody = saveRes.json();
    const parsedSave = MeCrawlConfigsResponse.safeParse(savedBody);
    expect(parsedSave.success, JSON.stringify(parsedSave.error?.issues)).toBe(true);
    expect(savedBody.items).toHaveLength(1);
    expect(savedBody.items[0].url).toBe("https://news.ycombinator.com/rss");
    expect(savedBody.items[0].includeKeywords).toEqual(["AI", "Rust"]);
    expect(savedBody.items[0].excludeKeywords).toEqual(["招聘"]);

    // 再次更新其他设置，确认不会把已保存的 crawlConfigs 冲掉
    await app.inject({
      method: "PATCH",
      url: "/api/me/settings",
      headers: USER_HEADERS,
      payload: { openLinksInNewTab: false },
    });

    const getRes = await app.inject({
      method: "GET",
      url: "/api/me/crawl-configs",
      headers: USER_HEADERS,
    });
    expect(getRes.statusCode).toBe(200);
    const getBody = getRes.json();
    expect(MeCrawlConfigsResponse.safeParse(getBody).success).toBe(true);
    expect(getBody.items).toHaveLength(1);
    expect(getBody.items[0].id).toBe("cfg-hn");

    const settings = await ctx.repo.getUserSettings("github:crawl-user-1");
    expect(settings.cardDensity).toBe("compact");
    expect(settings.openLinksInNewTab).toBe(false);
  });

  it("拒绝本机/私网/云元数据/含凭据 URL（配置保存与执行入口双层拦截）", async () => {
    for (const badUrl of [
      "http://127.0.0.1/feed.xml",
      "http://localhost:3000/a",
      "http://169.254.169.254/latest/meta-data",
      "https://user:pass@example.com/rss.xml",
    ]) {
      const cfgRes = await app.inject({
        method: "POST",
        url: "/api/me/crawl-configs",
        headers: USER_HEADERS,
        payload: { items: [{ id: "bad", name: "bad", url: badUrl, kind: "rss" }] },
      });
      expect(cfgRes.statusCode, `配置保存应拦截 ${badUrl}`).toBe(400);

      const runRes = await app.inject({
        method: "POST",
        url: "/api/me/crawl/run",
        headers: USER_HEADERS,
        payload: { url: badUrl, kind: "rss" },
      });
      expect(runRes.statusCode, `执行采集应拦截 ${badUrl}`).toBe(400);
    }
  });

  it("runUserStatelessCrawl 真实抓取解析且严格零写库（crawl_sources / crawl_tasks / candidates / sites 全为 0）", async () => {
    const pages: Record<string, { status: number; contentType: string; body: string }> = {
      "https://blog.example.org/robots.txt": { status: 200, contentType: "text/plain", body: "User-agent: *\nAllow: /" },
      "https://blog.example.org/atom.xml": {
        status: 200,
        contentType: "application/atom+xml",
        body: `<feed>
          <entry>
            <title>个人采集样本文章</title>
            <link rel="alternate" href="https://post.example.org/hello" />
            <summary>样本简介</summary>
          </entry>
        </feed>`,
      },
      "https://post.example.org/robots.txt": { status: 403, contentType: "text/html", body: "Forbidden" },
      "https://post.example.org/hello": {
        status: 200,
        contentType: "text/html",
        body: `<html><head><title>Hello Local Crawl</title><meta name="description" content="仅保存于用户电脑本地"></head><body><main>这是一段本地采集正文内容。</main></body></html>`,
      },
    };
    const fetchImpl: CrawlFetchImpl = async (url) => {
      const hit = pages[url];
      if (!hit) return { finalUrl: url, status: 404, contentType: "text/plain", body: "404" };
      return { finalUrl: url, status: hit.status, contentType: hit.contentType, body: hit.body, charset: "utf-8" };
    };

    const result = await runUserStatelessCrawl(
      ctx,
      { url: "https://blog.example.org/atom.xml", kind: "rss", maxUrls: 5 },
      { fetchImpl },
    );
    expect(result.discoveredCount).toBe(1);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      title: "Hello Local Crawl",
      description: "仅保存于用户电脑本地",
      canonicalUrl: "https://post.example.org/hello",
    });

    // 验证响应契约形状（MeCrawlRunResponse.safeParse）
    const envelope = { ok: true as const, persistedOnServer: false as const, result };
    const parsed = MeCrawlRunResponse.safeParse(envelope);
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);

    // 关键硬断言：用户采集结果绝不落服务端任何业务表
    const countOf = async (table: string) => Number((await ctx.repo.raw(`SELECT COUNT(*) AS c FROM ${table}`))[0]?.c ?? 0);
    expect(await countOf("crawl_sources")).toBe(0);
    expect(await countOf("crawl_tasks")).toBe(0);
    expect(await countOf("site_discovery_candidates")).toBe(0);
    expect(await countOf("sites")).toBe(0);
  });

  it("runUserStatelessCrawl 支持增量 skipUrls 零请求跳过、关键词过滤、RSS guid/pubDate 与瞬态 503 重试", async () => {
    let feedCalls = 0;
    const fetchedPages: string[] = [];
    const fetchImpl: CrawlFetchImpl = async (url) => {
      if (url.endsWith("/robots.txt")) {
        return { finalUrl: url, status: 200, contentType: "text/plain", body: "User-agent: *\nAllow: /" };
      }
      if (url === "https://feed2.example.org/rss.xml") {
        feedCalls++;
        if (feedCalls === 1) {
          return { finalUrl: url, status: 503, contentType: "text/plain", body: "busy" };
        }
        return {
          finalUrl: url,
          status: 200,
          contentType: "application/rss+xml",
          body: `<rss><channel>
            <item>
              <title>已采集过的 AI 工具</title>
              <guid isPermaLink="true">https://p.example.org/already</guid>
              <pubDate>Mon, 07 Dec 2026 10:00:00 GMT</pubDate>
            </item>
            <item>
              <title>某公司前端招聘广告</title>
              <link>https://p.example.org/job</link>
            </item>
            <item>
              <title>全新 Rust 浏览器引擎</title>
              <guid isPermaLink="true">https://p.example.org/rust-new</guid>
              <pubDate>Mon, 07 Dec 2026 12:00:00 GMT</pubDate>
            </item>
          </channel></rss>`,
        };
      }
      fetchedPages.push(url);
      return {
        finalUrl: url,
        status: 200,
        contentType: "text/html",
        body: `<html><head><title>Rust Engine</title><meta name="description" content="高性能 Rust 开源项目"></head><body><main>Rust 引擎详细介绍</main></body></html>`,
      };
    };

    const res = await runUserStatelessCrawl(
      ctx,
      {
        url: "https://feed2.example.org/rss.xml",
        kind: "rss",
        maxUrls: 10,
        includeKeywords: ["rust"],
        excludeKeywords: ["招聘"],
        skipUrls: ["https://p.example.org/already"],
      },
      { fetchImpl },
    );

    expect(feedCalls).toBe(2); // 首跳 503 自动重试成功
    expect(res.skippedExistingCount).toBe(1);
    expect(res.filteredOutCount).toBe(1);
    expect(fetchedPages).toEqual(["https://p.example.org/rust-new"]); // 已存在与被排除项均未发起抓取
    expect(res.items).toHaveLength(1);
    expect(res.items[0]?.canonicalUrl).toBe("https://p.example.org/rust-new");
    expect(res.items[0]?.publishedAt).toBe("2026-12-07T12:00:00.000Z");
  });

  it("HTML RSS/Atom 自动发现与 POST /api/me/crawl/probe 鉴权及契约校验", async () => {
    // 1. 匿名调用 /api/me/crawl/probe 返回 401，私网 URL 返回 400
    const anon = await app.inject({
      method: "POST",
      url: "/api/me/crawl/probe",
      payload: { url: "https://example.com/" },
    });
    expect(anon.statusCode).toBe(401);

    const badIp = await app.inject({
      method: "POST",
      url: "/api/me/crawl/probe",
      headers: USER_HEADERS,
      payload: { url: "http://127.0.0.1/" },
    });
    expect(badIp.statusCode).toBe(400);

    // 2. HTML <link rel="alternate"> 精准提取 RSS 与 Atom 源，忽略非订阅链接
    const html = `<html><head>
      <link rel="alternate" hreflang="en" href="/en/" />
      <link rel="alternate" type="application/rss+xml" title="主站 RSS" href="/rss.xml" />
      <link rel="alternate" type="application/atom+xml" title="技术 Atom" href="https://blog.example.org/atom.xml" />
    </head><body><main>Hello</main></body></html>`;
    const feeds = discoverFeedsFromHtml(html, "https://blog.example.org/");
    expect(feeds).toEqual([
      { url: "https://blog.example.org/rss.xml", type: "rss", title: "主站 RSS" },
      { url: "https://blog.example.org/atom.xml", type: "atom", title: "技术 Atom" },
    ]);

    // 3. probeCrawlUrl 响应满足 CrawlProbePreviewResponse 契约且携带 discoveredFeeds
    const probe = await probeCrawlUrl(ctx, "https://blog.example.org/", {
      fetchImpl: async (u) => {
        if (u.endsWith("/robots.txt")) return { finalUrl: u, status: 200, contentType: "text/plain", body: "User-agent: *\nAllow: /" };
        return { finalUrl: u, status: 200, contentType: "text/html", body: html, charset: "utf-8" };
      },
    });
    expect(probe.discoveredFeeds).toHaveLength(2);
    expect(CrawlProbePreviewResponse.safeParse({ ok: true, probe }).success).toBe(true);
  });
});
