import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

describe("GET /api/sites/:id/archive 响应瘦身（?slim=1 去顶层重复，默认保持旧契约）", () => {
  let dir: string;
  let ctx: AppContext;
  let app: Awaited<ReturnType<typeof buildServer>>;
  let siteId: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-archive-slim-"));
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
    const cat = await ctx.repo.createCategory({ title: "瘦身测试", slug: "archive-slim-test" });
    const site = await ctx.repo.createSite({ title: "Big", url: "https://example.com/", description: "d", categoryId: cat.id });
    siteId = site.id;
    const big = '<article class="prose max-w-none"><h1>Big</h1>' + "<p>para ".repeat(20000) + "</p></article>";
    await ctx.repo.saveSiteArchive({
      siteId, title: "Big", url: "https://example.com/", capturedAt: Date.now(),
      excerpt: "x", readTimeMinutes: 1, htmlContent: big, byteSize: Buffer.byteLength(big, "utf8"), tags: ["t1"],
    });
  });

  afterAll(async () => {
    if (app) await app.close();
    if (ctx) await ctx.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("?slim=1：顶层不再重复下发 htmlContent/plainText，嵌套 archive 完整，体积低于上限", async () => {
    const r = await app.inject({ method: "GET", url: `/api/sites/${siteId}/archive?slim=1` });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    // 嵌套 archive 完整（前端 normalizeArchivePayload 读 raw.archive）
    expect(body.archive?.htmlContent).toContain("Big");
    expect(typeof body.archive?.plainText).toBe("string");
    // 顶层不再重复大字段
    expect(body.htmlContent).toBeUndefined();
    expect(body.plainText).toBeUndefined();
    // 顶层标量元数据保留
    expect(body.siteId).toBe(siteId);
    expect(body.byteSize).toBeGreaterThan(0);
    expect(body.readTimeMinutes).toBeGreaterThanOrEqual(1);
    // 体积断言：160KB 快照原先 ~520KB，slim 后应低于 320KB
    expect(r.body.length).toBeLessThan(320_000);
  });

  it("默认 GET 保持旧契约：顶层仍带 htmlContent/plainText（不破坏既有调用方）", async () => {
    const r = await app.inject({ method: "GET", url: `/api/sites/${siteId}/archive` });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.htmlContent).toContain("Big");
    expect(typeof body.plainText).toBe("string");
    expect(body.archive?.htmlContent).toContain("Big");
  });
});
