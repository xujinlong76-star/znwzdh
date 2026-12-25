/**
 * 身份 Vary 残余面守卫（2026-12-25 线2026/2071，PR-A）。
 *
 * 机理：onSend 对 GET/HEAD+200 写 `private, max-age=N`+ETag，private 只挡
 * 共享代理、不挡同机浏览器私有缓存；身份走 Header 不改 URL，未声明 vary 的
 * 身份依赖端点会被同机另一身份按 URL 复用（admin 的 pending 站 relations/
 * graph/alternatives/wayback 200 被匿名命中、recipes/comparisons 互串 AI
 * 产物、similar 为 PR-B 补闸前置）。PR-A 纯响应头：shared.ts 单一
 * IDENTITY_VARY 6 头（含 identityOf 认的两别名 x-user-id/x-anon-id），
 * 7 端点声明 + 存量 5 处 alias（search/plugins/compare/compare-snapshots/
 * verify）对齐，server PERSONALIZATION_HEADERS 改引用同一常量防漂移。
 *
 * PR-B（堆叠于 PR-A）在此文件追加载荷隔离守卫：similar 补可见性闸、
 * relations/graph 未发布邻居过滤（graph 过滤在 slice 前）、alternatives
 * 未发布候选过滤（匿名与 admin 同口径）；四处服务端内存缓存 source 分区
 * 守卫在 recipes-ai-cache-key.test.ts。残余两项（favicon/:id pending
 * 首字母直读、archive 状态翻转窗口）由线5312 堆叠单在本文件末组关闭。
 * recipes/comparisons 用无 q 确定性路径（PRESET_RECIPES /
 * {ok:false,matrix:null}），是契约断言（钉声明存在）。wayback 外呼以
 * guardedFetch 桩接管（同 wayback-heal.test.ts），禁止真出网。
 *
 * 非空性：删任一端点的 vary 声明，对应断言立刻因 Vary 缺 6 头失败；
 * 把 IDENTITY_VARY 删掉 x-anon-id，alias 组（search/plugins/compare）
 * 立刻失败；前提断言（pending 站 admin 200 / 匿名 404）修前修后都绿，
 * 证明守卫非空转。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

// mock 卫生（mock-hygiene 守卫）：跨模块 vi.mock 后必须重置模块注册表
afterAll(() => { vi.resetModules(); });

vi.mock("@navhub/ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@navhub/ai")>();
  return {
    ...actual,
    guardedFetch: async (url: string, opts?: unknown) => {
      if (url.startsWith("https://archive.org/wayback/available")) {
        return { status: 200, body: JSON.stringify({ archived_snapshots: {} }), headers: {}, finalUrl: url };
      }
      return (actual.guardedFetch as (u: string, o?: unknown) => Promise<unknown>)(url, opts);
    },
  };
});

const BOOTSTRAP = "vary-residual-boot";
const IDENTITY_HEADERS = [
  "x-navhub-user-id",
  "x-user-id",
  "x-navhub-anon-id",
  "x-anon-id",
  "authorization",
  "cookie",
];

const varyOf = (headers: Record<string, unknown>): string[] =>
  String(headers["vary"] ?? "")
    .split(",")
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);

function expectIdentityVary(headers: Record<string, unknown>) {
  const vary = varyOf(headers);
  for (const h of IDENTITY_HEADERS) {
    expect(vary, `Vary 缺少 ${h}（实测 ${JSON.stringify(vary)}）`).toContain(h);
  }
}

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let activeId: string;
let active2Id: string;
let pendingId: string;
let archivedId: string;
let disabledId: string;
let brokenId: string;
let graphCenterId: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-vary-residual-"));
  ctx = await createContext(
    loadConfig({
      sqlitePath: join(dir, "vary.db"),
      embedding: { enabled: false },
      authRequired: true,
      bootstrapToken: BOOTSTRAP,
    } as never),
  );
  const cat = await ctx.repo.createCategory({ title: "Vary 残余测试类目" });
  const active = await ctx.repo.createSite({
    url: "https://vary-active.example.com",
    title: "已上线站",
    categoryId: cat.id,
    status: "active",
  });
  const active2 = await ctx.repo.createSite({
    url: "https://vary-active2.example.com",
    title: "已上线站二",
    categoryId: cat.id,
    status: "active",
  });
  const pending = await ctx.repo.createSite({
    url: "https://vary-pending.example.com",
    title: "待审站",
    categoryId: cat.id,
    status: "pending",
  });
  activeId = active.id;
  active2Id = active2.id;
  pendingId = pending.id;
  // PR-B 载荷隔离 fixture：archived/disabled/broken 候选 + graph 中心站
  const archived = await ctx.repo.createSite({
    url: "https://vary-archived.example.com",
    title: "已归档站",
    categoryId: cat.id,
    status: "archived",
  });
  const disabled = await ctx.repo.createSite({
    url: "https://vary-disabled.example.com",
    title: "已停用站",
    categoryId: cat.id,
    status: "active",
    enabled: false,
  } as never);
  const broken = await ctx.repo.createSite({
    url: "https://vary-broken.example.com",
    title: "已失效站",
    categoryId: cat.id,
    status: "broken",
  });
  const graphCenter = await ctx.repo.createSite({
    url: "https://vary-graph-center.example.com",
    title: "图谱中心站",
    categoryId: cat.id,
    status: "active",
  });
  archivedId = archived.id;
  disabledId = disabled.id;
  brokenId = broken.id;
  graphCenterId = graphCenter.id;
  // active 出边：pending 邻居 + active 邻居 + 外部关系行（无站内目标）
  await ctx.repo.setSiteRelations(activeId, [
    { targetSiteId: pendingId, targetTitle: "待审站", targetUrl: "https://vary-pending.example.com", relationType: "alternative", confidence: 0.9 },
    { targetSiteId: active2Id, targetTitle: "已上线站二", targetUrl: "https://vary-active2.example.com", relationType: "related", confidence: 0.8 },
    { targetTitle: "外部工具", targetUrl: "https://vary-external.example.org", relationType: "related", confidence: 0.7 },
  ]);
  // pending -> active 对称入边：匿名看 active 时不得经 incoming/all 泄漏 pending
  await ctx.repo.setSiteRelations(pendingId, [
    { targetSiteId: activeId, targetTitle: "已上线站", targetUrl: "https://vary-active.example.com", relationType: "alternative", confidence: 0.95 },
  ]);
  // graph underfill fixture：未发布邻居置信度更高排前面，过滤须在 slice 之前
  await ctx.repo.setSiteRelations(graphCenterId, [
    { targetSiteId: pendingId, targetTitle: "待审站", targetUrl: "https://vary-pending.example.com", relationType: "related", confidence: 0.99 },
    { targetSiteId: archivedId, targetTitle: "已归档站", targetUrl: "https://vary-archived.example.com", relationType: "related", confidence: 0.98 },
    { targetSiteId: active2Id, targetTitle: "已上线站二", targetUrl: "https://vary-active2.example.com", relationType: "related", confidence: 0.5 },
    { targetSiteId: activeId, targetTitle: "已上线站", targetUrl: "https://vary-active.example.com", relationType: "related", confidence: 0.49 },
  ]);
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await ctx?.close();
  rmSync(dir, { recursive: true, force: true });
});

const auth = { authorization: "Bearer " + BOOTSTRAP };

describe("7 端点身份 Vary（PR-A）", () => {
  it.each([
    ["relations", () => `/api/sites/${pendingId}/relations`, "private, max-age=60", true],
    ["graph", () => `/api/sites/${pendingId}/graph`, "private, max-age=60", true],
    ["alternatives", () => `/api/rank/alternatives/${pendingId}`, "private, max-age=60", true],
    ["wayback", () => `/api/sites/${pendingId}/wayback`, "private, max-age=300", false],
  ])("%s：pending 站 admin 200 带 6 头 Vary、匿名 404（前提）", async (_name, url, cacheControl, hasEtag) => {
    const admin = await app.inject({ method: "GET", url: url(), headers: auth });
    expect(admin.statusCode).toBe(200);
    expect(admin.headers["cache-control"]).toBe(cacheControl);
    if (hasEtag) expect(typeof admin.headers["etag"]).toBe("string");
    expectIdentityVary(admin.headers);

    const anon = await app.inject({ method: "GET", url: url() });
    expect(anon.statusCode).toBe(404);
  });

  it("similar：active 站 200 带 6 头 Vary（pending 补闸见 PR-B 组）", async () => {
    const res = await app.inject({ method: "GET", url: `/api/rank/similar/${activeId}` });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("private, max-age=60");
    expect(typeof res.headers["etag"]).toBe("string");
    expectIdentityVary(res.headers);
  });

  it("recipes/comparisons 无 q 确定性 200 带 6 头 Vary（契约断言）", async () => {
    for (const url of ["/api/recipes", "/api/comparisons"]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode).toBe(200);
      expect(res.headers["cache-control"]).toBe("private, max-age=300");
      expect(typeof res.headers["etag"]).toBe("string");
      expectIdentityVary(res.headers);
    }
  });

  it("带 Origin 时 Vary 累加保留 Origin；带 x-anon-id 别名请求 Vary 含两别名", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/api/sites/${pendingId}/relations`,
      headers: { ...auth, origin: "https://example.com", "x-anon-id": "anon-alias-probe" },
    });
    expect(res.statusCode).toBe(200);
    expect(varyOf(res.headers)).toContain("origin");
    expectIdentityVary(res.headers);
  });

  it("条件请求不串：admin 的 pending relations ETag 被匿名携 If-None-Match 重放回 404 非 304", async () => {
    const admin = await app.inject({ method: "GET", url: `/api/sites/${pendingId}/relations`, headers: auth });
    expect(admin.statusCode).toBe(200);
    const etag = admin.headers["etag"];
    expect(typeof etag).toBe("string");
    const anon = await app.inject({
      method: "GET",
      url: `/api/sites/${pendingId}/relations`,
      headers: { "if-none-match": String(etag) },
    });
    expect(anon.statusCode).toBe(404);
  });

  it("不进面回归：relations/types 与 rank/trending 的 Vary 不含身份头", async () => {
    for (const url of ["/api/relations/types", "/api/rank/trending"]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode).toBe(200);
      const vary = varyOf(res.headers);
      for (const h of IDENTITY_HEADERS) expect(vary).not.toContain(h);
    }
  });
});

describe("存量 alias 对齐 6 头（search/plugins/compare）", () => {
  it("search 带 6 头 Vary（含此前缺的两别名）", async () => {
    const res = await app.inject({ method: "GET", url: "/api/search?q=" + encodeURIComponent("已上线") });
    expect(res.statusCode).toBe(200);
    expectIdentityVary(res.headers);
  });

  it("plugins 列表带 6 头 Vary（含此前缺的两别名）", async () => {
    const res = await app.inject({ method: "GET", url: "/api/plugins" });
    expect(res.statusCode).toBe(200);
    expectIdentityVary(res.headers);
  });

  it("compare 带 6 头 Vary（含此前缺的 x-anon-id）", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/api/compare?siteIds=${activeId},${active2Id}`,
    });
    expect(res.statusCode).toBe(200);
    expectIdentityVary(res.headers);
  });
});

describe("PR-B 载荷隔离：similar 补闸 + 邻居/候选未发布过滤", () => {
  it("similar：pending 目标匿名 404（embedding 关闭亦然）、admin 200；不存在站匿名 404", async () => {
    const anon = await app.inject({ method: "GET", url: `/api/rank/similar/${pendingId}` });
    expect(anon.statusCode).toBe(404);
    expect(anon.body).not.toContain("待审站");
    const admin = await app.inject({ method: "GET", url: `/api/rank/similar/${pendingId}`, headers: auth });
    expect(admin.statusCode).toBe(200);
    const missing = await app.inject({ method: "GET", url: "/api/rank/similar/no-such-site-id" });
    expect(missing.statusCode).toBe(404);
  });

  it("alternatives 兜底路：pending/archived/disabled/broken 候选匿名与 admin 均不出现", async () => {
    for (const headers of [undefined, auth] as const) {
      const res = await app.inject({
        method: "GET",
        url: `/api/rank/alternatives/${activeId}?limit=20`,
        headers,
      });
      expect(res.statusCode).toBe(200);
      const ids = (res.json().hits as Array<{ site: { id: string } }>).map((h) => h.site.id);
      expect(ids).toContain(active2Id);
      for (const bad of [pendingId, archivedId, disabledId, brokenId]) {
        expect(ids).not.toContain(bad);
      }
      expect(res.body).not.toContain("待审站");
      expect(res.body).not.toContain("已归档站");
    }
  });

  it("relations：active 中心匿名不含 pending 邻居标题/URL、total 与三数组一致、外部行保留；admin 全含", async () => {
    const anon = await app.inject({ method: "GET", url: `/api/sites/${activeId}/relations` });
    expect(anon.statusCode).toBe(200);
    expect(anon.body).not.toContain("待审站");
    expect(anon.body).not.toContain("vary-pending.example.com");
    const body = anon.json();
    expect(body.total).toBe(body.all.length);
    const urls = (body.all as Array<{ targetUrl: string }>).map((r) => r.targetUrl);
    expect(urls).toContain("https://vary-active2.example.com");
    expect(urls).toContain("https://vary-external.example.org");
    for (const rows of [body.outgoing, body.incoming, body.all]) {
      for (const r of rows as Array<{ targetSiteId?: string | null; sourceSiteId?: string | null }>) {
        expect(r.targetSiteId).not.toBe(pendingId);
      }
    }
    for (const r of body.incoming as Array<{ sourceSiteId?: string | null }>) {
      expect(r.sourceSiteId).not.toBe(pendingId);
    }

    const admin = await app.inject({ method: "GET", url: `/api/sites/${activeId}/relations`, headers: auth });
    expect(admin.statusCode).toBe(200);
    expect(admin.body).toContain("待审站");
    expect(admin.json().total).toBe(admin.json().all.length);
    expect(admin.json().total).toBeGreaterThan(body.total);
  });

  it("graph：匿名节点不含未发布邻居且过滤在 slice 前不 underfill；admin 全含", async () => {
    const anon = await app.inject({ method: "GET", url: `/api/sites/${graphCenterId}/graph?maxNeighbors=2` });
    expect(anon.statusCode).toBe(200);
    expect(anon.body).not.toContain("待审站");
    expect(anon.body).not.toContain("已归档站");
    const nodes = anon.json().nodes as Array<{ id: string; isCenter: boolean }>;
    // 中心 + 2 个公开邻居：先 slice 后过滤会只剩中心（underfill）
    expect(nodes).toHaveLength(3);
    expect(nodes.map((n) => n.id)).toContain(active2Id);
    expect(nodes.map((n) => n.id)).toContain(activeId);

    const admin = await app.inject({
      method: "GET",
      url: `/api/sites/${graphCenterId}/graph?maxNeighbors=2`,
      headers: auth,
    });
    expect(admin.statusCode).toBe(200);
    expect(admin.body).toContain("待审站");
  });
});

/**
 * 残余两项（2026-12-26 线5312，堆叠 PR-B）：
 * ① favicon/:id 此前无闸：pending/archived/disabled 站标题首字母（及由
 *    URL 推导的渐变种子）对匿名直读。修法：不可见站按不存在处理、只出
 *    由 id 推导的通用字母标（保住 <img> 占位契约、不以 404 泄漏存在性），
 *    admin 仍见真首字母；响应自此随身份变化，同步声明 IDENTITY_VARY。
 * ② archive 状态翻转窗口：active 时的快照全文以 private, max-age=30 进
 *    浏览器私有缓存，站翻 archived/pending 后 30s 内浏览器不回源、旧
 *    全文照常复用（Vary 治不了，线2025 §2 方案 E 登记）。修法：maxAge
 *    降 0 ⇒ onSend 发 private, no-cache + ETag，浏览器每次回源验证、
 *    未变 304 不传全文，翻转后服务端闸 404 立即生效、窗口关闭。
 *
 * 非空性：①撤闸，匿名立刻拿到「待」字而失败；撤 vary 声明，6 头断言
 * 失败。②把 archive maxAge 改回 30，no-cache 断言立刻失败。
 */
describe("残余：favicon 未发布站不直读 + archive 翻转窗口关闭", () => {
  it("favicon：pending/archived/disabled 匿名只得通用标、admin 见真首字母、带 6 头 Vary", async () => {
    const cases: Array<[string, string]> = [
      [pendingId, "待"],
      [archivedId, "已"],
      [disabledId, "已"],
    ];
    for (const [id, char] of cases) {
      const anon = await app.inject({ method: "GET", url: `/api/favicon/${id}` });
      expect(anon.statusCode).toBe(200);
      expect(anon.headers["content-type"]).toContain("image/svg+xml");
      expect(anon.body).not.toContain(char);
      expect(anon.headers["cache-control"]).toBe("private, max-age=300");
      expectIdentityVary(anon.headers);

      const admin = await app.inject({ method: "GET", url: `/api/favicon/${id}`, headers: auth });
      expect(admin.statusCode).toBe(200);
      expect(admin.body).toContain(char);
      expect(admin.body).not.toBe(anon.body);
      expectIdentityVary(admin.headers);
      // 条件请求不串：admin 携匿名 ETag 重放须 200 全量、非 304 通用标
      const replay = await app.inject({
        method: "GET",
        url: `/api/favicon/${id}`,
        headers: { ...auth, "if-none-match": String(anon.headers["etag"]) },
      });
      expect(replay.statusCode).toBe(200);
      expect(replay.body).toContain(char);
    }
  });

  it("favicon：active 站匿名见真首字母（公开分支不回归）、不存在站仍出通用标", async () => {
    const active = await app.inject({ method: "GET", url: `/api/favicon/${activeId}` });
    expect(active.statusCode).toBe(200);
    expect(active.body).toContain("已");
    expectIdentityVary(active.headers);

    const missing = await app.inject({ method: "GET", url: "/api/favicon/no-such-site-id" });
    expect(missing.statusCode).toBe(200);
    expect(missing.body).toContain("<svg");
  });

  it("archive：公开快照 private, no-cache + ETag（每次回源验证），翻 archived 后旧 ETag 重放 404", async () => {
    const cat = await ctx.repo.createCategory({ title: "翻转窗口探针类目" });
    const site = await ctx.repo.createSite({
      url: "https://vary-flip.example.com",
      title: "翻转探针站",
      categoryId: cat.id,
      status: "active",
    });
    const first = await app.inject({ method: "GET", url: `/api/sites/${site.id}/archive` });
    expect(first.statusCode).toBe(200);
    expect(first.body).toContain("翻转探针站");
    // 关键断言：不得再有 max-age 新鲜窗口——no-cache 逼浏览器每次回源验证
    expect(first.headers["cache-control"]).toBe("private, no-cache");
    const etag = String(first.headers["etag"]);
    expect(etag).toBeTruthy();

    // 未翻转：条件请求 304，不传全文（效率保留）
    const again = await app.inject({
      method: "GET",
      url: `/api/sites/${site.id}/archive`,
      headers: { "if-none-match": etag },
    });
    expect(again.statusCode).toBe(304);
    expect(again.body).toBe("");

    // HEAD 同口径 no-cache
    const head = await app.inject({ method: "HEAD", url: `/api/sites/${site.id}/archive` });
    expect(head.statusCode).toBe(200);
    expect(head.headers["cache-control"]).toBe("private, no-cache");

    // 翻转：服务端闸立即生效，旧 ETag 重放不得 304 复活旧全文
    await ctx.repo.updateSite(site.id, { status: "archived" } as never);
    const flipped = await app.inject({
      method: "GET",
      url: `/api/sites/${site.id}/archive`,
      headers: { "if-none-match": etag },
    });
    expect(flipped.statusCode).toBe(404);
    expect(flipped.headers["cache-control"]).toBe("no-store");
    expect(flipped.body).not.toContain("翻转探针站");
  });
});
