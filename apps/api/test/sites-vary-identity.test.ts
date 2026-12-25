/**
 * /api/sites 身份串缓存守卫（W920 / W887）：
 *
 * `/api/sites` 声明 `cache: { maxAge: 60, etag: true }`，响应随 `canSeeUnpublishedSites`
 * （即 req.auth / Authorization / Cookie / 身份头）变化，但此前没有 `Vary`。
 * 浏览器私有缓存按 URL 复用 60s：同机「登录编辑 / 匿名」切换会在窗口内串到
 * pending/archived 站点列表（server.ts:646-657 明示的串身份风险）。
 *
 * 本守卫把「响应随身份变化 ⇒ Vary 必须覆盖 SEARCH_VARY 同口径 4 个身份头」
 * 钉成回归契约：Vary 必须声明 x-navhub-anon-id / x-navhub-user-id /
 * authorization / cookie，且累加保留 Origin / Accept-Encoding。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { hashToken } from "../src/auth.ts";

const ADMIN = "sites-vary-admin-token";
const READER = "sites-vary-reader-token";
/** 与 apps/api/src/routes/search.ts:26 SEARCH_VARY 同口径。 */
const SEARCH_VARY_HEADERS = ["x-navhub-anon-id", "x-navhub-user-id", "authorization", "cookie"];

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

function varySet(res: { headers: Record<string, unknown> }): Set<string> {
  const raw = res.headers.vary;
  return new Set(
    String(raw ?? "")
      .split(",")
      .map((v) => v.trim().toLowerCase())
      .filter(Boolean),
  );
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-sites-vary-"));
  ctx = await createContext(
    loadConfig({
      mode: "lite",
      sqlitePath: join(dir, "api.db"),
      authRequired: true,
      adminToken: ADMIN,
      embedding: { enabled: false },
    }),
  );
  app = await buildServer(ctx);
  await ctx.repo.createApiToken({ name: "read fixture", tokenHash: hashToken(READER), scopes: "read" });
  const cat = await ctx.repo.createCategory({ title: "Vary 守卫测试分类" });
  await ctx.repo.createSite({
    url: "https://sites-vary-active.example.com", title: "已发布站点", categoryId: cat.id,
    status: "active", enabled: true,
  });
  await ctx.repo.createSite({
    url: "https://sites-vary-pending.example.com", title: "待审站点", categoryId: cat.id,
    status: "pending", enabled: true,
  });
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("/api/sites 身份差异必须声明 Vary", () => {
  it("read 令牌 / admin 令牌响应确实不同（未发布站点仅 admin 可见）", async () => {
    const res = await Promise.all([
      app.inject({ method: "GET", url: "/api/sites", headers: { authorization: "Bearer " + READER } }),
      app.inject({ method: "GET", url: "/api/sites", headers: { authorization: "Bearer " + ADMIN } }),
    ]);
    expect(res[0].statusCode).toBe(200);
    expect(res[1].statusCode).toBe(200);
    expect(res[0].json().map((s: { title: string }) => s.title)).toEqual(["已发布站点"]);
    expect(res[1].json().map((s: { title: string }) => s.title)).toEqual(
      expect.arrayContaining(["已发布站点", "待审站点"]),
    );
    expect(res[0].headers.etag).not.toBe(res[1].headers.etag);
  });

  it("Vary 覆盖 SEARCH_VARY 同口径 4 个身份头，且累加保留 Origin", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/sites",
      headers: {
        authorization: "Bearer " + READER,
        origin: "https://www.58q8.com",
        "accept-encoding": "gzip",
      },
    });
    expect(res.statusCode).toBe(200);
    expect(String(res.headers["cache-control"])).toContain("private");
    expect(res.headers.etag).toBeTruthy();
    const vary = varySet(res);
    for (const h of SEARCH_VARY_HEADERS) {
      expect(vary.has(h), `Vary 必须包含 ${h}，实际=${[...vary].join(", ")}`).toBe(true);
    }
    // onSend 累加而非覆盖：CORS 的 Origin 必须保留（Accept-Encoding 由压缩层在真正压缩时追加，见 http-compression.ts:129）
    expect(vary.has("origin")).toBe(true);
  });

  it("同 URL 不同身份头均声明 Vary 拆分缓存键；响应体变化时 ETag 不同", async () => {
    const url = "/api/sites";
    const auth = { authorization: "Bearer " + READER };
    const anon = await app.inject({ method: "GET", url, headers: { ...auth, "x-navhub-anon-id": "visitor-a" } });
    const user = await app.inject({ method: "GET", url, headers: { ...auth, "x-navhub-user-id": "user-b" } });
    const cookie = await app.inject({ method: "GET", url, headers: { ...auth, cookie: "session=editor" } });
    expect(anon.statusCode).toBe(200);
    expect(user.statusCode).toBe(200);
    expect(cookie.statusCode).toBe(200);
    for (const res of [anon, user, cookie]) {
      expect(varySet(res).has("x-navhub-anon-id")).toBe(true);
      expect(varySet(res).has("x-navhub-user-id")).toBe(true);
      expect(varySet(res).has("authorization")).toBe(true);
      expect(varySet(res).has("cookie")).toBe(true);
      expect(res.headers.etag).toBeTruthy();
    }
    const admin = await app.inject({ method: "GET", url, headers: { authorization: "Bearer " + ADMIN } });
    expect(admin.headers.etag).not.toBe(anon.headers.etag);
  });
});
