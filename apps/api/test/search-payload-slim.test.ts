/**
 * 搜索响应载荷瘦身守卫（2026-12-18，2 核/约 2G 不升配靠缓存+代码优化）。
 *
 * 背景：GET/POST /api/search 此前把同一份命中数组下发两遍——`hits` 与
 * 兼容别名 `items` 逐字节相同，响应约半数体积是重复数据（limit=100 时
 * 尤甚，序列化与传输都白付一遍）。实查消费者（2026-12-18）：
 * web-overlay 全部读 `hits`（HubSearchResult 类型甚至不含 items）、
 * extension/shared.js 读 `data.hits`、apps/mcp 无搜索响应消费、
 * 测试里只有 api.test.ts 一条「items 与 hits 同步」的兼容断言。
 * 无任何真实消费者读 `items`，故删除该别名，只保留 `hits`。
 *
 * 同时命中站点对象此前原样透传巡检内部字段 `health.error`（BOT_BLOCKED
 * 等判定长文）与 `health.redirectTo`（巡检跟随到的最终地址）：搜索 UI
 * 消费方只读 ok/httpStatus/latencyMs/lastCheckedAt 四字段
 * （与 data-loader.ts 公开载荷白名单同口径，2026-12-12 深测登记）。
 * 内部串留在中枢，不进公开搜索响应。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

const INTERNAL_ERROR = "BOT_BLOCKED internal probe diagnosis ".repeat(8);
const INTERNAL_REDIRECT = "https://internal-probe-target.example.com/final-landing";

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-search-slim-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "api.db"),
    embedding: { model: "Xenova/bge-small-zh-v1.5", endpoint: "https://hf-mirror.com", dtype: "q8", cacheDir: join(dir, "models"), dim: 512, enabled: false },
    llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
    fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
    corsOrigins: ["*"],
  });
  ctx = await createContext(config);
  app = await buildServer(ctx);
  await app.ready();

  await ctx.repo.createCategory({ id: "root-slim", title: "瘦身专区" });
  await ctx.repo.createCategory({ id: "cat-slim", title: "瘦身工具", parentId: "root-slim" });
  for (let i = 0; i < 10; i++) {
    const site = await ctx.repo.createSite({
      url: `https://slim-${i}.example.com`,
      title: `瘦身测试站 ${i}`,
      description: "用于量测搜索响应体积的站点描述，内容足够长以便命中数组成为响应主体。".repeat(4),
      categoryId: "cat-slim",
      tags: ["瘦身"],
    });
    await ctx.repo.updateSiteHealth(site.id, {
      httpStatus: 403,
      ok: false,
      latencyMs: 123,
      redirectTo: INTERNAL_REDIRECT,
      error: INTERNAL_ERROR,
    });
  }
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("搜索响应载荷瘦身", () => {
  it("只下发 hits，不再重复下发 items 别名", async () => {
    const res = await app.inject({ method: "GET", url: "/api/search?q=&limit=10" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(Array.isArray(body.hits)).toBe(true);
    expect(body.hits.length).toBeGreaterThan(0);
    expect("items" in body).toBe(false);
  });

  it("命中站点不外泄 health.error / health.redirectTo，公开四字段保留", async () => {
    const res = await app.inject({ method: "GET", url: "/api/search?q=&limit=10" });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain("BOT_BLOCKED");
    expect(res.body).not.toContain(INTERNAL_REDIRECT);
    const body = res.json();
    for (const hit of body.hits) {
      if (!hit.site) continue;
      expect("error" in hit.site.health).toBe(false);
      expect("redirectTo" in hit.site.health).toBe(false);
      expect(hit.site.health.ok).toBe(false);
      expect(hit.site.health.httpStatus).toBe(403);
      expect(hit.site.health.latencyMs).toBe(123);
      expect(typeof hit.site.health.lastCheckedAt).toBe("number");
    }
  });

  it("响应体积不再约为 hits 的两倍（重复下发已消除）", async () => {
    const res = await app.inject({ method: "GET", url: "/api/search?q=&limit=10" });
    const body = res.json();
    const totalBytes = Buffer.byteLength(res.body, "utf8");
    const hitsBytes = Buffer.byteLength(JSON.stringify(body.hits), "utf8");
    // 旧形态 total ≈ 2×hits + 标量；瘦身后 total 应只比 hits 多标量开销。
    console.info(`[search-payload] total=${totalBytes}B hits=${hitsBytes}B ratio=${(totalBytes / hitsBytes).toFixed(3)}`);
    expect(totalBytes).toBeLessThan(hitsBytes * 1.5);
  });
});
