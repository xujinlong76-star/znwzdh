/**
 * Stack Overflow 热门问题热榜接入守卫（最小切片，2026-12-16）。
 *
 * 接入依据：Stack Exchange 官方公开 API
 *   https://api.stackexchange.com/2.3/questions?order=desc&sort=hot&site=stackoverflow
 * 匿名无鉴权、无登录态、非网页抓取（不碰 robots 禁抓的页面），2026-12-16 本机实测 200/50 条、
 * content-encoding: gzip（guardedFetch 已支持解压）。fixture 为本次真实响应的前 8 条原样裁剪，
 * 对象字段未改（含 6 条 HTML 实体标题，用于守解码）。
 *
 * 守的约束（工单：只存标题 + 链接 + 热度，不存简介配图）：
 *  1. 源已登记、covered、端点为官方 API、无需鉴权头；
 *  2. 真实响应解析出条目：标题解实体、链接只认 stackoverflow.com/questions/<id>、hotValue=view_count；
 *  3. 不产出 summary / thumbnailUrl（不存简介配图，落库即 NULL）；
 *  4. 形状坏掉时抛错（刷新链路据此标 failed 保留旧榜，绝不静默空榜/错榜）；
 *  5. 刷新层把条目落库且 /api/hotlist 下发；白名单从端点派生出精确主机，近似主机不信任。
 */
import { readFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { refreshHotlistSource, type HotlistFetch } from "../src/hotlist/refresh.ts";
import { HOTLIST_TRUSTED_HOSTS, hotlistSourceById } from "../src/hotlist/sources.ts";
import { defineTrustedHosts, isTrustedHost } from "@navhub/ai";

const here = dirname(fileURLToPath(import.meta.url));
function fixtureBody(): string {
  return readFileSync(join(here, "fixtures", "hotlist", "stackoverflow.json"), "utf8");
}
function fixture(): { items: Array<{ question_id: number; title: string; link: string; view_count: number; score: number }> } {
  return JSON.parse(fixtureBody());
}
function parseOf(): (json: unknown) => Array<{ rank: number; title: string; url: string; hotValue: number | null; hotLabel: string | null; summary?: string | null; thumbnailUrl?: string | null }> {
  const def = hotlistSourceById("stackoverflow");
  if (!def?.parse) throw new Error("源 stackoverflow 缺解析器");
  return def.parse;
}

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-so-hotlist-"));
  ctx = await createContext(loadConfig({ mode: "lite", sqlitePath: join(dir, "api.db"), corsOrigins: ["*"] }));
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  if (app) await app.close();
  if (ctx) await ctx.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("Stack Overflow 热榜源登记与依据", () => {
  it("官方 API 登记为 covered，端点与首页为官方域，静态头无鉴权", () => {
    const def = hotlistSourceById("stackoverflow");
    expect(def).toBeDefined();
    expect(def!.covered).toBe(true);
    expect(def!.endpoint).toBe(
      "https://api.stackexchange.com/2.3/questions?order=desc&sort=hot&site=stackoverflow&pagesize=50",
    );
    expect(def!.homeUrl).toMatch(/^https:\/\/stackoverflow\.com\/questions/);
    expect(def!.basis).toContain("官方");
    expect(def!.parse).toBeTypeOf("function");
    // 无密钥工厂：知乎那种 headers() 按需现算不适用于本源
    expect(typeof def!.headers).not.toBe("function");
    const headers = (def!.headers ?? {}) as Record<string, string>;
    expect(headers.Authorization).toBeUndefined();
    expect(headers.Accept).toBe("application/json");
  });
});

describe("Stack Overflow 解析器（真实录制响应）", () => {
  it("8 条逐项：标题解 HTML 实体、链接是干净问题页、hotValue=view_count、无简介配图", () => {
    const raw = fixture();
    const items = parseOf()(raw);
    expect(items).toHaveLength(8);
    // 6 条含实体的标题必须解出可读字符（fixture 实测第 4 条含 &quot; 与 $stream）
    const entityIdx = raw.items.findIndex((i) => i.title.includes("&quot;"));
    expect(entityIdx).toBeGreaterThanOrEqual(0);
    expect(items[entityIdx]!.title).toContain('"');
    expect(items[entityIdx]!.title).not.toContain("&quot;");
    // 逐项：title/link/hotValue 对齐源站；不产出 summary / thumbnailUrl
    raw.items.forEach((src, idx) => {
      const got = items[idx]!;
      expect(got.rank).toBe(idx + 1);
      expect(got.title).not.toMatch(/&(amp|quot|lt|gt|#\d+|#x[0-9a-f]+);/i);
      expect(got.url).toBe(src.link);
      expect(got.url).toMatch(/^https:\/\/stackoverflow\.com\/questions\/\d+\//);
      expect(got.hotValue).toBe(src.view_count);
      expect(got.summary).toBeUndefined();
      expect(got.thumbnailUrl).toBeUndefined();
    });
  });

  it("形状坏掉时抛错而不是产出空榜/错榜", () => {
    expect(() => parseOf()({})).toThrow();
    expect(() => parseOf()({ items: "nope" })).toThrow();
    expect(() => parseOf()({ items: [] })).toThrow();
    // 非问题页链接整条丢弃；全丢弃 → 0 条有效 → 抛错
    expect(() =>
      parseOf()({ items: [{ title: "有标题", link: "https://evil.example.com/x", view_count: 10 }] }),
    ).toThrow();
  });
});

describe("Stack Overflow 刷新层与白名单", () => {
  it("桩取数回 fixture：8 条落库且无简介配图，/api/hotlist 下发该源", async () => {
    const def = hotlistSourceById("stackoverflow")!;
    let calledUrl = "";
    const fetchImpl: HotlistFetch = async (url) => {
      calledUrl = url;
      return { status: 200, body: fixtureBody() };
    };
    const entry = await refreshHotlistSource(ctx, def, fetchImpl, Date.now());
    expect(entry).toEqual({ source: "stackoverflow", ok: true, items: 8 });
    expect(calledUrl).toBe(def.endpoint);
    const stored = await ctx.repo.listHotlistEntries("stackoverflow");
    expect(stored).toHaveLength(8);
    for (const item of stored) {
      expect(item.hotLabel).toBeNull();
      expect(item.summary).toBeNull();
      expect(item.url).toMatch(/^https:\/\/stackoverflow\.com\/questions\/\d+\//);
    }
    const res = await app.inject({ method: "GET", url: "/api/hotlist" });
    expect(res.statusCode).toBe(200);
    const so = (res.json().sources as Array<{ id: string; items: Array<{ hotValue: unknown }> }>).find(
      (s) => s.id === "stackoverflow",
    );
    expect(so?.items).toHaveLength(8);
    for (const item of so!.items) {
      expect(Object.keys(item).sort()).toEqual(["hotLabel", "hotValue", "rank", "title", "url"]);
    }
  });

  it("白名单由端点派生出 api.stackexchange.com；精确匹配，近似主机不信任", () => {
    expect(HOTLIST_TRUSTED_HOSTS.has("api.stackexchange.com")).toBe(true);
    const allow = defineTrustedHosts(HOTLIST_TRUSTED_HOSTS);
    expect(isTrustedHost("api.stackexchange.com", allow)).toBe(true);
    expect(isTrustedHost("stackoverflow.com", allow)).toBe(false);
    expect(isTrustedHost("api.stackexchange.com.evil.example", allow)).toBe(false);
    expect(isTrustedHost("evil-api.stackexchange.com", allow)).toBe(false);
  });
});
