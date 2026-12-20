import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

describe("archive capture 出站预算（进程内 OutboundBudget）", () => {
  let dir: string;
  let ctx: AppContext;
  let app: Awaited<ReturnType<typeof buildServer>>;
  let server: ReturnType<typeof createServer>;
  let port: number;
  let categoryId: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-archive-budget-"));
    const config = loadConfig({
      mode: "lite",
      sqlitePath: join(dir, "api.db"),
      embedding: { model: "Xenova/bge-small-zh-v1.5", endpoint: "https://hf-mirror.com", dtype: "q8", cacheDir: join(dir, "models"), dim: 512, enabled: false },
      llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
      fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: true, userAgent: "NavHubTest/0.1" },
      corsOrigins: ["*"],
    });
    ctx = await createContext(config);
    app = await buildServer(ctx);
    await app.ready();
    server = createServer((_req, res) => {
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end("<html><body><article><h1>Budget Probe</h1><p>real body content</p></article></body></html>");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
    const cat = await ctx.repo.createCategory({ title: "归档预算测试", slug: "archive-budget-test" });
    categoryId = cat.id;
  });

  afterAll(async () => {
    if (app) await app.close();
    if (ctx) await ctx.close();
    if (server) await new Promise<void>((r) => server.close(() => r()));
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("连续真实抓取超过窗口上限（120/min）后应回 429 + 统一 quota 包络", async () => {
    let last: { i: number; status: number; body: any; headers: Record<string, unknown> } | null = null;
    for (let i = 0; i < 121; i++) {
      const site = await ctx.repo.createSite({
        title: `Budget ${i}`,
        url: `http://127.0.0.1:${port}/s/${i}`,
        description: "d",
        categoryId,
      });
      const res = await app.inject({ method: "POST", url: `/api/sites/${site.id}/archive` });
      last = { i, status: res.statusCode, body: res.json(), headers: res.headers as Record<string, unknown> };
      if (res.statusCode === 429) break;
    }
    expect(last).not.toBeNull();
    expect(last!.status).toBe(429);
    expect(last!.body.code).toBe("outbound_budget_exhausted");
    expect(last!.body.retryable).toBe(true);
    expect(last!.body.quota?.limit).toBe(120);
    expect(last!.headers["retry-after"]).toBeTruthy();
  });
});
