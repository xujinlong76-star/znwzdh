/**
 * 第 35 轮复扫修复守卫：N2 任务列表过滤后跨页重复 + N4 事件面掩码不一致。
 *
 * N2：GET /api/jobs 先取 limit+1 行探 hasMore，再把探行也纳入本页过滤
 * 结果——首页 limit 行内有不可见 plugin_audit 行且探行可见时，探行
 * 同时出现在本页与下一页。修复口径：先按原始行截断到 limit 再过滤，
 * hasMore/nextOffset/nextCursor 保持原始行口径，页内可少于 limit。
 *
 * N4：GET /api/jobs/stream 全量下发任务事件，不可见 plugin_audit 任务
 * 的存在与状态变化对 read 令牌可见；GET /:id/events 对不存在任务开流
 * 200、对不可见任务 404，存在性可探。修复口径：stream 按逐包可见性
 * 过滤 plugin_audit 事件；events 对不存在与不可见统一 404。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateAndCleanPluginManifest } from "@navhub/core";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

const SECRET = "r35-jobs-test-secret";
const BOOTSTRAP = "r35-boot-secret-please-rotate";
const ADMIN_STATIC = "r35-admin-static-please-rotate";
const SECRET_URL = "https://r35-secret.example.com/only-here";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let adminToken = "";
let rwToken = "";
let delistedJobId = "";

function sitePackManifest(name: string, urls: string[]) {
  const raw = {
    manifestVersion: 1,
    kind: "site-pack",
    name,
    description: "第 35 轮任务面修复测试用网址包",
    version: "1.0.0",
    tags: ["测试"],
    payload: {
      categories: [{ title: "插件测试类目" }],
      sites: urls.map((url, i) => ({ url, title: `测试站点 ${i}`, category: "插件测试类目" })),
    },
  };
  const validated = validateAndCleanPluginManifest(raw as never);
  if (!validated.ok) throw new Error(`测试清单不合法：${validated.errors.join("; ")}`);
  return validated.manifest;
}

const adminPost = (url: string, payload: unknown) =>
  app.inject({ method: "POST", url, payload, headers: { authorization: `Bearer ${adminToken}` } });
const rwGet = (url: string) =>
  app.inject({ method: "GET", url, headers: { authorization: `Bearer ${rwToken}` } });
const rwPost = (url: string, payload: unknown) =>
  app.inject({ method: "POST", url, payload, headers: { authorization: `Bearer ${rwToken}` } });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-r35-jobs-"));
  process.env.NAVHUB_AUDIT_QUEUE_PATH = join(dir, "audit-jobs.json");
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "r35.db"),
    authRequired: true,
    bootstrapToken: BOOTSTRAP,
    adminToken: ADMIN_STATIC,
    identitySecret: SECRET,
    identitySignatureStrict: false,
    embedding: { enabled: false },
  } as never);
  ctx = await createContext(config);
  app = await buildServer(ctx);
  await app.ready();

  const minted = await app.inject({
    method: "POST",
    url: "/api/tokens",
    payload: { name: "r35-admin", scopes: "admin" },
    headers: { authorization: `Bearer ${BOOTSTRAP}` },
  });
  expect(minted.statusCode).toBe(201);
  adminToken = minted.json().token as string;

  const rwMinted = await app.inject({
    method: "POST",
    url: "/api/tokens",
    payload: { name: "r35-rw", scopes: "read,write" },
    headers: { authorization: `Bearer ${BOOTSTRAP}` },
  });
  expect(rwMinted.statusCode).toBe(201);
  rwToken = rwMinted.json().token as string;

  await ctx.repo.createPlugin(
    {
      manifest: sitePackManifest("R35 下架包", [SECRET_URL]),
      slug: "r35-delisted-pack",
      status: "published",
      source: "seed",
      author: "R35 作者",
      ownerIdentity: "anon-author-r35",
    },
    { actor: "test", actorKind: "system" },
  );
  const delisted = await ctx.repo.reviewPlugin("r35-delisted-pack", "delist", "R35 测试下架", {
    actor: "admin",
    actorKind: "admin",
  });
  expect(delisted.status).toBe("delisted");

  // 先入队 3 个普通任务，再入队下架包体检任务（最新一行 = 不可见行），
  // 复现 N2 的行序 [不可见, j3, j2, j1]（按 created_at 倒序）。
  for (let i = 0; i < 3; i++) {
    const res = await rwPost("/api/jobs", { kind: "recompute_rank" });
    expect(res.statusCode).toBe(201);
  }
  const enqueued = await adminPost("/api/plugins/url-health/jobs", {
    slug: "r35-delisted-pack",
    urls: [SECRET_URL],
  });
  expect(enqueued.statusCode).toBe(202);
  delistedJobId = enqueued.json().id as string;
});

afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("第35轮 N2 任务列表过滤后分页不重复", () => {
  it("limit=2 翻两页：普通任务各出现一次，不可见行不出现", async () => {
    const page1 = await rwGet("/api/jobs?limit=2");
    expect(page1.statusCode).toBe(200);
    const body1 = page1.json();
    expect(body1.hasMore).toBe(true);
    const ids1 = (body1.items as Array<{ id: string }>).map((j) => j.id);
    expect(ids1).not.toContain(delistedJobId);

    const page2 = await rwGet(`/api/jobs?limit=2&offset=${body1.nextOffset}`);
    expect(page2.statusCode).toBe(200);
    const body2 = page2.json();
    const ids2 = (body2.items as Array<{ id: string }>).map((j) => j.id);

    const all = [...ids1, ...ids2];
    expect(new Set(all).size).toBe(all.length);
    expect(all).not.toContain(delistedJobId);
    expect(all.length).toBe(3);
  });
});

describe("第35轮 N4 事件面掩码统一", () => {
  it("GET /:id/events 对不存在任务与不可见任务统一 404", async () => {
    const missing = await rwGet("/api/jobs/nonexistent-job-id/events");
    expect(missing.statusCode).toBe(404);
    const invisible = await rwGet(`/api/jobs/${delistedJobId}/events`);
    expect(invisible.statusCode).toBe(404);
    expect(invisible.json().error?.message ?? invisible.body).toContain("任务不存在");
  });

  it("stream 处理器对 plugin_audit 事件查逐包可见性（源码级）", async () => {
    const { readFileSync } = await import("node:fs");
    const { dirname, join: pjoin } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const root = pjoin(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
    const jobs = readFileSync(pjoin(root, "apps/api/src/routes/jobs.ts"), "utf8");
    const start = jobs.indexOf('"/api/jobs/stream"');
    expect(start).toBeGreaterThan(-1);
    const block = jobs.slice(start, start + 2600);
    expect(block).toContain("PLUGIN_AUDIT_KIND");
    expect(block).toContain("pluginAuditJobVisible");
  });
});
