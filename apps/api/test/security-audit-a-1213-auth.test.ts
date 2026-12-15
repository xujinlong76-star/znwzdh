import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { signIdentity } from "../src/identity-signature.ts";
import { generateToken, hashToken } from "../src/auth.ts";

/**
 * security-audit-a-1213（auth，high）三条 finding 的行为回归：
 *
 * P1-1 个人 write 令牌可执行账号安全操作：插件级写门禁只拦 read/
 * favorites，write 令牌可再签发 write 令牌续命、改绑邮箱、改密、
 * 踢会话、注销账号。修法：账号安全类路由拒绝个人令牌身份
 * （auth.ownerIdentity 非空），只认会话/BFF 签名身份，403。
 * P1-2 个人令牌永不过期：签发不传 expiresAt 落 NULL。修法：与管理员
 * 令牌同一 resolveTokenExpiry 策略（默认 365 天、可选更短、禁止永久）。
 * P2-1 账号端点限流 IP|email 复合键可轮换邮箱绕过。修法：双桶，
 * 另加 IP-only 桶（注册 30/小时/IP、resend/forgot 各 20/小时/IP）。
 */
const SECRET = "test-secret-security-audit-a-1213";
const USER = "github:u-security-audit-a";

const base = {
  mode: "lite" as const,
  embedding: {
    model: "Xenova/bge-small-zh-v1.5",
    endpoint: "https://hf-mirror.com",
    dtype: "q8" as const,
    dim: 512,
    enabled: false,
  },
  llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
  fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
  corsOrigins: ["*"],
};

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let writeToken = "";
let otherToken = "";
let otherTokenId = "";

const headersFor = (identity: string) => ({
  "x-navhub-user-id": identity,
  "x-navhub-identity-signature": signIdentity(SECRET, identity),
});
const bearer = (token: string) => ({ authorization: "Bearer " + token });

// 每个请求换一个来源地址：避免路由级限流桶干扰授权断言（IP 桶用例单独钉 IP）
let seq = 0;
type InjectOpts = {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  url: string;
  headers?: Record<string, string>;
  payload?: unknown;
  remoteAddress?: string;
};
const inject = (opts: InjectOpts) =>
  app.inject({
    ...opts,
    remoteAddress: opts.remoteAddress ?? `10.94.0.${(seq++ % 200) + 3}`,
  } as never);

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-security-audit-a-"));
  ctx = await createContext(
    loadConfig({ ...base, sqlitePath: join(dir, "audit-a.db"), identitySecret: SECRET, identitySignatureStrict: false }),
  );
  app = await buildServer(ctx);
  await app.ready();

  writeToken = generateToken();
  await ctx.repo.createApiToken({
    name: "audit-a-write",
    tokenHash: hashToken(writeToken),
    scopes: "read,write",
    ownerIdentity: USER,
  });
  otherToken = generateToken();
  const other = await ctx.repo.createApiToken({
    name: "audit-a-other",
    tokenHash: hashToken(otherToken),
    scopes: "read",
    ownerIdentity: USER,
  });
  otherTokenId = other.id;
});

afterAll(async () => {
  delete process.env.NAVHUB_ACCOUNT_IP_RATE_LIMIT_MAX;
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("P1-1：个人 write 令牌不得执行账号安全操作", () => {
  const write = () => bearer(writeToken);

  it("write 令牌再签发令牌 → 403，且没有新令牌落库", async () => {
    const before = (await ctx.repo.listApiTokensByOwner(USER)).length;
    const res = await inject({
      method: "POST",
      url: "/api/me/tokens",
      headers: write(),
      payload: { name: "续命", permission: "write" },
    });
    expect(res.statusCode).toBe(403);
    expect(String((res.json() as { message?: string }).message)).toContain("账号安全");
    expect((await ctx.repo.listApiTokensByOwner(USER)).length).toBe(before);
  });

  it("write 令牌吊销其他令牌 → 403，目标令牌仍有效", async () => {
    const res = await inject({
      method: "DELETE",
      url: `/api/me/tokens/${otherTokenId}`,
      headers: write(),
    });
    expect(res.statusCode).toBe(403);
    const me = await inject({ method: "GET", url: "/api/me", headers: bearer(otherToken) });
    expect(me.statusCode).toBe(200);
  });

  it("write 令牌注销账号 → 403", async () => {
    const res = await inject({
      method: "DELETE",
      url: "/api/me",
      headers: write(),
      payload: { confirm: "DELETE" },
    });
    expect(res.statusCode).toBe(403);
    const me = await inject({ method: "GET", url: "/api/me", headers: headersFor(USER) });
    expect(me.statusCode).toBe(200);
  });

  it("write 令牌改绑/解绑邮箱 → 403；改昵称不被误伤", async () => {
    const bind = await inject({
      method: "PATCH",
      url: "/api/me/profile",
      headers: write(),
      payload: { email: "attacker@example.com" },
    });
    expect(bind.statusCode).toBe(403);
    expect(String((bind.json() as { message?: string }).message)).toContain("账号安全");

    const unbind = await inject({
      method: "PATCH",
      url: "/api/me/profile",
      headers: write(),
      payload: { email: null },
    });
    expect(unbind.statusCode).toBe(403);

    const rename = await inject({
      method: "PATCH",
      url: "/api/me/profile",
      headers: write(),
      payload: { username: "audit-a-rename" },
    });
    expect(rename.statusCode, JSON.stringify(rename.json())).toBe(200);
  });

  it("write 令牌改密 / 踢会话 → 403", async () => {
    const pw = await inject({
      method: "POST",
      url: "/api/me/password",
      headers: write(),
      payload: { currentPassword: "whatever-1", newPassword: "whatever-2" },
    });
    expect(pw.statusCode).toBe(403);

    const kick = await inject({
      method: "DELETE",
      url: `/api/me/sessions/${"a".repeat(64)}`,
      headers: write(),
    });
    expect(kick.statusCode).toBe(403);
  });

  it("write 令牌的普通用户域写不被误伤（设置）", async () => {
    const res = await inject({
      method: "PATCH",
      url: "/api/me/settings",
      headers: write(),
      payload: { personalizationEnabled: false },
    });
    expect(res.statusCode).toBe(200);
  });
});

describe("P1-2：个人令牌有效期与管理员令牌同一策略", () => {
  it("省略 expiresInDays 落默认上限（非空且 ≤365 天）", async () => {
    const before = Date.now();
    const res = await inject({
      method: "POST",
      url: "/api/me/tokens",
      headers: headersFor(USER),
      payload: { name: "audit-a-default-expiry", permission: "read" },
    });
    expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
    const record = (res.json() as { record: { expiresAt: number | null } }).record;
    expect(record.expiresAt).not.toBeNull();
    expect(record.expiresAt!).toBeGreaterThan(before + 364 * 86_400_000);
    expect(record.expiresAt!).toBeLessThanOrEqual(Date.now() + 365 * 86_400_000 + 60_000);
  });

  it("expiresInDays 可选更短（30 天）", async () => {
    const before = Date.now();
    const res = await inject({
      method: "POST",
      url: "/api/me/tokens",
      headers: headersFor(USER),
      payload: { name: "audit-a-30d", permission: "read", expiresInDays: 30 },
    });
    expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
    const record = (res.json() as { record: { expiresAt: number | null } }).record;
    expect(record.expiresAt).not.toBeNull();
    expect(record.expiresAt!).toBeGreaterThanOrEqual(before + 30 * 86_400_000);
    expect(record.expiresAt!).toBeLessThanOrEqual(Date.now() + 30 * 86_400_000 + 60_000);
  });

  it("显式永久（expiresInDays: null）默认拒绝 → 400", async () => {
    const res = await inject({
      method: "POST",
      url: "/api/me/tokens",
      headers: headersFor(USER),
      payload: { name: "audit-a-permanent", permission: "read", expiresInDays: null },
    });
    expect(res.statusCode).toBe(400);
  });

  it("超出策略上限（400 天）→ 400", async () => {
    const res = await inject({
      method: "POST",
      url: "/api/me/tokens",
      headers: headersFor(USER),
      payload: { name: "audit-a-too-long", permission: "read", expiresInDays: 400 },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe("P2-1：账号端点 IP-only 第二桶（轮换邮箱不可绕过）", () => {
  it("forgot-password 同 IP 轮换邮箱超限 → 429；换 IP / 换端点桶不受影响", async () => {
    process.env.NAVHUB_ACCOUNT_IP_RATE_LIMIT_MAX = "3";
    try {
      const ip = "10.94.9.1";
      for (let i = 0; i < 3; i++) {
        const res = await inject({
          method: "POST",
          url: "/api/account/forgot-password",
          payload: { email: `rotate-${i}@example.com` },
          remoteAddress: ip,
        });
        expect(res.statusCode).toBe(200);
      }
      const blocked = await inject({
        method: "POST",
        url: "/api/account/forgot-password",
        payload: { email: "rotate-3@example.com" },
        remoteAddress: ip,
      });
      expect(blocked.statusCode).toBe(429);
      expect((blocked.json() as { code?: string }).code).toBe("RATE_LIMITED");
      expect(blocked.headers["retry-after"]).toBeDefined();

      // IP 桶按 IP 隔离：另一 IP 同端点仍可用
      const otherIp = await inject({
        method: "POST",
        url: "/api/account/forgot-password",
        payload: { email: "rotate-3@example.com" },
        remoteAddress: "10.94.9.2",
      });
      expect(otherIp.statusCode).toBe(200);

      // 端点分桶：同 IP 的 resend 桶未被 forgot 打满
      const resend = await inject({
        method: "POST",
        url: "/api/account/resend-verification",
        payload: { email: "rotate-0@example.com" },
        remoteAddress: ip,
      });
      expect(resend.statusCode).toBe(200);
    } finally {
      delete process.env.NAVHUB_ACCOUNT_IP_RATE_LIMIT_MAX;
    }
  });

  it("register 同 IP 轮换邮箱超限 → 429", async () => {
    process.env.NAVHUB_ACCOUNT_IP_RATE_LIMIT_MAX = "3";
    try {
      const ip = "10.94.9.3";
      for (let i = 0; i < 3; i++) {
        const res = await inject({
          method: "POST",
          url: "/api/account/register",
          payload: {
            username: `audit-a-reg-${i}`,
            email: `audit-a-reg-${i}@example.com`,
            password: "correct-horse-9",
          },
          remoteAddress: ip,
        });
        expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
      }
      const blocked = await inject({
        method: "POST",
        url: "/api/account/register",
        payload: {
          username: "audit-a-reg-3",
          email: "audit-a-reg-3@example.com",
          password: "correct-horse-9",
        },
        remoteAddress: ip,
      });
      expect(blocked.statusCode).toBe(429);
      expect((blocked.json() as { code?: string }).code).toBe("RATE_LIMITED");
    } finally {
      delete process.env.NAVHUB_ACCOUNT_IP_RATE_LIMIT_MAX;
    }
  });
});
