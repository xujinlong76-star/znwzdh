import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createFeedLastGoodStore,
  FEED_LAST_GOOD_MAX_ORIGINS,
} from "../src/lib/seo/feed-last-good";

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

  it("条数封顶 LRU 淘汰，请求头 origin 灌注不撑爆内存", () => {
    // 顶层 feed 在 NAVHUB_SITE_URL 未配时 origin 来自请求头，伪造 Host
    // 可灌任意多 origin；上限必须生效且合法 origin 刷新后保活
    expect(FEED_LAST_GOOD_MAX_ORIGINS).toBeGreaterThanOrEqual(2);
    expect(FEED_LAST_GOOD_MAX_ORIGINS).toBeLessThanOrEqual(16);
    const store = createFeedLastGoodStore(3);
    store.set("https://www.58q8.com", "<rss>legit</rss>", 1);
    store.set("https://a.example", "<rss>a</rss>", 2);
    store.set("https://b.example", "<rss>b</rss>", 3);
    // 合法 origin 成功生成刷新，排到 LRU 队尾
    store.set("https://www.58q8.com", "<rss>legit2</rss>", 4);
    store.set("https://c.example", "<rss>c</rss>", 5);
    // 超限淘汰最久未刷新的 a，合法快照保留且为新版
    expect(store.get("https://a.example")).toBeNull();
    expect(store.get("https://www.58q8.com")?.xml).toBe("<rss>legit2</rss>");
    expect(store.get("https://b.example")).not.toBeNull();
    expect(store.get("https://c.example")).not.toBeNull();
    // 空 XML 不占名额、不触发淘汰
    store.set("https://d.example", "   ", 6);
    expect(store.get("https://b.example")).not.toBeNull();
  });

  it("非法上限回落默认值，不退化为无上限或零容量", () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const store = createFeedLastGoodStore(bad);
      store.set("https://www.58q8.com", "<rss>ok</rss>", 1);
      expect(store.get("https://www.58q8.com")?.xml).toBe("<rss>ok</rss>");
    }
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
    // 2026-12-26 F1：catch 改为带 err 以打降级结构化日志，断言随新形态改写
    const catchAt = src.indexOf("} catch (err) {", src.indexOf("buildFeedXml(origin)"));
    const staleAt = src.indexOf("feedLastGood.get(origin)");
    const unavailableAt = src.indexOf("feed temporarily unavailable");
    expect(catchAt).toBeGreaterThanOrEqual(0);
    expect(staleAt).toBeGreaterThan(catchAt);
    expect(unavailableAt).toBeGreaterThan(staleAt);
    // 旧版短缓存分档走 feedCacheControl（#1888：请求头 origin 不进
    // 共享长缓存，配置 origin 旧版仍 s-maxage=300，中枢恢复后快速换新版）
    expect(src).toContain("feedCacheControl(originFromHeader, true)");
  });
});
