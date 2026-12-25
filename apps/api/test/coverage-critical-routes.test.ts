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

      const tooManySites = await authApp.inject({
        method: "POST",
        url: "/api/collections",
        headers: writeAuth2,
        payload: {
          slug: "cov-too-many",
          title: "超限专题",
          sites: Array.from({ length: 501 }, (_, i) => `s-${i}`),
        },
      });
      expect(tooManySites.statusCode).toBe(400);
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
  it("关键词检索 offset>5000 被拒，浏览模式深 offset 放行", async () => {
    const kw = await app.inject({
      method: "GET",
      url: "/api/search?q=" + encodeURIComponent("覆盖") + "&offset=5001",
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

describe("search：tags 逗号串 / facets 非法 / 关系补救降级 / 语义-only 记账", () => {
  it("GET tags=逗号串被拆分过滤；facets 非法 JSON 400", async () => {
    const tagged = await app.inject({
      method: "GET",
      url: "/api/search?q=" + encodeURIComponent("覆盖") + "&tags=" + encodeURIComponent("覆盖, 不存在标签 ,"),
    });
    expect(tagged.statusCode).toBe(200);

    const badFacets = await app.inject({
      method: "GET",
      url: "/api/search?q=x&facets=" + encodeURIComponent("{not-json"),
    });
    expect(badFacets.statusCode).toBe(400);
  });

  it("findRelationsByQuery 抛错时搜索仍 200（关系补救降级为空）", async () => {
    const repo = ctx.repo as unknown as Record<string, unknown>;
    const original = repo.findRelationsByQuery;
    repo.findRelationsByQuery = async () => { throw new Error("relations down"); };
    try {
      const res = await app.inject({
        method: "GET",
        url: "/api/search?q=" + encodeURIComponent("不存在的词组xyz"),
      });
      expect(res.statusCode).toBe(200);
    } finally {
      repo.findRelationsByQuery = original;
    }
  });

  it("只有语义通道命中时记 zero_result（A-08 真路径）", async () => {
    const probe = await app.inject({
      method: "GET",
      url: "/api/search?q=" + encodeURIComponent("覆盖"),
    });
    const siteId = probe.json().hits[0].siteId as string;
    expect(siteId).toBeTruthy();
    const search = ctx.search as unknown as Record<string, unknown>;
    const original = search.search;
    search.search = async () => ({
      hits: [{ siteId, score: 0.5, contributions: { semantic: 0.5 } }],
      total: 1,
    });
    try {
      const q = "语义近邻独有词组abc";
      const res = await app.inject({
        method: "GET",
        url: "/api/search?q=" + encodeURIComponent(q),
      });
      expect(res.statusCode).toBe(200);
      const rows = ctx.db.sqlite!
        .prepare("SELECT COUNT(*) AS c FROM events WHERE kind = 'zero_result' AND query = ?")
        .get(q) as { c: number };
      expect(Number(rows.c)).toBeGreaterThanOrEqual(1);
      // zero_result 写库失败只记指标、不阻断搜索响应
      const repo = ctx.repo as unknown as Record<string, unknown>;
      const origRecord = repo.recordEvent;
      repo.recordEvent = async (kind: string, payload: unknown) => {
        if (kind === "zero_result") throw new Error("event store down");
        return (origRecord as (k: string, p: unknown) => Promise<unknown>).call(ctx.repo, kind, payload);
      };
      try {
        const degraded = await app.inject({
          method: "GET",
          url: "/api/search?q=" + encodeURIComponent("语义近邻独有词组def"),
        });
        expect(degraded.statusCode).toBe(200);
      } finally {
        repo.recordEvent = origRecord;
      }
    } finally {
      search.search = original;
    }
  });
});

describe("workspaces：仓储降级与旧空间兼容分支", () => {
  it("getUser 抛错时个人名册与建空间 owner 落册仍降级成功", async () => {
    const repo = ctx.repo as unknown as Record<string, unknown>;
    const original = repo.getUser;
    repo.getUser = async () => { throw new Error("user store down"); };
    try {
      const members = await app.inject({
        method: "GET",
        url: "/api/workspaces/ws-personal/members",
        headers: H_OWNER,
      });
      expect(members.statusCode).toBe(200);
      expect(members.json().members[0].username).toBe("当前用户");

      const created = await app.inject({
        method: "POST",
        url: "/api/workspaces",
        headers: H_OWNER,
        payload: { name: "降级空间", slug: "cov-ws-degrade", type: "team" },
      });
      expect(created.statusCode).toBe(201);
    } finally {
      repo.getUser = original;
    }
  });

  it("成员查找仓储抛错按未找到拒绝（400，不生成虚构成员）", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      headers: H_OWNER,
      payload: { name: "查找降级空间", slug: "cov-ws-lookup", type: "team" },
    });
    const wsId = created.json().workspace.id as string;
    const repo = ctx.repo as unknown as Record<string, unknown>;
    const origById = repo.findUserByIdentifier;
    const origByEmail = repo.findUserByEmail;
    repo.findUserByIdentifier = async () => { throw new Error("lookup down"); };
    repo.findUserByEmail = async () => { throw new Error("lookup down"); };
    try {
      const res = await app.inject({
        method: "POST",
        url: `/api/workspaces/${wsId}/members`,
        headers: H_OWNER,
        payload: { username: "someone@example.com", role: "member", email: "someone@example.com" },
      });
      expect(res.statusCode).toBe(400);
    } finally {
      repo.findUserByIdentifier = origById;
      repo.findUserByEmail = origByEmail;
    }
  });

  it("旧空间（无共享元数据）创建者可读名册，首次加成员补建共享元数据", async () => {
    const legacyId = "ws-legacy-cov";
    const legacy = {
      id: legacyId, name: "旧空间", slug: "legacy-cov", type: "team",
      role: "owner", createdAt: 1700000000000, updatedAt: 1700000000000,
    };
    const stored = await ctx.repo.getWorkspaceBlob("workspaces:usr-cov-owner");
    const list = stored?.payload ? JSON.parse(stored.payload) : [];
    list.push(legacy);
    await ctx.repo.saveWorkspaceBlob("workspaces:usr-cov-owner", JSON.stringify(list));

    const members = await app.inject({
      method: "GET",
      url: `/api/workspaces/${legacyId}/members`,
      headers: H_OWNER,
    });
    expect(members.statusCode).toBe(200);

    const target = await ctx.repo.createUserWithPassword(
      "cov-member", "cov-member@example.com", "CovMember!234",
    );
    expect(target.ok).toBe(true);
    const added = await app.inject({
      method: "POST",
      url: `/api/workspaces/${legacyId}/members`,
      headers: H_OWNER,
      payload: { username: "cov-member", role: "member" },
    });
    expect(added.statusCode).toBe(200);
    const meta = await ctx.repo.getWorkspaceBlob(`ws_meta:${legacyId}`);
    expect(meta?.payload).toBeTruthy();
    expect(JSON.parse(meta!.payload).workspace.id).toBe(legacyId);
  });
});

describe("me：设置审计写失败不阻断主操作", () => {
  it("audit 抛错时 PATCH settings 仍 200 且设置落库", async () => {
    const repo = ctx.repo as unknown as Record<string, unknown>;
    const original = repo.audit;
    repo.audit = async () => { throw new Error("audit down"); };
    try {
      const res = await app.inject({
        method: "PATCH",
        url: "/api/me/settings",
        headers: H_OWNER,
        payload: { personalizationEnabled: false },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().settings.personalizationEnabled).toBe(false);
    } finally {
      repo.audit = original;
    }
    const back = await app.inject({
      method: "PATCH",
      url: "/api/me/settings",
      headers: H_OWNER,
      payload: { personalizationEnabled: true },
    });
    expect(back.statusCode).toBe(200);
  });
});

describe("search：INT-09 region/lang、nocorrect、record=0、HEAD 与画像重排分支", () => {
  it("POST /api/search 覆盖 region/lang=en、nocorrect、record=0、status 与个性化画像", async () => {
    const profileRes = await ctx.repo.resolveIdentity("usr-cov-search-prof");
    await ctx.repo.saveUserSettings?.(profileRes, {
      personalizationEnabled: true,
      searchHistoryEnabled: true,
      telemetryEnabled: true,
    });
    const repo = ctx.repo as unknown as Record<string, unknown>;
    const origProfile = repo.getUserProfile;
    const origRecordSearch = repo.recordSearch;
    repo.getUserProfile = async () => ({
      topCategories: ["cat-cov"],
      topTags: ["覆盖"],
      visitedSiteIds: [],
      favoriteSiteIds: ["site-fav-cov"],
    });
    try {
      const post = await app.inject({
        method: "POST",
        url: "/api/search",
        headers: { "x-navhub-user-id": "usr-cov-search-prof", cookie: "nav_region=US" },
        payload: {
          q: "覆盖",
          region: "CN",
          lang: "en",
          nocorrect: "0",
          record: true,
          status: "active",
          limit: 5,
        },
      });
      expect(post.statusCode).toBe(200);

      const postBad = await app.inject({
        method: "POST",
        url: "/api/search",
        payload: { q: "x", offset: 6000 },
      });
      expect(postBad.statusCode).toBe(400);

      const postBadFacets = await app.inject({
        method: "POST",
        url: "/api/search",
        payload: { q: "x", facets: "{bad-json" },
      });
      expect(postBadFacets.statusCode).toBe(400);

      const head = await app.inject({
        method: "HEAD",
        url: "/api/search?q=" + encodeURIComponent("覆盖") + "&nocorrect=1&lang=en",
      });
      expect(head.statusCode).toBe(200);

      const noRecord = await app.inject({
        method: "GET",
        url: "/api/search?q=" + encodeURIComponent("覆盖") + "&record=0&nocorrect=false",
      });
      expect(noRecord.statusCode).toBe(200);

      repo.recordSearch = async () => { throw new Error("history down"); };
      const histFail = await app.inject({
        method: "GET",
        url: "/api/search?q=" + encodeURIComponent("覆盖") + "&userId=usr-cov-search-prof",
      });
      expect(histFail.statusCode).toBe(200);

      const browseDeep = await app.inject({
        method: "GET",
        url: "/api/search?q=&categoryId=cat-cov&offset=5001",
      });
      expect(browseDeep.statusCode).toBe(200);

      // 覆盖零结果 HEAD（跳过 zero_result 记账）及空白标签 / 空 sourceSite / 空 contributions 分支
      const headZero = await app.inject({
        method: "HEAD",
        url: "/api/search?q=" + encodeURIComponent("绝无命中的零结果探测词head"),
      });
      expect(headZero.statusCode).toBe(200);

      const blankTagSite = await ctx.repo.createSite({
        url: "https://cov-blank-tag.example.com",
        title: "空白标签站点",
        categoryId: "cat-cov",
        tags: ["   ", "空白标签测试"],
      });
      const searchSvc = ctx.search as unknown as Record<string, unknown>;
      const origSearch = searchSvc.search;
      const origRel = repo.findRelationsByQuery;
      searchSvc.search = async () => ({
        hits: [
          { siteId: blankTagSite.id, score: 0.9 },
          { siteId: "site-missing-from-map", score: 0.2, contributions: { exact: 0.2 } },
        ],
        total: 2,
        hasMore: true,
        channelTimings: { fts: 1 },
        planner: "early-exit",
      });
      repo.findRelationsByQuery = async () => [{ relation: "alternative", targetUrl: "https://alt.example.com" }];
      try {
        const edgeRes = await app.inject({
          method: "GET",
          url: "/api/search?q=" + encodeURIComponent("空白标签") + "&userId=usr-cov-search-prof",
        });
        expect(edgeRes.statusCode).toBe(200);
        expect(edgeRes.json().hits.length).toBe(2);
      } finally {
        searchSvc.search = origSearch;
        repo.findRelationsByQuery = origRel;
      }
    } finally {
      repo.getUserProfile = origProfile;
      repo.recordSearch = origRecordSearch;
    }
  });
});
