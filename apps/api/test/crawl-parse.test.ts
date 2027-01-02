import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  countTextTokens,
  decodeCrawlBody,
  extractPageLinks,
  looksLikeHtml,
  parseFeed,
  parseSitemap,
} from "../src/crawl/crawl-parse.ts";
import { HostRateLimiter, MAX_HOST_INTERVAL_MS } from "../src/crawl/crawl-rate-limit.ts";

/**
 * P1-2 线A 守卫：采集解析层契约 + per-host 限速。
 * 限速红例：minIntervalMs=0（等价旧世界「不限速」）时同 host 两次
 * acquire 间隔为 0——集成测试用真实间隔断言在该配置下必红（留证伪证据）。
 */
describe("sitemap 解析", () => {
  it("urlset：loc/lastmod 提取、CDATA 与实体解码、缺 loc 跳过", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://example.com/a?x=1&amp;y=2</loc><lastmod>2026-12-01</lastmod></url>
  <url><loc><![CDATA[https://example.com/b]]></loc></url>
  <url><lastmod>2026-12-02</lastmod></url>
</urlset>`;
    const parsed = parseSitemap(xml);
    expect(parsed.urls).toEqual([
      { loc: "https://example.com/a?x=1&y=2", lastmod: "2026-12-01" },
      { loc: "https://example.com/b", lastmod: null },
    ]);
    expect(parsed.sitemaps).toEqual([]);
  });

  it("sitemapindex：子 sitemap 列表提取（含命名空间前缀）", () => {
    const xml = `<sm:sitemapindex xmlns:sm="http://www.sitemaps.org/schemas/sitemap/0.9">
  <sm:sitemap><sm:loc>https://example.com/s1.xml</sm:loc></sm:sitemap>
  <sm:sitemap><sm:loc>https://example.com/s2.xml.gz</sm:loc></sm:sitemap>
</sm:sitemapindex>`;
    expect(parseSitemap(xml).sitemaps).toEqual([
      "https://example.com/s1.xml",
      "https://example.com/s2.xml.gz",
    ]);
  });

  it("gzip 载荷：按魔数解压后解析；损坏 gzip 返回 null", () => {
    const xml = `<urlset><url><loc>https://example.com/gz</loc></url></urlset>`;
    const gz = gzipSync(Buffer.from(xml, "utf8"));
    const decoded = decodeCrawlBody("", gz);
    expect(decoded).toBe(xml);
    expect(parseSitemap(decoded!).urls[0]?.loc).toBe("https://example.com/gz");
    expect(decodeCrawlBody("plain", new TextEncoder().encode("plain"))).toBe("plain");
    expect(decodeCrawlBody("", new Uint8Array([0x1f, 0x8b, 0x00, 0x01]))).toBeNull();
  });

  it("畸形输入不抛错、返回空结果", () => {
    expect(parseSitemap("not xml at all")).toEqual({ urls: [], sitemaps: [] });
    expect(parseFeed("<rss><channel></channel></rss>")).toEqual([]);
  });
});

describe("feed 解析", () => {
  it("RSS 2.0：link/title/description", () => {
    const xml = `<rss version="2.0"><channel>
  <item><title>第一篇</title><link>https://example.com/p1</link><description>简介一</description></item>
  <item><title>No link</title></item>
</channel></rss>`;
    expect(parseFeed(xml)).toEqual([
      { link: "https://example.com/p1", title: "第一篇", description: "简介一" },
    ]);
  });

  it("Atom：link 取 href（alternate 优先）、summary 作简介", () => {
    const xml = `<feed xmlns="http://www.w3.org/2005/Atom">
  <entry><title>Atom 篇</title>
    <link rel="self" href="https://example.com/feed"/>
    <link rel="alternate" href="https://example.com/a1"/>
    <summary>摘要</summary></entry>
</feed>`;
    expect(parseFeed(xml)).toEqual([
      { link: "https://example.com/a1", title: "Atom 篇", description: "摘要" },
    ]);
  });
});

describe("列表页链接提取", () => {
  it("只收同 host、绝对化、去锚点去重，跳过脚本类 scheme", () => {
    const html = `
      <a href="/a">A</a><a href="b">B</a><a href="/a#frag">A2</a>
      <a href="https://other.example.com/x">跨站</a>
      <a href="javascript:void(0)">JS</a><a href="mailto:x@y.z">邮件</a>
      <a href='https://example.com/c?q=1&amp;r=2'>C</a>`;
    expect(extractPageLinks(html, "https://example.com/list")).toEqual([
      "https://example.com/a",
      "https://example.com/b",
      "https://example.com/c?q=1&r=2",
    ]);
  });

  it("tokenCount：CJK 逐字 + 拉丁词计，脚本/样式不计", () => {
    const html = `<html><head><style>.x{color:red}</style><script>var a=1;</script></head>
<body><p>你好世界 hello world 123</p></body></html>`;
    expect(countTextTokens(html)).toBe(4 + 3);
    expect(looksLikeHtml(html, null)).toBe(true);
    expect(looksLikeHtml("plain text", "text/plain")).toBe(false);
    expect(looksLikeHtml("plain text", "text/html; charset=utf-8")).toBe(true);
  });
});

describe("per-host 限速令牌桶", () => {
  it("同 host 串行间隔 >= 配置值；不同 host 互不阻塞", async () => {
    let now = 0;
    const limiter = new HostRateLimiter({
      minIntervalMs: 1000,
      now: () => now,
      sleep: async (ms) => { now += ms; },
    });
    await limiter.acquire("a.example.com");
    const t0 = now;
    await limiter.acquire("b.example.com"); // 不同 host：不等待
    expect(now - t0).toBe(0);
    await limiter.acquire("a.example.com"); // 同 host 第二次：等满 1000
    expect(now - t0).toBe(1000);
    await limiter.acquire("a.example.com", 2500); // Crawl-delay 抬升间隔
    expect(now - t0).toBe(1000 + 2500);
  });

  it("外部 Crawl-delay 无上限时封顶 MAX_HOST_INTERVAL_MS，不挂死任务", async () => {
    let now = 0;
    const waits: number[] = [];
    const limiter = new HostRateLimiter({
      minIntervalMs: 1000,
      now: () => now,
      sleep: async (ms) => { waits.push(ms); now += ms; },
    });
    await limiter.acquire("a.example.com");
    // 登记源 robots 写 Crawl-delay: 86400（一天）——旧实现睡满 86_400_000
    await limiter.acquire("a.example.com", 86_400_000);
    expect(waits).toEqual([MAX_HOST_INTERVAL_MS]);
    // 脏 override（NaN/Infinity）不毒化槽位表
    await limiter.acquire("a.example.com", Number.NaN);
    await limiter.acquire("a.example.com", Number.POSITIVE_INFINITY);
    expect(waits.every((w) => Number.isFinite(w) && w <= MAX_HOST_INTERVAL_MS)).toBe(true);
  });

  it("默认 sleep 睡中被中止立即抛错，不等满间隔（真实定时器）", async () => {
    const limiter = new HostRateLimiter({ minIntervalMs: MAX_HOST_INTERVAL_MS });
    await limiter.acquire("a.example.com");
    const ac = new AbortController();
    const started = Date.now();
    const pending = limiter.acquire("a.example.com", null, ac.signal);
    setTimeout(() => ac.abort(), 10);
    await expect(pending).rejects.toThrow(/中止/);
    // 旧实现裸 setTimeout 会等满 60s（本用例超时即红）
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("等待中被中止信号打断时抛错（停机语义）", async () => {
    let now = 0;
    const ac = new AbortController();
    const limiter = new HostRateLimiter({
      minIntervalMs: 5000,
      now: () => now,
      sleep: async (ms) => { now += ms; ac.abort(); },
    });
    await limiter.acquire("a.example.com");
    await expect(limiter.acquire("a.example.com", null, ac.signal)).rejects.toThrow(/中止/);
  });
});
