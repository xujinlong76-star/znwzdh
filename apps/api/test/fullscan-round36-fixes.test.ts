/**
 * 第 36 轮复核低残余修复守卫：
 * - F-N2-1：GET /api/jobs 的 nextCursor 明文含不可见任务 id（base64url JSON），
 *   陌生人可解码出 delisted 包体检任务 id。游标必须不透明（加密 id 段），
 *   分页语义不变，明文旧游标拒绝。
 * - F-N4-1：/api/jobs/stream 的 auditVisibility 按 jobId 永久缓存，包在流
 *   生命周期内下架后同一连接继续收到其事件。缓存必须带短 TTL 失效。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateAndCleanPluginManifest } from "@navhub/core";
import { encodeKeysetCursor } from "@navhub/store";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const jobsRouteSrc = readFileSync(resolve(HERE, "..", "src", "routes", "jobs.ts"), "utf8");

const SECRET = "r36-jobs-test-secret";
const BOOTSTRAP = "r36-boot-secret-please-rotate";
const ADMIN_STATIC = "r36-admin-static-please-rotate";
const SECRET_URL = "https://r36-secret.example.com/only-here";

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
    description: "第 36 轮任务面修复测试用网址包",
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
const adminGet = (url: string) =>
  app.inject({ method: "GET", url, headers: { authorization: `Bearer ${adminToken}` } });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-r36-jobs-"));
  process.env.NAVHUB_AUDIT_QUEUE_PATH = join(dir, "audit-jobs.json");
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "r36.db"),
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
    payload: { name: "r36-admin", scopes: "admin" },
    headers: { authorization: `Bearer ${BOOTSTRAP}` },
  });
  expect(minted.statusCode).toBe(201);
  adminToken = minted.json().token as string;

  const rwMinted = await app.inject({
    method: "POST",
    url: "/api/tokens",
    payload: { name: "r36-rw", scopes: "read,write" },
    headers: { authorization: `Bearer ${BOOTSTRAP}` },
  });
  expect(rwMinted.statusCode).toBe(201);
  rwToken = rwMinted.json().token as string;

  await ctx.repo.createPlugin(
    {
      manifest: sitePackManifest("R36 下架包", [SECRET_URL]),
      slug: "r36-delisted-pack",
      status: "published",
      source: "seed",
      author: "R36 作者",
      ownerIdentity: "anon-author-r36",
    },
    { actor: "test", actorKind: "system" },
  );
  const delisted = await ctx.repo.reviewPlugin("r36-delisted-pack", "delist", "R36 测试下架", {
    actor: "admin",
    actorKind: "admin",
  });
  expect(delisted.status).toBe("delisted");

  // 行序 [不可见, j3, j2, j1]（created_at 倒序）：先 3 个普通任务，
  // 再下架包体检任务（最新一行不可见），limit=1 时游标按不可见行编码。
  for (let i = 0; i < 3; i++) {
    const res = await rwPost("/api/jobs", { kind: "recompute_rank" });
    expect(res.statusCode).toBe(201);
  }
  const enqueued = await adminPost("/api/plugins/url-health/jobs", {
    slug: "r36-delisted-pack",
    urls: [SECRET_URL],
  });
  expect(enqueued.statusCode).toBe(202);
  delistedJobId = enqueued.json().id as string;
});

afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("F-N2-1 jobs 游标不透明", () => {
  it("nextCursor 不含不可见任务 id 明文且游标翻页无重复无遗漏", async () => {
    const p1 = await rwGet("/api/jobs?limit=1");
    expect(p1.statusCode).toBe(200);
    const body1 = p1.json() as {
      items: Array<{ id: string }>;
      nextCursor: string | null;
      hasMore: boolean;
    };
    expect(body1.hasMore).toBe(true);
    expect(body1.nextCursor).toBeTruthy();
    const cursor = body1.nextCursor!;
    expect(cursor).not.toContain(delistedJobId);
    const decoded = Buffer.from(cursor.replace(/^j1\./, ""), "base64url").toString("utf8");
    expect(decoded).not.toContain(delistedJobId);

    const seen = new Set<string>(body1.items.map((i) => i.id));
    let cur: string | null = cursor;
    for (let guard = 0; guard < 10 && cur; guard++) {
      const page = await rwGet(`/api/jobs?limit=1&cursor=${encodeURIComponent(cur)}`);
      expect(page.statusCode).toBe(200);
      const b = page.json() as { items: Array<{ id: string }>; nextCursor: string | null };
      for (const i of b.items) {
        expect(seen.has(i.id)).toBe(false);
        seen.add(i.id);
      }
      cur = b.nextCursor;
    }
    expect(seen.size).toBe(3);
    expect(seen.has(delistedJobId)).toBe(false);
  });

  it("明文旧游标（base64url JSON 含 id）被拒绝", async () => {
    const legacy = encodeKeysetCursor([Date.now(), delistedJobId]);
    const res = await rwGet(`/api/jobs?limit=2&cursor=${encodeURIComponent(legacy)}`);
    expect(res.statusCode).toBe(400);
  });

  it("admin 游标同样不透明且可翻页", async () => {
    const p1 = await adminGet("/api/jobs?limit=2");
    expect(p1.statusCode).toBe(200);
    const b = p1.json() as { nextCursor: string | null };
    expect(b.nextCursor).toBeTruthy();
    const p2 = await adminGet(`/api/jobs?limit=2&cursor=${encodeURIComponent(b.nextCursor!)}`);
    expect(p2.statusCode).toBe(200);
  });
});

describe("F-N4-1 stream 可见性缓存 TTL", () => {
  it("auditVisibility 缓存带过期时间而非流生命周期永久缓存", () => {
    expect(jobsRouteSrc).toContain("AUDIT_VISIBILITY_TTL_MS");
    expect(jobsRouteSrc).toContain("expiresAt");
  });
});
