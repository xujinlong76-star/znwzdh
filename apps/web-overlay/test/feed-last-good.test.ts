import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createFeedLastGoodStore } from "../src/lib/seo/feed-last-good";

/**
 * feed.xml last-good 兜底守卫（2026-12-25，#844）。
 *
 * 背景：顶层 /feed.xml 取数失败恒 503、无负缓存，中枢故障期聚合器
 * 每次轮询打穿中枢且拿不到任何一版 feed（线上 2026-12-25 06:49 CST
 * 实测 503，与 health degraded 同期）；siteOrigin() 裸奔在 try 外，
 * env 异常时会 500 而非可重试 503。与主 sitemap last-good 纪律对齐。
 */

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel + "（候选：" + candidates.join(" | ") + "）");
  return readFileSync(hit, "utf8");
}

describe("feed last-good store", () => {
  it("成功快照可回读，空 XML 不覆盖好快照", () => {
    const store = createFeedLastGoodStore();
    expect(store.get("https://www.58q8.com")).toBeNull();
    store.set("https://www.58q8.com", "<rss>ok</rss>", 1000);
    expect(store.get("https://www.58q8.com")).toEqual({ xml: "<rss>ok</rss>", storedAt: 1000 });
    store.set("https://www.58q8.com", "   ", 2000);
    expect(store.get("https://www.58q8.com")?.xml).toBe("<rss>ok</rss>");
  });

  it("按 origin 分开，不串 feed", () => {
    const store = createFeedLastGoodStore();
    store.set("https://www.58q8.com", "<rss>a</rss>", 1);
    expect(store.get("https://example.com")).toBeNull();
  });
});

describe("feed 路由接线守卫", () => {
  const src = overlayFile("src/app/feed.xml/route.ts");

  it("origin 解析在 try 内，抛错转 503 而非 500", () => {
    const tryAt = src.indexOf("try {");
    const originAt = src.indexOf("origin = await siteOrigin()");
    expect(tryAt).toBeGreaterThanOrEqual(0);
    expect(originAt).toBeGreaterThan(tryAt);
    expect(src).toContain("feed origin unavailable");
  });

  it("成功即存快照，失败先回旧版、无快照才 503", () => {
    expect(src).toContain("feedLastGood.set(origin, xml)");
    // 2026-12-26 P1：catch 带 err 打结构化日志，锚点放宽为 "} catch"，顺序意图不变
    const catchAt = src.indexOf("} catch", src.indexOf("buildFeedXml(origin)"));
    const staleAt = src.indexOf("feedLastGood.get(origin)");
    const unavailableAt = src.indexOf("feed temporarily unavailable");
    expect(catchAt).toBeGreaterThanOrEqual(0);
    expect(staleAt).toBeGreaterThan(catchAt);
    expect(unavailableAt).toBeGreaterThan(staleAt);
    // 旧版短缓存，中枢恢复后快速换新版
    expect(src).toContain("s-maxage=300");
  });
});
