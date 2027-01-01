/**
 * fullscan-1211 A-01：鉴权模式下 Web 层服务端取数读不到 /api/sites。
 *
 * 生产拓扑里 /sites、sitemap、站点详情相关推荐都由 Web 服务端 hubGet
 * 直连中枢取 /api/sites（scope=read）。hubGet 不带 Bearer，只带内部流量头
 * x-navhub-internal-token（此前仅豁免限流）。authRequired 开启时该请求
 * 被 401 → hubGet 返回 null → /sites 整页 0 条且失败结果被 ISR 缓存持续供出。
 *
 * 修复口径：有效内部 token 的 GET/HEAD 请求视同 read scope（仅读，不放大到
 * write/admin）；无 token 的外部匿名请求仍 401（既有 auth.test.ts 守卫不变）；
 * 浏览器侧 /api/hub 代理不得带该头（hub-internal-token.test.ts 钉住边界）。
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadConfig } from "../src/config.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { buildServer } from "../src/server.ts";

const INTERNAL = "internal-token-for-fullscan-test-0123456789";
const BOOTSTRAP = "bootstrap-token-for-fullscan-test-0123456789";

const dir = mkdtempSync(join(tmpdir(), "navhub-sites-internal-"));
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  ctx = await createContext(
    loadConfig({
      mode: "lite" as const,
      embedding: { model: "m", endpoint: "https://hf-mirror.com", dtype: "q8" as const, cacheDir: join(dir, "models"), dim: 512, enabled: false },
      llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 3000 },
      fetch: { timeoutMs: 1000, maxBytes: 65536, maxRedirects: 1, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
      corsOrigins: ["*"],
      sqlitePath: join(dir, "auth.db"),
      authRequired: true,
      bootstrapToken: BOOTSTRAP,
      internalToken: INTERNAL,
    } as never),
  );
  app = await buildServer(ctx);
  await app.ready();
  await ctx.repo.createCategory({ id: "cat-ai", title: "AI 工具" });
  await ctx.repo.createCategory({ id: "cat-ai-code", title: "AI 编程助手", parentId: "cat-ai" });
  const created = await app.inject({
    method: "POST",
    url: "/api/sites",
    headers: { authorization: `Bearer ${BOOTSTRAP}` },
    payload: { url: "https://internal-read.example.com", title: "内部读测试", categoryId: "cat-ai-code" },
  });
  expect(created.statusCode).toBe(201);
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("内部流量读 scope（A-01）", () => {
  it("无凭据匿名 GET /api/sites 仍 401", async () => {
    const res = await app.inject({ method: "GET", url: "/api/sites?status=active" });
    expect(res.statusCode).toBe(401);
  });

  it("有效内部 token 的 GET /api/sites 返回 200 与数据", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/sites?status=active&limit=10",
      headers: { "x-navhub-internal-token": INTERNAL },
    });
    expect(res.statusCode).toBe(200);
    const rows = res.json() as Array<{ url: string }>;
    expect(rows.some((r) => r.url === "https://internal-read.example.com")).toBe(true);
  });

  it("内部 token 不放大到写：POST /api/sites 仍 401", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/sites",
      headers: { "x-navhub-internal-token": INTERNAL },
      payload: { url: "https://should-fail.example.com", title: "不应成功", categoryId: "cat-ai-code" },
    });
    expect(res.statusCode).toBe(401);
  });

  it("错误内部 token 不放行", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/sites?status=active",
      headers: { "x-navhub-internal-token": "wrong-token-wrong-token-wrong-token-00" },
    });
    expect(res.statusCode).toBe(401);
  });

  it("view=sitemap 瘦身分流：恰 7 字段，满页带 x-next-cursor，默认视图仍含 tags/facets", async () => {
    await ctx.repo.createSite({ url: "https://sitemap-view-second.example.com", title: "瘦身视图第二站", categoryId: "cat-ai-code", tags: ["ai"] });
    const slim = await app.inject({
      method: "GET",
      url: "/api/sites?status=active&limit=1&offset=0&view=sitemap",
      headers: { "x-navhub-internal-token": INTERNAL },
    });
    expect(slim.statusCode).toBe(200);
    const slimRows = slim.json() as Array<Record<string, unknown>>;
    expect(slimRows).toHaveLength(1);
    expect(Object.keys(slimRows[0]!).sort()).toEqual(["categoryId", "createdAt", "enabled", "id", "slug", "subCategoryId", "updatedAt"]);
    expect(typeof slim.headers["x-next-cursor"]).toBe("string");

    // 复杂过滤（categoryId）走旧路径，形状仍为同一 7 字段 map
    const filtered = await app.inject({
      method: "GET",
      url: "/api/sites?status=active&limit=10&view=sitemap&categoryId=cat-ai-code",
      headers: { "x-navhub-internal-token": INTERNAL },
    });
    expect(filtered.statusCode).toBe(200);
    for (const row of filtered.json() as Array<Record<string, unknown>>) {
      expect(Object.keys(row).sort()).toEqual(["categoryId", "createdAt", "enabled", "id", "slug", "subCategoryId", "updatedAt"]);
    }

    const full = await app.inject({
      method: "GET",
      url: "/api/sites?status=active&limit=10",
      headers: { "x-navhub-internal-token": INTERNAL },
    });
    expect(full.statusCode).toBe(200);
    const fullRows = full.json() as Array<{ tags: unknown; facets: unknown }>;
    expect(fullRows.length).toBeGreaterThan(0);
    expect(Array.isArray(fullRows[0]!.tags)).toBe(true);
    expect(typeof fullRows[0]!.facets).toBe("object");
  });
});
