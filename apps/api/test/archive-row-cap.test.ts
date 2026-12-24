import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

describe("archive 每站行数上限（prune 旧快照）", () => {
  let dir: string;
  let ctx: AppContext;
  let app: Awaited<ReturnType<typeof buildServer>>;
  let server: ReturnType<typeof createServer>;
  let port: number;
  let categoryId: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-archive-cap-"));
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
      res.end("<html><body><article><h1>Cap Probe</h1><p>body</p></article></body></html>");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
    const cat = await ctx.repo.createCategory({ title: "归档行数上限测试", slug: "archive-cap-test" });
    categoryId = cat.id;
  });

  afterAll(async () => {
    if (app) await app.close();
    if (ctx) await ctx.close();
    if (server) await new Promise<void>((r) => server.close(() => r()));
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("同一站点反复 POST 归档后，site_archives 行数不超过每站上限 3", async () => {
    const site = await ctx.repo.createSite({
      title: "Cap Site",
      url: `http://127.0.0.1:${port}/cap`,
      description: "d",
      categoryId,
    });
    // 直接种 5 条真实快照（不走 24h 复用），再各 POST 一次触发写入+裁剪
    for (let i = 0; i < 5; i++) {
      await ctx.repo.saveSiteArchive({
        siteId: site.id, title: "Cap Site", url: site.url, capturedAt: Date.now() - 25 * 60 * 60 * 1000 + i,
        excerpt: "x", readTimeMinutes: 1, htmlContent: `<article><p>old ${i}</p></article>`, byteSize: 30, tags: [],
      });
    }
    const res = await app.inject({ method: "POST", url: `/api/sites/${site.id}/archive` });
    expect(res.statusCode).toBe(200);
    const rows = await ctx.repo.raw("select count(*) c from site_archives where site_id = ?", [site.id]);
    expect(Number(rows[0].c)).toBeLessThanOrEqual(3);
    const latest = await ctx.repo.getLatestSiteArchive(site.id);
    expect(latest?.htmlContent).toContain("Cap Probe");
  });
});
