import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CrawlHealthSummaryResponse,
  CrawlProbePreviewResponse,
  CrawlSourceRunResponse,
} from "@navhub/core";
import { upsertSiteDiscoveryCandidate } from "@navhub/store";
import { loadConfig } from "../src/config.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { buildServer } from "../src/server.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-crawl-ops-publish-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "ops.db"),
    embedding: { model: "none", endpoint: "", dtype: "q8", dim: 512, cacheDir: join(dir, "models"), enabled: false },
    llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
    fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
    corsOrigins: ["*"],
  });
  ctx = await createContext(config);
  await ctx.repo.createCategory({ id: "cat-ai", name: "AI 工具", icon: "sparkles", sortOrder: 1 });
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("采集来源 SSRF 防护、立即执行、一键试采诊断与健康总览", () => {
  it("POST /api/admin/crawl-sources 拒绝环回地址、内网 IP、非 http 协议与凭据 URL", async () => {
    for (const badUrl of [
      "http://127.0.0.1/sitemap.xml",
      "http://localhost:3000/feed",
      "http://169.254.169.254/latest/meta-data",
      "file:///etc/passwd",
      "https://user:pass@example.com/sitemap.xml",
    ]) {
      const res = await app.inject({
        method: "POST",
        url: "/api/admin/crawl-sources",
        payload: { url: badUrl, kind: "sitemap" },
      });
      expect(res.statusCode, `应拦截危险地址: ${badUrl}`).toBe(400);
    }
  });

  it("POST /api/admin/crawl-sources/:id/run 返回符合 CrawlSourceRunResponse 契约的报告", async () => {
    // 直接写入一条指向 127.0.0.1 的来源，触发真实 SSRF 拦截链路而不碰外网
    const src = await ctx.repo.createCrawlSource({
      url: "http://127.0.0.1/blocked-sitemap.xml",
      kind: "sitemap",
      priority: 5,
      intervalMs: 60_000,
    });

    const missing = await app.inject({
      method: "POST",
      url: "/api/admin/crawl-sources/not-exist/run",
      payload: { dryRun: true },
    });
    expect(missing.statusCode).toBe(404);

    const runRes = await app.inject({
      method: "POST",
      url: `/api/admin/crawl-sources/${src.id}/run`,
      payload: { dryRun: true, maxUrls: 5 },
    });
    expect(runRes.statusCode).toBe(200);
    const body = runRes.json();
    const parsed = CrawlSourceRunResponse.safeParse(body);
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    expect(body.report.dryRun).toBe(true);
    expect(body.report.status).toBe("failed");
  });

  it("POST /api/admin/crawl/probe-preview 返回符合 CrawlProbePreviewResponse 契约的诊断结果", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/admin/crawl/probe-preview",
      payload: { url: "http://127.0.0.1/probe" },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    const parsed = CrawlProbePreviewResponse.safeParse(body);
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    expect(body.probe.ok).toBe(false);
    expect(body.probe.ssrfBlocked).toBe(true);
  });

  it("GET /api/admin/crawl/health-summary 返回四大采集子系统状态且满足契约", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/admin/crawl/health-summary",
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    const parsed = CrawlHealthSummaryResponse.safeParse(body);
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    expect(body.siteCrawl.totalSources).toBeGreaterThanOrEqual(1);
    expect(body.hotlist.coveredCount).toBeGreaterThanOrEqual(1);
    expect(typeof body.drama.calendarEntries).toBe("number");
  });
});

describe("候选审核一键发布至正式 sites 目录闭环", () => {
  it("publishToSites=true 时校验分类、写入 sites 表、关联 siteId，重复 URL 复用既有站不重复建站", async () => {
    const c1 = await upsertSiteDiscoveryCandidate(ctx.repo, {
      id: randomUUID(),
      url: "https://publish-demo.example.org/",
      canonicalUrl: "https://publish-demo.example.org/",
      title: "待发布 AI 工具",
      description: "自动采集发现的优质工具",
      source: "rss:demo",
      evidence: { icon: "https://publish-demo.example.org/favicon.ico" },
      now: Date.now(),
    });

    // 1. 缺 categoryId -> 400
    const noCat = await app.inject({
      method: "POST",
      url: `/api/admin/crawl/candidates/${c1.id}/review`,
      payload: { decision: "approve", publishToSites: true },
    });
    expect(noCat.statusCode).toBe(400);

    // 2. 不存在的 categoryId -> 400
    const badCat = await app.inject({
      method: "POST",
      url: `/api/admin/crawl/candidates/${c1.id}/review`,
      payload: { decision: "approve", publishToSites: true, categoryId: "cat-missing" },
    });
    expect(badCat.statusCode).toBe(400);

    // 3. 合法分类 -> 200 创建正式站点并回填 siteId
    const okRes = await app.inject({
      method: "POST",
      url: `/api/admin/crawl/candidates/${c1.id}/review`,
      payload: {
        decision: "approve",
        publishToSites: true,
        categoryId: "cat-ai",
        title: "待发布 AI 工具（精修）",
      },
    });
    expect(okRes.statusCode).toBe(200);
    const okBody = okRes.json();
    expect(okBody.publishedSite?.id).toBeTruthy();
    expect(okBody.publishedSite?.categoryId).toBe("cat-ai");
    expect(okBody.candidate.status).toBe("approved");
    expect(okBody.candidate.siteId).toBe(okBody.publishedSite.id);

    const createdSite = await ctx.repo.getSite(okBody.publishedSite.id);
    expect(createdSite).not.toBeNull();
    expect(createdSite?.title).toBe("待发布 AI 工具（精修）");

    // 4. 重复 URL 候选（同 canonical 归一）审核通过：复用既有站、不重复建站、200
    //    （路由语义已从「409 SITE_URL_CONFLICT」改为「关联既有站」——2026-12-16 合并
    //    main 后实测：siteId 复用第一站的 id、siteCreated=false，sites 行数不增）
    const sitesBefore = Number((await ctx.repo.raw("SELECT COUNT(*) AS n FROM sites"))[0]?.n ?? 0);
    const c2 = await upsertSiteDiscoveryCandidate(ctx.repo, {
      id: randomUUID(),
      url: "https://publish-demo.example.org/",
      canonicalUrl: "https://publish-demo.example.org/?dup=1",
      title: "重复站",
      source: "rss:demo",
      evidence: {},
      now: Date.now(),
    });
    const dup = await app.inject({
      method: "POST",
      url: `/api/admin/crawl/candidates/${c2.id}/review`,
      payload: { decision: "approve", publishToSites: true, categoryId: "cat-ai" },
    });
    expect(dup.statusCode, dup.payload).toBe(200);
    const dupBody = dup.json();
    expect(dupBody.candidate.status).toBe("approved");
    expect(dupBody.siteId).toBe(okBody.publishedSite.id); // 复用既有站，不重复建站
    expect(dupBody.siteCreated).toBe(false);
    const sitesAfter = Number((await ctx.repo.raw("SELECT COUNT(*) AS n FROM sites"))[0]?.n ?? 0);
    expect(sitesAfter).toBe(sitesBefore); // sites 表行数不增
  });
});
