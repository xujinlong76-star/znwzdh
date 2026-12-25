import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import * as archiveRoute from "../src/routes/archive.ts";

describe("archive 匿名面收口（字段白名单 + 统一 429 信封）", () => {
  let dir: string;
  let ctx: AppContext;
  let app: Awaited<ReturnType<typeof buildServer>>;
  let siteId: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-archive-anon-"));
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
    const cat = await ctx.repo.createCategory({ title: "匿名收口", slug: "archive-anon-test" });
    const site = await ctx.repo.createSite({ title: "Anon Site", url: "https://example.com/", description: "d", categoryId: cat.id });
    siteId = site.id;
  });

  afterEach(() => {
    const budget = (archiveRoute as any).archiveOutboundBudget;
    if (budget && typeof budget.reset === "function") budget.reset();
  });

  afterAll(async () => {
    if (app) await app.close();
    if (ctx) await ctx.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("A: 匿名 GET 只返回公开字段白名单，不泄漏内部字段（含未来新增列）", async () => {
    const orig = ctx.repo.getLatestSiteArchive.bind(ctx.repo);
    (ctx.repo as any).getLatestSiteArchive = async (id: string) => ({
      siteId: id, title: "Anon Site", url: "https://example.com/", capturedAt: Date.now(),
      excerpt: "e", readTimeMinutes: 1, htmlContent: "<article><p>body</p></article>",
      byteSize: 30, tags: [],
      id: "internal-row-id", sourceIp: "10.0.0.1", internalNote: "SECRET_INTERNAL_FIELD",
    });
    try {
      const r = await app.inject({ method: "GET", url: `/api/sites/${siteId}/archive` });
      expect(r.statusCode).toBe(200);
      const body = r.json();
      // 公共字段必须保留（前端 normalizeArchivePayload 读 raw.archive）
      expect(body.siteId).toBe(siteId);
      expect(body.archive?.htmlContent).toContain("body");
      expect(typeof body.plainText).toBe("string");
      // 内部字段不得出现在顶层或嵌套任何位置
      expect(JSON.stringify(body)).not.toContain("SECRET_INTERNAL_FIELD");
      expect(JSON.stringify(body)).not.toContain("internal-row-id");
      expect(JSON.stringify(body)).not.toContain("10.0.0.1");
      expect(body.internalNote).toBeUndefined();
      expect((body.archive as any).internalNote).toBeUndefined();
      expect((body.archive as any).sourceIp).toBeUndefined();
    } finally {
      (ctx.repo as any).getLatestSiteArchive = orig;
    }
  });

  it("B: 匿名 POST 出站预算超限回统一 429 信封（code/quota/retryable/retry-after）", async () => {
    const budget = (archiveRoute as any).archiveOutboundBudget;
    // 预算实例不存在（当前无守卫）→ 红；存在则打满窗口
    // 打满窗口用量：acquire 后立刻 release，让并发槽位归零、used 累积到上限
    let guard = 0;
    while (budget.tryAcquire(1)) { budget.release(); if (++guard > 10000) break; }
    const r = await app.inject({ method: "POST", url: `/api/sites/${siteId}/archive` });
    expect(r.statusCode).toBe(429);
    const body = r.json();
    expect(body.code).toBe("outbound_budget_exhausted");
    expect(body.retryable).toBe(true);
    expect(body.quota?.limit).toBeGreaterThan(0);
    expect(body.quota?.remaining).toBe(0);
    expect(r.headers["retry-after"]).toBeTruthy();
    expect(String(r.headers["cache-control"])).toContain("no-store");
  });

  it("C: 远程抓取失败降级壳带 SYNTHETIC 标记，不被 24h 复用窗口锁死", async () => {
    const deadSite = await ctx.repo.createSite({
      title: "Dead Archive Site",
      url: "https://127.0.0.1:1/unreachable",
      description: "fallback desc",
      categoryId: (await ctx.repo.listCategories())[0]!.id,
    });
    const first = await app.inject({ method: "POST", url: `/api/sites/${deadSite.id}/archive` });
    expect(first.statusCode).toBe(200);
    expect(first.json().archive?.htmlContent).toContain('data-snapshot-origin="metadata"');
    const second = await app.inject({ method: "POST", url: `/api/sites/${deadSite.id}/archive` });
    expect(second.statusCode).toBe(200);
    expect(second.json().reused).not.toBe(true);
  });
});
