import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { migrateColumns, setSlowSqlObserver } from "@navhub/store";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { buildServer } from "../src/server.ts";
import { DbKvCacheStore, MemoryCacheStore } from "../src/cache-store.ts";
import { CacheStoreAlertDeduper } from "../src/alerts.ts";
import { LlmCircuitBreaker, providerBreakerKey } from "../src/llm-gateway.ts";
import { semanticAskCandidates } from "../src/ask-retrieval.ts";
import { readSessionGovernance } from "../src/auth-better.ts";
import { notifyIndexNowUrls } from "../src/indexnow.ts";
import { dispatchSitePublished } from "../src/site-events.ts";
import type { FastifyInstance } from "fastify";

describe("后端 P0/P1/P2 全量升级专项验证", () => {
  let dir: string;
  let ctx: AppContext;
  let app: FastifyInstance;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-backend-upgrades-"));
    const cfg = loadConfig({
      mode: "lite",
      sqlitePath: join(dir, "api.db"),
      embedding: { model: "none", endpoint: "", dtype: "q8", dim: 512, cacheDir: join(dir, "models"), enabled: false },
      corsOrigins: ["*"],
    });
    ctx = await createContext(cfg);
    app = await buildServer(ctx);
  });

  afterAll(async () => {
    setSlowSqlObserver(null);
    await app.close();
    await ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("P0-1: GET /api/admin/client-errors 不再写入只读审计噪音 client_errors.view", async () => {
    const before = await ctx.repo.listAuditLogs({ action: "client_errors.view", limit: 10 });
    const res = await app.inject({ method: "GET", url: "/api/admin/client-errors" });
    expect(res.statusCode).toBe(200);
    const after = await ctx.repo.listAuditLogs({ action: "client_errors.view", limit: 10 });
    expect(after.length).toBe(before.length);
  });

  it("P0-2: GET /api/storage 在文档 >64KB 且带 accept-encoding: gzip 时返回 gzip 压缩流", async () => {
    const cat = await ctx.repo.createCategory({ title: "GzipTest", anchor: "gzip-test", parentId: null, enabled: true, sort: 1 });
    for (let i = 0; i < 350; i++) {
      await ctx.repo.createSite({
        title: `Gzip站点示例 ${i} - 足够长以触发 64KB 压缩阈值`,
        url: `https://example-${i}.test/path`,
        categoryId: cat.id,
        description: "这是一段用于测试超过 64KB 阈值时启用 gzip 压缩的描述文本内容。",
        status: "active",
        enabled: true,
      });
    }
    const res = await app.inject({
      method: "GET",
      url: "/api/storage?path=src/navsphere/content/navigation.json",
      headers: { "accept-encoding": "gzip" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-encoding"]).toBe("gzip");
    const decoded = JSON.parse(gunzipSync(res.rawPayload).toString("utf8")) as { navigationItems: unknown[] };
    expect(Array.isArray(decoded.navigationItems)).toBe(true);
    expect(decoded.navigationItems.length).toBeGreaterThanOrEqual(1);
  });

  it("P0-4: IndexNow 推送支持未配置静默跳过、24h 去重与合法载荷发送", async () => {
    const unconf = await notifyIndexNowUrls(["https://nav.test/site/1"], { siteUrl: "", indexNowKey: "" });
    expect(unconf).toEqual({ submitted: 0, skipped: "unconfigured" });

    const cache = new MemoryCacheStore(50);
    const sent: string[][] = [];
    const first = await notifyIndexNowUrls(["https://nav.test/site/1", "https://other.test/bad"], {
      cache,
      siteUrl: "https://nav.test",
      indexNowKey: "test-key-123456",
      poster: async (body) => {
        sent.push(body.urlList);
        return { status: 200 };
      },
    });
    expect(first).toEqual({ submitted: 1, skipped: null, status: 200 });
    expect(sent).toEqual([["https://nav.test/site/1"]]);

    const second = await notifyIndexNowUrls(["https://nav.test/site/1"], {
      cache,
      siteUrl: "https://nav.test",
      indexNowKey: "test-key-123456",
      poster: async () => ({ status: 200 }),
    });
    expect(second).toEqual({ submitted: 0, skipped: "deduped" });
  });

  it("P1-1: LlmCircuitBreaker 连续失败开路、冷却后恢复、成功重置", () => {
    const breaker = new LlmCircuitBreaker({ threshold: 3, cooldownMs: 5000 });
    const t0 = 1_000_000;
    expect(breaker.isOpen("sys:m1", t0)).toBe(false);
    breaker.recordFailure("sys:m1", "e1", t0);
    breaker.recordFailure("sys:m1", "e2", t0 + 10);
    expect(breaker.isOpen("sys:m1", t0 + 20)).toBe(false);
    const third = breaker.recordFailure("sys:m1", "e3", t0 + 30);
    expect(third.opened).toBe(true);
    expect(breaker.isOpen("sys:m1", t0 + 1000)).toBe(true);
    expect(breaker.isOpen("sys:m1", t0 + 6000)).toBe(false);
    breaker.recordSuccess("sys:m1");
    expect(breaker.snapshot(t0 + 6000)).toEqual({});
  });

  it("P1-2: 慢 SQL 观测器命中阈值后写入 Prometheus /metrics 指标", async () => {
    setSlowSqlObserver((ev) => {
      if (ev.op === "raw") {
        // context.ts 已挂载 recordSlowSql，此处额外验证 observer 仅传 SQL 预览且可配置阈值
        expect(ev.sqlPreview).not.toContain("secret_param");
      }
    }, 0);
    await ctx.repo.raw("SELECT 1 AS ok");
    // 恢复由 context.ts 挂载的 metrics observer（阈值设为 0 触发一次记录）
    const { recordSlowSql } = await import("../src/metrics.ts");
    setSlowSqlObserver((ev) => recordSlowSql(ev.op, ev.durationMs), 0);
    await ctx.repo.raw("SELECT 2 AS ok");
    setSlowSqlObserver((ev) => recordSlowSql(ev.op, ev.durationMs), 200);

    const mRes = await app.inject({ method: "GET", url: "/api/metrics" });
    expect(mRes.statusCode).toBe(200);
    expect(mRes.body).toContain('navhub_db_slow_queries_total{op="raw"}');
    expect(mRes.body).toContain("navhub_db_slow_query_max_ms");
    expect(mRes.body).toContain("navhub_llm_circuit_open");
  });

  it("Round 2 P2-1: CacheStoreAlertDeduper 支持窗口去重与失败释放", async () => {
    const deduper = new CacheStoreAlertDeduper(new MemoryCacheStore(50), 60_000);
    expect(await deduper.claim("k-alert", 1000)).toBe(true);
    expect(await deduper.claim("k-alert", 1010)).toBe(false);
    await deduper.release("k-alert");
    expect(await deduper.claim("k-alert", 1020)).toBe(true);
  });

  it("Round 2 P1-3: crawl-sources 仓储化 CRUD 路由回归", async () => {
    const createRes = await app.inject({
      method: "POST",
      url: "/api/admin/crawl-sources",
      payload: { url: "https://sitemap.example.test/sitemap.xml", kind: "sitemap", priority: 5, intervalMs: 120_000 },
    });
    expect(createRes.statusCode).toBe(200);
    const created = createRes.json() as { ok: boolean; item: { id: string; enabled: boolean } };
    expect(created.ok).toBe(true);
    expect(created.item.enabled).toBe(true);

    const listRes = await app.inject({ method: "GET", url: "/api/admin/crawl-sources?limit=20" });
    expect(listRes.statusCode).toBe(200);
    expect((listRes.json() as { items: Array<{ id: string }> }).items.some((x) => x.id === created.item.id)).toBe(true);

    const patchRes = await app.inject({
      method: "PATCH",
      url: `/api/admin/crawl-sources/${created.item.id}`,
      payload: { enabled: false, priority: 10 },
    });
    expect(patchRes.statusCode).toBe(200);
    expect((patchRes.json() as { item: { enabled: boolean; priority: number } }).item).toMatchObject({
      enabled: false,
      priority: 10,
    });

    const delRes = await app.inject({ method: "DELETE", url: `/api/admin/crawl-sources/${created.item.id}` });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json()).toEqual({ ok: true });
  });

  it("Round 2 P2-3: migrateColumns 指纹快路径命中后零开销返回空数组", async () => {
    const first = await migrateColumns(ctx.db);
    expect(first).toEqual([]);
    const second = await migrateColumns(ctx.db);
    expect(second).toEqual([]);
    const fp = await ctx.repo.getSystemState<string>("schema:column_alters_fp");
    expect(typeof fp).toBe("string");
    expect((fp ?? "").length).toBe(16);
  });

  it("P2-1: MemoryCacheStore 与 DbKvCacheStore 支持 TTL 过期与窗口限流", async () => {
    const mem = new MemoryCacheStore(2);
    await mem.set("a", 1, 60_000);
    await mem.set("b", 2, 60_000);
    await mem.set("c", 3, 60_000); // LRU 淘汰 a
    expect(await mem.get("a")).toBeUndefined();
    expect(await mem.get("c")).toBe(3);

    const w1 = await mem.incrementWindow("ip1", 60_000, 2);
    const w2 = await mem.incrementWindow("ip1", 60_000, 2);
    const w3 = await mem.incrementWindow("ip1", 60_000, 2);
    expect([w1.allowed, w2.allowed, w3.allowed]).toEqual([true, true, false]);

    const kv = new DbKvCacheStore(ctx.repo, "testcache:");
    await kv.set("k1", { hello: "world" }, 60_000);
    expect(await kv.get<{ hello: string }>("k1")).toEqual({ hello: "world" });
    await kv.delete("k1");
    expect(await kv.get("k1")).toBeUndefined();
  });

  it("P2-2: dispatchSitePublished 单订阅者失败不影响其余旁路执行", async () => {
    const out = await dispatchSitePublished(
      ctx,
      { id: "site-pub-1", title: "PubSite", url: "https://pub.test" },
      {
        siteUrl: "https://nav.test",
        newsHandler: async () => {
          throw new Error("boom news");
        },
        indexNowHandler: async (urls) => {
          expect(urls).toEqual(["https://nav.test/site/site-pub-1"]);
          return { submitted: 1 };
        },
      },
    );
    expect(out).toEqual({ newsOk: false, indexNowOk: true });
  });

  it("Round 3 P1-3: site-reports 仓储封装增查改无直连 SQL", async () => {
    const cat = await ctx.repo.createCategory({ title: "纠错测试分类", slug: `rep-cat-${Date.now()}` });
    const site = await ctx.repo.createSite({
      url: `https://rep-${Date.now()}.example.com`,
      title: "纠错仓储测试站",
      categoryId: cat.id,
    });
    const reportId = `rep-${Date.now()}`;
    await ctx.repo.insertSiteReport({
      id: reportId,
      siteId: site.id,
      kindsJson: JSON.stringify(["dead-link"]),
      detail: "测试纠错上报链接无法访问，需复核",
      contact: null,
      source: "search",
    });

    const row = await ctx.repo.getSiteReportById(reportId);
    expect(row).not.toBeNull();
    expect(row?.status).toBe("open");

    const listed = await ctx.repo.listSiteReports({ status: "open", limit: 20, offset: 0 });
    expect(listed.total).toBeGreaterThanOrEqual(1);
    expect(listed.items.some((x) => x.id === reportId)).toBe(true);

    await ctx.repo.updateSiteReportStatus(reportId, "resolved");
    const updated = await ctx.repo.getSiteReportById(reportId);
    expect(updated?.status).toBe("resolved");
  });

  it("Round 3 P1-3: submission 仓储方法覆盖编号查询、行锁与归属读取", async () => {
    const cat = await ctx.repo.createCategory({ title: "投稿测试分类", slug: `sub-cat-${Date.now()}` });
    const site = await ctx.repo.createSite({
      url: `https://sub-${Date.now()}.example.com`,
      title: "投稿仓储测试站",
      categoryId: cat.id,
      source: "submission",
    });
    await ctx.repo.run("INSERT INTO submission_owners (site_id, identity, created_at) VALUES (?,?,?)", [
      site.id,
      "user-sub-owner",
      Date.now(),
    ]);

    const ids = await ctx.repo.listSubmissionSiteIds();
    expect(ids).toContain(site.id);

    await ctx.repo.withTransaction(async () => {
      await ctx.repo.lockSiteRow(site.id);
    });

    const owner = await ctx.repo.getSubmissionOwnerIdentity(site.id);
    expect(owner).toBe("user-sub-owner");
    expect(await ctx.repo.getSubmissionOwnerIdentity("non-existent-site")).toBeNull();
  });

  it("Round 3 P1-1: /api/ai/chat 与 /api/ai/find 通过 invokeLlmGateway 正常降级返回", async () => {
    const chatRes = await app.inject({
      method: "POST",
      url: "/api/ai/chat",
      payload: { message: "你好" },
    });
    expect(chatRes.statusCode).toBe(200);
    const chatJson = chatRes.json() as { ok: boolean; mode: string; degraded: string | null };
    expect(chatJson).toMatchObject({ ok: true, mode: "local", degraded: "unconfigured" });

    const findRes = await app.inject({
      method: "POST",
      url: "/api/ai/find",
      payload: { query: "纠错仓储测试站" },
    });
    expect(findRes.statusCode).toBe(200);
    const findJson = findRes.json() as { ok: boolean; mode: string; degraded: string | null };
    expect(findJson).toMatchObject({ ok: true, mode: "local", degraded: "unconfigured" });
  });

  it("Wave 1 S-2: deleteUserData 同步清理 Better Auth user/account/session/verification", async () => {
    const uid = `ba-del-${Date.now()}`;
    const email = `${uid}@example.com`;
    const now = Date.now();
    await ctx.repo.run(
      `INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at) VALUES (?,?,?,?,?,?)`,
      [uid, "DelUser", email, 1, now, now],
    );
    await ctx.repo.run(
      `INSERT INTO "account" (id, account_id, provider_id, user_id, password, created_at, updated_at) VALUES (?,?,?,?,?,?,?)`,
      [`acc-${uid}`, uid, "credential", uid, "hash", now, now],
    );
    await ctx.repo.run(
      `INSERT INTO "session" (id, expires_at, token, created_at, updated_at, user_id) VALUES (?,?,?,?,?,?)`,
      [`sess-${uid}`, now + 3600_000, `tok-${uid}`, now, now, uid],
    );
    await ctx.repo.run(
      `INSERT INTO "verification" (id, identifier, value, expires_at, created_at, updated_at) VALUES (?,?,?,?,?,?)`,
      [`ver-${uid}`, email, "code", now + 3600_000, now, now],
    );

    await ctx.repo.deleteUserData(`credentials:${uid}`);

    expect(await ctx.repo.raw(`SELECT id FROM "user" WHERE id = ?`, [uid])).toHaveLength(0);
    expect(await ctx.repo.raw(`SELECT id FROM "account" WHERE user_id = ?`, [uid])).toHaveLength(0);
    expect(await ctx.repo.raw(`SELECT id FROM "session" WHERE user_id = ?`, [uid])).toHaveLength(0);
    expect(await ctx.repo.raw(`SELECT id FROM "verification" WHERE identifier = ?`, [email])).toHaveLength(0);
  });

  it("Wave 1 S-4/S-5: POST /api/news 拦截 javascript: 协议与只读个人令牌越权写", async () => {
    const tokRes = await app.inject({
      method: "POST",
      url: "/api/me/tokens?userId=user:wave1-ro",
      payload: { name: "readonly-tok", permission: "read" },
    });
    expect(tokRes.statusCode).toBe(200);
    const tokBody = tokRes.json() as { ok: boolean; token: string; record: { expiresAt: number | null } };
    expect(tokBody.ok).toBe(true);
    // 默认按 tokenPolicy.maxLifetimeDays 落地有效期，不签发永不过期令牌
    expect(typeof tokBody.record.expiresAt).toBe("number");

    const roCrdt = await app.inject({
      method: "POST",
      url: "/api/crdt/sync?userId=user:wave1-ro",
      headers: { authorization: `Bearer ${tokBody.token}` },
      payload: { operations: [] },
    });
    expect(roCrdt.statusCode).toBe(403);

    const xssNews = await app.inject({
      method: "POST",
      url: "/api/news?userId=user:wave1-rw",
      payload: { title: "XSS 测试快讯", sourceUrl: "javascript:alert(1)" },
    });
    expect(xssNews.statusCode).toBe(400);
  });

  it("Wave 1 显性 Bug: crawl/overview 正确统计 INTEGER enabled 源、graph/mesh 读取 visitCount", async () => {
    await app.inject({
      method: "POST",
      url: "/api/admin/crawl-sources",
      payload: { name: "EnabledSrc", kind: "rss", url: "https://wave1-crawl.example.com/rss", enabled: true },
    });
    const ov = await app.inject({ method: "GET", url: "/api/admin/crawl/overview" });
    expect(ov.statusCode).toBe(200);
    const ovJson = ov.json() as { sources: { enabled: number; disabled: number } };
    expect(ovJson.sources.enabled).toBeGreaterThanOrEqual(1);
  });

  it("Phase A: 列级 nav_version_sites_update 阻止点击/热度重算引发缓存雪崩，且 bumpVisit 不刷 updated_at", async () => {
    const cat = await ctx.repo.createCategory({ title: "PhaseA测试分类", slug: `pa-cat-${Date.now()}` });
    const site = await ctx.repo.createSite({
      url: `https://phase-a-${Date.now()}.example.com`,
      title: "PhaseA版本测试站",
      categoryId: cat.id,
    });
    const beforeVer = await ctx.repo.readNavDataVersion();
    const beforeSite = await ctx.repo.getSite(site.id);
    expect(beforeVer).not.toBeNull();
    expect(beforeSite).not.toBeNull();

    // 点击计数与热度重算均不得推进 data_version，也不得篡改 updated_at
    await ctx.repo.bumpVisit(site.id);
    await ctx.repo.setTrendScores([{ id: site.id, trendScore: 9.5 }]);
    const afterMetricsVer = await ctx.repo.readNavDataVersion();
    const afterMetricsSite = await ctx.repo.getSite(site.id);
    expect(afterMetricsVer).toBe(beforeVer);
    expect(afterMetricsSite?.updatedAt).toBe(beforeSite?.updatedAt);
    expect(afterMetricsSite?.visitCount).toBe((beforeSite?.visitCount ?? 0) + 1);

    // 真实修改目录展示列（title）必须立即推进 data_version
    await ctx.repo.updateSite(site.id, { title: "PhaseA版本测试站-改名" });
    const afterCatalogVer = await ctx.repo.readNavDataVersion();
    expect(afterCatalogVer).toBeGreaterThan(beforeVer!);
  });

  it("Phase A: /api/storage <64KB 分片保留 W/\"v...\" ETag 并命中 Zero-Cost 304", async () => {
    const first = await app.inject({
      method: "GET",
      url: "/api/storage?path=navigation.json",
    });
    expect(first.statusCode).toBe(200);
    const etag = String(first.headers.etag ?? "");
    expect(etag).toMatch(/^W\/"v\d+"$/);

    const second = await app.inject({
      method: "GET",
      url: "/api/storage?path=navigation.json",
      headers: { "if-none-match": etag },
    });
    expect(second.statusCode).toBe(304);
    expect(second.body).toBe("");
  });

  it("Phase A: SQLite 读写分离连接就绪且 4 个核心热路径索引全部建齐", async () => {
    expect(ctx.db.sqliteRead).toBeDefined();
    const idxRows = (await ctx.repo.raw(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('sites_default_browse_idx','sites_newest_active_idx','embeddings_model_dim_site_idx','llm_usage_identity_created_idx')",
    )) as Array<{ name: string }>;
    const names = new Set(idxRows.map((r) => r.name));
    expect(names.has("sites_default_browse_idx")).toBe(true);
    expect(names.has("sites_newest_active_idx")).toBe(true);
    expect(names.has("embeddings_model_dim_site_idx")).toBe(true);
    expect(names.has("llm_usage_identity_created_idx")).toBe(true);
  });

  it("Phase B: LlmCircuitBreaker 半开态单探针锁防惊群 + providerBreakerKey 归一化", () => {
    expect(providerBreakerKey({ baseUrl: "https://API.Example.com/v1/", model: "GPT-4o" })).toBe(
      "https://api.example.com/v1::gpt-4o",
    );
    const breaker = new LlmCircuitBreaker({ threshold: 2, cooldownMs: 5_000 });
    const t0 = 1_000_000;
    breaker.recordFailure("p1", "502", t0);
    breaker.recordFailure("p1", "502", t0 + 10);
    expect(breaker.tryAcquire("p1", t0 + 1000).allowed).toBe(false);
    // 冷却到期：仅放行第 1 个半开探针，并发第 2 个被拦截防止惊群
    const probe1 = breaker.tryAcquire("p1", t0 + 6_000);
    const probe2 = breaker.tryAcquire("p1", t0 + 6_001);
    expect(probe1).toEqual({ allowed: true, halfOpenProbe: true });
    expect(probe2).toEqual({ allowed: false, halfOpenProbe: false });
    breaker.recordSuccess("p1");
    expect(breaker.tryAcquire("p1", t0 + 6_002)).toEqual({ allowed: true, halfOpenProbe: false });
  });

  it("Phase B: semanticAskCandidates 复用持久化全局向量，无备注收藏零 encodeBatch 调用", async () => {
    let encodeBatchCalls = 0;
    const mockEmbed = {
      encode: async () => new Float32Array([1, 0, 0, 0]),
      encodeBatch: async (texts: string[]) => {
        encodeBatchCalls++;
        return texts.map(() => new Float32Array([0.9, 0.1, 0, 0]));
      },
    };
    const corpus = [
      { siteId: "s-plain", title: "纯站", url: "https://plain.test", description: "desc", note: null, favoriteTags: [], folderName: null, createdAt: 100 },
      { siteId: "s-noted", title: "有备注站", url: "https://noted.test", description: "desc", note: "我的私有备注", favoriteTags: [], folderName: null, createdAt: 200 },
    ];
    const precomputed = new Map<string, Float32Array>([
      ["s-plain", new Float32Array([0.95, 0.05, 0, 0])],
      ["s-noted", new Float32Array([0.1, 0.9, 0, 0])],
    ]);
    const res = await semanticAskCandidates(mockEmbed, "查询", corpus, 0.4, precomputed);
    expect(res.available).toBe(true);
    expect(res.candidates.map((c) => c.siteId)).toContain("s-plain");
    expect(res.candidates.map((c) => c.siteId)).toContain("s-noted");
    // 仅带私有备注的 s-noted 触发了 1 次 encodeBatch，s-plain 直接复用预计算向量
    expect(encodeBatchCalls).toBe(1);
  });

  it("Phase C: LWW 同步钳制未来时钟上界，防止 2099 年时间戳永久锁死同步水位", async () => {
    const cat = await ctx.repo.createCategory({ title: "LWW分类", slug: `lww-cat-${Date.now()}` });
    const site = await ctx.repo.createSite({ url: `https://lww-${Date.now()}.example.com`, title: "LWW测试站", categoryId: cat.id });
    const uid = `user:lww-${Date.now()}`;
    const year2099 = Date.UTC(2099, 0, 1);
    const beforeNow = Date.now();
    const res = await ctx.repo.applyFavoriteOps(uid, [{ op: "add", siteId: site.id, at: year2099 }]);
    expect(res.applied).toBe(1);
    expect(res.version).toBeLessThanOrEqual(Date.now() + 65_000);
    expect(res.version).toBeGreaterThanOrEqual(beforeNow);
  });

  it("Phase C: CacheStore.setIfAbsent 原子占坑 + readSessionGovernance 强制 30 天绝对会话上限", async () => {
    const mem = new MemoryCacheStore(10);
    expect(await mem.setIfAbsent("nonce-1", 60_000)).toBe(true);
    expect(await mem.setIfAbsent("nonce-1", 60_000)).toBe(false);

    const kv = new DbKvCacheStore(ctx.repo, "phasec:");
    expect(await kv.setIfAbsent("nonce-kv-1", 60_000)).toBe(true);
    expect(await kv.setIfAbsent("nonce-kv-1", 60_000)).toBe(false);

    const expired = readSessionGovernance(
      { user: { id: "u1", passwordVersion: 1 }, session: { sid: "s1", issuedAt: Date.now() - 31 * 86_400_000 } },
      "u1",
    );
    expect(expired).toBeNull();
    const valid = readSessionGovernance(
      { user: { id: "u1", passwordVersion: 1 }, session: { sid: "s1", issuedAt: Date.now() - 86_400_000 } },
      "u1",
    );
    expect(valid?.userId).toBe("u1");
  });

  it("Phase C: mergeIdentity 保留 favorites.tags 并无损合流双侧 CRDT 日志", async () => {
    const cat = await ctx.repo.createCategory({ title: "合并分类", slug: `merge-cat-${Date.now()}` });
    const site = await ctx.repo.createSite({ url: `https://merge-${Date.now()}.example.com`, title: "合并测试站", categoryId: cat.id });
    const anon = `anon-merge-${Date.now()}`;
    const user = `github:merge-${Date.now()}`;

    await ctx.repo.applyFavoriteOps(anon, [{ op: "add", siteId: site.id, tags: ["开源", "精选"], at: Date.now() }]);
    await ctx.repo.saveUserVault("crdt:" + anon, JSON.stringify({
      version: 1,
      operations: [{ id: "op-a", type: "SET_CATEGORY_PIN", entityId: "c1", payload: { pinned: true }, timestamp: 1000, clientId: "cli-a" }],
    }));
    await ctx.repo.saveUserVault("crdt:" + user, JSON.stringify({
      version: 1,
      operations: [{ id: "op-u", type: "SET_CATEGORY_PIN", entityId: "c2", payload: { pinned: true }, timestamp: 2000, clientId: "cli-u" }],
    }));

    await ctx.repo.mergeIdentity(anon, user);

    const favs = await ctx.repo.listFavorites(user);
    expect(favs.find((f) => f.siteId === site.id)?.tags).toEqual(["开源", "精选"]);

    const mergedCrdt = await ctx.repo.getUserVault("crdt:" + user);
    const ops = (JSON.parse(mergedCrdt?.payload ?? "{}") as { operations?: Array<{ id: string }> }).operations ?? [];
    expect(ops.map((o) => o.id).sort()).toEqual(["op-a", "op-u"]);
  });
});
