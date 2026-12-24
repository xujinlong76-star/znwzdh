/**
 * G3 48h 过期派生态（线137 brief）：GET /api/hotlist 过期只看 fetchedAt
 * 年龄不看 status——ok 源 49h 前抓取也须派生 expired 并清空 items，
 * 旧榜单不冒充今日热榜。generatedAt 只计未过期源，全过期为 null；
 * oldestFetchedAt 如实给出最旧抓取时刻。真实临时库 + inject，不碰外网。
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

const HOUR = 60 * 60_000;
let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
const now = Date.now();
const oldAt = now - 49 * HOUR;
const freshAt = now - HOUR;
const futureAt = now + HOUR;

function item(title: string) {
  return [{ rank: 1, title, url: "https://example.com/x", hotValue: 1, hotLabel: null, summary: null }];
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-hotlist-expiry-"));
  ctx = await createContext(loadConfig({ mode: "lite", sqlitePath: join(dir, "api.db"), corsOrigins: ["*"] }));
  app = await buildServer(ctx);
  await app.ready();
  // weibo: ok 但 49h 前抓取（刷新停滞的真实旧错形态）
  await ctx.repo.replaceHotlistSource("weibo", item("旧榜条目"), oldAt);
  // baidu: 1h 前新鲜
  await ctx.repo.replaceHotlistSource("baidu", item("新榜条目"), freshAt);
  // toutiao: 未来戳 +1h（时钟异常）
  await ctx.repo.replaceHotlistSource("toutiao", item("未来条目"), futureAt);
});

afterAll(async () => {
  if (app) await app.close();
  if (ctx) await ctx.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("G3 /api/hotlist 48h 过期派生态", () => {
  it("ok+49h → expired、items 清空、fetchedAt/homeUrl 保留", async () => {
    const res = await app.inject({ method: "GET", url: "/api/hotlist" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    const weibo = body.sources.find((s: { id: string }) => s.id === "weibo");
    expect(weibo.status).toBe("expired");
    expect(weibo.items).toEqual([]);
    expect(weibo.fetchedAt).toBe(oldAt);
    expect(weibo.homeUrl).toBeTruthy();
  });

  it("新鲜源不受影响；generatedAt 只计未过期源；oldestFetchedAt 为最旧", async () => {
    const res = await app.inject({ method: "GET", url: "/api/hotlist" });
    const body = res.json();
    const baidu = body.sources.find((s: { id: string }) => s.id === "baidu");
    expect(baidu.status).toBe("ok");
    expect(baidu.items).toHaveLength(1);
    expect(body.generatedAt).toBe(freshAt);
    expect(body.oldestFetchedAt).toBe(oldAt);
  });

  it("未来戳 >10min → expired 且清空", async () => {
    const res = await app.inject({ method: "GET", url: "/api/hotlist" });
    const body = res.json();
    const toutiao = body.sources.find((s: { id: string }) => s.id === "toutiao");
    expect(toutiao.status).toBe("expired");
    expect(toutiao.items).toEqual([]);
    expect(toutiao.fetchedAt).toBe(futureAt);
  });

  it("从未抓取源维持 empty 不编造；全过期 generatedAt=null", async () => {
    const res1 = await app.inject({ method: "GET", url: "/api/hotlist" });
    const douyin = res1.json().sources.find((s: { id: string }) => s.id === "douyin");
    expect(douyin.status).toBe("empty");
    expect(douyin.fetchedAt).toBeNull();
    // 把唯一新鲜源也推到 49h 前：全过期
    await ctx.repo.run("UPDATE hotlist_entries SET fetched_at = ? WHERE source = 'baidu'", [oldAt]);
    await ctx.repo.run("UPDATE hotlist_sources SET last_ok_at = ? WHERE source = 'baidu'", [oldAt]);
    const res2 = await app.inject({ method: "GET", url: "/api/hotlist" });
    const body2 = res2.json();
    expect(body2.sources.find((s: { id: string }) => s.id === "baidu").status).toBe("expired");
    expect(body2.generatedAt).toBeNull();
  });
});
