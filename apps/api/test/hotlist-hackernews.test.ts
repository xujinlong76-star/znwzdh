/**
 * Hacker News 热门榜接入守卫（英文源补齐，2026-12-17）。
 *
 * 接入依据：HN 官方合作 Algolia 搜索 API（hn.algolia.com/api/v1/search?tags=front_page），
 * 匿名无鉴权、单请求、官方公开，2026-12-17 本机实测 200/30 条。fixture 为本次真实响应
 * 前 8 条原样裁剪（字段未改）。只存标题+链接+热度，不存简介配图。
 *
 * 守的约束：
 *  1. 源登记 covered、端点为官方 API、无需鉴权头；
 *  2. 真实响应解出条目：标题解 HTML 实体、链接只认 http(s) 绝对 URL、hotValue=points；
 *  3. 不产出 summary/thumbnailUrl（落库即 NULL）；
 *  4. 形状坏掉抛错（刷新链路标 failed 保留旧榜，绝不静默空榜/错榜）；
 *  5. 刷新层落库且 /api/hotlist 下发；白名单由端点派生精确主机，近似主机不信任。
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defineTrustedHosts, isTrustedHost } from "@navhub/ai";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { refreshHotlistSource, type HotlistFetch } from "../src/hotlist/refresh.ts";
import { HOTLIST_TRUSTED_HOSTS, hotlistSourceById } from "../src/hotlist/sources.ts";

const here = dirname(fileURLToPath(import.meta.url));
function fixtureBody(): string {
  return readFileSync(join(here, "fixtures", "hotlist", "hackernews.json"), "utf8");
}
function fixture(): { hits: Array<{ objectID: string; title: string; url: string | null; points: number }> } {
  return JSON.parse(fixtureBody());
}
function parseOf(): (json: unknown) => Array<{
  rank: number; title: string; url: string; hotValue: number | null; hotLabel: string | null;
  summary?: string | null; thumbnailUrl?: string | null;
}> {
  const def = hotlistSourceById("hackernews");
  if (!def?.parse) throw new Error("源 hackernews 缺解析器");
  return def.parse;
}

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-hn-hotlist-"));
  ctx = await createContext(loadConfig({ mode: "lite", sqlitePath: join(dir, "api.db"), corsOrigins: ["*"] }));
  app = await buildServer(ctx);
  await app.ready();
});
afterAll(async () => {
  if (app) await app.close();
  if (ctx) await ctx.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("Hacker News 源登记与依据", () => {
  it("官方 Algolia API 登记为 covered，端点为官方域，静态头无鉴权", () => {
    const def = hotlistSourceById("hackernews");
    expect(def).toBeDefined();
    expect(def!.covered).toBe(true);
    expect(def!.endpoint).toBe("https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=50");
    expect(def!.homeUrl).toBe("https://news.ycombinator.com/");
    expect(def!.basis).toContain("官方");
    expect(def!.parse).toBeTypeOf("function");
    expect(typeof def!.headers).not.toBe("function");
    const headers = (def!.headers ?? {}) as Record<string, string>;
    expect(headers.Authorization).toBeUndefined();
    expect(headers.Accept).toBe("application/json");
  });
});

describe("Hacker News 解析器（真实录制响应）", () => {
  it("8 条逐项：标题解实体、链接是 http(s) 绝对 URL、hotValue=points、无简介配图", () => {
    const raw = fixture();
    const items = parseOf()(raw);
    expect(items).toHaveLength(8);
    raw.hits.forEach((src, idx) => {
      const got = items[idx]!;
      expect(got.rank).toBe(idx + 1);
      expect(got.title).not.toMatch(/&(amp|quot|lt|gt|#\d+);/i);
      expect(got.url).toBe(src.url);
      expect(got.url).toMatch(/^https?:\/\//);
      expect(got.hotValue).toBe(src.points);
      expect(got.hotLabel).toBeNull();
      expect(got.summary).toBeUndefined();
      expect(got.thumbnailUrl).toBeUndefined();
    });
  });

  it("无 url 的 Ask HN / 无 points 的条目整条丢弃，形状坏抛错", () => {
    expect(() => parseOf()({})).toThrow();
    expect(() => parseOf()({ hits: "nope" })).toThrow();
    expect(() => parseOf()({ hits: [] })).toThrow();
    // 全是无链接条目 → 0 条有效 → 抛错
    expect(() => parseOf()({ hits: [{ title: "Ask HN", url: null, points: 10 }] })).toThrow();
  });
});

describe("Hacker News 刷新层与白名单", () => {
  it("桩取数回 fixture：8 条落库且无简介配图，/api/hotlist 下发该源", async () => {
    const def = hotlistSourceById("hackernews")!;
    let calledUrl = "";
    const fetchImpl: HotlistFetch = async (url) => {
      calledUrl = url;
      return { status: 200, body: fixtureBody() };
    };
    const entry = await refreshHotlistSource(ctx, def, fetchImpl, Date.now());
    expect(entry).toEqual({ source: "hackernews", ok: true, items: 8 });
    expect(calledUrl).toBe(def.endpoint);
    const stored = await ctx.repo.listHotlistEntries("hackernews");
    expect(stored).toHaveLength(8);
    for (const item of stored) {
      expect(item.hotLabel).toBeNull();
      expect(item.summary).toBeNull();
      expect(item.url).toMatch(/^https?:\/\//);
    }
    const res = await app.inject({ method: "GET", url: "/api/hotlist" });
    expect(res.statusCode).toBe(200);
    const hn = (res.json().sources as Array<{ id: string; items: Array<Record<string, unknown>> }>).find(
      (s) => s.id === "hackernews",
    );
    expect(hn?.items).toHaveLength(8);
    for (const item of hn!.items) {
      expect(Object.keys(item).sort()).toEqual(["hotLabel", "hotValue", "rank", "title", "url"]);
    }
  });

  it("白名单由端点派生 hn.algolia.com；精确匹配，近似主机不信任", () => {
    expect(HOTLIST_TRUSTED_HOSTS.has("hn.algolia.com")).toBe(true);
    const allow = defineTrustedHosts(HOTLIST_TRUSTED_HOSTS);
    expect(isTrustedHost("hn.algolia.com", allow)).toBe(true);
    expect(isTrustedHost("news.ycombinator.com", allow)).toBe(false);
    expect(isTrustedHost("hn.algolia.com.evil.example", allow)).toBe(false);
    expect(isTrustedHost("evil-hn.algolia.com", allow)).toBe(false);
  });
});
