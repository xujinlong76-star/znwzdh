/**
 * 覆盖率补测 batch 3（server 鉴权链 / auth-better 写回 / 插件审计容错 / 仓储分支）。
 *
 * 背景：W5 criticalFiles 中 server.ts lines 94.94%（floor 95.56）、functions
 * 86.11%（floor 86.20）、branches 84.31%（floor 86.33）；auth-better.ts
 * functions 93.33%（floor 100，差 writeResponse 失败回调）；p1/p5 functions
 * 差审计 .catch 容错回调；repository.ts branches 92.17%（floor 92.79）。
 * 手法：故障注入（audit/touchApiToken 恒拒绝）证明容错回调真实执行，
 * 其余走真实鉴权链。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { signIdentity } from "../src/identity-signature.ts";
import { hashToken } from "../src/auth.ts";
import { writeResponse } from "../src/routes/auth-better.ts";

const SECRET = "test-secret-cov3-server";
const USER = "github:cov3-server-user";

const base = {
  mode: "lite" as const,
  embedding: { model: "none", endpoint: "", dtype: "q8", dim: 512, enabled: false },
  llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
  fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
  corsOrigins: ["*"],
};

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let dir2: string;
let ctx2: AppContext;
let app2: Awaited<ReturnType<typeof buildServer>>;
let categoryId = "";
let personalWrite = "";
let personalRead = "";
const INSTANCE_TOKEN = "nh_cov3_instance_admin_token";

const signed = { "x-navhub-user-id": USER, "x-navhub-identity-signature": signIdentity(SECRET, USER) };
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

function stubReject(repo: AppContext["repo"], method: "audit" | "touchApiToken"): () => void {
  const r = repo as unknown as Record<string, unknown>;
  const orig = r[method];
  r[method] = async () => { throw new Error(`injected ${method} failure`); };
  return () => { r[method] = orig; };
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-cov3-server-"));
  ctx = await createContext(loadConfig({
    ...base, sqlitePath: join(dir, "api.db"), identitySecret: SECRET, identitySignatureStrict: false,
    publicUrl: "https://cov3.example.com",
  }));
  app = await buildServer(ctx);
  await app.ready();
  categoryId = await ctx.repo.ensureUncategorized();
  await ctx.repo.createSite({ url: "https://cov3-server.example.com", title: "cov3", categoryId });

  const w = await app.inject({ method: "POST", url: "/api/me/tokens", headers: signed, payload: { name: "cov3-personal-write", permission: "write" } });
  personalWrite = w.json().token;
  const r = await app.inject({ method: "POST", url: "/api/me/tokens", headers: signed, payload: { name: "cov3-personal-read", permission: "read" } });
  personalRead = r.json().token;

  dir2 = mkdtempSync(join(tmpdir(), "navhub-cov3-server-auth-"));
  ctx2 = await createContext(loadConfig({ ...base, sqlitePath: join(dir2, "api.db"), authRequired: true }));
  await ctx2.repo.createApiToken({ name: "cov3-instance", tokenHash: hashToken(INSTANCE_TOKEN), scopes: "read,write,admin", ownerIdentity: null });
  app2 = await buildServer(ctx2);
  await app2.ready();
});

afterAll(async () => {
  await app.close(); await ctx.close(); rmSync(dir, { recursive: true, force: true });
  await app2.close(); await ctx2.close(); rmSync(dir2, { recursive: true, force: true });
});

describe("server 启动与解析分支", () => {
  it("开放模式非 test 环境启动打警告（独立上下文）", async () => {
    const saved = process.env.NODE_ENV;
    delete process.env.NODE_ENV;
    const d = mkdtempSync(join(tmpdir(), "navhub-cov3-openwarn-"));
    try {
      const c = await createContext(loadConfig({ ...base, sqlitePath: join(d, "api.db") }));
      const a = await buildServer(c);
      await a.ready();
      const res = await a.inject({ method: "GET", url: "/api/health" });
      expect(res.statusCode).toBe(200);
      await a.close(); await c.close();
    } finally {
      if (saved !== undefined) process.env.NODE_ENV = saved;
      rmSync(d, { recursive: true, force: true });
    }
  });

  it("JSON 解析：空体降级 {}（业务 400）；坏 JSON 400 解析错误", async () => {
    const empty = await app.inject({ method: "POST", url: "/api/enrich", headers: { "content-type": "application/json" }, payload: "" });
    expect(empty.statusCode).toBe(400);
    const broken = await app.inject({ method: "POST", url: "/api/enrich", headers: { "content-type": "application/json" }, payload: "{not-json" });
    expect(broken.statusCode).toBe(400);
  });

  it("publicUrl 为 https 时响应带 HSTS 与 Server-Timing", async () => {
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.headers["strict-transport-security"]).toContain("max-age=31536000");
    expect(res.headers["server-timing"]).toBeTruthy();
  });
});

describe("鉴权链审计/touch 容错回调（故障注入）", () => {
  it("鉴权模式缺 token → 401，审计写失败不阻断响应", async () => {
    const restore = stubReject(ctx2.repo, "audit");
    try {
      const res = await app2.inject({ method: "GET", url: "/api/tokens" });
      expect(res.statusCode).toBe(401);
    } finally { restore(); }
  });

  it("鉴权模式有效实例 token → 200，touch 失败不阻断", async () => {
    const restore = stubReject(ctx2.repo, "touchApiToken");
    try {
      const res = await app2.inject({ method: "GET", url: "/api/tokens", headers: bearer(INSTANCE_TOKEN) });
      expect(res.statusCode).toBe(200);
    } finally { restore(); }
  });

  it("个人 write 令牌打实例写面 → 403，审计失败不阻断", async () => {
    const restore = stubReject(ctx.repo, "audit");
    try {
      const res = await app.inject({
        method: "POST", url: "/api/sites", headers: bearer(personalWrite),
        payload: { url: "https://cov3-blocked.example.com", title: "blocked", categoryId },
      });
      expect(res.statusCode).toBe(403);
    } finally { restore(); }
  });

  it("个人令牌读用户域 → 200，touch 失败不阻断", async () => {
    const restore = stubReject(ctx.repo, "touchApiToken");
    try {
      const res = await app.inject({ method: "GET", url: "/api/favorites", headers: bearer(personalWrite) });
      expect(res.statusCode).toBe(200);
    } finally { restore(); }
  });

  it("只读个人令牌写用户域 → 403，审计失败不阻断", async () => {
    const restore = stubReject(ctx.repo, "audit");
    try {
      const res = await app.inject({ method: "POST", url: "/api/crdt/sync", headers: bearer(personalRead), payload: { doc: "x" } });
      expect(res.statusCode).toBe(403);
    } finally { restore(); }
  });
});

describe("插件审计容错与 Taps 生命周期", () => {
  it("seed-sync 入队 202，审计失败不阻断", async () => {
    const restore = stubReject(ctx.repo, "audit");
    try {
      const res = await app.inject({ method: "POST", url: "/api/admin/plugins/seed-sync", payload: {} });
      expect(res.statusCode).toBe(202);
      expect(res.json().jobId).toBeTruthy();
    } finally { restore(); }
  });

  it("Taps 添加（公网 IP 字面量，避开本机假 IP 解析）→ 重复 409 → 同步入队 202 → 删除 → 重复删除 404", async () => {
    const add = await app.inject({ method: "POST", url: "/api/plugins/taps", payload: { name: "cov3 源", url: "https://8.8.8.8/cov3-taps.json" } });
    expect(add.statusCode, add.body).toBe(200);
    const tapId = add.json().tap.id as string;
    const dup = await app.inject({ method: "POST", url: "/api/plugins/taps", payload: { name: "cov3 源二", url: "https://8.8.8.8/cov3-taps.json" } });
    expect(dup.statusCode).toBe(409);
    const restore = stubReject(ctx.repo, "audit");
    try {
      const sync = await app.inject({ method: "POST", url: `/api/plugins/taps/${tapId}/sync`, payload: {} });
      expect(sync.statusCode).toBe(202);
    } finally { restore(); }
    const del = await app.inject({ method: "DELETE", url: `/api/plugins/taps/${tapId}` });
    expect(del.statusCode).toBe(200);
    const delAgain = await app.inject({ method: "DELETE", url: `/api/plugins/taps/${tapId}` });
    expect(delAgain.statusCode).toBe(404);
  });
});

describe("auth-better writeResponse 写回", () => {
  function fakeRes() {
    const state = { status: 0, headers: {} as Record<string, unknown>, ended: false, body: "" };
    const res = {
      writableEnded: false,
      writeHead(status: number, headers: Record<string, unknown>) { state.status = status; state.headers = headers; },
      end(chunk?: Buffer) { state.ended = true; state.body = chunk ? chunk.toString() : ""; },
    };
    return { res: res as never, state };
  }

  it("正常响应：状态/头/set-cookie 逐条保真，body 写回", async () => {
    const { res, state } = fakeRes();
    const response = new Response(JSON.stringify({ ok: true }), {
      status: 201,
      headers: { "content-type": "application/json", "set-cookie": "a=1; Path=/" },
    });
    writeResponse(res, response);
    await new Promise((r) => setTimeout(r, 10));
    expect(state.status).toBe(201);
    expect(state.ended).toBe(true);
    expect(state.body).toContain("\"ok\":true");
    expect(state.headers["set-cookie"]).toEqual(["a=1; Path=/"]);
  });

  it("arrayBuffer 拒绝 → 仍 end 收尾不挂死", async () => {
    const { res, state } = fakeRes();
    const response = {
      status: 200,
      headers: new Headers(),
      arrayBuffer: async () => { throw new Error("body stream broken"); },
    } as unknown as Response;
    writeResponse(res, response);
    await new Promise((r) => setTimeout(r, 10));
    expect(state.ended).toBe(true);
  });
});

describe("仓储分支补测", () => {
  it("collectionIn 空列表返回 null；runCount 只读语句走读路径", async () => {
    expect(await ctx.repo.collectionIn("id", [])).toBeNull();
    const n = await ctx.repo.runCount("SELECT COUNT(*) AS c FROM sites", []);
    expect(typeof n).toBe("number");
    const pred = await ctx.repo.collectionIn("id", ["a", "b"]);
    expect(pred).not.toBeNull();
  });

  it("reviewNewsItem 默认与显式 now 两路；队列深度与站点关系可读", async () => {
    const r1 = await ctx.repo.reviewNewsItem("no-such-news", "approved");
    expect(r1.changed).toBe(false);
    const r2 = await ctx.repo.reviewNewsItem("no-such-news", "rejected", Date.now());
    expect(r2.changed).toBe(false);
    const depth = await ctx.repo.jobsQueueDepth();
    expect(depth).toBeDefined();
    const rel = await ctx.repo.getSiteRelations("no-such-site");
    expect(rel).toBeDefined();
  });

  it("enrich 自动入库：排除 title 字段且不自带标题 → 400", async () => {
    const res = await app.inject({
      method: "POST", url: "/api/sites/auto",
      payload: { url: "https://enrich-cov3.invalid/page", enrichFields: ["description"] },
    });
    expect(res.statusCode).toBe(400);
  });
});
