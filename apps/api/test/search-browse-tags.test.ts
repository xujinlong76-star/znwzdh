/**
 * search.ts 分支覆盖补齐（2026-12-22 Simular 盒内开发，VM 侧等价重建）：
 * main 存量覆盖率红 search.ts branches 91.72% < 92.30% 阈值。
 * 未覆盖分支集中在浏览模式判定：空 q 仅带 tags（无 categoryId/tag）时
 * superRefine 的 `v.tags && v.tags.length > 0` 一侧、tags 逗号串 transform，
 * 以及 POST 无 body 时 `req.body ?? {}` 的空缺省一侧。此前用例只走
 * categoryId 浏览与带 body 的 POST，这三侧从未被真实请求命中。
 * 这里全部走真实 HTTP inject 断言行为，不 mock 仓储、不改生产逻辑。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

const base = {
  mode: "lite" as const,
  embedding: { model: "Xenova/bge-small-zh-v1.5", endpoint: "https://hf-mirror.com", dtype: "q8", dim: 512, enabled: false },
  llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
  fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
  corsOrigins: ["*"],
};

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-browse-tags-"));
  ctx = await createContext(
    loadConfig({
      ...base,
      sqlitePath: join(dir, "browse-tags.db"),
      identitySecret: "test-secret-please-rotate",
      identitySignatureStrict: false,
    }),
  );
  app = await buildServer(ctx);
  await app.ready();
  await ctx.repo.createCategory({ id: "root-tags", title: "标签浏览根" });
  await ctx.repo.createCategory({ id: "cat-tags", title: "标签浏览类", parentId: "root-tags" });
  // AND 语义夹具：双标签站应命中，单标签站不应命中。
  await ctx.repo.createSite({
    url: "https://both-tags.example.com",
    title: "双标签站",
    description: "同时带 alpha 与 beta",
    categoryId: "cat-tags",
    tags: ["alpha", "beta"],
  });
  await ctx.repo.createSite({
    url: "https://alpha-only.example.com",
    title: "单标签站甲",
    description: "只带 alpha",
    categoryId: "cat-tags",
    tags: ["alpha"],
  });
  await ctx.repo.createSite({
    url: "https://beta-only.example.com",
    title: "单标签站乙",
    description: "只带 beta",
    categoryId: "cat-tags",
    tags: ["beta"],
  });
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("search 浏览模式仅 tags（分支覆盖补齐）", () => {
  it("空 q 仅 tags 多标签 AND 浏览：只回同时带两标签的站", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/search?q=&status=active&tags=" + encodeURIComponent("alpha,beta") + "&limit=20",
    });
    expect(res.statusCode).toBe(200);
    const hits = res.json().hits as Array<{ site?: { url?: string } }>;
    const urls = hits.map((h) => h.site?.url);
    expect(urls).toContain("https://both-tags.example.com");
    expect(urls).not.toContain("https://alpha-only.example.com");
    expect(urls).not.toContain("https://beta-only.example.com");
  });

  it("仅 tags 浏览 offset=6000 放行（>5000 浏览上限 10000，A-09 口径）", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/search?q=&tags=" + encodeURIComponent("alpha,beta") + "&limit=20&offset=6000",
    });
    expect(res.statusCode).toBe(200);
  });

  it("POST /api/search 无 body 返回 200（req.body 缺省为空对象）", async () => {
    const res = await app.inject({ method: "POST", url: "/api/search" });
    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.json().hits)).toBe(true);
  });
});
