/**
 * 管理台 PR1 先红骨架（线442，照线417 §2/§4 派单；本体未实施，预期全红）。
 *
 * 契约（本体照此转绿，禁止改断言迁就旧语义）：
 * - 路由（全 scope:"admin"）：GET /api/admin/users?q=&status=all|disabled|active&limit=&offset=
 *   POST /api/admin/users/:id/disable {reason?}、POST /api/admin/users/:id/enable。
 * - 列表响应 {ok,total,limit,offset,items:[{id,name,email,source,emailVerified,createdAt,
 *   disabledAt,disabledBy,disableReason,adminSource,isSelf,lastSeenAt}]}；
 *   id 为归一形态（裸 id → credentials:<裸id>，带前缀原样）；无 role/password_hash 键（D9）。
 * - adminSource 只读派生："whitelist"（API config 解析 NAVHUB_ADMIN_IDS，本文件经 env 注入）
 *   | "credential"（admin@navhub.local）| null；不读 legacy users.role、不改 isAdminAccessAllowed。
 * - isSelf 必含：操作者身份（受信身份头）与行 id 按治理别名集交集判定
 *   （别名集 = listUserIdentityAliases ∪ 通用去前缀 ∪ identity_aliases 双向，禁字符串相等）。
 * - disable/enable 幂等：重复操作 changed=false；响应 {ok,changed,id,disabledAt}。
 * - 防锁四道判定序：道2 配置管理员（白名单/凭证）目标恒 403 → 带受信身份头判自锁 403
 *   （含 hub static 带头）→ 无头非 static 403 → static 无头破窗（仍受道2）。
 * - 测试配置写明：authRequired=true、adminToken=static 破窗凭据、identitySecret 已配且
 *   identitySignatureStrict=false（v1 signIdentity 签名头，与 backend-p0c-1205 同口径）；
 *   身份头缺失/伪造的拒绝层因此可判（伪造签名由 server 身份签名 hook 拒）。
 *
 * 先红判据（main@898b606c）：三路由不存在 → 404；G8 策略表/绑定表未登记 → 红。
 * 本体开工门（signout+账号 PR1 合入新 main）未开前只建不合（D5，线417 §5）。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { hashToken } from "../src/auth.ts";
import { signIdentity } from "../src/identity-signature.ts";

const SECRET = "admin-skeleton-identity-secret-32ch";
const STATIC_TOKEN = "admin-skeleton-static-token";
const WL_EMAIL = "wl-admin@example.com";
const OP_ID = "op-wl-uuid";
const VICTIM_EMAIL = "victim@example.com";
const VICTIM_PASSWORD = "Victim-Pass-123456";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let victimId = "";
const prevAdminIds = process.env.NAVHUB_ADMIN_IDS;

const signed = (identity: string) => ({
  "x-navhub-user-id": identity,
  "x-navhub-identity-signature": signIdentity(SECRET, identity),
});
/** hub 形态：static Bearer + 受信身份头（hub 覆写身份头已证实，线169 §3） */
const hubAs = (identity: string) => ({ authorization: "Bearer " + STATIC_TOKEN, ...signed(identity) });
const staticOnly = { authorization: "Bearer " + STATIC_TOKEN };

async function listUsers(headers: Record<string, string>, query = "") {
  const res = await app.inject({ method: "GET", url: "/api/admin/users" + query, headers });
  return { status: res.statusCode, body: res.json() as any };
}
async function disable(headers: Record<string, string>, id: string, reason?: string) {
  const res = await app.inject({
    method: "POST",
    url: "/api/admin/users/" + encodeURIComponent(id) + "/disable",
    headers,
    payload: reason === undefined ? {} : { reason },
  });
  return { status: res.statusCode, body: res.json() as any };
}
async function enable(headers: Record<string, string>, id: string) {
  const res = await app.inject({
    method: "POST",
    url: "/api/admin/users/" + encodeURIComponent(id) + "/enable",
    headers,
    payload: {},
  });
  return { status: res.statusCode, body: res.json() as any };
}
const findRow = (body: any, email: string) => (body.items as any[]).find((r) => r.email === email);

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-admin-users-"));
  // 白名单经 env 注入：本体 config.ts 同口径解析 NAVHUB_ADMIN_IDS（逗号分隔、只收邮箱、小写）
  process.env.NAVHUB_ADMIN_IDS = WL_EMAIL + ",not-an-email";
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "admin.db"),
    authRequired: true,
    adminToken: STATIC_TOKEN,
    identitySecret: SECRET,
    identitySignatureStrict: false,
    embedding: { model: "none", endpoint: "", dtype: "q8", cacheDir: join(dir, "m"), dim: 512, enabled: false },
    llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
    fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubAdminTest/0.1" },
    corsOrigins: ["*"],
  });
  ctx = await createContext(config);
  app = await buildServer(ctx);
  await app.ready();

  const now = Date.now();
  // 单数表（better-auth）：白名单管理员 / 普通用户 / 搜索目标 / 邮箱冲突的单数版
  for (const [id, name, email] of [
    [OP_ID, "白名单管理员", WL_EMAIL],
    ["alice-uuid", "Alice", "alice@example.com"],
    ["search-uuid", "搜索目标", "findme@example.com"],
    ["dup-uuid", "单数版", "dup@example.com"],
    ["merge-src-uuid", "合并源", "merge-src@example.com"],
    ["merge-dst-uuid", "合并目标", "merge-dst@example.com"],
  ] as const) {
    await ctx.repo.run(
      "INSERT INTO user (id, name, email, email_verified, image, created_at, updated_at, password_version) VALUES (?,?,?,?,NULL,?,?,0)",
      [id, name, email, 1, now, now],
    );
  }
  // 复数表（legacy）：凭证管理员 / legacy-only OAuth 用户 / 邮箱冲突的复数版（role 列故意填 admin 验不泄漏）
  for (const [id, username, email, source] of [
    ["admin", "admin", "admin@navhub.local", "local"],
    ["github:bob-uuid", "bob", "bob@example.com", "github"],
    ["dup-legacy", "duplegacy", "dup@example.com", "local"],
  ] as const) {
    await ctx.repo.run(
      "INSERT INTO users (id, username, password_hash, role, email, avatar, source, email_verified, password_version, created_at) VALUES (?,?,?,'admin',?,NULL,?,1,0,?)",
      [id, username, "x", email, source, now],
    );
  }
  // 可登录受害者（双写 user/account），供 G2 三闸真旅程
  const created = await ctx.repo.createUserWithPassword("Victim", VICTIM_EMAIL, VICTIM_PASSWORD);
  expect(created.ok).toBe(true);
  victimId = (created as { user: { id: string } }).user.id;
  expect(await ctx.repo.setUserEmailVerified(victimId)).toBe(true);

  // 非 admin scope 令牌（G1 全 403）与 DB admin 令牌（G3 道4：无头非 static）
  await ctx.repo.createApiToken({ name: "skel-read", tokenHash: hashToken("skel-read-token"), scopes: "read" });
  await ctx.repo.createApiToken({ name: "skel-write", tokenHash: hashToken("skel-write-token"), scopes: "write" });
  await ctx.repo.createApiToken({ name: "skel-admin", tokenHash: hashToken("skel-admin-token"), scopes: "admin" });
});

afterAll(async () => {
  if (prevAdminIds === undefined) delete process.env.NAVHUB_ADMIN_IDS;
  else process.env.NAVHUB_ADMIN_IDS = prevAdminIds;
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("G1 列表：双表并集/搜索/筛选/分页/adminSource/isSelf/无敏感键", () => {
  it("双表并集去重：legacy-only 可见、邮箱冲突以单数表为准只一行", async () => {
    const { status, body } = await listUsers(hubAs("credentials:" + OP_ID), "?limit=100");
    expect(status).toBe(200);
    expect(findRow(body, "bob@example.com")).toBeTruthy();
    const dup = (body.items as any[]).filter((r) => r.email === "dup@example.com");
    expect(dup).toHaveLength(1);
    expect(dup[0].name).toBe("单数版");
    expect(body.total).toBe(body.items.length);
  });

  it("adminSource 三态：whitelist / credential / null，且无 role/password_hash 键", async () => {
    const { status, body } = await listUsers(hubAs("credentials:" + OP_ID), "?limit=100");
    expect(status).toBe(200);
    expect(findRow(body, WL_EMAIL).adminSource).toBe("whitelist");
    expect(findRow(body, "admin@navhub.local").adminSource).toBe("credential");
    expect(findRow(body, "alice@example.com").adminSource).toBeNull();
    for (const row of body.items as any[]) {
      expect(row).not.toHaveProperty("role");
      expect(row).not.toHaveProperty("password_hash");
      expect(row).not.toHaveProperty("passwordHash");
    }
  });

  it("isSelf 真假两例 + github: 异形态操作者仍判 self（别名集交集）", async () => {
    const asCred = await listUsers(hubAs("credentials:" + OP_ID), "?limit=100");
    expect(findRow(asCred.body, WL_EMAIL).isSelf).toBe(true);
    expect(findRow(asCred.body, "alice@example.com").isSelf).toBe(false);
    const asGithub = await listUsers(hubAs("github:" + OP_ID), "?limit=100");
    expect(findRow(asGithub.body, WL_EMAIL).isSelf).toBe(true);
  });

  it("搜索 q 按邮箱/名称命中、分页 limit/offset 生效", async () => {
    const hit = await listUsers(hubAs("credentials:" + OP_ID), "?q=findme");
    expect(hit.status).toBe(200);
    expect(hit.body.items).toHaveLength(1);
    expect(hit.body.items[0].email).toBe("findme@example.com");
    const page1 = await listUsers(hubAs("credentials:" + OP_ID), "?limit=2&offset=0");
    const page2 = await listUsers(hubAs("credentials:" + OP_ID), "?limit=2&offset=2");
    expect(page1.body.items).toHaveLength(2);
    expect(page2.body.items).toHaveLength(2);
    expect(page1.body.total).toBeGreaterThan(4);
    const ids1 = new Set(page1.body.items.map((r: any) => r.id));
    expect(page2.body.items.some((r: any) => ids1.has(r.id))).toBe(false);
  });

  it("非 admin scope 全 403（read/write 令牌），匿名 401", async () => {
    for (const token of ["skel-read-token", "skel-write-token"]) {
      const headers = { authorization: "Bearer " + token };
      expect((await listUsers(headers)).status).toBe(403);
      expect((await disable(headers, "alice-uuid")).status).toBe(403);
      expect((await enable(headers, "alice-uuid")).status).toBe(403);
    }
    expect((await listUsers({})).status).toBe(401);
  });
});

describe("G2 三闸：禁用即断会话/断新登录/断 sync，启用恢复且旧会话不复活", () => {
  const signIn = () =>
    app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { "content-type": "application/json" },
      payload: { email: VICTIM_EMAIL, password: VICTIM_PASSWORD },
    });
  const sessionCheck = (sid: string) =>
    app.inject({
      method: "POST",
      url: "/api/me/sessions/check",
      headers: signed("credentials:" + victimId),
      payload: { sid, issuedAt: Date.now() - 60_000 },
    });

  it("禁用前可登录；disable 后 sessions/check revoked、新登录拒、users/sync 拒", async () => {
    expect((await signIn()).statusCode).toBe(200);
    expect((await sessionCheck("skel-sid-before-1")).json().revoked).toBe(false);

    const dis = await disable(hubAs("credentials:" + OP_ID), victimId, "骨架测试禁用");
    expect(dis.status).toBe(200);
    expect(dis.body.changed).toBe(true);
    expect(dis.body.disabledAt).toBeGreaterThan(0);

    // 闸①：存量会话下一请求即 revoked（独立于 issuedAt，issuedAt 在禁用前亦拒）
    expect((await sessionCheck("skel-sid-before-1")).json().revoked).toBe(true);
    // 闸②：better-auth 新登录拒（邮箱链；OAuth 链共用 session.create.before 钩子，见闸③ sync 面）
    expect((await signIn()).statusCode).not.toBe(200);
    // 闸③：users/sync（OAuth 同步面）拒
    const sync = await app.inject({
      method: "POST",
      url: "/api/users/sync",
      headers: { ...staticOnly, ...signed("github:" + victimId) },
      payload: { provider: "github", providerId: victimId, username: "Victim", email: VICTIM_EMAIL },
    });
    expect(sync.statusCode).toBe(403);
  });

  it("幂等：重复 disable changed=false；status 筛选只见禁用者", async () => {
    const again = await disable(hubAs("credentials:" + OP_ID), "credentials:" + victimId);
    expect(again.status).toBe(200);
    expect(again.body.changed).toBe(false);
    const disabled = await listUsers(hubAs("credentials:" + OP_ID), "?status=disabled&limit=100");
    expect(findRow(disabled.body, VICTIM_EMAIL)).toBeTruthy();
    expect(findRow(disabled.body, "alice@example.com")).toBeFalsy();
    const active = await listUsers(hubAs("credentials:" + OP_ID), "?status=active&limit=100");
    expect(findRow(active.body, VICTIM_EMAIL)).toBeFalsy();
  });

  it("审计行存在（admin.user.disable，邮箱脱敏）", async () => {
    const rows = await ctx.repo.raw(
      "SELECT action, target, diff FROM audit_logs WHERE action = 'admin.user.disable'",
    );
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(rows)).not.toContain(VICTIM_EMAIL);
  });

  it("enable 后可重新登录、旧会话不恢复；重复 enable changed=false", async () => {
    const en = await enable(hubAs("credentials:" + OP_ID), victimId);
    expect(en.status).toBe(200);
    expect(en.body.changed).toBe(true);
    expect((await signIn()).statusCode).toBe(200);
    // 旧 sid 已被吊销墓碑覆盖：启用不复活旧会话
    expect((await sessionCheck("skel-sid-before-1")).json().revoked).toBe(true);
    const again = await enable(hubAs("credentials:" + OP_ID), victimId);
    expect(again.body.changed).toBe(false);
  });

  it("auditStrict 失败注入：审计写失败则状态不落（同事务原子）", async () => {
    await ctx.repo.run(
      "CREATE TRIGGER skel_audit_fail BEFORE INSERT ON audit_logs WHEN NEW.action LIKE 'admin.user.%' " +
        "BEGIN SELECT RAISE(ABORT, 'skel audit injection'); END",
    );
    try {
      const dis = await disable(hubAs("credentials:" + OP_ID), "alice-uuid", "注入测试");
      expect(dis.status).toBeGreaterThanOrEqual(500);
    } finally {
      await ctx.repo.run("DROP TRIGGER IF EXISTS skel_audit_fail");
    }
    const { body } = await listUsers(hubAs("credentials:" + OP_ID), "?q=alice@example.com");
    expect(findRow(body, "alice@example.com").disabledAt).toBeNull();
  });

  it("合并绕过禁用被挡：任一侧禁用 → 合并后目标禁用", async () => {
    const dis = await disable(hubAs("credentials:" + OP_ID), "merge-src-uuid", "合并前禁用");
    expect(dis.body.changed).toBe(true);
    await ctx.repo.mergeIdentity("credentials:merge-src-uuid", "credentials:merge-dst-uuid");
    const { body } = await listUsers(hubAs("credentials:" + OP_ID), "?status=disabled&limit=100");
    expect(findRow(body, "merge-dst@example.com")).toBeTruthy();
  });
});

describe("G3 防锁四道：自禁用异形态/配置管理员/身份头/static 两路", () => {
  it("自禁用异形态三例全 403（credentials:↔裸、github:<uuid> vs 裸/credentials）", async () => {
    expect((await disable(hubAs("credentials:alice-uuid"), "alice-uuid")).status).toBe(403);
    expect((await disable(hubAs("alice-uuid"), "credentials:alice-uuid")).status).toBe(403);
    expect((await disable(hubAs("github:alice-uuid"), "alice-uuid")).status).toBe(403);
    expect((await disable(hubAs("github:alice-uuid"), "credentials:alice-uuid")).status).toBe(403);
  });

  it("白名单/凭证管理员目标恒 403（注入 config 白名单；static 破窗亦受道2）", async () => {
    expect((await disable(hubAs("credentials:alice-uuid"), OP_ID)).status).toBe(403);
    expect((await disable(hubAs("credentials:alice-uuid"), "admin")).status).toBe(403);
    expect((await disable(staticOnly, OP_ID)).status).toBe(403);
    expect((await disable(staticOnly, "credentials:admin")).status).toBe(403);
  });

  it("身份头缺失（DB admin 令牌无头，道4）403；伪造签名被拒", async () => {
    const dbAdmin = { authorization: "Bearer skel-admin-token" };
    expect((await disable(dbAdmin, "search-uuid")).status).toBe(403);
    const forged = {
      authorization: "Bearer skel-admin-token",
      "x-navhub-user-id": "credentials:alice-uuid",
      "x-navhub-identity-signature": "0".repeat(64),
    };
    expect([401, 403]).toContain((await disable(forged, "search-uuid")).status);
  });

  it("直连 static 无头破窗禁普通用户成功；hub 带头 static 自禁用 403", async () => {
    const dis = await disable(staticOnly, "search-uuid", "破窗测试");
    expect(dis.status).toBe(200);
    expect(dis.body.changed).toBe(true);
    expect((await enable(staticOnly, "search-uuid")).body.changed).toBe(true);
    expect((await disable(hubAs("credentials:search-uuid"), "search-uuid")).status).toBe(403);
  });
});

describe("G8 策略表与响应契约登记", () => {
  it("hub-route-policy 生成物含三路由且 scope=admin", () => {
    const text = readFileSync(
      join(process.cwd(), "apps/web-overlay/src/lib/hub-route-policy.generated.ts"),
      "utf8",
    );
    const entries = new Map<string, string>();
    for (const m of text.matchAll(/\{ method: "([^"]+)", path: "([^"]+)", scope: "([^"]+)" \}/g)) {
      entries.set(`${m[1]} ${m[2]}`, m[3]!);
    }
    expect(entries.get("GET /api/admin/users")).toBe("admin");
    expect(entries.get("POST /api/admin/users/:id/disable")).toBe("admin");
    expect(entries.get("POST /api/admin/users/:id/enable")).toBe("admin");
  });

  it("unbound 豁免不增行：两 fixture 均无 admin/users 条目（响应须绑 schema）", () => {
    for (const name of ["unbound-read-routes.txt", "unbound-write-routes.txt"]) {
      const text = readFileSync(join(process.cwd(), "apps/api/test/fixtures", name), "utf8");
      expect(text).not.toContain("/api/admin/users");
    }
  });
});
