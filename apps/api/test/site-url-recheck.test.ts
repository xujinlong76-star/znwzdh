/**
 * PATCH 改 URL 后须入队单站 health_check 复查（2026-12-02 wasm-pack 死链修复）。
 *
 * 背景：巡检刷新队列按「最久未查」排序、不给 broken 站优先权（jobs.ts
 * patrolTargets）；PATCH 只改 url 不触发复查时，修好的链接要等巡检轮到
 * 才恢复展示（6,040 站、日巡检配额 100，可能数周）。改 URL 即入队单站
 * 复查，状态由探活结果诚实决定（健康→active，仍死→保持 broken）。
 * 旧实现下「改 URL 入队复查」用例必红（R7 留痕见证据目录）。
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
let siteId: string;

async function recheckJobsFor(id: string) {
  const jobs = await ctx.repo.listJobs(undefined, 200, 0);
  return jobs.filter(
    (j) => j.kind === "health_check" && (j.payload as { siteId?: string } | null)?.siteId === id,
  );
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-url-recheck-"));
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

  await ctx.repo.createCategory({ id: "root-dev", title: "开发专区" });
  await ctx.repo.createCategory({ id: "cat-dev", title: "开发运维", parentId: "root-dev" });
  const site = await ctx.repo.createSite({
    url: "https://old.example/wasm-pack/",
    title: "wasm-pack",
    description: "打包与发布 Rust 生成 WASM 的官方工具",
    categoryId: "cat-dev",
    tags: ["wasm-pack"],
  });
  siteId = site.id;
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("PATCH /api/sites/:id 改 URL 触发单站复查", () => {
  it("改 URL 后入队 health_check 复查（payload.siteId 指向本站）", async () => {
    const before = await recheckJobsFor(siteId);
    const res = await app.inject({
      method: "PATCH",
      url: "/api/sites/" + siteId,
      payload: { url: "https://old.example/docs/wasm-pack/" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().url).toBe("https://old.example/docs/wasm-pack/");

    const after = await recheckJobsFor(siteId);
    expect(after.length).toBe(before.length + 1);
    expect(after[0].status).toBe("pending");
  });

  it("不改 URL 的 PATCH 不入队复查", async () => {
    const before = await recheckJobsFor(siteId);
    const res = await app.inject({
      method: "PATCH",
      url: "/api/sites/" + siteId,
      payload: { title: "wasm-pack（新标题）" },
    });
    expect(res.statusCode).toBe(200);
    const after = await recheckJobsFor(siteId);
    expect(after.length).toBe(before.length);
  });

  it("PATCH 传与现值相同的 URL 不入队复查（幂等重放不堆任务）", async () => {
    const before = await recheckJobsFor(siteId);
    const res = await app.inject({
      method: "PATCH",
      url: "/api/sites/" + siteId,
      payload: { url: "https://old.example/docs/wasm-pack/" },
    });
    expect(res.statusCode).toBe(200);
    const after = await recheckJobsFor(siteId);
    expect(after.length).toBe(before.length);
  });
});
