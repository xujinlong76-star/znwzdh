import { describe, expect, it } from "vitest";
import { isRobotsAllowed, parseFeedItems, parsePageItem, parseSitemapItems, robotsPatternMatches } from "../src/crawl-source-parser.ts";

describe("采集来源解析器", () => {
  it("Sitemap 仅提取安全 HTTP(S) loc 并执行数量上限", () => {
    const xml = '<urlset><url><loc>https://example.com/a</loc></url><url><loc>javascript:alert(1)</loc></url><url><loc>https://example.com/b</loc></url></urlset>';
    expect(parseSitemapItems(xml, "https://example.com/sitemap.xml", 1)).toEqual([
      { url: "https://example.com/a", title: null, description: null },
    ]);
  });

  it("RSS 条目解析标题/摘要，拒绝伪协议和缺标题条目", () => {
    const xml = '<rss><channel><item><title> A &amp; B </title><link>https://example.com/a</link><description><![CDATA[<p>摘要</p>]]></description></item><item><title>bad</title><link>javascript:alert(1)</link></item><item><link>https://example.com/no-title</link></item></channel></rss>';
    expect(parseFeedItems(xml, "https://example.com/feed")).toEqual([
      { url: "https://example.com/a", title: "A & B", description: "摘要" },
    ]);
  });

  it("Atom 优先取 alternate href，忽略 self 链接", () => {
    const xml = '<feed><entry><title>Atom 页面</title><link rel="self" href="https://example.com/self"/><link rel="alternate" href="https://example.com/post"/></entry></feed>';
    expect(parseFeedItems(xml, "https://example.com/feed")).toEqual([
      { url: "https://example.com/post", title: "Atom 页面", description: null },
    ]);
  });

  it("普通页面提取标题和描述，且页面本身作为候选", () => {
    expect(parsePageItem('<html><head><title>测试站点</title><meta name="description" content="页面简介"></head></html>', "https://example.com"))
      .toEqual({ url: "https://example.com", title: "测试站点", description: "页面简介" });
  });
});


describe("robots.txt 抓取规则", () => {
  it("按 User-agent 与最长路径匹配，Allow 同长度优先", () => {
    const robots = "User-agent: *\nDisallow: /private\nAllow: /private/public\nDisallow: /tmp\n";
    expect(isRobotsAllowed(robots, "https://example.com/private/a")).toBe(false);
    expect(isRobotsAllowed(robots, "https://example.com/private/public/a")).toBe(true);
    expect(isRobotsAllowed(robots, "https://example.com/open")).toBe(true);
    expect(isRobotsAllowed("User-agent: *\nDisallow: /*.pdf$\n", "https://example.com/files/report.pdf")).toBe(false);
    expect(isRobotsAllowed("User-agent: *\nDisallow: /*.pdf$\n", "https://example.com/files/report.pdf?download=1")).toBe(true);
  });

  it("识别 NavHubBot 专属规则，并对非法 URL 保守拒绝", () => {
    const robots = "User-agent: OtherBot\nDisallow: /\n\nUser-agent: NavHubBot\nDisallow: /blocked\n";
    expect(isRobotsAllowed(robots, "https://example.com/allowed")).toBe(true);
    expect(isRobotsAllowed(robots, "https://example.com/blocked/a")).toBe(false);
    expect(isRobotsAllowed(robots, "javascript:alert(1)")).toBe(false);
  });
});

describe("robots 通配匹配（线性，无正则回溯）", () => {
  it("多星恶意规则不卡死：18 个 * 对长路径毫秒级返回", () => {
    const robots = "User-agent: *\nDisallow: /" + "a*".repeat(18) + "b\n";
    const started = Date.now();
    expect(isRobotsAllowed(robots, "https://example.com/" + "a".repeat(60))).toBe(true);
    expect(Date.now() - started).toBeLessThan(1000);
  });
  it("通配/锚定/前缀语义与旧正则口径一致", () => {
    expect(robotsPatternMatches("/private/*", "/private/a/b", false)).toBe(true);
    expect(robotsPatternMatches("/*.pdf", "/files/report.pdf", true)).toBe(true);
    expect(robotsPatternMatches("/*.pdf", "/files/report.pdf?x=1", true)).toBe(false);
    expect(robotsPatternMatches("/exact", "/exact", true)).toBe(true);
    expect(robotsPatternMatches("/exact", "/exact/more", true)).toBe(false);
    expect(robotsPatternMatches("/exact", "/exact/more", false)).toBe(true);
    expect(robotsPatternMatches("/a*b*c", "/axxbyyc", true)).toBe(true);
    expect(robotsPatternMatches("/a*b*c", "/axxbyy", true)).toBe(false);
    expect(robotsPatternMatches("/a*", "/a", true)).toBe(true);
    expect(robotsPatternMatches("*", "/anything", false)).toBe(true);
    // 正则元字符按字面：. 不匹配任意字符
    expect(robotsPatternMatches("/a.c", "/abc", false)).toBe(false);
    expect(robotsPatternMatches("/a.c", "/a.c/d", false)).toBe(true);
  });
});
