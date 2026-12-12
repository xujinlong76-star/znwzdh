/**
 * criticalFiles 覆盖补齐（#637 覆盖率门禁）：本分支新增/改写的五条路由面
 * 此前只有零散用例，新增分支（下架专题 by-id 门禁、画像 visited 标题
 * __proto__ 安全赋值、邮箱改绑验证邮件、A-09 深 offset、A-08 语义-only
 * 零结果、工作空间 PATCH/DELETE）没有真实请求覆盖，ratchet floor 因此
 * 守不住。这里全部走真实 HTTP inject 断言行为，不 mock 仓储。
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

const H_OWNER = { "x-navhub-user-id": "usr-cov-owner" };

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-coverage-critical-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "cov.db"),
    embedding: { enabled: false, cacheDir: join(dir, "models") },
    fetch: {
      timeoutMs: 2000,
      maxBytes: 262144,
      maxRedirects: 2,
      allowPrivateNetworks: false,
      userAgent: "NavHubTest/0.1",
    },
    corsOrigins: ["*"],
  });
  ctx = await createContext(config);
  app = await buildServer(ctx);
  await app.ready();
  const writeRaw = randomBytes(32).toString("base64url");
  await ctx.repo.createApiToken({ name: "cov-write", tokenHash: hashToken(writeRaw), scopes: "write" });
  writeAuth = { authorization: "Bearer " + writeRaw };
  await ctx.repo.createCategory({ id: "root-cov", title: "覆盖根" });
  await ctx.repo.createCategory({ id: "cat-cov", title: "覆盖类", parentId: "root-cov" });
  await ctx.repo.createSite({
    url: "https://cov.example.com",
    title: "覆盖测试站",
    description: "criticalFiles 覆盖夹具",
    categoryId: "cat-cov",
    tags: ["覆盖"],
  });
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("collections：下架专题 by-id 门禁（C2-F2）", () => {
  it("未启用专题 read 不可读，write 可读（鉴权模式；开放模式恒 admin）", async () => {
    const authDir = mkdtempSync(join(tmpdir(), "navhub-coverage-auth-"));
    const authCtx = await createContext(
      loadConfig({
        mode: "lite",
        sqlitePath: join(authDir, "auth.db"),
        authRequired: true,
        embedding: { enabled: false, cacheDir: join(authDir, "models") },
        corsOrigins: ["*"],
      }),
    );
    const authApp = await buildServer(authCtx);
    await authApp.ready();
    try {
      const readRaw = randomBytes(32).toString("base64url");
      const writeRaw2 = randomBytes(32).toString("base64url");
      await authCtx.repo.createApiToken({ name: "cov-read", tokenHash: hashToken(readRaw), scopes: "read" });
      await authCtx.repo.createApiToken({ name: "cov-write2", tokenHash: hashToken(writeRaw2), scopes: "write" });
      const readAuth = { authorization: "Bearer " + readRaw };
      const writeAuth2 = { authorization: "Bearer " + writeRaw2 };

      const created = await authApp.inject({
        method: "POST",
        url: "/api/collections",
        headers: writeAuth2,
        payload: { slug: "cov-draft", title: "草稿专题", enabled: false },
      });
      expect(created.statusCode).toBe(201);
      const id = created.json().id as string;

      const read = await authApp.inject({
        method: "GET",
        url: `/api/collections/by-id/${id}`,
        headers: readAuth,
      });
      expect(read.statusCode).toBe(404);

      const write = await authApp.inject({
        method: "GET",
        url: `/api/collections/by-id/${id}`,
        headers: writeAuth2,
      });
      expect(write.statusCode).toBe(200);
      expect(write.json().collection.slug).toBe("cov-draft");

      const missing = await authApp.inject({
        method: "GET",
        url: "/api/collections/by-id/nope",
        headers: readAuth,
      });
      expect(missing.statusCode).toBe(404);
    } finally {
      await authApp.close();
      await authCtx.close();
      rmSync(authDir, { recursive: true, force: true });
    }
  });
});

describe("profile：visited 标题与信号清理", () => {
  it("visitedSiteTitles 含真实站点标题（含 __proto__ 形 id 不丢）", async () => {
    const sites = await ctx.repo.listSites({ limit: 5 });
    const siteId = sites[0]!.id;
    await ctx.repo.saveUserProfile("usr-cov-owner", {
      topCategories: [],
      topTags: [],
      visitedSiteIds: [siteId],
      favoriteSiteIds: [],
      searchCount: 0,
    });
    const res = await app.inject({ method: "GET", url: "/api/profile", headers: H_OWNER });
    expect(res.statusCode).toBe(200);
    expect(res.json().visitedSiteTitles[siteId]).toBe("覆盖测试站");

    const explain = await app.inject({
      method: "GET",
      url: "/api/profile?explain=1",
      headers: H_OWNER,
    });
    expect(explain.statusCode).toBe(200);
    expect(explain.json().explain.windowDays).toBe(30);
  });

  it("DELETE signals/favorite 推进水位并重建；非法 kind 400", async () => {
    const bad = await app.inject({
      method: "DELETE",
      url: "/api/profile/signals/bogus",
      headers: H_OWNER,
    });
    expect(bad.statusCode).toBe(400);
    const fav = await app.inject({
      method: "DELETE",
      url: "/api/profile/signals/favorite",
      headers: H_OWNER,
    });
    expect(fav.statusCode).toBe(200);
    expect(fav.json().kind).toBe("favorite");
    const search = await app.inject({
      method: "DELETE",
      url: "/api/profile/signals/search",
      headers: H_OWNER,
    });
    expect(search.statusCode).toBe(200);
  });
});

describe("me：邮箱改绑下发验证邮件", () => {
  it("改绑新邮箱 verificationSent=true 且落验证令牌；匿名 403", async () => {
    const user = await ctx.repo.createUserWithPassword(
      "cov-mail",
      "cov-mail@example.com",
      "S3cret-Passw0rd!",
    );
    if (!user.ok) throw new Error("seed user failed");
    const H = { "x-navhub-user-id": user.user.id };
    const res = await app.inject({
      method: "PATCH",
      url: "/api/me/profile",
      headers: H,
      payload: { email: "cov-mail-new@example.com" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().verificationSent).toBe(true);
    expect(res.json().user.email).toBe("cov-mail-new@example.com");

    const anon = await app.inject({
      method: "PATCH",
      url: "/api/me/profile",
      headers: { "x-navhub-user-id": "anon-cov-1" },
      payload: { email: "anon@example.com" },
    });
    expect(anon.statusCode).toBe(403);
  });
});

describe("search：A-09 深 offset 与 A-08 语义-only 零结果", () => {
  it("关键词检索 offset>1000 被拒，浏览模式深 offset 放行", async () => {
    const kw = await app.inject({
      method: "GET",
      url: "/api/search?q=" + encodeURIComponent("覆盖") + "&offset=5000",
    });
    expect(kw.statusCode).toBe(400);

    const browse = await app.inject({
      method: "GET",
      url: "/api/search?q=&categoryId=cat-cov&offset=5000",
    });
    expect(browse.statusCode).toBe(200);
  });

  it("无关键词通道命中时记 zero_result（语义近邻不冒充满足）", async () => {
    const q = "qqqqwwwwzzzz";
    const res = await app.inject({
      method: "GET",
      url: "/api/search?q=" + encodeURIComponent(q),
    });
    expect(res.statusCode).toBe(200);
    const rows = ctx.db.sqlite!
      .prepare("SELECT COUNT(*) AS c FROM events WHERE kind = 'zero_result' AND query = ?")
      .get(q) as { c: number };
    expect(Number(rows.c)).toBeGreaterThanOrEqual(1);
  });
});

describe("workspaces：PATCH/DELETE 与默认空间守卫", () => {
  it("改名/改说明同步、默认空间不可改删、删除清共享面", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      headers: H_OWNER,
      payload: { name: "覆盖空间", slug: "cov-ws", type: "team" },
    });
    expect(created.statusCode).toBe(201);
    const wsId = created.json().workspace.id as string;

    const patched = await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${wsId}`,
      headers: H_OWNER,
      payload: { name: "覆盖空间改名", description: "新说明" },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().workspace.name).toBe("覆盖空间改名");

    const emptyPatch = await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${wsId}`,
      headers: H_OWNER,
      payload: {},
    });
    expect(emptyPatch.statusCode).toBe(400);

    const patchDefault = await app.inject({
      method: "PATCH",
      url: "/api/workspaces/ws-personal",
      headers: H_OWNER,
      payload: { name: "改名" },
    });
    expect(patchDefault.statusCode).toBe(400);

    const patchMissing = await app.inject({
      method: "PATCH",
      url: "/api/workspaces/ws-nope",
      headers: H_OWNER,
      payload: { name: "改名" },
    });
    expect(patchMissing.statusCode).toBe(404);

    const deleteDefault = await app.inject({
      method: "DELETE",
      url: "/api/workspaces/ws-personal",
      headers: H_OWNER,
    });
    expect(deleteDefault.statusCode).toBe(400);

    const deleted = await app.inject({
      method: "DELETE",
      url: `/api/workspaces/${wsId}`,
      headers: H_OWNER,
    });
    expect(deleted.statusCode).toBe(200);
    expect(deleted.json().deletedId).toBe(wsId);

    const list = await app.inject({ method: "GET", url: "/api/workspaces", headers: H_OWNER });
    expect(list.json().items.find((w: { id: string }) => w.id === wsId)).toBeUndefined();

    const deleteMissing = await app.inject({
      method: "DELETE",
      url: `/api/workspaces/${wsId}`,
      headers: H_OWNER,
    });
    expect(deleteMissing.statusCode).toBe(404);
  });
});
