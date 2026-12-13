/**
 * A-09 守卫（2026-12-11 全站深扫）：分类浏览深分页。
 *
 * 缺陷：/api/search 的 offset 硬上限 1000 让大分类（AI 工具 1285 站）
 * 第 18 页起不可达，尾部站点无浏览路径。浏览模式（空 q + categoryId/tag）
 * 不是相关性检索，应允许深 offset 到 10000；关键词检索与无作用域空 q
 * 守 #631 的 5000 上限（recall 有封顶、深翻页成本有界）。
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
  dir = mkdtempSync(join(tmpdir(), "navhub-browse-offset-"));
  ctx = await createContext(loadConfig({ ...base, sqlitePath: join(dir, "browse-offset.db"), identitySecret: "test-secret-please-rotate", identitySignatureStrict: false }));
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("A-09 浏览深 offset", () => {
  it("空 q + categoryId 的浏览请求允许 offset>1000", async () => {
    const res = await app.inject({ method: "GET", url: "/api/search?q=&status=active&categoryId=ai-tools&limit=60&offset=1020" });
    expect(res.statusCode).toBe(200);
  });

  it("关键词检索 offset>5000 仍被拒绝，5000 内放行（#631 口径）", async () => {
    const ok = await app.inject({ method: "GET", url: "/api/search?q=chatgpt&limit=20&offset=5000" });
    expect(ok.statusCode).toBe(200);
    const res = await app.inject({ method: "GET", url: "/api/search?q=chatgpt&limit=20&offset=5020" });
    expect(res.statusCode).toBe(400);
  });

  it("浏览模式 offset>5000 仍放行（A-09 深翻页不被 #631 上限截断）", async () => {
    const res = await app.inject({ method: "GET", url: "/api/search?q=&categoryId=ai-tools&limit=60&offset=9960" });
    expect(res.statusCode).toBe(200);
  });

  it("浏览 offset 超过新上限 10000 被拒绝", async () => {
    const res = await app.inject({ method: "GET", url: "/api/search?q=&categoryId=ai-tools&limit=60&offset=10001" });
    expect(res.statusCode).toBe(400);
  });
});
