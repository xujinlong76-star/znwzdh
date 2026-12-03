/**
 * 知乎热榜刷新层：官方接口取数 + 缺密钥 fail-closed（真实临时库 + 注入假取数，
 * 全程不碰真实外网）：
 *  1. 缺密钥时不发请求、不写坏数据，该源记 failed；
 *  2. 正常路径：桩取数返回真实录制 fixture，30 条入库且热度全 null、链接干净；
 *  3. /api/hotlist 下发知乎 30 条，uncovered 只剩快手。
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import https from "node:https";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { makeGuardedHotlistFetch, refreshHotlistSource, type HotlistFetch } from "../src/hotlist/refresh.ts";
import { HOTLIST_TRUSTED_HOSTS, hotlistSourceById } from "../src/hotlist/sources.ts";

const here = dirname(fileURLToPath(import.meta.url));
function fixtureBody(name: string): string {
  return readFileSync(join(here, "fixtures", "hotlist", name), "utf8");
}

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-zhihu-refresh-"));
  ctx = await createContext(loadConfig({ mode: "lite", sqlitePath: join(dir, "api.db"), corsOrigins: ["*"] }));
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  if (app) await app.close();
  if (ctx) await ctx.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

/** 密钥用假值，现设现撤，绝不用真实 Secret（async 感知：await 完再恢复） */
async function withFakeSecret<T>(fn: () => Promise<T>): Promise<T> {
  const prev = process.env.NAVHUB_ZHIHU_ACCESS_SECRET;
  process.env.NAVHUB_ZHIHU_ACCESS_SECRET = "test-secret-for-unit-test";
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.NAVHUB_ZHIHU_ACCESS_SECRET;
    else process.env.NAVHUB_ZHIHU_ACCESS_SECRET = prev;
  }
}

async function withoutSecret<T>(fn: () => Promise<T>): Promise<T> {
  const prev = process.env.NAVHUB_ZHIHU_ACCESS_SECRET;
  delete process.env.NAVHUB_ZHIHU_ACCESS_SECRET;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.NAVHUB_ZHIHU_ACCESS_SECRET;
    else process.env.NAVHUB_ZHIHU_ACCESS_SECRET = prev;
  }
}

describe("知乎刷新层（官方接口 + fail-closed）", () => {
  it("缺密钥：不发请求、不写坏数据，该源记 failed", async () => {
    const def = hotlistSourceById("zhihu")!;
    let calls = 0;
    const fetchImpl: HotlistFetch = async () => {
      calls += 1;
      return { status: 200, body: fixtureBody("zhihu.json") };
    };
    const entry = await withoutSecret(() => refreshHotlistSource(ctx, def, fetchImpl, Date.now()));
    expect(entry.ok).toBe(false);
    expect(entry.error).toContain("Access Secret");
    expect(entry.attempts).toBe(1);
    expect(calls).toBe(0);
    expect(await ctx.repo.listHotlistEntries("zhihu")).toHaveLength(0);
    const states = await ctx.repo.listHotlistSources();
    expect(states.find((s) => s.source === "zhihu")?.status).toBe("failed");
  });

  it("正常路径：桩取数返回 fixture，30 条入库、热度全 null、链接干净", async () => {
    const def = hotlistSourceById("zhihu")!;
    let calledUrl = "";
    let calledHeaders: Record<string, string> = {};
    const fetchImpl: HotlistFetch = async (url, headers) => {
      calledUrl = url;
      calledHeaders = headers;
      return { status: 200, body: fixtureBody("zhihu.json") };
    };
    const entry = await withFakeSecret(() => refreshHotlistSource(ctx, def, fetchImpl, Date.now()));
    expect(entry).toEqual({ source: "zhihu", ok: true, items: 30, attempts: 1 });
    expect(calledUrl).toBe("https://developer.zhihu.com/api/v1/content/hot_list?Limit=30");
    expect(calledHeaders.Authorization).toBe("Bearer test-secret-for-unit-test");
    expect(calledHeaders["X-Request-Timestamp"]).toMatch(/^\d{10}$/);
    const stored = await ctx.repo.listHotlistEntries("zhihu");
    expect(stored).toHaveLength(30);
    for (const item of stored) {
      expect(item.hotValue).toBeNull();
      expect(item.hotLabel).toBeNull();
      expect(item.url).toMatch(/^https:\/\/www\.zhihu\.com\/question\/\d+$/);
      expect(item.url).not.toContain("utm_");
    }
    expect(stored.map((i) => i.rank)).toEqual(stored.map((_, idx) => idx + 1));
    // P0-1 步骤 A：摘要入库——与 fixture 的 Summary 逐条一致，空 Summary 落 null
    const fixture = JSON.parse(fixtureBody("zhihu.json")) as {
      Data: { Items: Array<{ Title: string; Summary: string }> };
    };
    const summaryByTitle = new Map(fixture.Data.Items.map((s) => [s.Title, s.Summary]));
    for (const item of stored) {
      const src = summaryByTitle.get(item.title);
      expect(src).toBeDefined();
      expect(item.summary).toBe(src === "" ? null : src);
    }
    // fixture 里恰 2 条 Summary 为空串（见 hotlist-sources.test.ts 同款断言）
    expect(stored.filter((i) => i.summary === null)).toHaveLength(2);
    expect(stored.filter((i) => i.summary !== null)).toHaveLength(28);
  });

  it("/api/hotlist 下发知乎 30 条且无数值热度，uncovered 只剩快手", async () => {
    // 本用例自己先刷一次，不依赖上一条的库状态
    const def = hotlistSourceById("zhihu")!;
    const fetchImpl: HotlistFetch = async () => ({ status: 200, body: fixtureBody("zhihu.json") });
    await withFakeSecret(() => refreshHotlistSource(ctx, def, fetchImpl, Date.now()));
    const res = await app.inject({ method: "GET", url: "/api/hotlist" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    const zhihu = (
      body.sources as Array<{ id: string; status: string; items: Array<{ hotValue: unknown; url: string }> }>
    ).find((s) => s.id === "zhihu");
    expect(zhihu?.status).toBe("ok");
    expect(zhihu?.items).toHaveLength(30);
    for (const item of zhihu!.items) {
      expect(item.hotValue).toBeNull();
      expect(item.url).not.toContain("utm_");
    }
    expect((body.uncovered as Array<{ id: string }>).map((u) => u.id)).toEqual(["kuaishou"]);
  });
});

describe("makeGuardedHotlistFetch 白名单（U-284）", () => {
  it("HOTLIST_TRUSTED_HOSTS 恰为六个 covered 源的精确主机名", () => {
    expect([...HOTLIST_TRUSTED_HOSTS].sort()).toEqual(
      [
        "weibo.com",
        "top.baidu.com",
        "www.toutiao.com",
        "www.douyin.com",
        "api.bilibili.com",
        "developer.zhihu.com",
      ].sort(),
    );
  });

  it("白名单主机解析到被禁段时仍能取数入库（桩原生 HTTPS 请求，不碰外网）", async () => {
    // 本机网关把 weibo.com 解析到 198.18.246.9，无白名单时 guardedFetch
    // 会在 resolveAndCheck 抛 SsrfBlockedError；白名单命中则跳过 DNS 校验。
    const def = hotlistSourceById("weibo")!;
    const fetchImpl = makeGuardedHotlistFetch(ctx);
    let calledUrl = "";
    const requestSpy = vi.spyOn(https, "request").mockImplementation(((options: Record<string, unknown>, callback: (res: unknown) => void) => {
      const req = new EventEmitter() as EventEmitter & {
        write: ReturnType<typeof vi.fn>;
        end: ReturnType<typeof vi.fn>;
        destroy: ReturnType<typeof vi.fn>;
      };
      req.write = vi.fn();
      req.destroy = vi.fn();
      req.end = vi.fn(() => {
        calledUrl = `https://${String(options.hostname)}${String(options.path)}`;
        const res = PassThrough() as PassThrough & { statusCode: number; headers: Record<string, string> };
        res.statusCode = 200;
        res.headers = { "content-type": "application/json" };
        callback(res);
        res.end(fixtureBody("weibo.json"));
      });
      return req;
    }) as unknown as typeof https.request);
    try {
      const entry = await refreshHotlistSource(ctx, def, fetchImpl, Date.now());
      expect(entry.ok).toBe(true);
      expect(entry.items).toBeGreaterThanOrEqual(5);
      expect(calledUrl).toBe("https://weibo.com/ajax/side/hotSearch");
      const stored = await ctx.repo.listHotlistEntries("weibo");
      expect(stored).toHaveLength(entry.items!);
      expect(stored[0]?.title).toBe("商场看中羽绒服网上便宜一千");
      expect(stored[0]?.hotValue).toBe(1123390);
      const states = await ctx.repo.listHotlistSources();
      expect(states.find((s) => s.source === "weibo")?.status).toBe("ok");
    } finally {
      requestSpy.mockRestore();
    }
  });
});

describe("单源重试（2026-12-04 三源 stale：瞬断不再 stale 一小时）", () => {
  it("首轮 HTTP 500、重试后成功：attempts=2、条目入库", async () => {
    const def = hotlistSourceById("weibo")!;
    let calls = 0;
    const fetchImpl: HotlistFetch = async () => {
      calls += 1;
      if (calls === 1) return { status: 500, body: "" };
      return { status: 200, body: fixtureBody("weibo.json") };
    };
    const entry = await refreshHotlistSource(ctx, def, fetchImpl, Date.now(), [0]);
    expect(entry.ok).toBe(true);
    expect(entry.attempts).toBe(2);
    expect(calls).toBe(2);
    expect(entry.items).toBeGreaterThan(0);
    const stored = await ctx.repo.listHotlistEntries("weibo");
    expect(stored).toHaveLength(entry.items!);
  });

  it("三轮全失败：attempts=3、记 failed、旧缓存保留不清空", async () => {
    const def = hotlistSourceById("baidu")!;
    // 先刷一次成功版，留旧缓存
    const okImpl: HotlistFetch = async () => ({ status: 200, body: fixtureBody("baidu.json") });
    const okEntry = await refreshHotlistSource(ctx, def, okImpl, Date.now());
    expect(okEntry.ok).toBe(true);
    const before = await ctx.repo.listHotlistEntries("baidu");
    expect(before.length).toBeGreaterThan(0);
    let calls = 0;
    const failImpl: HotlistFetch = async () => {
      calls += 1;
      return { status: 502, body: "" };
    };
    const entry = await refreshHotlistSource(ctx, def, failImpl, Date.now(), [0, 0]);
    expect(entry.ok).toBe(false);
    expect(entry.error).toContain("HTTP 502");
    expect(entry.attempts).toBe(3);
    expect(calls).toBe(3);
    const states = await ctx.repo.listHotlistSources();
    expect(states.find((s) => s.source === "baidu")?.status).toBe("failed");
    expect(await ctx.repo.listHotlistEntries("baidu")).toHaveLength(before.length);
  });

  it("refreshHotlist 整轮：抖动源首轮失败后重试恢复，okCount 不丢该源", async () => {
    const { refreshHotlist } = await import("../src/hotlist/refresh.ts");
    const calls = new Map<string, number>();
    const idByUrl = (url: string): string => {
      if (url.includes("weibo.com")) return "weibo";
      if (url.includes("baidu.com")) return "baidu";
      if (url.includes("toutiao.com")) return "toutiao";
      if (url.includes("douyin.com")) return "douyin";
      if (url.includes("bilibili.com")) return "bilibili";
      return "zhihu";
    };
    const fetchImpl: HotlistFetch = async (url) => {
      const id = idByUrl(url);
      const n = (calls.get(id) ?? 0) + 1;
      calls.set(id, n);
      // 百度/抖音首轮各抖一次（模拟 12-03 晚间瞬断），重试后恢复
      if ((id === "baidu" || id === "douyin") && n === 1) return { status: 500, body: "" };
      return { status: 200, body: fixtureBody(`${id}.json`) };
    };
    const summary = await withFakeSecret(() =>
      refreshHotlist(ctx, { fetchImpl, retryDelaysMs: [0] }),
    );
    expect(summary.okCount).toBe(6);
    expect(summary.entries.find((e) => e.source === "baidu")?.attempts).toBe(2);
    expect(summary.entries.find((e) => e.source === "douyin")?.attempts).toBe(2);
    expect(summary.entries.find((e) => e.source === "weibo")?.attempts).toBe(1);
    expect(summary.entries.find((e) => e.source === "zhihu")?.attempts).toBe(1);
  });
});
