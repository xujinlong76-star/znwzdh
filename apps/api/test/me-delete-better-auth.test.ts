/**
 * P0-2 守卫：DELETE /api/me 必须删净 Better Auth 四表（user/session/account/
 * verification）。
 *
 * 回归锚点：deleteUserData 通用循环按 canonical identity（credentials:<uuid>）
 * 删 session/account（行内 user_id 是裸 UUID）、按 identity 删 verification
 * （identifier 是邮箱）、且从未删单数 user 表——注销后 BA 凭据残留，
 * 原邮箱密码仍可登录，user.email UNIQUE 永久阻止同邮箱重注册。
 *
 * 本文件端到端断言：注册→登录 200→注销→BA 四表零残留→原密码登录 401→
 * 原邮箱可重新注册→新账号登录 200；并覆盖 OAuth 身份经 account 反查
 * BA 用户 id 的清理路径。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { signIdentity } from "../src/identity-signature.ts";
import { pluginOwnerKey } from "@navhub/store";

const SECRET = "p02-delete-ba-secret-0123456789abcdef";
const EMAIL = "p02-delete@example.com";
const PASSWORD = "P02-Delete-Pass-123456";
const OAUTH_IDENTITY = "github:424242";
const OAUTH_BA_ID = "ba-oauth-uuid-4242";
const OAUTH_EMAIL = "p02-oauth@example.com";

const base = {
  mode: "lite" as const,
  embedding: {
    model: "Xenova/bge-small-zh-v1.5",
    endpoint: "https://hf-mirror.com",
    dtype: "q8",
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

const signed = (identity: string) => ({
  "x-navhub-user-id": identity,
  "x-navhub-identity-signature": signIdentity(SECRET, identity),
});

const count = async (sql: string, params: unknown[]): Promise<number> =>
  Number((await ctx.repo.raw(sql, params))[0]?.c ?? 0);

const baResidue = async (baUserId: string, email: string) => ({
  user: await count("SELECT COUNT(*) AS c FROM user WHERE id = ?", [baUserId]),
  session: await count("SELECT COUNT(*) AS c FROM session WHERE user_id = ?", [baUserId]),
  account: await count("SELECT COUNT(*) AS c FROM account WHERE user_id = ?", [baUserId]),
  verification: await count("SELECT COUNT(*) AS c FROM verification WHERE identifier = ?", [email]),
});

const signIn = (email: string, password: string) =>
  app.inject({ method: "POST", url: "/api/auth/sign-in/email", payload: { email, password } });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-p02-"));
  ctx = await createContext(
    loadConfig({
      ...base,
      sqlitePath: join(dir, "p02.db"),
      identitySecret: SECRET,
      identitySignatureStrict: false,
    }),
  );
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("P0-2：注销删净 BA 四表", () => {
  it("凭据用户：注销后 BA 四表零残留、原密码登录 401、原邮箱可重注册并登录", async () => {
    const reg = await app.inject({
      method: "POST",
      url: "/api/account/register",
      payload: { username: "p02-user", email: EMAIL, password: PASSWORD },
    });
    expect(reg.statusCode).toBe(201);
    const uuid = (reg.json() as { user: { id: string } }).user.id;
    expect(uuid).toBeTruthy();
    expect(await ctx.repo.setUserEmailVerified(uuid)).toBe(true);

    // 注销前 BA 四表均有行（含一条邮箱 verification 令牌）
    const now = Date.now();
    await ctx.repo.run(
      "INSERT INTO verification (id, identifier, value, expires_at, created_at, updated_at) VALUES (?,?,?,?,?,?)",
      ["ver-p02-1", EMAIL, "token-value", now + 3600000, now, now],
    );
    // P0-2 残留盘点：哈希归属/生成归属/搬迁日志三类非 canonical 归属行
    const ownerKey = pluginOwnerKey("credentials:" + uuid);
    await ctx.repo.run(
      "INSERT INTO plugin_author_profiles (owner_key, display_name, created_at, updated_at) VALUES (?,?,?,?)",
      [ownerKey, "p02 作者", now, now],
    );
    await ctx.repo.run(
      "INSERT INTO plugins (id, slug, kind, name, version, manifest, author, owner_identity, owner_key, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
      ["plg-p02-1", "p02-plugin", "site-pack", "P02 插件", "1.0.0", "{}", "p02 作者", "credentials:" + uuid, ownerKey, now, now],
    );
    await ctx.repo.run(
      "INSERT INTO scene_generated (id, query, title, description, steps, mode, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)",
      ["scene-p02-1", "q", "t", "d", "[]", "local", "credentials:" + uuid, now],
    );
    await ctx.repo.run("INSERT INTO _better_auth_backfill_log (subject_id, account_id) VALUES (?,?)", [
      uuid,
      "ba-cred:" + uuid,
    ]);
    expect((await signIn(EMAIL, PASSWORD)).statusCode).toBe(200);
    const before = await baResidue(uuid, EMAIL);
    expect(before.user).toBe(1);
    expect(before.account).toBe(1);
    expect(before.session).toBeGreaterThanOrEqual(1);
    expect(before.verification).toBe(1);

    const del = await app.inject({
      method: "DELETE",
      url: "/api/me",
      headers: signed("credentials:" + uuid),
      payload: { confirm: "DELETE" },
    });
    expect(del.statusCode).toBe(200);

    // 三证之一：BA 四表与 users 行零残留
    expect(await baResidue(uuid, EMAIL)).toEqual({ user: 0, session: 0, account: 0, verification: 0 });
    expect(await count("SELECT COUNT(*) AS c FROM users WHERE id = ?", [uuid])).toBe(0);
    // 残留盘点三类：作者档案删净、插件归属键抹除、场景归属抹除、搬迁日志删净
    expect(
      await count("SELECT COUNT(*) AS c FROM plugin_author_profiles WHERE owner_key = ?", [
        pluginOwnerKey("credentials:" + uuid),
      ]),
    ).toBe(0);
    const plugin = (await ctx.repo.raw("SELECT owner_identity, owner_key FROM plugins WHERE id = ?", ["plg-p02-1"]))[0];
    expect(plugin?.owner_identity ?? null).toBeNull();
    expect(plugin?.owner_key ?? null).toBeNull();
    const scene = (await ctx.repo.raw("SELECT created_by FROM scene_generated WHERE id = ?", ["scene-p02-1"]))[0];
    expect(scene?.created_by ?? null).toBeNull();
    expect(await count("SELECT COUNT(*) AS c FROM _better_auth_backfill_log WHERE subject_id = ?", [uuid])).toBe(0);

    // 三证之二：原邮箱密码无法登录
    expect((await signIn(EMAIL, PASSWORD)).statusCode).toBe(401);

    // 三证之三：原邮箱可重新注册（user.email UNIQUE 不再占用）且新账号可登录
    const reg2 = await app.inject({
      method: "POST",
      url: "/api/account/register",
      payload: { username: "p02-user", email: EMAIL, password: PASSWORD },
    });
    expect(reg2.statusCode).toBe(201);
    const uuid2 = (reg2.json() as { user: { id: string } }).user.id;
    expect(uuid2).not.toBe(uuid);
    expect(await ctx.repo.setUserEmailVerified(uuid2)).toBe(true);
    expect((await signIn(EMAIL, PASSWORD)).statusCode).toBe(200);
  });

  it("OAuth 用户：经 account 反查 BA 用户 id，注销删净 BA 四表", async () => {
    const now = Date.now();
    await ctx.repo.run(
      "INSERT INTO users (id, username, password_hash, role, email, source, created_at) VALUES (?,?,?,?,?,?,?)",
      [OAUTH_IDENTITY, "p02-oauth", "", "user", OAUTH_EMAIL, "github", now],
    );
    await ctx.repo.run(
      "INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES (?,?,?,?,?,?)",
      [OAUTH_BA_ID, "p02-oauth", OAUTH_EMAIL, 1, now, now],
    );
    await ctx.repo.run(
      "INSERT INTO account (id, account_id, provider_id, user_id, created_at, updated_at) VALUES (?,?,?,?,?,?)",
      ["acct-p02-oauth", "424242", "github", OAUTH_BA_ID, now, now],
    );
    await ctx.repo.run(
      "INSERT INTO session (id, token, user_id, expires_at, created_at, updated_at) VALUES (?,?,?,?,?,?)",
      ["sess-p02-oauth", "tok-p02-oauth", OAUTH_BA_ID, now + 86400000, now, now],
    );
    await ctx.repo.run(
      "INSERT INTO verification (id, identifier, value, expires_at, created_at, updated_at) VALUES (?,?,?,?,?,?)",
      ["ver-p02-oauth", OAUTH_EMAIL, "token-value", now + 3600000, now, now],
    );

    const del = await app.inject({
      method: "DELETE",
      url: "/api/me",
      headers: signed(OAUTH_IDENTITY),
      payload: { confirm: "DELETE" },
    });
    expect(del.statusCode).toBe(200);
    expect(await baResidue(OAUTH_BA_ID, OAUTH_EMAIL)).toEqual({ user: 0, session: 0, account: 0, verification: 0 });
    expect(await count("SELECT COUNT(*) AS c FROM users WHERE id = ?", [OAUTH_IDENTITY])).toBe(0);
  });
});
