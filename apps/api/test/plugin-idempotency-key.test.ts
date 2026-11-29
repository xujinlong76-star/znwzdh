/**
 * 插件写端点客户端幂等键（Idempotency-Key 请求头）。
 *
 * R12 复现（基底行为）：同一写请求重放两次会重复落库——
 *   - POST /api/plugins（发布提交）：每次 INSERT 一个新插件行（slug 自动加后缀）；
 *   - POST /api/plugins/:slug/reviews（评价提交）：评价行本身是 upsert，
 *     但每次重放都多写一条 audit_logs（plugin.review.submit）；
 *   - POST /api/plugins/:slug/versions（版本创建）：原位 UPDATE，但每次重放
 *     都多写一条 audit_logs（plugin.version.submit）；
 *   - POST /api/plugins/:slug/install（安装）：安装行是 upsert 且 install_count
 *     有首装保护，但每次重放都多写一条 audit_logs（plugin.install）。
 *
 * 契约（实现后应全部通过）：
 *   - 同键 + 同请求体重放 → 返回首次响应（状态码与 body 一致），不重复落库；
 *   - 异键 → 新操作；缺键 → 正常执行（无幂等保护）；
 *   - 同键 + 不同请求体 → 409；
 *   - 键过期 → 视作新操作；跨用户同键隔离；超长键 → 400。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { signIdentity } from "../src/identity-signature.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

const BOOTSTRAP = "hs-bootstrap-token-please-rotate";
const SECRET = "hs-identity-secret-please-rotate";
const ADMIN_STATIC = "hs-admin-static-please-rotate";

const OWNER = "anon-owner-idem";
const REVIEWER = "anon-reviewer-idem";
const SLUG = "idem-pack";

function themePack(name: string, version = "1.0.0") {
  return {
    manifestVersion: 1,
    kind: "theme",
    name,
    description: `幂等键夹具 ${name}`,
    icon: "⭐",
    author: "幂等复现",
    license: "MIT",
    version,
    tags: ["主题"],
    payload: { tokens: { background: "#222222", foreground: "#dddddd" } },
  };
}

function signedHeaders(identity: string, extra: Record<string, string> = {}) {
  return {
    "x-navhub-anon-id": identity,
    "x-navhub-identity-signature": signIdentity(SECRET, identity),
    ...extra,
  };
}

async function countPluginsByName(name: string): Promise<number> {
  const rows = await ctx.repo.raw("SELECT COUNT(*) AS cnt FROM plugins WHERE name = ?", [name]);
  return Number(rows[0]?.cnt ?? 0);
}

async function countAudit(action: string): Promise<number> {
  const rows = await ctx.repo.raw("SELECT COUNT(*) AS cnt FROM audit_logs WHERE action = ?", [action]);
  return Number(rows[0]?.cnt ?? 0);
}

async function publish(name: string, identity: string, key?: string, version = "1.0.0") {
  return app.inject({
    method: "POST",
    url: "/api/plugins",
    headers: signedHeaders(identity, key ? { "idempotency-key": key } : {}),
    payload: themePack(name, version),
  });
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-plugin-idempotency-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "idempotency.db"),
    authRequired: true,
    bootstrapToken: BOOTSTRAP,
    adminToken: ADMIN_STATIC,
    identitySecret: SECRET,
    embedding: { model: "none", endpoint: "", dtype: "q8", dim: 512, cacheDir: join(dir, "models"), enabled: false },
    llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
    fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubIdempotencyTest/0.1" },
    corsOrigins: ["*"],
  } as never);
  ctx = await createContext(config);
  app = await buildServer(ctx);
  await app.ready();

  await ctx.repo.createPlugin(
    {
      manifest: themePack("幂等安装评价包") as never,
      author: "幂等复现",
      authorKind: "identity",
      ownerIdentity: OWNER,
      source: "user",
      status: "published",
      slug: SLUG,
    },
    { actor: OWNER, actorKind: "identity" },
  );
  await ctx.repo.installPlugin(SLUG, REVIEWER, { actor: REVIEWER, actorKind: "identity" });
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("R12 缺口复现：无幂等键时重放会重复落库", () => {
  it("发布提交重放两次 → 落库两个插件行", async () => {
    const name = "幂等复现-发布";
    const first = await publish(name, OWNER);
    expect(first.statusCode).toBe(201);
    const second = await publish(name, OWNER);
    expect(second.statusCode).toBe(201);
    expect(await countPluginsByName(name)).toBe(2);
  });

  it("评价提交重放两次 → 评价行 1 条但 audit 多写一条", async () => {
    const before = await countAudit("plugin.review.submit");
    const url = `/api/plugins/${SLUG}/reviews`;
    const first = await app.inject({
      method: "POST",
      url,
      headers: signedHeaders(REVIEWER),
      payload: { rating: 5, content: "幂等复现评价" },
    });
    expect(first.statusCode).toBe(201);
    const second = await app.inject({
      method: "POST",
      url,
      headers: signedHeaders(REVIEWER),
      payload: { rating: 5, content: "幂等复现评价" },
    });
    expect(second.statusCode).toBe(201);
    const pluginId = (await ctx.repo.getPluginBySlug(SLUG))!.id;
    const rows = await ctx.repo.raw(
      "SELECT COUNT(*) AS cnt FROM plugin_reviews WHERE plugin_id = ? AND identity = ?",
      [pluginId, REVIEWER],
    );
    expect(Number(rows[0]?.cnt ?? 0)).toBe(1);
    expect((await countAudit("plugin.review.submit")) - before).toBe(2);
  });

  it("版本提交重放两次 → audit 多写一条", async () => {
    const name = "幂等复现-版本";
    const created = await publish(name, OWNER);
    expect(created.statusCode).toBe(201);
    const slug = (JSON.parse(created.body) as { slug: string }).slug;
    const before = await countAudit("plugin.version.submit");
    const url = `/api/plugins/${slug}/versions`;
    const body = themePack(name, "1.1.0");
    const first = await app.inject({ method: "POST", url, headers: signedHeaders(OWNER), payload: body });
    expect(first.statusCode).toBe(202);
    const second = await app.inject({ method: "POST", url, headers: signedHeaders(OWNER), payload: body });
    expect(second.statusCode).toBe(202);
    expect((await countAudit("plugin.version.submit")) - before).toBe(2);
  });

  it("安装重放两次 → audit 多写一条", async () => {
    const before = await countAudit("plugin.install");
    const url = `/api/plugins/${SLUG}/install`;
    const first = await app.inject({
      method: "POST",
      url,
      headers: signedHeaders(REVIEWER),
      payload: { acknowledgeConflicts: true },
    });
    expect(first.statusCode).toBe(200);
    const second = await app.inject({
      method: "POST",
      url,
      headers: signedHeaders(REVIEWER),
      payload: { acknowledgeConflicts: true },
    });
    expect(second.statusCode).toBe(200);
    expect((await countAudit("plugin.install")) - before).toBe(2);
  });
});

describe("幂等键契约", () => {
  it("同键重放发布提交 → 只落库一行，第二次响应与首次一致", async () => {
    const name = "幂等契约-发布同键";
    const key = "idem-publish-same-001";
    const first = await publish(name, OWNER, key);
    expect(first.statusCode).toBe(201);
    const second = await publish(name, OWNER, key);
    expect(second.statusCode).toBe(201);
    expect(second.body).toBe(first.body);
    expect(await countPluginsByName(name)).toBe(1);
  });

  it("同键重放评价提交 → audit 只多一条，第二次响应与首次一致", async () => {
    const before = await countAudit("plugin.review.submit");
    const url = `/api/plugins/${SLUG}/reviews`;
    const key = "idem-review-same-001";
    const payload = { rating: 4, content: "幂等契约评价" };
    const first = await app.inject({
      method: "POST",
      url,
      headers: signedHeaders(REVIEWER, { "idempotency-key": key }),
      payload,
    });
    expect(first.statusCode).toBe(201);
    const second = await app.inject({
      method: "POST",
      url,
      headers: signedHeaders(REVIEWER, { "idempotency-key": key }),
      payload,
    });
    expect(second.statusCode).toBe(201);
    expect(second.body).toBe(first.body);
    expect((await countAudit("plugin.review.submit")) - before).toBe(1);
  });

  it("同键重放版本提交 → audit 只多一条，第二次响应与首次一致", async () => {
    const name = "幂等契约-版本同键";
    const created = await publish(name, OWNER);
    expect(created.statusCode).toBe(201);
    const slug = (JSON.parse(created.body) as { slug: string }).slug;
    const before = await countAudit("plugin.version.submit");
    const url = `/api/plugins/${slug}/versions`;
    const key = "idem-version-same-001";
    const body = themePack(name, "1.1.0");
    const first = await app.inject({
      method: "POST",
      url,
      headers: signedHeaders(OWNER, { "idempotency-key": key }),
      payload: body,
    });
    expect(first.statusCode).toBe(202);
    const second = await app.inject({
      method: "POST",
      url,
      headers: signedHeaders(OWNER, { "idempotency-key": key }),
      payload: body,
    });
    expect(second.statusCode).toBe(202);
    expect(second.body).toBe(first.body);
    expect((await countAudit("plugin.version.submit")) - before).toBe(1);
  });

  it("同键重放安装 → audit 只多一条，第二次响应与首次一致", async () => {
    const before = await countAudit("plugin.install");
    const url = `/api/plugins/${SLUG}/install`;
    const key = "idem-install-same-001";
    const payload = { acknowledgeConflicts: true };
    const first = await app.inject({
      method: "POST",
      url,
      headers: signedHeaders(REVIEWER, { "idempotency-key": key }),
      payload,
    });
    expect(first.statusCode).toBe(200);
    const second = await app.inject({
      method: "POST",
      url,
      headers: signedHeaders(REVIEWER, { "idempotency-key": key }),
      payload,
    });
    expect(second.statusCode).toBe(200);
    expect(second.body).toBe(first.body);
    expect((await countAudit("plugin.install")) - before).toBe(1);
  });

  it("异键 → 新操作：发布两次落库两行", async () => {
    const name = "幂等契约-发布异键";
    const first = await publish(name, OWNER, "idem-publish-diff-001");
    expect(first.statusCode).toBe(201);
    const second = await publish(name, OWNER, "idem-publish-diff-002");
    expect(second.statusCode).toBe(201);
    expect(await countPluginsByName(name)).toBe(2);
  });

  it("缺键 → 正常执行：发布两次落库两行", async () => {
    const name = "幂等契约-发布缺键";
    const first = await publish(name, OWNER);
    expect(first.statusCode).toBe(201);
    const second = await publish(name, OWNER);
    expect(second.statusCode).toBe(201);
    expect(await countPluginsByName(name)).toBe(2);
  });

  it("同键 + 不同请求体 → 409，且不落新行", async () => {
    const name = "幂等契约-同键异体";
    const key = "idem-publish-conflict-001";
    const first = await publish(name, OWNER, key, "1.0.0");
    expect(first.statusCode).toBe(201);
    const second = await publish(name, OWNER, key, "1.0.1");
    expect(second.statusCode).toBe(409);
    expect(await countPluginsByName(name)).toBe(1);
  });

  it("超长键 → 400，且不落库", async () => {
    const name = "幂等契约-超长键";
    const res = await publish(name, OWNER, "k".repeat(129));
    expect(res.statusCode).toBe(400);
    expect(await countPluginsByName(name)).toBe(0);
  });

  it("跨用户隔离：同一键、不同用户 → 各自落库一行", async () => {
    const name = "幂等契约-跨用户";
    const key = "idem-shared-key-001";
    const first = await publish(name, OWNER, key);
    expect(first.statusCode).toBe(201);
    const other = "anon-other-idem";
    const second = await publish(name, other, key);
    expect(second.statusCode).toBe(201);
    expect(await countPluginsByName(name)).toBe(2);
  });

  it("键过期 → 视作新操作：发布两次落库两行", async () => {
    const name = "幂等契约-键过期";
    const key = "idem-publish-expired-001";
    const first = await publish(name, OWNER, key);
    expect(first.statusCode).toBe(201);
    const slug = (JSON.parse(first.body) as { slug: string }).slug;
    // 直接把该键已存信封的 expiresAt 改到过去，模拟 TTL 到期
    // （按信封内 body.slug 精确定位本测试的键，不碰其他测试的键）
    const rows = await ctx.repo.raw("SELECT key, response FROM idempotency", []);
    const row = rows.find((r) => {
      try {
        const env = JSON.parse(String(r.response));
        return env && typeof env === "object" && env.body && env.body.slug === slug;
      } catch {
        return false;
      }
    });
    expect(row).toBeDefined();
    const envelope = JSON.parse(String(row!.response));
    envelope.expiresAt = Date.now() - 1000;
    await ctx.repo.run("UPDATE idempotency SET response = ? WHERE key = ?", [
      JSON.stringify(envelope),
      String(row!.key),
    ]);
    const second = await publish(name, OWNER, key);
    expect(second.statusCode).toBe(201);
    expect(await countPluginsByName(name)).toBe(2);
  });
});
