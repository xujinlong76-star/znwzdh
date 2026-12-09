import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { listSiteDiscoveryCandidates } from "@navhub/store";
import { loadConfig } from "../src/config.ts";
import { createContext, type AppContext } from "../src/context.ts";
import {
  canonicalizeCrawlUrl,
  isPathAllowedByRobots,
  parseFeedXml,
  parseHtmlDirectoryLinks,
  parseRobotsTxt,
  parseSitemapXml,
  probeCrawlUrl,
  resetCrawlRobotsCacheForTests,
  runCrawlSource,
  type CrawlFetchImpl,
} from "../src/crawl-engine.ts";
import { handleCrawlSources } from "../src/jobs/tasks/crawl-sources.task.ts";

let dir: string;
let ctx: AppContext;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-crawl-engine-"));
  ctx = await createContext(
    loadConfig({
      mode: "lite",
      sqlitePath: join(dir, "engine.db"),
      embedding: { model: "none", endpoint: "", dtype: "q8", dim: 512, cacheDir: join(dir, "models"), enabled: false },
      corsOrigins: ["*"],
    }),
  );
  await ctx.repo.createCategory({ id: "cat-dev", name: "开发工具", icon: "code", sortOrder: 1 });
  await ctx.repo.createSite({
    url: "https://already.example.org/",
    title: "已收录站",
    categoryId: "cat-dev",
    tags: [],
  });
});

afterAll(async () => {
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  resetCrawlRobotsCacheForTests();
});

describe("crawl-engine 解析与 robots 规则纯函数", () => {
  it("canonicalizeCrawlUrl 去除追踪参数、hash 与尾斜杠，拒绝非 http 协议", () => {
    expect(canonicalizeCrawlUrl("https://Example.COM/tools/?utm_source=x&spm=1&keep=2#top")).toBe(
      "https://example.com/tools?keep=2",
    );
    expect(canonicalizeCrawlUrl("javascript:alert(1)")).toBeNull();
    expect(canonicalizeCrawlUrl("ftp://example.com/a")).toBeNull();
  });

  it("parseSitemapXml 区分 urlset 与 sitemapindex", () => {
    const urlset = parseSitemapXml(
      `<urlset><url><loc>https://a.example.org/one</loc></url><url><loc>https://a.example.org/two</loc></url></urlset>`,
    );
    expect(urlset.childSitemaps).toEqual([]);
    expect(urlset.urls.map((u) => u.url)).toEqual(["https://a.example.org/one", "https://a.example.org/two"]);

    const index = parseSitemapXml(
      `<sitemapindex><sitemap><loc>https://a.example.org/sub-1.xml</loc></sitemap></sitemapindex>`,
    );
    expect(index.urls).toEqual([]);
    expect(index.childSitemaps).toEqual(["https://a.example.org/sub-1.xml"]);
  });

  it("parseFeedXml 同时兼容 RSS 2.0 CDATA 与 Atom 1.0", () => {
    const rss = parseFeedXml(`
      <rss><channel>
        <item>
          <title><![CDATA[开源项目 A]]></title>
          <link>https://proj-a.example.org/</link>
          <description><![CDATA[<p>高性能工具</p>]]></description>
        </item>
      </channel></rss>`);
    expect(rss).toHaveLength(1);
    expect(rss[0]).toMatchObject({
      url: "https://proj-a.example.org/",
      title: "开源项目 A",
      description: "高性能工具",
    });

    const atom = parseFeedXml(`
      <feed>
        <entry>
          <title>Atom Tool</title>
          <link rel="alternate" href="https://atom.example.org/app" />
          <summary>Atom 简介</summary>
        </entry>
      </feed>`);
    expect(atom).toHaveLength(1);
    expect(atom[0]).toMatchObject({
      url: "https://atom.example.org/app",
      title: "Atom Tool",
      description: "Atom 简介",
    });
  });

  it("parseHtmlDirectoryLinks 优先提取外链并过滤静态资源", () => {
    const html = `
      <a href="/internal">内链</a>
      <a href="https://tool.example.net/logo.png">图片</a>
      <a href="https://tool.example.net/">外链工具站</a>
    `;
    const links = parseHtmlDirectoryLinks(html, "https://dir.example.com/");
    expect(links.map((l) => l.url)).toEqual(["https://tool.example.net/"]);
  });

  it("parseRobotsTxt 与 isPathAllowedByRobots 遵循最长前缀优先级", () => {
    const rules = parseRobotsTxt(`
      User-agent: *
      Disallow: /private/
      Allow: /private/public-page
    `);
    expect(isPathAllowedByRobots("/private/secret", rules)).toBe(false);
    expect(isPathAllowedByRobots("/private/public-page", rules)).toBe(true);
    expect(isPathAllowedByRobots("/open", rules)).toBe(true);
  });
});

describe("crawl-engine 诊断探针、dryRun、真实入库与定时作业", () => {
  it("probeCrawlUrl 拦截私网 SSRF 且不访问外网，并在桩抓取下返回元数据与外链抽样", async () => {
    const blocked = await probeCrawlUrl(ctx, "http://127.0.0.1/admin");
    expect(blocked.ok).toBe(false);
    expect(blocked.ssrfBlocked).toBe(true);

    const mockFetch: CrawlFetchImpl = async (url) => {
      if (url.endsWith("/robots.txt")) {
        return { finalUrl: url, status: 200, contentType: "text/plain", body: "User-agent: *\nAllow: /" };
      }
      return {
        finalUrl: url,
        status: 200,
        contentType: "text/html; charset=utf-8",
        charset: "utf-8",
        body: `<html><head><title>精选目录</title><meta name="description" content="优质工具清单"></head>
               <body><main><a href="https://good.example.io/">Good IO</a></main></body></html>`,
      };
    };

    const okProbe = await probeCrawlUrl(ctx, "https://hub.example.com/list", { fetchImpl: mockFetch });
    expect(okProbe.ok).toBe(true);
    expect(okProbe.detectedKind).toBe("page");
    expect(okProbe.metadata?.title).toBe("精选目录");
    expect(okProbe.discoveredCount).toBe(1);
    expect(okProbe.discoveredSample[0]?.url).toBe("https://good.example.io/");
  });

  it("runCrawlSource dryRun 不落盘；真实运行落盘 crawl_tasks + candidates 并识别已收录重复站与 robots 禁止项", async () => {
    const source = await ctx.repo.createCrawlSource({
      url: "https://feed.example.com/rss.xml",
      kind: "rss",
      priority: 8,
      intervalMs: 60_000,
    });

    const pages: Record<string, { status: number; contentType: string; body: string }> = {
      "https://feed.example.com/robots.txt": { status: 200, contentType: "text/plain", body: "User-agent: *\nAllow: /" },
      "https://feed.example.com/rss.xml": {
        status: 200,
        contentType: "application/rss+xml",
        body: `<rss><channel>
          <item><title>新站</title><link>https://fresh.example.org/</link></item>
          <item><title>已存在站</title><link>https://already.example.org/</link></item>
          <item><title>禁爬页</title><link>https://blocked.example.org/secret</link></item>
        </channel></rss>`,
      },
      "https://fresh.example.org/robots.txt": { status: 200, contentType: "text/plain", body: "User-agent: *\nAllow: /" },
      "https://fresh.example.org/": {
        status: 200,
        contentType: "text/html",
        body: `<html><head><title>Fresh Tool</title><meta name="description" content="全新的开发者效率导航站"></head><body><main>开发者效率工具精选</main></body></html>`,
      },
      "https://already.example.org/robots.txt": { status: 200, contentType: "text/plain", body: "User-agent: *\nAllow: /" },
      "https://already.example.org/": {
        status: 200,
        contentType: "text/html",
        body: `<html><head><title>Already</title></head><body><main>已存在内容</main></body></html>`,
      },
      "https://blocked.example.org/robots.txt": { status: 200, contentType: "text/plain", body: "User-agent: *\nDisallow: /secret" },
    };

    const fetchImpl: CrawlFetchImpl = async (url) => {
      const hit = pages[url];
      if (!hit) return { finalUrl: url, status: 404, contentType: "text/plain", body: "not found" };
      return { finalUrl: url, status: hit.status, contentType: hit.contentType, body: hit.body, charset: "utf-8" };
    };

    // 1. dryRun 试采不写库
    const dryReport = await runCrawlSource(ctx, source, { dryRun: true, maxUrls: 10, fetchImpl });
    expect(dryReport.dryRun).toBe(true);
    expect(dryReport.discoveredCount).toBe(3);
    expect(dryReport.duplicateCount).toBe(1);
    expect(dryReport.robotsBlockedCount).toBe(1);
    expect(dryReport.upsertedCount).toBe(0);
    expect(await listSiteDiscoveryCandidates(ctx.repo, { status: "pending", limit: 20, offset: 0 })).toHaveLength(0);

    // 2. handleCrawlSources 定时作业触发真实抓取与入库
    const summary = await handleCrawlSources(ctx, { maxSources: 5, maxUrlsPerSource: 10 }, undefined, {
      fetchImpl,
      now: Date.now() + 1000,
    });
    expect(summary.ranSources).toBe(1);
    expect(summary.upsertedTotal).toBe(2);
    const candidates = await listSiteDiscoveryCandidates(ctx.repo, { status: "pending", limit: 20, offset: 0 });
    expect(candidates).toHaveLength(2);
    const dupCandidate = candidates.find((c) => c.url.includes("already.example.org"));
    expect(dupCandidate?.evidence.exactDuplicateOf).toBeTruthy();

    const updatedSource = await ctx.repo.getCrawlSourceById(source.id);
    expect(updatedSource?.lastStatus).toBe("ok");
    expect(updatedSource?.lastRunAt).not.toBeNull();
  });

  it("RFC 9309 兼容与容错：robots.txt 403 放行、Atom 跳过 rel=self、错选 kind 自动探测兜底", async () => {
    // 1. Atom <link rel="self"/> 在前时跳过 self，提取真实链接
    const atomWithSelf = parseFeedXml(
      `<feed>
        <entry>
          <title>Atom Real Post</title>
          <link rel="self" href="https://feed.example.net/atom.xml" />
          <link rel="enclosure" href="https://feed.example.net/audio.mp3" />
          <link href="https://real-post.example.net/article" />
        </entry>
      </feed>`,
      "https://feed.example.net/atom.xml",
    );
    expect(atomWithSelf.map((x) => x.url)).toEqual(["https://real-post.example.net/article"]);

    // 2. robots.txt 返回 403 按 RFC 9309 放行，且 kind 误填为 sitemap 时自动识别 RSS 兜底
    const misconfiguredSource = await ctx.repo.createCrawlSource({
      url: "https://waf403.example.net/feed.xml",
      kind: "sitemap",
      priority: 5,
      intervalMs: 60_000,
    });
    const fetchImpl: CrawlFetchImpl = async (url) => {
      if (url.endsWith("/robots.txt")) {
        return { finalUrl: url, status: 403, contentType: "text/html", body: "Forbidden" };
      }
      if (url === "https://waf403.example.net/feed.xml") {
        return {
          finalUrl: url,
          status: 200,
          contentType: "application/rss+xml",
          body: `<rss><channel><item><title>Tool X</title><link>https://toolx.example.net/</link></item></channel></rss>`,
        };
      }
      return {
        finalUrl: url,
        status: 200,
        contentType: "text/html",
        body: `<html><head><title>Tool X Home</title></head><body><main>Tool X body</main></body></html>`,
      };
    };

    const report = await runCrawlSource(ctx, misconfiguredSource, { dryRun: true, maxUrls: 5, fetchImpl });
    expect(report.status).toBe("ok");
    expect(report.discoveredCount).toBe(1);
    expect(report.robotsBlockedCount).toBe(0);
    expect(report.previews[0]?.title).toBe("Tool X Home");
  });
});
