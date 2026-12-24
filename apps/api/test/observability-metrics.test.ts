/**
 * §6.3 可观测性补齐测试：运行时存储指标 + traceparent 透传。
 *
 * 覆盖：
 *  - /api/metrics 新增四族指标（写闸门直方图、system_states 行数、
 *    legacy 哈希账号数、存储读数可读性），且值随构造场景变化；
 *  - PG 连接池读数：Lite 整族省略（不假 0），pgPoolStats 对假池正确读数；
 *  - traceparent 解析（合法/畸形/全零/未来版本）与日志透传
 *    （带头请求的日志行含 traceId，畸形头不挂字段）。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { pgPoolStats } from "../src/metrics.ts";
import { parseTraceparent } from "../src/trace-context.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

const VALID_TID = "4bf92f3577b34da6a3ce929d0e0e4736";
const VALID_TRACEPARENT = `00-${VALID_TID}-00f067aa0ba902b7-01`;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-obs-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "obs.db"),
    embedding: { model: "Xenova/bge-small-zh-v1.5", endpoint: "https://hf-mirror.com", dtype: "q8", cacheDir: join(dir, "models"), dim: 512, enabled: false },
    llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
    fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
    corsOrigins: ["*"],
  });
  ctx = await createContext(config);
  // traceparent 日志断言需要真实日志输出：buildServer 在装配时读 NAVHUB_LOG_LEVEL
  process.env.NAVHUB_LOG_LEVEL = "info";
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  delete process.env.NAVHUB_LOG_LEVEL;
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

async function metricsText(): Promise<string> {
  const res = await app.inject({ method: "GET", url: "/api/metrics" });
  expect(res.statusCode).toBe(200);
  return res.body;
}

function gaugeValue(text: string, name: string): number {
  const m = text.match(new RegExp("^" + name + " ([0-9.]+)$", "m"));
  expect(m, `指标 ${name} 应出现在 /api/metrics`).not.toBeNull();
  return Number(m![1]);
}

describe("§6.3 运行时存储指标", () => {
  it("写闸门直方图与排队 gauge 出现，且写获取计数随写操作增长", async () => {
    await ctx.repo.createCategory({ id: "obs-cat", title: "观测类目" });
    const text = await metricsText();
    expect(text).toContain("# TYPE navhub_db_write_gate_wait_seconds histogram");
    expect(text).toContain('navhub_db_write_gate_wait_seconds_bucket{le="+Inf"}');
    const count1 = gaugeValue(text, "navhub_db_write_gate_wait_seconds_count");
    expect(count1).toBeGreaterThan(0);
    expect(text).toContain("# TYPE navhub_db_write_gate_queued gauge");

    await ctx.repo.createCategory({ id: "obs-cat-2", title: "观测类目二" });
    const count2 = gaugeValue(await metricsText(), "navhub_db_write_gate_wait_seconds_count");
    expect(count2).toBeGreaterThan(count1);
  });

  it("system_states 行数随写入增长（5s 缓存过期后）", async () => {
    const before = gaugeValue(await metricsText(), "navhub_system_states_rows");
    await ctx.repo.setSystemState("obs.test.a", 1);
    await ctx.repo.setSystemState("obs.test.b", 2);
    await ctx.repo.setSystemState("obs.test.c", 3);
    // 哨兵读数 5s 复用：等缓存过期再抓
    await new Promise((r) => setTimeout(r, 5_200));
    const after = gaugeValue(await metricsText(), "navhub_system_states_rows");
    expect(after).toBe(before + 3);
  }, 15_000);

  it("legacy 哈希账号数只数 scrypt$ 前缀（ADR-0012 口径）", async () => {
    const now = Date.now();
    await ctx.repo.run(
      "INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)",
      ["obs-user-1", "旧哈希用户", "legacy@obs.test", now, now],
    );
    await ctx.repo.run(
      "INSERT INTO account (id, account_id, provider_id, user_id, password, created_at, updated_at) VALUES (?, ?, 'credential', ?, ?, ?, ?)",
      ["obs-acc-1", "obs-user-1", "obs-user-1", "scrypt$16384$8$1$AAAA$AAAA", now, now],
    );
    await ctx.repo.run(
      "INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)",
      ["obs-user-2", "新哈希用户", "modern@obs.test", now, now],
    );
    await ctx.repo.run(
      "INSERT INTO account (id, account_id, provider_id, user_id, password, created_at, updated_at) VALUES (?, ?, 'credential', ?, ?, ?, ?)",
      ["obs-acc-2", "obs-user-2", "obs-user-2", "aabbcc:ddeeff", now, now],
    );
    await new Promise((r) => setTimeout(r, 5_200));
    const text = await metricsText();
    expect(gaugeValue(text, "navhub_auth_legacy_hash_accounts")).toBe(1);
    expect(gaugeValue(text, "navhub_storage_counts_readable")).toBe(1);
  }, 15_000);

  it("Lite 模式不导出 PG 连接池假 0；pgPoolStats 对 PG 池正确读数", async () => {
    const text = await metricsText();
    expect(text).not.toContain("navhub_pg_pool_connections");
    expect(pgPoolStats(ctx)).toBeNull();

    const fakePgCtx = {
      db: { dialect: "pg", pg: { totalCount: 7, idleCount: 5, waitingCount: 2 } },
    } as unknown as AppContext;
    expect(pgPoolStats(fakePgCtx)).toEqual({ total: 7, idle: 5, waiting: 2 });
  });
});

describe("traceparent 解析", () => {
  it("合法头解析出 traceId/parentId/sampled", () => {
    expect(parseTraceparent(VALID_TRACEPARENT)).toEqual({
      traceId: VALID_TID,
      parentId: "00f067aa0ba902b7",
      sampled: true,
    });
    expect(parseTraceparent(`00-${VALID_TID}-00f067aa0ba902b7-00`)?.sampled).toBe(false);
  });

  it("缺失/畸形/全零/大写一律 null", () => {
    expect(parseTraceparent(undefined)).toBeNull();
    expect(parseTraceparent("")).toBeNull();
    expect(parseTraceparent("not-a-traceparent")).toBeNull();
    expect(parseTraceparent(`ff-${VALID_TID}-00f067aa0ba902b7-01`)).toBeNull();
    expect(parseTraceparent(`00-${"0".repeat(32)}-00f067aa0ba902b7-01`)).toBeNull();
    expect(parseTraceparent(`00-${VALID_TID}-${"0".repeat(16)}-01`)).toBeNull();
    expect(parseTraceparent(`00-${VALID_TID.toUpperCase()}-00f067aa0ba902b7-01`)).toBeNull();
    expect(parseTraceparent(`00-${VALID_TID}-00f067aa0ba902b7`)).toBeNull();
    expect(parseTraceparent(`00-${VALID_TID}-00f067aa0ba902b7-01-extra`)).toBeNull();
  });

  it("未来版本允许尾随段，数组头取首值", () => {
    expect(parseTraceparent(`01-${VALID_TID}-00f067aa0ba902b7-01-future`)?.traceId).toBe(VALID_TID);
    expect(parseTraceparent([VALID_TRACEPARENT, "garbage"])?.traceId).toBe(VALID_TID);
  });
});

describe("traceparent 日志透传", () => {
  // 断言方式说明：pino 默认出口是 sonic-boom 直写 fd 1，不经 process.stdout.write，
  // 测试里劫持 stdout 抓不到真实日志行。改断言 req.log.bindings()——pino 把 child
  // bindings 合并进该请求每一条日志行，bindings 含 traceId 即日志行含 traceId。
  // 探针 hook 注册在 buildServer 之后、ready 之前：hook 按注册序执行，
  // buildServer 的 onRequest（挂 child）先跑，探针后跑，读到的即最终 bindings。
  let logApp: Awaited<ReturnType<typeof buildServer>>;
  const seen: Array<{ requestId: string; traceId: string | undefined; bindings: Record<string, unknown> }> = [];

  beforeAll(async () => {
    logApp = await buildServer(ctx);
    logApp.addHook("onRequest", async (req) => {
      seen.push({
        requestId: String(req.headers["x-request-id"] ?? ""),
        traceId: (req as { traceId?: string }).traceId,
        bindings: req.log.bindings() as Record<string, unknown>,
      });
      // 真发一行日志：证据日志里可直接 grep 到带 traceId 的真实日志行
      req.log.info({ probe: "obs-trace" }, "obs trace probe");
    });
    await logApp.ready();
  });

  afterAll(async () => {
    await logApp.close();
  });

  it("带合法 traceparent 的请求日志含 traceId", async () => {
    const res = await logApp.inject({
      method: "GET",
      url: "/api/health",
      headers: { traceparent: VALID_TRACEPARENT, "x-request-id": "obs-trace-1" },
    });
    expect(res.statusCode).toBe(200);
    const hit = seen.find((s) => s.requestId === "obs-trace-1");
    expect(hit).toBeDefined();
    expect(hit!.bindings.traceId).toBe(VALID_TID);
    expect(hit!.traceId).toBe(VALID_TID);
  });

  it("畸形 traceparent 不挂 traceId 字段且不报错", async () => {
    const res = await logApp.inject({
      method: "GET",
      url: "/api/health",
      headers: { traceparent: "garbage-header", "x-request-id": "obs-trace-2" },
    });
    expect(res.statusCode).toBe(200);
    const hit = seen.find((s) => s.requestId === "obs-trace-2");
    expect(hit).toBeDefined();
    expect("traceId" in hit!.bindings).toBe(false);
    expect(hit!.traceId).toBeUndefined();
  });

  it("无 traceparent 头同样不挂 traceId（不自造）", async () => {
    const res = await logApp.inject({
      method: "GET",
      url: "/api/health",
      headers: { "x-request-id": "obs-trace-3" },
    });
    expect(res.statusCode).toBe(200);
    const hit = seen.find((s) => s.requestId === "obs-trace-3");
    expect(hit).toBeDefined();
    expect("traceId" in hit!.bindings).toBe(false);
  });
});
