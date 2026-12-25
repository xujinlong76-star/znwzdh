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
 * 边界（不得宣称残余清零）：similar 补可见性闸、relations/alternatives
 * 未发布候选过滤、四处服务端内存缓存身份分区归 PR-B；本文件只断言
 * similar 200 带 Vary，不钉其可见性。recipes/comparisons 用无 q 确定性
 * 路径（PRESET_RECIPES / {ok:false,matrix:null}），是契约断言（钉声明
 * 存在），载荷级身份差异由 PR-B 分区守卫覆盖。wayback 外呼以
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

  it("similar：200 带 6 头 Vary（可见性补闸归 PR-B，本 PR 只钉 Vary）", async () => {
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
