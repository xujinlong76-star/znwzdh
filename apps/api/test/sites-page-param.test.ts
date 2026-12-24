/**
 * GET /api/sites 的 page/pageSize 参数不得静默忽略（2026-12-23 深测 N1）。
 * 契约：分页只认 limit/offset（及已废弃 cursor）；传 page 或 pageSize
 * 明确 400 并在 message 里点名字段、提示改用 limit/offset，
 * 而不是返回与 page=1 相同的前 N 条冒充翻页成功。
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
  dir = mkdtempSync(join(tmpdir(), "navhub-sites-page-"));
  ctx = await createContext(
    loadConfig({
      mode: "lite",
      sqlitePath: join(dir, "api.db"),
      embedding: { model: "x", endpoint: "x", dtype: "q8", cacheDir: join(dir, "m"), dim: 512, enabled: false },
      corsOrigins: ["*"],
    }),
  );
  app = await buildServer(ctx);
  await app.ready();
  const cat = await ctx.repo.createCategory({ title: "分页站点" });
  for (let i = 0; i < 5; i++) {
    await ctx.repo.createSite({
      url: `https://page-${i}.example.com`,
      title: `分页站 ${i}`,
      categoryId: cat.id,
      status: "active",
    });
  }
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("GET /api/sites page/pageSize 不静默忽略", () => {
  it("page=2 → 400 且 message 点名 page 与 limit/offset", async () => {
    const res = await app.inject({ method: "GET", url: "/api/sites?limit=2&page=2" });
    expect(res.statusCode).toBe(400);
    const body = res.json() as { ok: boolean; message?: string };
    expect(body.ok).toBe(false);
    expect(body.message).toContain("page");
    expect(body.message).toContain("offset");
  });

  it("pageSize=2 → 400 且 message 点名 pageSize", async () => {
    const res = await app.inject({ method: "GET", url: "/api/sites?pageSize=2" });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { message?: string }).message).toContain("pageSize");
  });

  it("page 与 offset 同传也 400（不猜哪套分页生效）", async () => {
    const res = await app.inject({ method: "GET", url: "/api/sites?limit=2&offset=2&page=2" });
    expect(res.statusCode).toBe(400);
  });

  it("limit/offset 正规翻页不受影响：第 2 页与第 1 页不重叠", async () => {
    const p1 = (await app.inject({ method: "GET", url: "/api/sites?limit=2&offset=0" })).json() as Array<{ id: string }>;
    const p2 = (await app.inject({ method: "GET", url: "/api/sites?limit=2&offset=2" })).json() as Array<{ id: string }>;
    expect(p1).toHaveLength(2);
    expect(p2).toHaveLength(2);
    expect(p2.map((s) => s.id)).not.toEqual(p1.map((s) => s.id));
  });
});

/**
 * 鉴权顺序（2026-12-24 部署 #340 回读）：生产 AUTH_REQUIRED 下
 * GET /api/sites scope=read，onRequest 鉴权先于 handler 参数校验，
 * 未登录传 page 得 401 而非 400——这是预期顺序（先鉴权后校验，
 * 不向未授权方暴露参数面），不是校验失效。带 read token 必须 400。
 */
describe("GET /api/sites 鉴权先于参数校验（生产口径）", () => {
  let dir2: string;
  let ctx2: AppContext;
  let app2: Awaited<ReturnType<typeof buildServer>>;
  let readAuth: { authorization: string };

  beforeAll(async () => {
    const { randomBytes } = await import("node:crypto");
    const { hashToken } = await import("../src/auth.ts");
    dir2 = mkdtempSync(join(tmpdir(), "navhub-sites-page-auth-"));
    ctx2 = await createContext(
      loadConfig({
        mode: "lite",
        sqlitePath: join(dir2, "api.db"),
        authRequired: true,
        embedding: { model: "x", endpoint: "x", dtype: "q8", cacheDir: join(dir2, "m"), dim: 512, enabled: false },
        corsOrigins: ["*"],
      }),
    );
    app2 = await buildServer(ctx2);
    await app2.ready();
    const raw = randomBytes(32).toString("base64url");
    await ctx2.repo.createApiToken({ name: "sites-page-read", tokenHash: hashToken(raw), scopes: "read" });
    readAuth = { authorization: "Bearer " + raw };
  });

  afterAll(async () => {
    await app2.close();
    await ctx2.close();
    rmSync(dir2, { recursive: true, force: true });
  });

  it("未登录传 page → 401（鉴权先行，预期）", async () => {
    const res = await app2.inject({ method: "GET", url: "/api/sites?page=1" });
    expect(res.statusCode).toBe(401);
  });

  it("带 read token 传 page → 400 点名 page", async () => {
    const res = await app2.inject({ method: "GET", url: "/api/sites?page=1", headers: readAuth });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { message?: string }).message).toContain("page");
  });

  it("带 read token 正规 limit/offset → 200", async () => {
    const res = await app2.inject({ method: "GET", url: "/api/sites?limit=2&offset=0", headers: readAuth });
    expect(res.statusCode).toBe(200);
  });
});
