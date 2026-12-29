import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sitemapShardXml } from "../src/lib/seo/sitemap-shards";

/**
 * escapeXml 弱实现残余守卫（2026-12-30 维护轮，搭车 #1807）。
 * feed.ts 的 escapeXml 先剥 C0 非法 XML 字符再转义；video-seo（视频
 * sitemap/RSS）与 sitemap-shards（loc）曾各留一份只转义 &<>"' 的本地
 * 实现，标题/URL 含 %00-%1F 时整份 XML 非法、解析器整段丢弃。
 * 锁：两处必须复用 feed 硬化实现、无本地弱实现；分片 XML 含控制字符
 * 的 loc 输出不得残留控制字符。
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(resolve(HERE, "..", rel), "utf8");

describe("escapeXml 控制字符残余", () => {
  it("video-seo 与 sitemap-shards 复用 feed 硬化 escapeXml", () => {
    const video = read("src/lib/video-seo.ts");
    expect(video).toContain("import { escapeXml } from './seo/feed'");
    expect(video).not.toMatch(/function escapeXml\(/);
    const shards = read("src/lib/seo/sitemap-shards.ts");
    expect(shards).toContain("import { escapeXml } from './feed'");
    expect(shards).not.toMatch(/function escapeXml\(/);
  });

  it("sitemap 分片 loc 含 C0 控制字符时剥除且仍转义", () => {
    const xml = sitemapShardXml({
      name: "core",
      entries: [{ url: "https://www.58q8.com/site/a\u0001b?x=1&y=2" }],
    });
    expect(xml).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/);
    expect(xml).toContain("https://www.58q8.com/site/ab?x=1&amp;y=2");
  });
});
