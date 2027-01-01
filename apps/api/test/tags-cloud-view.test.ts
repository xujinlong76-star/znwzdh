/**
 * /api/tags?view=cloud 瘦身视图（#683 标签云首屏瘦身）。
 *
 * 标签云/sitemap 只读 name/slug/count，全量行带 id/group/color/
 * description/aliases。view=cloud 只回 name/slug/count/updatedAt 四字段（updatedAt 供 sitemap lastmod）；默认视图形状不变，
 * 管理端与既有契约不受影响。minCount/limit 与 view 组合仍生效。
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

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-tags-cloud-"));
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

  const cat = await ctx.repo.createCategory({ title: "开发" });
  await ctx.repo.createSite({ url: "https://tc1.test", title: "TC1", categoryId: cat.id, tags: ["Alpha", "Beta"], status: "active" });
  await ctx.repo.createSite({ url: "https://tc2.test", title: "TC2", categoryId: cat.id, tags: ["Alpha"], status: "active" });
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("GET /api/tags?view=cloud", () => {
  it("只回 name/slug/count/updatedAt 四字段，值与默认视图一致", async () => {
    const full = (await app.inject({ method: "GET", url: "/api/tags?minCount=1" })).json();
    const cloudRes = await app.inject({ method: "GET", url: "/api/tags?minCount=1&view=cloud" });
    expect(cloudRes.statusCode).toBe(200);
    const cloud = cloudRes.json();
    expect(cloud).toHaveLength(full.length);
    for (const row of cloud) {
      expect(Object.keys(row).sort()).toEqual(["count", "name", "slug", "updatedAt"]);
      // 真实聚合时间：标签下站点刚创建，updatedAt 必须是正数毫秒戳（sitemap lastmod 来源）
      expect(typeof row.updatedAt).toBe("number");
      expect(row.updatedAt).toBeGreaterThan(0);
    }
    const alpha = cloud.find((t: { name: string }) => t.name === "Alpha");
    const beta = cloud.find((t: { name: string }) => t.name === "Beta");
    expect(alpha.count).toBe(2);
    expect(beta.count).toBe(1);
    const fullAlpha = full.find((t: { name: string }) => t.name === "Alpha");
    expect(alpha.slug).toBe(fullAlpha.slug);
  });

  it("默认视图形状不变（仍带 id 等全字段）", async () => {
    const full = (await app.inject({ method: "GET", url: "/api/tags?minCount=1" })).json();
    const alpha = full.find((t: { name: string }) => t.name === "Alpha");
    expect(alpha.id).toBeTruthy();
    expect(alpha).toHaveProperty("group");
    expect(alpha).toHaveProperty("color");
  });

  it("未知 view 值回落默认全字段视图", async () => {
    const rows = (await app.inject({ method: "GET", url: "/api/tags?minCount=1&view=full" })).json();
    const alpha = rows.find((t: { name: string }) => t.name === "Alpha");
    expect(alpha.id).toBeTruthy();
  });

  it("view=cloud 与 minCount/limit 组合生效", async () => {
    const filtered = (await app.inject({ method: "GET", url: "/api/tags?minCount=2&view=cloud" })).json();
    expect(filtered.map((t: { name: string }) => t.name)).toEqual(["Alpha"]);
    const limited = (await app.inject({ method: "GET", url: "/api/tags?minCount=1&limit=1&view=cloud" })).json();
    expect(limited).toHaveLength(1);
    expect(Object.keys(limited[0]).sort()).toEqual(["count", "name", "slug", "updatedAt"]);
  });

  it("limit 小数<1 钳为 1，不回全量也不回空", async () => {
    const frac = (await app.inject({ method: "GET", url: "/api/tags?minCount=1&limit=0.5" })).json();
    expect(frac).toHaveLength(1);
    expect(frac[0].name).toBe("Alpha");
    const fracCloud = (await app.inject({ method: "GET", url: "/api/tags?minCount=1&limit=0.9&view=cloud" })).json();
    expect(fracCloud).toHaveLength(1);
  });
});
