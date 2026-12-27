/**
 * /api/health 探测有界回归（fixall 2026-12-25 07:47 周期）。
 *
 * 真实缺陷：中枢 /api/health 对 cachedSiteStats 与 navVersionProbe 无界
 * await。DB 连接池耗尽/查询挂死时探针本身无限挂住，web 层 3s 探针只能
 * 报 degraded，且分不清「中枢挂死」与「中枢慢」。同文件 /api/ready 早已
 * 有 2s race，这里锁 /api/health 同口径有界：
 *   1. stats 与 navVersionProbe 永不 resolve 时，探针仍在界内返回；
 *   2. 存活语义不动：ok 恒 true、HTTP 200；
 *   3. 超时如实上报：db.ok=false、stats=null、warnings 含超时、
 *      navSnapshot 缺失，绝不用旧值冒充。
 * 摘掉 boundedProbe 任一处，本测试都会挂到 vitest 超时变红。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { HEALTH_PROBE_TIMEOUT_MS, HEALTH_STATS_TIMEOUT_MS } from "../src/routes/health.ts";

function makeConfig(dir: string) {
  return loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "api.db"),
    embedding: { model: "Xenova/bge-small-zh-v1.5", endpoint: "https://hf-mirror.com", dtype: "q8", cacheDir: join(dir, "models"), dim: 512, enabled: false },
    llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
    fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
    corsOrigins: ["*"],
  });
}

describe("/api/health 探测有界", () => {
  let dir: string;
  let ctx: AppContext;
  let app: Awaited<ReturnType<typeof buildServer>>;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-health-bounded-"));
    ctx = await createContext(makeConfig(dir));
    app = await buildServer(ctx);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("两项时限串行最坏仍在 web 层 3s 探针预算内", () => {
    expect(HEALTH_STATS_TIMEOUT_MS).toBeGreaterThan(0);
    expect(HEALTH_PROBE_TIMEOUT_MS).toBeGreaterThan(0);
    expect(HEALTH_STATS_TIMEOUT_MS + HEALTH_PROBE_TIMEOUT_MS).toBeLessThan(3_000);
  });

  it("stats 与 navVersionProbe 永不返回时探针仍在界内如实降级", async () => {
    const repo = ctx.repo as unknown as { stats: unknown; navVersionProbe: unknown };
    const origStats = repo.stats;
    const origProbe = repo.navVersionProbe;
    repo.stats = () => new Promise(() => {});
    repo.navVersionProbe = () => new Promise(() => {});
    try {
      const started = Date.now();
      const res = await app.inject({ method: "GET", url: "/api/health" });
      const elapsed = Date.now() - started;
      // 界内返回：两项时限 + 宽松调度余量；无界实现会在此挂死
      expect(elapsed).toBeLessThan(HEALTH_STATS_TIMEOUT_MS + HEALTH_PROBE_TIMEOUT_MS + 2_000);
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.ok).toBe(true);
      expect(body.db.ok).toBe(false);
      expect(body.stats).toBeNull();
      expect(body.warnings.some((w: string) => w.includes("stats 探测超时"))).toBe(true);
      expect(body.navSnapshot).toBeUndefined();
    } finally {
      repo.stats = origStats;
      repo.navVersionProbe = origProbe;
    }
  });
});
