import { afterAll, beforeAll, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { buildServer } from "../src/server.ts";
import { createContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { hashToken } from "../src/auth.ts";
import { AdminVisualHealthResponse, AdminVisualJobsResponse } from "@navhub/core";

const admin = randomBytes(32).toString("hex");
const reader = randomBytes(32).toString("hex");
const personalAdmin = randomBytes(32).toString("hex");
let ctx: Awaited<ReturnType<typeof createContext>>;
let app: Awaited<ReturnType<typeof buildServer>>;
const paths = ["/api/admin/visual/health", "/api/admin/visual/jobs"];

beforeAll(async () => {
  ctx = await createContext(loadConfig({ mode: "lite", sqlitePath: ":memory:", authRequired: false, adminToken: admin }));
  await ctx.repo.createApiToken({ name: "read fixture", tokenHash: hashToken(reader), scopes: "read" });
  await ctx.repo.createApiToken({ name: "personal fixture", tokenHash: hashToken(personalAdmin), scopes: "admin", ownerIdentity: "fixture-user" });
  await ctx.repo.run("INSERT INTO jobs (id, kind, status, payload, error, created_at, updated_at, duration_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ["j-fixture", "health_check", "failed", "PRIVATE_PAYLOAD", "PRIVATE_ERROR", 100, 110, 10]);
  await ctx.repo.run("INSERT INTO jobs (id, kind, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    ["j-queued", "plugin_audit", "pending", 100, 100]);
  app = await buildServer(ctx);
  await app.ready();
});
afterAll(async () => { await app?.close(); await ctx?.close(); });

it.each(paths)("开放模式也拒绝匿名和非管理员：%s", async url => {
  expect((await app.inject({ url })).statusCode).toBe(401);
  expect((await app.inject({ url, headers: { authorization: "Bearer " + reader } })).statusCode).toBe(403);
  expect((await app.inject({ url, headers: { authorization: "Bearer " + admin } })).statusCode).toBe(200);
  expect((await app.inject({ url })).statusCode).toBe(401);
  expect((await app.inject({ url, headers: { authorization: "Bearer " + personalAdmin } })).statusCode).toBe(403);
});

it("只下发聚合、真实耗时、有限下钻；没有任务载荷、错误或账号", async () => {
  const res = await app.inject({ url: paths[1], headers: { authorization: "Bearer " + admin } });
  expect(res.headers["cache-control"]).toContain("no-store");
  expect(AdminVisualJobsResponse.parse(res.json())).toMatchObject({ sample: { jobs: 2 }, durations: [{ group: "probe", ms: 10 }], failures: [{ href: "/admin/jobs?job=j-fixture" }] });
  expect(res.json().groups).toContainEqual({ key: "plugin", label: "插件体检", queued: 1, running: 0, succeeded: 0, failed: 0 });
  expect(res.body).not.toMatch(/PRIVATE_|j-queued|token|identity/);
});

it("健康能区分空样本，且短缓存保持采样时间不变", async () => {
  const init = { url: paths[0], headers: { authorization: "Bearer " + admin } };
  const first = (await app.inject(init)).json();
  const second = (await app.inject(init)).json();
  expect(AdminVisualHealthResponse.parse(first)).toMatchObject({ engine: "SQLite", db: { state: "ok" }, ai: { state: "unknown", errorRate: null } });
  expect(second.sampledAt).toBe(first.sampledAt);
});

it("强制鉴权时的 API 闸门同样保持 401/403/200", async () => {
  const strict = await createContext(loadConfig({ mode: "lite", sqlitePath: ":memory:", authRequired: true, adminToken: admin }));
  const srv = await buildServer(strict);
  try {
    await strict.repo.createApiToken({ name: "read fixture", tokenHash: hashToken(reader), scopes: "read" });
    for (const url of paths) {
      expect((await srv.inject({ url, headers: { authorization: "Bearer " + admin } })).statusCode).toBe(200);
      expect((await srv.inject({ url })).statusCode).toBe(401);
      expect((await srv.inject({ url, headers: { authorization: "Bearer " + reader } })).statusCode).toBe(403);
    }
  } finally {
    await srv.close();
    await strict.close();
  }
});
