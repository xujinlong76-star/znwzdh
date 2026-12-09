/**
 * P0-3 守卫：只读个人令牌不得写用户域（统一门禁）+ 快讯 sourceUrl 协议校验。
 *
 * 回归锚点：crdt/workspaces/ai-config/news/compare-snapshots/插件 p3·p4 等
 * scope=public 写路由此前只靠 identityTrusted 把关，只读个人令牌同样可信，
 * 持 read 令牌即可写入；POST /api/news 的 sourceUrl 无协议校验，
 * javascript: 链接可落库（存储型 XSS 面）。
 *
 * 守卫三层：
 *  1. 策略表每条路由：只读令牌 → 403（门禁文案），写令牌不被门禁拦。
 *  2. 路由表覆盖元守卫：上述路由族新增 public 写路由未登记策略表即红
 *     （无状态工具路由须显式白名单并写明理由）。
 *  3. news：javascript: → 400 且不落库；合法 https → 201 且审计日志记提交者。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { generateToken, hashToken } from "../src/auth.ts";
import { USER_DOMAIN_WRITE_POLICY } from "../src/routes/shared.ts";

const OWNER = "credentials:p03-owner";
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
let readToken = "";
let writeToken = "";

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

/** 路由模式 → 可注入的具体路径（门禁在 onRequest 先于 handler，参数值不重要） */
const concrete = (pattern: string): string =>
  pattern.replace(":slug", "demo-plugin").replace(":id", "x1").replace(":userId", "u1");

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-p03-"));
  ctx = await createContext(loadConfig({ ...base, sqlitePath: join(dir, "p03.db") }));
  app = await buildServer(ctx);
  await app.ready();
  readToken = generateToken();
  await ctx.repo.createApiToken({
    name: "p03-read",
    tokenHash: hashToken(readToken),
    scopes: "read",
    ownerIdentity: OWNER,
  });
  writeToken = generateToken();
  await ctx.repo.createApiToken({
    name: "p03-write",
    tokenHash: hashToken(writeToken),
    scopes: "read,write",
    ownerIdentity: OWNER,
  });
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("P0-3：只读令牌写用户域一律 403（策略表逐条）", () => {
  for (const key of USER_DOMAIN_WRITE_POLICY.keys()) {
    const [method, pattern] = key.split(" ", 2) as [string, string];
    it(`${key}：只读令牌 403`, async () => {
      const res = await app.inject({
        method: method as never,
        url: concrete(pattern),
        headers: bearer(readToken),
        payload: {},
      });
      expect(res.statusCode).toBe(403);
      expect((res.json() as { error: string }).error).toContain("只读");
    });
  }

  it("写令牌不被门禁拦：POST /api/news 合法投稿 201", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/news",
      headers: bearer(writeToken),
      payload: { title: "P0-3 门禁正例快讯", sourceUrl: "https://example.com/news/1" },
    });
    expect(res.statusCode).toBe(201);
  });

  it("写令牌不被门禁拦：POST /api/workspaces 进入 handler（非门禁 403）", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      headers: bearer(writeToken),
      payload: { name: "p03-ws" },
    });
    expect(res.statusCode).not.toBe(403);
  });
});

describe("P0-3：全仓 public 写路由分类元守卫（漏网面机器核对）", () => {
  // 分类口径（2026-12-05 全仓枚举 125 条 public 写路由后定）：
  //  - POLICY：server.ts 统一门禁（本文件逐条实测 403）；
  //  - HANDLER_GUARDED：handler/插件级已有同口径守卫（下方行为探针实测 403）；
  //  - WHITELIST：非用户域写——认证流程、匿名设计面、只读/计算、AI 用量面
  //    （身份+配额治理，不写用户域数据）。新增 public 写路由未分类即红，
  //    分类必须写明理由，不许顺手补登记了事。
  const HANDLER_GUARDED_PREFIXES = [
    "/api/favorites", // handler 内 favorites 域守卫
    "/api/me", // me 插件级 onRequest 全覆盖（含 custom-sites 双守卫）
    "/api/vault/sync", // handler 内守卫
    "/api/profile", // handler 内守卫
    "/api/search-history", // handler 内守卫
    "/api/public-pages", // handler 内 favorites 域守卫
  ];
  const HANDLER_GUARDED_EXACT = new Set([
    "POST /api/scenes/submissions", // handler 内守卫
    "POST /api/scenes/generate", // save 落库分支 handler 守卫（生成本身匿名可用）
    "POST /api/tools/synthesize", // handler 内 scopeSatisfies(write)
    "POST /api/vault/import-sync", // handler 内 identityTrusted + userDomainWriteAllowed 域闸（T20）
  ]);
  const WHITELIST = new Set([
    // 认证流程：凭据在 body/邮箱链路，个人令牌不参与
    "POST /api/account/forgot-password",
    "POST /api/account/register",
    "POST /api/account/resend-verification",
    "POST /api/account/reset-password",
    "POST /api/account/verify-email",
    // 匿名设计面：匿名本就可达，只读令牌不比匿名多得权限
    "POST /api/submissions",
    "POST /api/submissions/prefill",
    "POST /api/sites/:id/reports",
    "POST /api/sites/:id/archive", // 匿名触发归档：限流+24h 去重，实例工具面
    "POST /api/events",
    "POST /api/errors",
    "POST /api/vitals",
    "POST /api/p2p/signal",
    "POST /api/mcp", // MCP 协议端点，自有鉴权
    "POST /api/users/sync", // handler 内 owner 绑定
    // 只读/计算：不落用户域数据
    "POST /api/search",
    "POST /api/rank/federated",
    "POST /api/design/harmony",
    "POST /api/speculation/rules",
    "POST /api/sites/batch-classify",
    "POST /api/sites/cluster",
    "POST /api/plugins/validate",
    "POST /api/plugins/check-urls",
    "POST /api/plugins/diff",
    "POST /api/sites/:id/visual",
    "POST /api/sites/:id/video-demo",
    "POST /api/sites/:id/price/scrape", // 只抓取回候选，绝不自动写库
    // AI 用量面：身份+配额治理，写的是用量/缓存而非用户域数据
    "POST /api/ai/chat",
    "POST /api/ai/find",
    "POST /api/ask",
    "POST /api/copilot/chat",
    "POST /api/user/ai/chat",
    "POST /api/user/ai/canvas/generate",
    "POST /api/user/ai/plugin/generate",
    "POST /api/user/ai/config/test",
    "POST /api/recipes/scaffold",
    "POST /api/videos/bili-summary",
    "POST /api/videos/copilot",
    // 只读/计算：POST 只为承载批量入参，不落用户域数据
    "POST /api/sites/decision-batch", // 批量信号读取（只读端点，POST 承载 id 数组）
    "POST /api/import/health-probe", // 导入体检探针（只读计算，不写业务表）
  ]);

  it("每条 public 写路由都有分类（策略表 / handler 守卫 / 白名单）", () => {
    const inventory = (app as unknown as { routeInventory: readonly { method: string; url: string; scope: string }[] })
      .routeInventory;
    const unclassified: string[] = [];
    for (const entry of inventory) {
      if (!["POST", "PUT", "PATCH", "DELETE"].includes(entry.method)) continue;
      if (entry.scope !== "public") continue;
      const key = entry.method + " " + entry.url;
      if (USER_DOMAIN_WRITE_POLICY.has(key) || HANDLER_GUARDED_EXACT.has(key) || WHITELIST.has(key)) continue;
      if (HANDLER_GUARDED_PREFIXES.some((p) => entry.url === p || entry.url.startsWith(p + "/"))) continue;
      unclassified.push(key);
    }
    expect(unclassified).toEqual([]);
  });

  // handler 守卫行为探针：分类声明必须与真实行为一致，只读令牌实测 403
  const probes: Array<[string, string, Record<string, unknown>]> = [
    ["POST", "/api/favorites", { siteId: "x1" }],
    ["PATCH", "/api/me/settings", {}],
    ["DELETE", "/api/profile", {}],
    ["POST", "/api/search-history", { query: "p03" }],
    ["PUT", "/api/vault/sync", {}],
    ["POST", "/api/public-pages", {}],
    ["POST", "/api/scenes/submissions", {}],
    ["POST", "/api/scenes/generate", { query: "p03 场景", save: true }],
    ["POST", "/api/tools/synthesize", {}],
  ];
  for (const [method, url, payload] of probes) {
    it(`handler 守卫实测：${method} ${url} 只读令牌 403`, async () => {
      const res = await app.inject({ method: method as never, url, headers: bearer(readToken), payload });
      expect(res.statusCode).toBe(403);
    });
  }
});

describe("P0-3：POST /api/news sourceUrl 协议校验与审计", () => {
  it("javascript: 链接 → 400 且不落库", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/news",
      headers: bearer(writeToken),
      payload: { title: "P0-3 伪协议快讯", sourceUrl: "javascript:alert(1)" },
    });
    expect(res.statusCode).toBe(400);
    const rows = await ctx.repo.raw("SELECT COUNT(*) AS c FROM news_items WHERE title = ?", ["P0-3 伪协议快讯"]);
    expect(Number(rows[0]?.c ?? 0)).toBe(0);
  });

  it("data: 链接 → 400", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/news",
      headers: bearer(writeToken),
      payload: { title: "P0-3 data 协议快讯", sourceUrl: "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("合法 https 投稿 → 201，审计日志记提交者", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/news",
      headers: bearer(writeToken),
      payload: { title: "P0-3 审计快讯", sourceUrl: "https://example.com/news/2" },
    });
    expect(res.statusCode).toBe(201);
    const item = (res.json() as { item: { id: string } }).item;
    const audits = await ctx.repo.raw(
      "SELECT actor, action FROM audit_logs WHERE action = 'news.submit' AND target = ?",
      [item.id],
    );
    expect(audits.length).toBe(1);
    expect(String(audits[0]?.actor)).toBe(OWNER);
  });

  it("只读令牌投稿 → 403（门禁先于协议校验）", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/news",
      headers: bearer(readToken),
      payload: { title: "P0-3 只读投稿", sourceUrl: "javascript:alert(1)" },
    });
    expect(res.statusCode).toBe(403);
  });
});
