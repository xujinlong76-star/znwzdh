/**
 * W2 安全审计修复定向测试（2026-12-05）。
 *
 * 覆盖：
 *  - R04：ANONYMOUS_IDENTITY 默认 scope 为 []；isAdminScope 不再依赖匿名 scopes；
 *         开放模式匿名仍等同操作者（authRequired=false 时 isAdminScope 为真）。
 *  - R05：identityTrusted 无密钥 + 鉴权模式时只信任凭据派生身份
 *         （静态运维凭据 / owner 个人令牌），匿名与普通 token 自称身份不可信；
 *         无密钥时用户域写接口拒绝跨身份 body（/api/me/merge 除外，按设计合并来源身份）。
 *  - R25：启动期显式 scope 闸门——未声明 scope 且不在白名单的路由拒绝启动。
 *  - R28：/api/openapi.json 与 /api/docs 改为 read scope（鉴权模式下匿名 401）。
 *  - R31：Fastify 层写方法集中式 Origin 校验；生产 CORS 为 * 时拒绝启动。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ANONYMOUS_IDENTITY, hashToken } from "../src/auth.ts";
import { buildServer, assertExplicitScopes, assertProductionCors } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import {
  hasCrossIdentityBody,
  identityTrusted,
  isAdminScope,
  isUserDomainWritePath,
} from "../src/routes/shared.ts";
import { signIdentity } from "../src/identity-signature.ts";

const BOOTSTRAP = "w2-boot-token";
const SECRET = "w2-signature-secret-32-chars-long";
const ANON_A = "anon-11111111-1111-4111-8111-111111111111";
const ANON_B = "anon-22222222-2222-4222-8222-222222222222";

const base = {
  mode: "lite" as const,
  embedding: { model: "none", endpoint: "", dtype: "q8" as const, dim: 512, cacheDir: join(tmpdir(), "navhub-w2-models"), enabled: false },
  llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
  fetch: { timeoutMs: 1500, maxBytes: 65536, maxRedirects: 1, allowPrivateNetworks: false, userAgent: "NavHubW2Test/0.1" },
  corsOrigins: ["http://localhost:3000"],
};

type App = Awaited<ReturnType<typeof buildServer>>;
type Ctx = AppContext;

let dir: string;
let openCtx: Ctx, openApp: App;
let authCtx: Ctx, authApp: App;
let keyCtx: Ctx, keyApp: App;

async function mintToken(ctx: Ctx, scopes: string, ownerIdentity?: string): Promise<string> {
  const raw = randomBytes(32).toString("base64url");
  await ctx.repo.createApiToken({
    name: "w2-" + scopes,
    tokenHash: hashToken(raw),
    scopes,
    ...(ownerIdentity ? { ownerIdentity } : {}),
  } as never);
  return raw;
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-w2-"));
  openCtx = await createContext(loadConfig({ ...base, sqlitePath: join(dir, "open.db") } as never));
  openApp = await buildServer(openCtx);
  await openApp.ready();

  authCtx = await createContext(loadConfig({
    ...base, sqlitePath: join(dir, "auth.db"), authRequired: true, bootstrapToken: BOOTSTRAP,
  } as never));
  authApp = await buildServer(authCtx);
  await authApp.ready();

  keyCtx = await createContext(loadConfig({
    ...base, sqlitePath: join(dir, "key.db"), authRequired: true, bootstrapToken: BOOTSTRAP, identitySecret: SECRET,
    // R05 收尾（2026-12-05）：STRICT 代码默认值已改为 true；本文件测的是跨身份 body
    // 逻辑（v1 签名只是让请求越过签名 hook 的手段），故显式钉在兼容窗口。
    // 严格模式本身由 identity-replay.test.ts（双模式参数化）覆盖。
    identitySignatureStrict: false,
  } as never));
  keyApp = await buildServer(keyCtx);
  await keyApp.ready();
}, 120_000);

afterAll(async () => {
  for (const [app, ctx] of [[openApp, openCtx], [authApp, authCtx], [keyApp, keyCtx]] as const) {
    await app?.close();
    await ctx?.close();
  }
  rmSync(dir, { recursive: true, force: true });
});

describe("R04：匿名默认 scope", () => {
  it("ANONYMOUS_IDENTITY.scopes 为 []（不再是全量 read/write/admin）", () => {
    expect(ANONYMOUS_IDENTITY.scopes).toEqual([]);
    expect(ANONYMOUS_IDENTITY.kind).toBe("anonymous");
    expect(ANONYMOUS_IDENTITY.actor).toBe("api");
  });

  it("isAdminScope：开放模式匿名即管理员；鉴权模式匿名不是；只看 kind + scope", () => {
    const open = { config: { authRequired: false } } as never;
    const auth = { config: { authRequired: true } } as never;
    expect(isAdminScope(open, { auth: { kind: "anonymous", scopes: [] } })).toBe(true);
    expect(isAdminScope(auth, { auth: { kind: "anonymous", scopes: [] } })).toBe(false);
    expect(isAdminScope(auth, { auth: { kind: "token", scopes: ["admin"] } })).toBe(true);
    expect(isAdminScope(auth, { auth: { kind: "token", scopes: ["read"] } })).toBe(false);
    expect(isAdminScope(open, { auth: { kind: "token", scopes: ["read"] } })).toBe(false);
    expect(isAdminScope(auth, { auth: { kind: "static", scopes: ["read", "write", "admin"] } })).toBe(true);
  });

  it("开放模式：匿名读管理面只读路由仍可用（scope 收窄不锁公开面）", async () => {
    const res = await openApp.inject({ method: "GET", url: "/api/sites" });
    expect(res.statusCode).toBe(200);
  });
});

describe("R05：identityTrusted（无密钥时只信任凭据派生身份）", () => {
  const noKeyOpen = { config: { authRequired: false, identitySecret: null } } as never;
  const noKeyAuth = { config: { authRequired: true, identitySecret: null } } as never;
  const withKey = { config: { authRequired: true, identitySecret: SECRET } } as never;

  it("配了密钥 → 一律可信", () => {
    expect(identityTrusted(withKey, { auth: { kind: "anonymous" } })).toBe(true);
  });

  it("开放模式无密钥 → 可信（历史行为）", () => {
    expect(identityTrusted(noKeyOpen, { auth: { kind: "anonymous" } })).toBe(true);
  });

  it("鉴权模式无密钥 → 匿名与普通 token 不可信；静态凭据与 owner 令牌可信", () => {
    expect(identityTrusted(noKeyAuth, { auth: { kind: "anonymous" } })).toBe(false);
    expect(identityTrusted(noKeyAuth, { auth: { kind: "token" } })).toBe(false);
    expect(identityTrusted(noKeyAuth, { auth: { kind: "static" } })).toBe(true);
    expect(identityTrusted(noKeyAuth, { auth: { kind: "token", ownerIdentity: "github:1" } })).toBe(true);
  });

  it("鉴权模式无密钥：普通 token 自称他人身份读收藏 → 401；bootstrap → 200", async () => {
    const raw = await mintToken(authCtx, "read");
    const anon = { "x-navhub-anon-id": ANON_A };
    const plain = await authApp.inject({
      method: "GET", url: "/api/favorites",
      headers: { ...anon, authorization: "Bearer " + raw },
    });
    expect(plain.statusCode).toBe(401);
    const op = await authApp.inject({
      method: "GET", url: "/api/favorites",
      headers: { ...anon, authorization: "Bearer " + BOOTSTRAP },
    });
    expect(op.statusCode).toBe(200);
  });

  it("鉴权模式无密钥：owner 个人令牌读自己的收藏 → 200（身份来自凭据本身）", async () => {
    const raw = await mintToken(authCtx, "favorites", ANON_A);
    const res = await authApp.inject({
      method: "GET", url: "/api/favorites",
      headers: { authorization: "Bearer " + raw },
    });
    expect(res.statusCode).toBe(200);
  });
});

describe("R05：无密钥时用户域写接口拒绝跨身份 body", () => {
  it("hasCrossIdentityBody：两侧同时出现且不一致才算跨身份", () => {
    const header = { "x-navhub-anon-id": ANON_A };
    expect(hasCrossIdentityBody({ headers: header, body: { userId: ANON_B }, query: {} } as never)).toBe(true);
    expect(hasCrossIdentityBody({ headers: header, body: { userId: ANON_A }, query: {} } as never)).toBe(false);
    expect(hasCrossIdentityBody({ headers: {}, body: { userId: ANON_B }, query: {} } as never)).toBe(false);
    expect(hasCrossIdentityBody({ headers: header, body: { siteId: "x" }, query: {} } as never)).toBe(false);
    expect(hasCrossIdentityBody({ headers: {}, body: { anonId: ANON_B }, query: { anonId: ANON_A } } as never)).toBe(true);
  });

  it("isUserDomainWritePath：用户域写面命中，/api/me/merge 按设计排除", () => {
    expect(isUserDomainWritePath("/api/favorites")).toBe(true);
    expect(isUserDomainWritePath("/api/favorites/abc")).toBe(true);
    expect(isUserDomainWritePath("/api/me/settings?x=1")).toBe(true);
    expect(isUserDomainWritePath("/api/me/merge")).toBe(false);
    expect(isUserDomainWritePath("/api/sites")).toBe(false);
    expect(isUserDomainWritePath("/api/workspaces/abc/members")).toBe(false);
  });

  it("开放模式无密钥：header 身份 A + body 身份 B 写收藏 → 401；一致 → 不拦", async () => {
    const mismatch = await openApp.inject({
      method: "POST", url: "/api/favorites",
      headers: { "x-navhub-anon-id": ANON_A },
      payload: { siteId: "no-such-site", userId: ANON_B },
    });
    expect(mismatch.statusCode).toBe(401);
    const match = await openApp.inject({
      method: "POST", url: "/api/favorites",
      headers: { "x-navhub-anon-id": ANON_A },
      payload: { siteId: "no-such-site", userId: ANON_A },
    });
    expect(match.statusCode).not.toBe(401);
  });

  it("/api/me/merge 不受跨身份检查（body anonId 是被合并来源，按设计不同）", async () => {
    const res = await openApp.inject({
      method: "POST", url: "/api/me/merge",
      headers: { "x-navhub-anon-id": ANON_A },
      payload: { anonId: ANON_B },
    });
    expect(res.statusCode).not.toBe(401);
  });

  it("配了密钥时跨身份检查不生效（签名 hook 是唯一闸门；签名过的 A 不受 body B 影响）", async () => {
    const res = await keyApp.inject({
      method: "POST", url: "/api/favorites",
      headers: {
        "x-navhub-anon-id": ANON_A,
        "x-navhub-identity-signature": signIdentity(SECRET, ANON_A),
      },
      payload: { siteId: "no-such-site", userId: ANON_B },
    });
    expect(res.statusCode).not.toBe(401);
  });
});

describe("R25：启动期显式 scope 闸门", () => {
  it("未声明 scope 且不在白名单 → 抛错并点名路由", () => {
    expect(() =>
      assertExplicitScopes([
        { method: "GET", url: "/api/favorites", scope: "public", scopeExplicit: false },
        { method: "POST", url: "/api/new-thing", scope: "public", scopeExplicit: false },
      ] as never),
    ).toThrow(/POST \/api\/new-thing.*未显式声明 scope/);
  });

  it("白名单路由与 HEAD 孪生路由不抛错", () => {
    expect(() =>
      assertExplicitScopes([
        { method: "GET", url: "/api/favorites", scope: "public", scopeExplicit: false },
        { method: "HEAD", url: "/api/sites", scope: "read", scopeExplicit: false },
      ] as never),
    ).not.toThrow();
  });

  it("当前路由表：未声明路由全部在白名单内（新增路由漏写 scope 会让 buildServer 直接失败）", async () => {
    const undeclared = authApp.routeInventory.filter(
      (r) => !(r as { scopeExplicit?: boolean }).scopeExplicit && r.method !== "HEAD",
    );
    expect(undeclared.length).toBeGreaterThan(0);
    expect(() => assertExplicitScopes(authApp.routeInventory as never)).not.toThrow();
  });
});

describe("R28：路由表与文档页改为 read scope", () => {
  it("鉴权模式：匿名读 openapi/docs → 401；持票 → 200", async () => {
    expect((await authApp.inject({ method: "GET", url: "/api/openapi.json" })).statusCode).toBe(401);
    expect((await authApp.inject({ method: "GET", url: "/api/docs" })).statusCode).toBe(401);
    const headers = { authorization: "Bearer " + BOOTSTRAP };
    expect((await authApp.inject({ method: "GET", url: "/api/openapi.json", headers })).statusCode).toBe(200);
    const docs = await authApp.inject({ method: "GET", url: "/api/docs", headers });
    expect(docs.statusCode).toBe(200);
    expect(docs.headers["content-type"]).toContain("text/html");
  });

  it("开放模式：文档仍可匿名读（行为不变）", async () => {
    expect((await openApp.inject({ method: "GET", url: "/api/openapi.json" })).statusCode).toBe(200);
  });
});

describe("R31：Origin 校验与生产 CORS", () => {
  it("assertProductionCors：生产 + * 抛错；其余组合放行", () => {
    expect(() => assertProductionCors(["*"], "production")).toThrow(/不得为 \*/);
    expect(() => assertProductionCors(["https://nav.example.com"], "production")).not.toThrow();
    expect(() => assertProductionCors(["*"], "development")).not.toThrow();
    expect(() => assertProductionCors(["*"], "test")).not.toThrow();
  });

  it("写方法带白名单外 Origin → 403；白名单内 / 无 Origin → 放行", async () => {
    const evil = await authApp.inject({
      method: "POST", url: "/api/search",
      headers: { origin: "https://evil.example.com" },
      payload: { q: "test" },
    });
    expect(evil.statusCode).toBe(403);
    const good = await authApp.inject({
      method: "POST", url: "/api/search",
      headers: { origin: "http://localhost:3000" },
      payload: { q: "test" },
    });
    expect(good.statusCode).not.toBe(403);
    const noOrigin = await authApp.inject({ method: "POST", url: "/api/search", payload: { q: "test" } });
    expect(noOrigin.statusCode).not.toBe(403);
  });

  it("GET 不受 Origin 校验（只拦写方法）", async () => {
    const res = await authApp.inject({
      method: "GET", url: "/api/search",
      headers: { origin: "https://evil.example.com" },
    });
    expect(res.statusCode).not.toBe(403);
  });
});
