/**
 * A6 G3 服务端契约行为守卫：GET /api/search 命中站点透传 ECOSYSTEM_MAP / metadata.actions，
 * 供 Spotlight 命令面板展开安全直达子站；无策划词条的站点不编造 actions。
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
  dir = mkdtempSync(join(tmpdir(), "navhub-a6-subsites-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "api.db"),
    embedding: {
      model: "Xenova/bge-small-zh-v1.5",
      endpoint: "https://hf-mirror.com",
      dtype: "q8",
      cacheDir: join(dir, "models"),
      dim: 512,
      enabled: false,
    },
    llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
    fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
    corsOrigins: ["*"],
  });
  ctx = await createContext(config);
  app = await buildServer(ctx);
  await app.ready();

  await ctx.repo.createCategory({ id: "cat-a6", title: "常用搜索" });
  await ctx.repo.createSite({
    url: "https://www.baidu.com",
    title: "百度搜索",
    description: "中文网页搜索",
    categoryId: "cat-a6",
    tags: ["搜索"],
  });
  await ctx.repo.createSite({
    url: "https://github.com",
    title: "GitHub",
    description: "代码托管平台",
    categoryId: "cat-a6",
    tags: ["开发"],
  });
  await ctx.repo.createSite({
    url: "https://plain-no-sublinks.example.com",
    title: "普通站点无子站",
    description: "不含生态子站策划数据",
    categoryId: "cat-a6",
    tags: [],
  });
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("A6 G3：/api/search 命中透传 actions 供子站直达", () => {
  it("ECOSYSTEM_MAP 命中的父站返回真实 actions（含百度贴吧 / GitHub Trending）", async () => {
    const baiduRes = await app.inject({ method: "GET", url: "/api/search?q=" + encodeURIComponent("百度搜索") });
    expect(baiduRes.statusCode).toBe(200);
    const baiduHit = baiduRes.json().hits.find((h: { site?: { url?: string } }) => h.site?.url === "https://www.baidu.com");
    expect(baiduHit?.site?.actions?.some((a: { label?: string }) => a.label === "百度贴吧")).toBe(true);

    const ghRes = await app.inject({ method: "GET", url: "/api/search?q=GitHub" });
    expect(ghRes.statusCode).toBe(200);
    const ghHit = ghRes.json().hits.find((h: { site?: { url?: string } }) => h.site?.url === "https://github.com");
    expect(ghHit?.site?.actions?.some((a: { label?: string }) => a.label === "Trending")).toBe(true);
  });

  it("未登记 ECOSYSTEM_MAP 且无 metadata.actions 的普通站不下发虚构 actions", async () => {
    const res = await app.inject({ method: "GET", url: "/api/search?q=" + encodeURIComponent("普通站点无子站") });
    expect(res.statusCode).toBe(200);
    const hit = res.json().hits.find((h: { site?: { url?: string } }) => h.site?.url === "https://plain-no-sublinks.example.com");
    expect(hit).toBeDefined();
    expect(hit.site.actions ?? []).toEqual([]);
  });
});
