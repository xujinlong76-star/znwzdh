import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

describe("Stage 3 & 4: Graph Mesh & Offline Archive API", () => {
  let dir: string;
  let ctx: AppContext;
  let app: Awaited<ReturnType<typeof buildServer>>;
  let createdSiteId: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-test-graph-"));
    const config = loadConfig({
      mode: "lite",
      sqlitePath: join(dir, "api.db"),
      embedding: {
        model: "Xenova/bge-small-zh-v1.5",
        endpoint: "https://hf-mirror.com",
        dtype: "q8",
        cacheDir: join(dir, "models"),
        dim: 512,
        enabled: false,
      },
      llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
      fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
      corsOrigins: ["*"],
    });

    ctx = await createContext(config);
    app = await buildServer(ctx);
    await app.ready();

    // 预置分类
    const cat1 = await ctx.repo.createCategory({
      title: "开发运维",
      slug: "devops",
      description: "DevOps & Cloud",
    });

    const cat2 = await ctx.repo.createCategory({
      title: "前端开发",
      slug: "frontend",
      description: "Frontend & Web",
    });

    const site1 = await ctx.repo.createSite({
      title: "GitHub Official",
      url: "https://github.com",
      description: "Code hosting platform",
      categoryId: cat1.id,
      tags: ["git", "devops"],
    });
    createdSiteId = site1.id;

    // 存量重复对用 raw SQL 模拟：2026-12-02 去重 v4 后 createSite 会按去重键
    // 拒绝 www 变体，重复检出端点要测的是守卫上线前入库的存量重复。
    await ctx.repo.run(
      "INSERT INTO sites (id, url, title, description, category_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
      ["github-mirror-legacy", "https://www.github.com", "GitHub Mirror", "Code hosting mirror", cat2.id, Date.now(), Date.now()],
    );
    await ctx.repo.setSiteTags("github-mirror-legacy", ["git", "mirror"]);
  });

  afterAll(async () => {
    if (app) await app.close();
    if (ctx) await ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("GET /api/graph/mesh 应返回完整的拓扑星图结构", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/graph/mesh",
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.nodes).toBeDefined();
    expect(body.edges).toBeDefined();
    expect(body.stats).toBeDefined();
    expect(body.stats.categoryCount).toBeGreaterThanOrEqual(2);
    expect(body.stats.siteCount).toBeGreaterThanOrEqual(2);

    // 验证包含 category / site / tag 三种节点类型
    const types = new Set(body.nodes.map((n: any) => n.type));
    expect(types.has("category")).toBe(true);
    expect(types.has("site")).toBe(true);
    expect(types.has("tag")).toBe(true);
  });

  it("GET /api/graph/path 应支持 start/target 和 from/to 寻路", async () => {
    const res1 = await app.inject({
      method: "GET",
      url: "/api/graph/path?start=react&target=nextjs",
    });

    expect(res1.statusCode).toBe(200);
    const body1 = res1.json();
    expect(body1.ok).toBe(true);
    expect(body1.result).toBeDefined();

    const res2 = await app.inject({
      method: "GET",
      url: "/api/graph/path?from=vue&to=nuxt",
    });
    expect(res2.statusCode).toBe(200);
    const body2 = res2.json();
    expect(body2.ok).toBe(true);
  });

  it("GET /api/sites/duplicates 应检测并报告潜在冗余站点", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/sites/duplicates",
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.scannedCount).toBeGreaterThanOrEqual(2);
    expect(body.duplicatePairs).toBeInstanceOf(Array);
    // GitHub Official 与 GitHub Mirror 属于同域名跨分类，应该被检出
    expect(body.duplicatePairs.length).toBeGreaterThanOrEqual(1);
    const pair = body.duplicatePairs[0];
    expect(pair.recommendation).toBeDefined();
    expect(pair.similarity).toBeGreaterThan(0.7);
  });

  it("公开星图与冗余分析都不该把待审/归档站点摊出去", async () => {
    // 投稿现在默认进待审队列（2026-10-21），而这两条路由是访客可见的公开面。
    // 修复前它们用 listSites({limit:1000}) 不带状态过滤，等于把未上架的投稿
    // 标题、URL、标签连同分类一起贴到公开星图上。
    const anchor = await ctx.repo.getSite(createdSiteId);
    expect(anchor).not.toBeNull();
    await ctx.repo.createSite({
      title: "待审投稿-不该公开",
      url: "https://pending-only.example.com",
      categoryId: anchor!.categoryId,
      status: "pending",
      tags: ["git"],
    });
    await ctx.repo.createSite({
      title: "已归档-不该公开",
      url: "https://archived-only.example.com",
      categoryId: anchor!.categoryId,
      status: "archived",
      tags: ["git"],
    });

    const mesh = await app.inject({ method: "GET", url: "/api/graph/mesh" });
    expect(mesh.statusCode).toBe(200);
    expect(mesh.payload).not.toContain("pending-only.example.com");
    expect(mesh.payload).not.toContain("archived-only.example.com");
    expect(mesh.payload).not.toContain("待审投稿");
    // 只有两条 active 站点进图（这条同时锁住「计数口径」与「过滤真的生效」）
    expect((mesh.json() as { stats: { siteCount: number } }).stats.siteCount).toBe(2);

    const dup = await app.inject({ method: "GET", url: "/api/sites/duplicates" });
    expect(dup.statusCode).toBe(200);
    expect(dup.payload).not.toContain("pending-only.example.com");
    expect(dup.payload).not.toContain("archived-only.example.com");
    expect((dup.json() as { scannedCount: number }).scannedCount).toBe(2);
  });

  it("GET /api/sites/:id/archive 应能生成或读取离线快照", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/api/sites/${createdSiteId}/archive`,
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.siteId).toBe(createdSiteId);
    expect(body.htmlContent).toContain("GitHub Official");
    expect(body.byteSize).toBeGreaterThan(0);
    expect(body.readTimeMinutes).toBeGreaterThanOrEqual(1);
  });

  it("POST /api/sites/:id/archive 应能触发离线快照抓取并持久化", async () => {
    // 上一条用例的 GET 已生成「合成快照」：它从未出站，必须排除在 24h 复用之外，
    // 否则「重新捕获」永远抓不到真实网页。
    const synthetic = await app.inject({ method: "GET", url: `/api/sites/${createdSiteId}/archive` });
    const syntheticCapturedAt = synthetic.json().capturedAt as number;

    const res = await app.inject({
      method: "POST",
      url: `/api/sites/${createdSiteId}/archive`,
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.siteId).toBe(createdSiteId);
    expect(body.capturedAt).toBeGreaterThan(syntheticCapturedAt);
    // 合成快照没有被当作「已捕获」——fresh capture 不带 reused 标记
    expect(body.reused).toBeUndefined();
  });

  it("POST /api/sites/:id/archive 24h 内复用真实快照（reused=true，不再出站）", async () => {
    const first = await app.inject({ method: "POST", url: `/api/sites/${createdSiteId}/archive` });
    // 上一条用例刚捕获过 → 这里应当直接复用
    const res = await app.inject({ method: "POST", url: `/api/sites/${createdSiteId}/archive` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.reused).toBe(true);
    expect(body.capturedAt).toBe(first.json().capturedAt);
    // 复用只发生在「真实抓取」的快照上；响应体仍契约完整
    expect(body.htmlContent).toContain("GitHub Official");
    expect(body.byteSize).toBeGreaterThan(0);
  });

  it("POST /api/sites/:id/archive 不得访问私网地址（SSRF 回归）", async () => {
    // 起一个只在本机回环可访问的“内网服务”，把它的内容当作金丝雀：
    // 旧实现用裸 fetch，会真的请求它并把响应写进公开可读的快照。
    const server = createServer((_req, res) => {
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end("<html><body>SSRF-CANARY-INTERNAL</body></html>");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      const cat = await ctx.repo.createCategory({ title: "归档 SSRF 测试", slug: "archive-ssrf-test" });
      const site = await ctx.repo.createSite({
        title: "内网目标",
        url: `http://127.0.0.1:${port}/`,
        description: "本应作为降级描述的公开信息",
        categoryId: cat.id,
      });

      const res = await app.inject({ method: "POST", url: `/api/sites/${site.id}/archive` });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      // 私网目标被守卫拦下 → 只能走描述降级，金丝雀内容绝不能进快照
      expect(body.htmlContent).not.toContain("SSRF-CANARY-INTERNAL");
      expect(body.htmlContent).toContain("本应作为降级描述的公开信息");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("公开星图截断信号（active 站点超过单次装配上限）", () => {
  let dir: string;
  let ctx: AppContext;
  let app: Awaited<ReturnType<typeof buildServer>>;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-test-mesh-trunc-"));
    const config = loadConfig({
      mode: "lite",
      sqlitePath: join(dir, "api.db"),
      embedding: {
        model: "Xenova/bge-small-zh-v1.5",
        endpoint: "https://hf-mirror.com",
        dtype: "q8",
        cacheDir: join(dir, "models"),
        dim: 512,
        enabled: false,
      },
      llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
      fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
      corsOrigins: ["*"],
    });

    ctx = await createContext(config);
    app = await buildServer(ctx);
    await app.ready();

    // 建一个分类承载批量站点
    const cat = await ctx.repo.createCategory({
      title: "截断信号测试",
      slug: "mesh-truncation-test",
      description: "Mesh truncation guard",
    });

    // 存量批量站点用 raw SQL 播种（绕开 createSite 的去重键与逐条索引维护，
    // 只需要触发 listSites({limit:1000}) 的截断路径）。1002 > 1000 上限。
    // status 必须显式落 'active'：listSites 的状态过滤是 s.status = ?，
    // NULL 状态行不进结果集，播种不落 active 守卫就测不到截断路径。
    const now = Date.now();
    for (let i = 0; i < 1002; i++) {
      await ctx.repo.run(
        "INSERT INTO sites (id, url, title, description, category_id, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)",
        [`mesh-trunc-site-${i}`, `https://trunc-${i}.example.com`, `截断站点 ${i}`, "truncation seed", cat.id, "active", now, now],
      );
    }
  });

  afterAll(async () => {
    if (app) await app.close();
    if (ctx) await ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("mesh 装配超过 1000 条 active 站点时必须显式 truncated 信号，且 stats.siteCount 口径一致", async () => {
    // 锚点先断言：播种确实超过了单次装配上限，否则本用例测的是空集。
    // 计数走 repo.raw（SELECT 正确通道）；runCount 是写语句通道（changes 语义），
    // 对纯 SELECT COUNT 不返回行数，不能拿来做锚点。
    const rows = await ctx.repo.raw(
      "SELECT COUNT(*) AS c FROM sites WHERE deleted_at IS NULL AND status = 'active'",
    );
    const activeTotal = Number(rows[0]?.c ?? 0);
    expect(activeTotal).toBeGreaterThan(1000);

    const res = await app.inject({ method: "GET", url: "/api/graph/mesh" });
    expect(res.statusCode).toBe(200);
    const body = res.json();

    // 截断信号必须显式存在（route 层承载，不改 packages/core 契约）
    expect(body.truncated).toBe(true);
    // stats.siteCount 反映实际进图的条数（= 上限），与信号并存不矛盾
    expect(body.stats.siteCount).toBe(1000);
    // 截断时节点数按上限封顶，不因静默丢弃而少报
    expect(body.nodes.filter((n: any) => n.type === "site").length).toBe(1000);
  });
});
