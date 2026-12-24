/**
 * 覆盖率补测 batch 3（health / stats）：故障注入覆盖探针降级分支与维护端点。
 *
 * 背景：coverage-thresholds.json W5 criticalFiles 中 health.ts functions
 * 83.33%（floor 85.71，差就绪探针超时回调）、branches 42.86%（floor 43.33）；
 * stats.ts lines 80.00%（floor 80.72）、functions 68.42%（floor 72.22）。
 * 本文件用仓储替身（抛错/挂起）打通降级路径，断言真实响应语义，不碰源码。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { resetStatsCacheForTest } from "../src/stats-cache.ts";

const base = {
  mode: "lite" as const,
  embedding: { model: "none", endpoint: "", dtype: "q8", dim: 512, enabled: false },
  llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
  fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
  corsOrigins: ["*"],
};

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let dir2: string;
let ctx2: AppContext;
let app2: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-cov3-health-"));
  ctx = await createContext(loadConfig({ ...base, sqlitePath: join(dir, "api.db") }));
  app = await buildServer(ctx);
  await app.ready();

  // 故障注入上下文：stats 与 navVersionProbe 恒抛错，raw 按 SQL 分流。
  dir2 = mkdtempSync(join(tmpdir(), "navhub-cov3-health-fault-"));
  ctx2 = await createContext(loadConfig({ ...base, sqlitePath: join(dir2, "api.db") }));
  const repo2 = ctx2.repo as unknown as Record<string, unknown>;
  repo2.stats = async () => { throw new Error("stats down"); };
  repo2.navVersionProbe = async () => { throw new Error("probe down"); };
  app2 = await buildServer(ctx2);
  await app2.ready();
});

afterAll(async () => {
  await app.close(); await ctx.close(); rmSync(dir, { recursive: true, force: true });
  await app2.close(); await ctx2.close(); rmSync(dir2, { recursive: true, force: true });
});

describe("health 探针降级分支", () => {
  it("stats 抛错 → /api/health 仍 200 但 db.ok=false、stats=null、navSnapshot 缺席", async () => {
    const res = await app2.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.db.ok).toBe(false);
    expect(body.stats).toBeNull();
    expect(body.navSnapshot).toBeUndefined();
  });

  it("就绪探针 DB 抛错 → 503 且错误文案收敛为「数据库连接失败」", async () => {
    const repo2 = ctx2.repo as unknown as Record<string, unknown>;
    const origRaw = ctx2.repo.raw.bind(ctx2.repo);
    repo2.raw = async () => { throw new Error("boom-internal-detail"); };
    try {
      const res = await app2.inject({ method: "GET", url: "/api/ready" });
      expect(res.statusCode).toBe(503);
      expect(res.json().db).toMatchObject({ ok: false, error: "数据库连接失败" });
    } finally {
      repo2.raw = origRaw;
    }
  });

  it("就绪探针 DB 挂起 → 2s 超时 503 且错误文案带「超时」", async () => {
    const repo2 = ctx2.repo as unknown as Record<string, unknown>;
    const origRaw = ctx2.repo.raw.bind(ctx2.repo);
    repo2.raw = () => new Promise(() => { /* 永不返回，触发探针超时 */ });
    try {
      const res = await app2.inject({ method: "GET", url: "/api/ready" });
      expect(res.statusCode).toBe(503);
      expect(String(res.json().db.error)).toContain("超时");
    } finally {
      repo2.raw = origRaw;
    }
  }, 15_000);
});

describe("stats 维护与趋势端点", () => {
  it("维护四端点：status / checkpoint（合法+非法回退）/ optimize / vacuum / backups", async () => {
    const status = await app.inject({ method: "GET", url: "/api/admin/maintenance/status" });
    expect(status.statusCode).toBe(200);

    const checkpoint = await app.inject({ method: "POST", url: "/api/admin/maintenance/checkpoint", payload: { mode: "full" } });
    expect(checkpoint.statusCode).toBe(200);
    // 非法 mode 回退 passive，不 400（容错口径）
    const fallback = await app.inject({ method: "POST", url: "/api/admin/maintenance/checkpoint", payload: { mode: "bogus" } });
    expect(fallback.statusCode).toBe(200);

    const optimize = await app.inject({ method: "POST", url: "/api/admin/maintenance/optimize", payload: {} });
    expect(optimize.statusCode).toBe(200);

    const vacuum = await app.inject({ method: "POST", url: "/api/admin/maintenance/vacuum", payload: {} });
    expect(vacuum.statusCode).toBe(200);

    const backups = await app.inject({ method: "GET", url: "/api/admin/maintenance/backups" });
    expect(backups.statusCode).toBe(200);
  });

  it("copilot 事件汇总与仪表盘三端点可达", async () => {
    const copilot = await app.inject({ method: "GET", url: "/api/admin/copilot/events?days=7" });
    expect(copilot.statusCode).toBe(200);
    const overview = await app.inject({ method: "GET", url: "/api/admin/dashboard/overview" });
    expect(overview.statusCode).toBe(200);
    expect(overview.json().overview).toBeDefined();
    const security = await app.inject({ method: "GET", url: "/api/admin/dashboard/security?hours=24" });
    expect(security.statusCode).toBe(200);
    const searchAi = await app.inject({ method: "GET", url: "/api/admin/dashboard/search-ai?days=30" });
    expect(searchAi.statusCode).toBe(200);
    expect(searchAi.json().days).toBe(30);
    const trends = await app.inject({ method: "GET", url: "/api/admin/stats/trends?days=30" });
    expect(trends.statusCode).toBe(200);
    const userCenter = await app.inject({ method: "GET", url: "/api/admin/user-center/metrics" });
    expect(userCenter.statusCode).toBe(200);
    expect(userCenter.json().ok).toBe(true);
  });

  it("健康趋势：种子行按天分桶（成功/失败/延迟与空延迟分支）", async () => {
    const now = Date.now();
    const categoryId = await ctx.repo.ensureUncategorized();
    const site = await ctx.repo.createSite({ url: "https://trend-fixture.example.com", title: "趋势夹具", categoryId });
    await ctx.repo.run(
      "INSERT INTO health_checks (site_id, checked_at, ok, latency_ms) VALUES (?,?,?,?)",
      [site.id, now - 1000, 1, 120],
    );
    await ctx.repo.run(
      "INSERT INTO health_checks (site_id, checked_at, ok, latency_ms) VALUES (?,?,?,?)",
      [site.id, now - 2000, 0, null],
    );
    const res = await app.inject({ method: "GET", url: "/api/admin/health/trend?days=3" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.days).toBe(3);
    expect(body.points).toHaveLength(3);
    expect(body.total).toBe(2);
    const today = body.points[body.points.length - 1];
    expect(today).toMatchObject({ checked: 2, failed: 1, rate: 50, avgLatencyMs: 120 });
  });

  it("SSE 流 once=1：推 init 事件后结束", async () => {
    const res = await app.inject({ method: "GET", url: "/api/admin/dashboard/stream?once=1" });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("event: init");
  });

  it("checkpoint 无 body → 按缺省 passive 执行并落审计（不 400）", async () => {
    const before = await ctx.repo.listAuditLogs({ action: "db.checkpoint" });
    const res = await app.inject({ method: "POST", url: "/api/admin/maintenance/checkpoint" });
    expect(res.statusCode).toBe(200);
    expect(res.json().ok).toBe(true);
    const after = await ctx.repo.listAuditLogs({ action: "db.checkpoint" });
    expect(after.items.length).toBe(before.items.length + 1);
    expect(JSON.stringify(after.items[0]?.diff ?? "")).toContain('"mode":"passive"');
  });

  it("健康趋势：未来时间戳行计入 total 但不进分桶", async () => {
    const before = (await app.inject({ method: "GET", url: "/api/admin/health/trend?days=3" })).json();
    const checkedBefore = before.points.reduce((n: number, p: { checked: number }) => n + p.checked, 0);
    const categoryId = await ctx.repo.ensureUncategorized();
    const site = await ctx.repo.createSite({ url: "https://trend-future.example.com", title: "未来行夹具", categoryId });
    await ctx.repo.run(
      "INSERT INTO health_checks (site_id, checked_at, ok, latency_ms) VALUES (?,?,?,?)",
      [site.id, Date.now() + 2 * 86_400_000, 1, 50],
    );
    const res = await app.inject({ method: "GET", url: "/api/admin/health/trend?days=3" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    // 窗口外（未来）行被 series 捞到、计入 total，但没有对应日期桶 → points 不变
    expect(body.total).toBe(before.total + 1);
    expect(body.points.reduce((n: number, p: { checked: number }) => n + p.checked, 0)).toBe(checkedBefore);
  });

  it("SSE 流 once=true：与 once=1 同口径，推 init 后结束", async () => {
    const res = await app.inject({ method: "GET", url: "/api/admin/dashboard/stream?once=true" });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("event: init");
  });

  it("SSE 流 stats 故障时 init 降级：200 但不推 init 事件", async () => {
    const res = await app2.inject({ method: "GET", url: "/api/admin/dashboard/stream?once=1" });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain("event: init");
  });
});

/** 读 SSE 流直到出现目标事件或超时；返回累计文本与状态码。 */
async function readSseUntil(url: string, needle: string, timeoutMs: number): Promise<{ text: string; status: number }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let text = "";
  let status = 0;
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    status = res.status;
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    while (!text.includes(needle)) {
      const { done, value } = await reader.read();
      if (done) break;
      text += dec.decode(value, { stream: true });
    }
  } catch {
    // 超时中止：返回已读到的部分
  } finally {
    clearTimeout(timer);
    ctrl.abort();
  }
  return { text, status };
}

describe("SSE 实时流（真实监听）", () => {
  let baseUrl: string;
  let faultUrl: string;

  beforeAll(async () => {
    await app.listen({ port: 0, host: "127.0.0.1" });
    const addr = app.server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
    await app2.listen({ port: 0, host: "127.0.0.1" });
    const addr2 = app2.server.address() as { port: number };
    faultUrl = `http://127.0.0.1:${addr2.port}`;
  });

  it("常驻流：init 后 3s 心跳推 tick（含队列深度），断开后服务无恙", async () => {
    const { text, status } = await readSseUntil(`${baseUrl}/api/admin/dashboard/stream`, "event: tick", 10_000);
    expect(status).toBe(200);
    expect(text).toContain("event: init");
    expect(text).toContain("event: tick");
    expect(text).toContain('"queue"');
    const health = await fetch(`${baseUrl}/api/health`);
    expect(health.status).toBe(200);
  }, 15_000);

  it("stats 故障时心跳容错：流保持 200、init 与 tick 均不推，服务不崩", async () => {
    const { text, status } = await readSseUntil(`${faultUrl}/api/admin/dashboard/stream`, "event: tick", 5_000);
    expect(status).toBe(200);
    expect(text).not.toContain("event: init");
    expect(text).not.toContain("event: tick");
    const health = await fetch(`${faultUrl}/api/health`);
    expect(health.status).toBe(200);
  }, 15_000);

  it("客户端在 init 计算中途断开：服务端静默丢弃推送、不崩", async () => {
    const repo = ctx.repo as unknown as Record<string, unknown>;
    const origStats = ctx.repo.stats.bind(ctx.repo);
    repo.stats = async () => {
      await new Promise((r) => setTimeout(r, 400));
      return origStats();
    };
    resetStatsCacheForTest(ctx);
    try {
      const ctrl = new AbortController();
      const pending = fetch(`${baseUrl}/api/admin/dashboard/stream`, { signal: ctrl.signal }).catch(() => undefined);
      // init 尚在等 stats（400ms）时断开：sendEvent 应见流已销毁而静默丢弃
      await new Promise((r) => setTimeout(r, 120));
      ctrl.abort();
      await pending;
      await new Promise((r) => setTimeout(r, 700));
    } finally {
      repo.stats = origStats;
      resetStatsCacheForTest(ctx);
    }
    const health = await fetch(`${baseUrl}/api/health`);
    expect(health.status).toBe(200);
    expect((await health.json()).db.ok).toBe(true);
  }, 15_000);
});
