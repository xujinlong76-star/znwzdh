/**
 * 快讯 API 一期（SPEC-NEWS-PILOT-2026-12-04 / W355）：
 *  - 读面：GET /api/news（仅 approved；空表 = items:[] / degraded:null，空态≠降级）、GET /api/news/:id（404 口径）
 *  - A 管道：POST /api/news（登录→pending，匿名→401）
 *  - 审核面：POST /api/admin/news/:id/review（admin，approve/reject 分叉）
 *  - C 管道：recordNewSiteNews（派生直批 approved）
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { randomBytes } from "node:crypto";
import { signIdentityV3 } from "../src/identity-signature.ts";
import { recordNewSiteNews } from "../src/news.ts";

const SECRET = "news-routes-secret";
const USER = "github:news-user";
// v3 签名（ts+nonce，时间窗 ±300s、nonce 防重放）
function signedUserHeaders() {
  const ts = Math.floor(Date.now() / 1000);
  const nonce = randomBytes(16).toString("hex");
  return {
    "x-navhub-user-id": USER,
    "x-navhub-identity-ts": String(ts),
    "x-navhub-identity-nonce": nonce,
    "x-navhub-identity-signature-v3": signIdentityV3(SECRET, USER, ts, nonce, "user"),
  };
}
const ADMIN = "news-admin-token";
const adminHeaders = { authorization: `Bearer ${ADMIN}` };

const base = {
  mode: "lite" as const,
  embedding: { model: "Xenova/bge-small-zh-v1.5", endpoint: "https://hf-mirror.com", dtype: "q8", dim: 512, enabled: false },
  llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
  fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
  corsOrigins: ["*"],
};

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

let prevIdentitySecret: string | undefined;

beforeAll(async () => {
  prevIdentitySecret = process.env.NAVHUB_IDENTITY_SECRET;
  process.env.NAVHUB_IDENTITY_SECRET = SECRET;
  dir = mkdtempSync(join(tmpdir(), "navhub-news-"));
  ctx = await createContext(loadConfig({
    ...base, sqlitePath: join(dir, "api.db"), identitySecret: SECRET,
    authRequired: true, adminToken: ADMIN,
  }));
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  if (prevIdentitySecret === undefined) delete process.env.NAVHUB_IDENTITY_SECRET;
  else process.env.NAVHUB_IDENTITY_SECRET = prevIdentitySecret;
  if (app) await app.close();
  if (ctx) await ctx.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("GET /api/news 空表降级口径（news_items 0 行）", () => {
  // 必须排在本文件所有写入用例之前：beforeAll 建库迁移后 news_items 尚无行。
  it("空表返回 items: [] / total 0 / degraded null（空态 ≠ 降级态）", async () => {
    const rows = await ctx.repo.raw("SELECT COUNT(*) AS c FROM news_items");
    expect(Number((rows[0] as { c: number | string }).c)).toBe(0);

    const res = await app.inject({ method: "GET", url: "/api/news" });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      ok: boolean;
      degraded: string | null;
      total: number;
      items: unknown[];
    };
    expect(body.ok).toBe(true);
    expect(body.items).toEqual([]);
    expect(body.total).toBe(0);
    // 空表是「暂无快讯」的合法空态（AC-C3），不是中枢不可达的降级态（AC-C4）：
    // degraded 必须保持 null，前端 page.tsx 才走空态而不是降级文案。
    expect(body.degraded).toBeNull();
    expect(body.degraded).not.toBe("error");
    // eslint-disable-next-line no-console
    console.log("@@NEWS@@ EMPTY_LIST=" + JSON.stringify({ total: body.total, degraded: body.degraded, items: body.items.length }));
  });
});

describe("GET /api/news 与 /api/news/:id", () => {
  it("匿名可读，仅 approved；按 publishedAt DESC；limit 钳位", async () => {
    await ctx.repo.insertNewsItem({ id: "pending-1", title: "待审", publishedAt: 3000, now: 1 });
    await ctx.repo.insertDerivedNewsItem({ id: "approved-1", title: "新站A", publishedAt: 1000, derivedFrom: "new-site", now: 1 });
    await ctx.repo.insertDerivedNewsItem({ id: "approved-2", title: "新站B", publishedAt: 2000, derivedFrom: "new-site", now: 1 });

    const res = await app.inject({ method: "GET", url: "/api/news?limit=50" });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { ok: boolean; degraded: string | null; total: number; items: Array<{ id: string; status: string }> };
    expect(body.ok).toBe(true);
    expect(body.degraded).toBeNull();
    expect(body.items.map((x) => x.id)).toEqual(["approved-2", "approved-1"]);
    expect(body.items.every((x) => x.status === "approved")).toBe(true);
  });

  it("未知 id 如实 404", async () => {
    const res = await app.inject({ method: "GET", url: "/api/news/no-such-item" });
    expect(res.statusCode).toBe(404);
  });

  it("待审条目不靠猜 id 读到：404（数据诚实）", async () => {
    await ctx.repo.insertNewsItem({ id: "pending-hidden", title: "待审不可见", publishedAt: 4000, now: 1 });
    const res = await app.inject({ method: "GET", url: "/api/news/pending-hidden" });
    expect(res.statusCode).toBe(404);
  });
});

describe("POST /api/news（A 管道）", () => {
  it("匿名 → 401", async () => {
    const res = await app.inject({ method: "POST", url: "/api/news", payload: { title: "匿名投稿", publishedAt: Date.now() } });
    expect(res.statusCode).toBe(401);
  });

  it("登录用户 → 201 pending", async () => {
    const res = await app.inject({
      method: "POST", url: "/api/news", headers: signedUserHeaders(),
      payload: { title: "用户投稿", publishedAt: Date.now(), tags: ["t"] },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as { item: { status: string; derivedFrom: string | null } };
    expect(body.item.status).toBe("pending");
    expect(body.item.derivedFrom).toBeNull();
  });
});

describe("POST /api/admin/news/:id/review（审核面）", () => {
  it("admin approve → approved；reject → rejected；非法决策 → 400", async () => {
    await ctx.repo.insertNewsItem({ id: "review-a", title: "待审A", publishedAt: 10, now: 1 });
    await ctx.repo.insertNewsItem({ id: "review-r", title: "待审B", publishedAt: 20, now: 1 });

    const ok = await app.inject({
      method: "POST", url: "/api/admin/news/review-a/review", headers: adminHeaders,
      payload: { decision: "approved" },
    });
    expect(ok.statusCode).toBe(200);
    expect((ok.json() as { note?: string }).note).toBeUndefined();
    expect((await ctx.repo.getNewsItem("review-a"))!.status).toBe("approved");

    // 终态条目重复审核：不改写状态，且返回幂等提示 note
    const idempotent = await app.inject({
      method: "POST", url: "/api/admin/news/review-a/review", headers: adminHeaders,
      payload: { decision: "rejected" },
    });
    expect(idempotent.statusCode).toBe(200);
    expect((idempotent.json() as { note?: string; item?: { status: string } }).note).toBe("该条目已不在待审状态，未重复修改");
    expect((await ctx.repo.getNewsItem("review-a"))!.status).toBe("approved");

    const no = await app.inject({
      method: "POST", url: "/api/admin/news/review-r/review", headers: adminHeaders,
      payload: { decision: "rejected" },
    });
    expect(no.statusCode).toBe(200);
    expect((await ctx.repo.getNewsItem("review-r"))!.status).toBe("rejected");

    const bad = await app.inject({
      method: "POST", url: "/api/admin/news/review-a/review", headers: adminHeaders,
      payload: { decision: "maybe" },
    });
    expect(bad.statusCode).toBe(400);
  });

  it("幂等：已审条目二次点击返回当前态，不改写终态", async () => {
    await ctx.repo.insertNewsItem({ id: "review-idem", title: "幂等用例", publishedAt: 30, now: 1 });
    const first = await app.inject({
      method: "POST", url: "/api/admin/news/review-idem/review", headers: adminHeaders,
      payload: { decision: "approved" },
    });
    expect(first.statusCode).toBe(200);
    expect((await ctx.repo.getNewsItem("review-idem"))!.status).toBe("approved");

    // 二次点击（换个决策）：不得把 approved 改成 rejected，返回当前态并注明未修改
    const second = await app.inject({
      method: "POST", url: "/api/admin/news/review-idem/review", headers: adminHeaders,
      payload: { decision: "rejected" },
    });
    expect(second.statusCode).toBe(200);
    const body = second.json() as { ok: boolean; item: { status: string }; note?: string };
    expect(body.ok).toBe(true);
    expect(body.item.status).toBe("approved"); // 终态未被二次点击改写
    expect(body.note).toContain("已不在待审状态");
    expect((await ctx.repo.getNewsItem("review-idem"))!.status).toBe("approved");
  });

  it("非 admin → 401/403", async () => {
    const res = await app.inject({
      method: "POST", url: "/api/admin/news/review-a/review",
      payload: { decision: "approved" },
    });
    expect([401, 403]).toContain(res.statusCode);
  });
});

describe("GET /api/news 与 /api/news/:id 的 ISR 缓存口径", () => {
  it("匿名列表：public + max-age=60 + s-maxage=60 + stale-while-revalidate=300，带 ETag", async () => {
    const res = await app.inject({ method: "GET", url: "/api/news" });
    expect(res.statusCode).toBe(200);
    const cc = String(res.headers["cache-control"] ?? "");
    expect(cc).toContain("public");
    expect(cc).toContain("max-age=60");
    expect(cc).toContain("s-maxage=60");
    expect(cc).toContain("stale-while-revalidate=300");
    expect(res.headers.etag).toBeTruthy();
    // eslint-disable-next-line no-console
    console.log("@@NEWS@@ LIST_CACHE=" + cc);
  });

  it("条件请求：带 If-None-Match 回 304 且无 body", async () => {
    const first = await app.inject({ method: "GET", url: "/api/news" });
    const etag = String(first.headers.etag);
    expect(etag).toBeTruthy();
    const second = await app.inject({ method: "GET", url: "/api/news", headers: { "if-none-match": etag } });
    expect(second.statusCode).toBe(304);
    expect(second.body).toBe("");
    // eslint-disable-next-line no-console
    console.log("@@NEWS@@ CONDITIONAL_304=true");
  });

  it("带身份头时降级 private（个性化响应绝不进共享缓存）", async () => {
    const res = await app.inject({ method: "GET", url: "/api/news", headers: { cookie: "a=b" } });
    expect(res.statusCode).toBe(200);
    const cc = String(res.headers["cache-control"] ?? "");
    expect(cc).toContain("private");
    expect(cc).not.toContain("s-maxage");
    // eslint-disable-next-line no-console
    console.log("@@NEWS@@ PERSONALIZED_DEGRADE=" + cc);
  });

  it("单条：s-maxage=300 + stale-while-revalidate=600", async () => {
    await ctx.repo.insertDerivedNewsItem({ id: "cache-detail", title: "缓存单条", publishedAt: 5000, derivedFrom: "new-site", now: 1 });
    const res = await app.inject({ method: "GET", url: "/api/news/cache-detail" });
    expect(res.statusCode).toBe(200);
    const cc = String(res.headers["cache-control"] ?? "");
    expect(cc).toContain("s-maxage=300");
    expect(cc).toContain("stale-while-revalidate=600");
    // eslint-disable-next-line no-console
    console.log("@@NEWS@@ DETAIL_CACHE=" + cc);
  });
});

describe("C 管道 recordNewSiteNews", () => {
  it("派生直批 approved，derivedFrom=new-site，关联站点 id 落库", async () => {
    const item = await recordNewSiteNews(ctx, {
      id: "site-42", title: "新收录的站", url: "https://x.example",
    });
    expect(item.status).toBe("approved");
    expect(item.derivedFrom).toBe("new-site");
    expect(item.siteIds).toContain("site-42");
    const read = (await ctx.repo.getNewsItem(item.id))!;
    expect(read.status).toBe("approved");
  });

  it("端到端接线：POST /api/sites 入库后自动派生快讯并出现在公开列表", async () => {
    const root = await ctx.repo.createCategory({ title: "效率工具", slug: "eff-tools" });
    // 站点只能挂叶子：一级根只作导航，必须先建子类目
    const leaf = await ctx.repo.createCategory({ title: "在线效率", slug: "eff-online", parentId: root.id });
    const before = await ctx.repo.listNewsItems({ status: "approved", limit: 50 });
    const created = await app.inject({
      method: "POST",
      url: "/api/sites",
      headers: { authorization: `Bearer ${ADMIN}` },
      payload: {
        url: "https://w355-e2e.example.com/tool",
        title: "W355 端到端站点",
        categoryId: leaf.id,
        tags: ["效率"],
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const site = created.json() as { id: string };

    // 旁路事件是 fire-and-forget，等它落库（最多 3s）
    let derived = null as Awaited<ReturnType<typeof ctx.repo.listNewsItems>>[number] | null;
    for (let i = 0; i < 30 && !derived; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const list = await ctx.repo.listNewsItems({ status: "approved", limit: 50 });
      derived = list.find((n) => n.derivedFrom === "new-site" && n.siteIds.includes(site.id)) ?? null;
    }
    expect(derived, "站点入库后未派生快讯（C 管道接线失效）").not.toBeNull();
    expect(derived!.title).toContain("W355 端到端站点");
    // 公开读面能看到
    const pub = await app.inject({ method: "GET", url: "/api/news?limit=50" });
    const ids = (pub.json() as { items: Array<{ id: string }> }).items.map((x) => x.id);
    expect(ids).toContain(derived!.id);
    expect(before.length).toBeLessThan(ids.length);
  });
});
