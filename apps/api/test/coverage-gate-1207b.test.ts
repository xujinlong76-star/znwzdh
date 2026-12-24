/**
 * 覆盖率门禁补课（轮次 67，第二批）：#490 分支独有的 5 项新增失败中，
 * 并行文件 coverage-gate-1207.test.ts 已补 health.ts（/ready 2s 超时回调）
 * 与 enrich.ts（/api/sites/auto 重复 URL 早返），本文件补剩下两项：
 *  - auth-better.ts functions 93.33%（14/15，floor 100%）：缺 writeResponse
 *    的 arrayBuffer 拒收回调（187 行）与 writableEnded 早返（176 行）；
 *  - health-audit.ts lines 91.04% / branches 66.67%（floor 96% / 75.86%）：
 *    缺 apply 404、alreadyWayback 幂等、replacement 缺 targetUrl、平替目标
 *    被非活跃条目占用（409）、recommend-alternative 404、LLM 报错降级。
 *
 * 口径：每处新增断言只测真实行为（HTTP 注入或公开/导出函数），不 mock 路由
 * 本身；需要桩的只桩外部依赖（guardedFetch 目标快照、探活分类），与
 * wayback-heal.test.ts 同款做法。不依赖外部网络（探活目标一律 127.0.0.1:9
 * 拒连或桩分类）与真实 LLM 调用（LLM 报错路径用死端点触发）。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerResponse } from "node:http";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { writeResponse } from "../src/routes/auth-better.ts";

// mock 卫生（mock-hygiene 守卫）：跨模块 vi.mock 后必须重置模块注册表，防污染后续文件
afterAll(() => { vi.resetModules(); });

/** 平替探活桩：dead.example 判死，其余 verified（与 wayback-heal.test.ts 同款） */
vi.mock("../src/candidate-probe.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/candidate-probe.ts")>();
  return {
    ...actual,
    probeCandidateUrl: async (url: string) =>
      url.includes("dead.example")
        ? { grade: "dead", ok: false, status: 404, latencyMs: 1, reason: "测试桩：目标 404" }
        : { grade: "verified", ok: true, status: 200, latencyMs: 1, reason: "测试桩：目标可达" },
  };
});

/* ------------------------------------------------------------------ *
 * auth-better.ts：writeResponse 的两条未覆盖分支
 * ------------------------------------------------------------------ */
describe("coverage-gate auth-better.ts writeResponse", () => {
  function fakeRes(writableEnded: boolean) {
    return {
      writableEnded,
      writeHead: vi.fn(),
      end: vi.fn(),
    } as unknown as ServerResponse & { writeHead: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn> };
  }

  it("响应体读取失败时走拒收回调 res.end()（无参）", async () => {
    const res = fakeRes(false);
    const erroring = new Response(
      new ReadableStream({ start(c) { c.error(new Error("body boom")); } }),
      { status: 200, headers: { "content-type": "text/plain" } },
    );
    writeResponse(res, erroring);
    await new Promise((r) => setTimeout(r, 20));
    expect(res.writeHead).toHaveBeenCalledWith(200, expect.anything());
    expect(res.end).toHaveBeenCalledTimes(1);
    expect(res.end).toHaveBeenCalledWith();
  });

  it("响应体正常时 res.end(Buffer)", async () => {
    const res = fakeRes(false);
    writeResponse(res, new Response("hello", { status: 201 }));
    await new Promise((r) => setTimeout(r, 20));
    expect(res.writeHead).toHaveBeenCalledWith(201, expect.anything());
    expect(res.end).toHaveBeenCalledTimes(1);
    const arg = (res.end as ReturnType<typeof vi.fn>).mock.calls[0][0] as Buffer;
    expect(Buffer.isBuffer(arg)).toBe(true);
    expect(arg.toString()).toBe("hello");
  });

  it("writableEnded 时直接返回，不写头不写体", () => {
    const res = fakeRes(true);
    writeResponse(res, new Response("hello", { status: 200 }));
    expect(res.writeHead).not.toHaveBeenCalled();
    expect(res.end).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------ *
 * health-audit.ts：apply / recommend-alternative 的未覆盖分支
 * ------------------------------------------------------------------ */
describe("coverage-gate health-audit.ts apply/recommend", () => {
  let dir: string;
  let ctx: AppContext;
  let app: Awaited<ReturnType<typeof buildServer>>;
  let categoryId: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-cov-audit-"));
    ctx = await createContext(loadConfig({
      mode: "lite",
      sqlitePath: join(dir, "audit.db"),
      embedding: { enabled: false, cacheDir: join(dir, "models") },
      llm: { apiKey: null, baseUrl: "http://127.0.0.1:9/v1" },
      fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
      corsOrigins: ["*"],
    }));
    app = await buildServer(ctx);
    await app.ready();
    const cat = await ctx.repo.createCategory({ title: "自愈补课类目" });
    categoryId = cat.id;
  });

  afterAll(async () => {
    await app.close();
    await ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function seedSite(suffix: string, url: string, status: "active" | "broken") {
    return ctx.repo.createSite({ title: `补课站点-${suffix}`, url, categoryId, status });
  }

  it("apply：站点不存在时 404", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/admin/audit/apply",
      payload: { siteId: "no-such-site", action: "dismiss" },
    });
    expect(res.statusCode).toBe(404);
  });

  it("apply(wayback)：URL 已是快照地址时幂等，不套第二层归档", async () => {
    const snapshotUrl = "http://web.archive.org/web/20240101000000/https://already.example/page";
    const site = await seedSite("already", snapshotUrl, "broken");
    const res = await app.inject({
      method: "POST",
      url: "/api/admin/audit/apply",
      payload: { siteId: site.id, action: "wayback" },
    });
    expect(res.statusCode, res.payload).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.healed).toBe(true);
    expect(body.alreadyHealed).toBe(true);
    expect(body.site.url).toBe(snapshotUrl);
    const after = await ctx.repo.getSite(site.id);
    expect(after?.status).toBe("active");
    expect(after?.url).toBe(snapshotUrl);
  });

  it("apply(replacement)：缺 targetUrl 时 400", async () => {
    const site = await seedSite("notarget", "https://notarget.example/old", "broken");
    const res = await app.inject({
      method: "POST",
      url: "/api/admin/audit/apply",
      payload: { siteId: site.id, action: "replacement" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().ok).toBe(false);
  });

  it("apply(replacement)：平替目标被站内非活跃条目占用时 409，拒绝合并", async () => {
    const occupant = await seedSite("occupant", "https://occupant.example/page", "broken");
    const site = await seedSite("merging", "https://merging.example/old", "broken");
    const res = await app.inject({
      method: "POST",
      url: "/api/admin/audit/apply",
      payload: { siteId: site.id, action: "replacement", targetUrl: occupant.url },
    });
    expect(res.statusCode, res.payload).toBe(409);
    const body = res.json();
    expect(body.ok).toBe(false);
    expect(body.reason).toBe("target_occupied_inactive");
    const after = await ctx.repo.getSite(site.id);
    expect(after?.status).toBe("broken");
    expect(after?.url).toBe("https://merging.example/old");
  });

  it("recommend-alternative：站点不存在时 404", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/sites/not-a-site/recommend-alternative",
    });
    expect(res.statusCode).toBe(404);
  });
});

/* ------------------------------------------------------------------ *
 * health-audit.ts：recommend-alternative 的 LLM 报错降级
 * 主模型配了 key（ready）但端点拒连：callLlm 抛错 → catch 记降级原因 →
 * finally 结算额度 → 回退出口（fallback-heuristics + aiDegraded error）。
 * ------------------------------------------------------------------ */
describe("coverage-gate health-audit.ts recommend LLM 报错降级", () => {
  let dir: string;
  let ctx: AppContext;
  let app: Awaited<ReturnType<typeof buildServer>>;
  let brokenId: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-cov-audit-llm-"));
    ctx = await createContext(loadConfig({
      mode: "lite",
      sqlitePath: join(dir, "audit-llm.db"),
      embedding: { enabled: false, cacheDir: join(dir, "models") },
      llm: { apiKey: "test-key", baseUrl: "http://127.0.0.1:9/v1", model: "test-model", timeoutMs: 3000 },
      fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
      corsOrigins: ["*"],
    }));
    app = await buildServer(ctx);
    await app.ready();
    const cat = await ctx.repo.createCategory({ title: "LLM 降级类目" });
    // 回退候选用站内同类目活跃站点：URL 指死端点，探活拒连快失败、不拖网
    await ctx.repo.createSite({ title: "同类 A", url: "http://127.0.0.1:9/peer-a", categoryId: cat.id, status: "active" });
    await ctx.repo.createSite({ title: "同类 B", url: "http://127.0.0.1:9/peer-b", categoryId: cat.id, status: "active" });
    const broken = await ctx.repo.createSite({ title: "失效站", url: "https://llm-fail.example/old", categoryId: cat.id, status: "broken" });
    brokenId = broken.id;
  });

  afterAll(async () => {
    await app.close();
    await ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("模型端点拒连：200 回退列表，model=fallback-heuristics，aiDegraded=error", async () => {
    const res = await app.inject({
      method: "POST",
      url: `/api/sites/${brokenId}/recommend-alternative`,
    });
    expect(res.statusCode, res.payload).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.model).toBe("fallback-heuristics");
    expect(body.aiDegraded).toBe("error");
    expect(typeof body.degradedReason).toBe("string");
    expect(Array.isArray(body.recommendations)).toBe(true);
    expect(body.recommendations.length).toBeGreaterThan(0);
  }, 60_000);
});
