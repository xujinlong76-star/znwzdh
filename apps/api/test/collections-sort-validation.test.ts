/**
 * collections 四处 + categories 两处 sort 校验：sort 落 PG INTEGER(int4) 列，此前裸
 * z.number() 让小数/超 int4 值直达存储层——生产 PG 报 invalid input /
 * out of range 变 500（PATCH 专题则把 DB 原始错误回给调用方），SQLite
 * 本地则把 1.5 存成 REAL 静默漂移。修复后 zod 层统一拒为 400，
 * 合法整数（含负数与 int4 边界）不受影响。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { hashToken } from "../src/auth.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let writeAuth: { authorization: string };
let colId: string;
let siteId: string;

const BAD_SORTS = [1.5, 2_147_483_648, -2_147_483_649];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-col-sort-"));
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

  const writeRaw = randomBytes(32).toString("base64url");
  await ctx.repo.createApiToken({ name: "col-sort-write", tokenHash: hashToken(writeRaw), scopes: "write" });
  writeAuth = { authorization: "Bearer " + writeRaw };

  await ctx.repo.createCategory({ id: "root-ai", title: "AI 专区" });
  await ctx.repo.createCategory({ id: "cat-ai", title: "AI 工具", parentId: "root-ai" });
  const site = await ctx.repo.createSite({
    url: "https://example.com/col-sort",
    title: "排序校验站点",
    description: "collections sort 校验夹具",
    categoryId: "cat-ai",
    tags: [],
  });
  siteId = site.id;

  const created = await app.inject({
    method: "POST",
    url: "/api/collections",
    headers: writeAuth,
    payload: { slug: "sort-check", title: "排序校验专题", sort: -5 },
  });
  expect(created.statusCode).toBe(201);
  colId = created.json().id;
  expect(created.json().sort).toBe(-5);

  const added = await app.inject({
    method: "POST",
    url: `/api/collections/${colId}/items`,
    headers: writeAuth,
    payload: { siteId, sort: 0 },
  });
  expect(added.statusCode).toBe(200);
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("collections sort 校验（int + int4 范围）", () => {
  it("创建专题：小数/超 int4 sort 一律 400 且不落库", async () => {
    for (const sort of BAD_SORTS) {
      const res = await app.inject({
        method: "POST",
        url: "/api/collections",
        headers: writeAuth,
        payload: { slug: `bad-sort-${String(sort).replace(/[^0-9]/g, "")}`, title: "坏排序", sort },
      });
      expect(res.statusCode).toBe(400);
    }
    const list = await app.inject({ method: "GET", url: "/api/collections?all=1", headers: writeAuth });
    expect(list.json().some((c: { slug: string }) => c.slug.startsWith("bad-sort-"))).toBe(false);
  });

  it("PATCH 专题：坏 sort 400，int4 上界合法且读回一致", async () => {
    for (const sort of BAD_SORTS) {
      const res = await app.inject({
        method: "PATCH",
        url: `/api/collections/${colId}`,
        headers: writeAuth,
        payload: { sort },
      });
      expect(res.statusCode).toBe(400);
    }
    const ok = await app.inject({
      method: "PATCH",
      url: `/api/collections/${colId}`,
      headers: writeAuth,
      payload: { sort: 2_147_483_647 },
    });
    expect(ok.statusCode).toBe(200);
    const detail = await app.inject({ method: "GET", url: `/api/collections/by-id/${colId}`, headers: writeAuth });
    expect(detail.json().collection.sort).toBe(2_147_483_647);
  });

  it("加条目与 PATCH 条目：坏 sort 400", async () => {
    for (const sort of BAD_SORTS) {
      const add = await app.inject({
        method: "POST",
        url: `/api/collections/${colId}/items`,
        headers: writeAuth,
        payload: { siteId, sort },
      });
      expect(add.statusCode).toBe(400);

      const patch = await app.inject({
        method: "PATCH",
        url: `/api/collections/${colId}/items/${siteId}`,
        headers: writeAuth,
        payload: { sort },
      });
      expect(patch.statusCode).toBe(400);
    }
  });
});

describe("categories sort 校验（int + int4 范围）", () => {
  it("创建分类：小数/超 int4 sort 一律 400", async () => {
    for (const sort of BAD_SORTS) {
      const res = await app.inject({
        method: "POST",
        url: "/api/categories",
        headers: writeAuth,
        payload: { title: `坏排序分类-${String(sort)}`, sort },
      });
      expect(res.statusCode).toBe(400);
    }
  });

  it("PATCH 分类：坏 sort 400，int4 下界合法且读回一致", async () => {
    for (const sort of BAD_SORTS) {
      const res = await app.inject({
        method: "PATCH",
        url: "/api/categories/cat-ai",
        headers: writeAuth,
        payload: { sort },
      });
      expect(res.statusCode).toBe(400);
    }
    const ok = await app.inject({
      method: "PATCH",
      url: "/api/categories/cat-ai",
      headers: writeAuth,
      payload: { sort: -2_147_483_648 },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().sort).toBe(-2_147_483_648);
  });
});
