import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * feed / 视频 sitemap 空降级守卫（2026-12-18，#844 SEO sitemap 质量）。
 *
 * 背景：顶层 /feed.xml 取数失败时产出空 feed，且被 'use cache' + s-maxage
 * 缓存一小时；视频 sitemap/feed 同样不查空，空目录也回 200 长缓存。
 * 上游抖动时爬虫/聚合器会抓到「全站无内容」版。主 sitemap 已立防降级
 * 纪律（四路全失败抛错保旧版），这三处与之对齐：空集回 503 可重试。
 */

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel + "（候选：" + candidates.join(" | ") + "）");
  return readFileSync(hit, "utf8");
}

/** 取锚点之后的源码段；锚点缺失直接判红（indexOf 顺序断言在锚点缺失时 -1 恒真，是假绿）。 */
function after(src: string, anchor: string): string {
  const at = src.indexOf(anchor);
  expect(at, `锚点缺失：${anchor}`).toBeGreaterThanOrEqual(0);
  return src.slice(at);
}

/** 取锚点之前的源码段；锚点缺失直接判红。 */
function before(src: string, anchor: string): string {
  const at = src.indexOf(anchor);
  expect(at, `锚点缺失：${anchor}`).toBeGreaterThanOrEqual(0);
  return src.slice(0, at);
}

describe("feed 空降级守卫", () => {
  it("顶层 feed：空集在缓存作用域内抛错，GET 层转 503+retry-after", () => {
    const src = overlayFile("src/app/feed.xml/route.ts");
    // 2026-12-26 F1：空集改抛带 reason 的 feedBuildError（empty_result），
    // 断言随新形态改写，意图不变（缓存作用域内抛错、空结果不进缓存）
    expect(src).toMatch(/if \(sites\.length === 0\) \{?\s*throw feedBuildError\(/);
    expect(src).toContain("'empty_result'");
    expect(src).toContain("feed temporarily unavailable");
    // 抛错点必须在 buildFeedXml（'use cache'）内，空结果才不进缓存
    expect(after(src, "'use cache'")).toContain("sites.length === 0");
    expect(src).toContain("'retry-after': '300'");
  });

  it("视频 sitemap：空集在缓存作用域内抛错，GET 层转 503+retry-after", () => {
    // 2026-12-23 分片改造：生成层移入 lib/video-sitemap-server.ts（index+子片共用），
    // 空集抛错断言随之迁移到该文件，503 断言仍钉 index/子片两路由，意图不变。
    const lib = overlayFile("src/lib/video-sitemap-server.ts");
    expect(lib).toMatch(/if \(items\.length === 0\) \{?\s*throw new Error\(/);
    // 抛错点必须在共用取数函数内、生成器调用之前，空 sitemap 根本不生成；
    // 取数函数只被两个 'use cache' 生成函数调用，抛错不进缓存
    expect(before(lib, "return generateVideoSitemapIndexXml")).toContain("items.length === 0");
    expect(before(lib, "return generateVideoSitemapXml")).toContain("items.length === 0");
    for (const route of [
      "src/app/videos/sitemap.xml/route.ts",
      "src/app/videos/sitemap/[shard]/route.ts",
    ]) {
      const src = overlayFile(route);
      expect(src).toContain("video catalog temporarily unavailable");
      expect(src).toContain("'retry-after': '300'");
    }
  });

  it("视频 feed：空集在缓存作用域内抛错，GET 层转 503+retry-after", () => {
    const src = overlayFile("src/app/videos/feed.xml/route.ts");
    // 2026-12-26 F1：同上，空目录改抛 feedBuildError（empty_catalog）
    expect(src).toMatch(/if \(items\.length === 0\) \{?\s*throw feedBuildError\(/);
    expect(src).toContain("'empty_catalog'");
    expect(src).toContain("video catalog temporarily unavailable");
    expect(before(after(src, "'use cache'"), "return generateVideoRssFeed")).toContain("items.length === 0");
    expect(src).toContain("'retry-after': '300'");
  });
});
