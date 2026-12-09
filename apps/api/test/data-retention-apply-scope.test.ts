/**
 * data_retention 灰度 applyScope（DS-09）。
 *
 * applyScope="telemetry"：主阶段（rollup 删 events 明细、匿名场景/派生快讯
 * 回收）保持 dry-run，只对副作用（超期遥测 + 用户自定义保留删除）开真删。
 * 真删不可逆，所以这里用真实临时库验证：遥测行真的被删、events 明细行
 * 真的还在、事件里 applyScope 落盘为 telemetry。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { handleDataRetention, previewDataRetention } from "../src/jobs/tasks/data-retention.task.ts";
import type { JobRunHandle } from "../src/jobs.ts";

let dir: string;
let ctx: AppContext;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-retention-scope-"));
  ctx = await createContext(loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "api.db"),
    authRequired: false,
    embedding: { model: "none", endpoint: "", dtype: "q8", dim: 512, cacheDir: join(dir, "models"), enabled: false },
    llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
    fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
    corsOrigins: ["*"],
  }));
});

afterAll(async () => {
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

function run(): JobRunHandle {
  return {
    jobId: "retention-scope-test",
    runToken: "t1",
    kind: "data_retention",
    signal: new AbortController().signal,
    deadlineAt: 0,
    shouldStop: () => false,
  };
}

async function seedOldRows(now: number) {
  const old = now - 100 * 86_400_000;
  await ctx.repo.raw("INSERT INTO health_checks (site_id, checked_at, ok) VALUES (?, ?, 1)", ["s1", old]);
  await ctx.repo.raw(
    "INSERT INTO llm_usage (id, scenario, source, model, created_at) VALUES (?, ?, ?, ?, ?)",
    ["u1", "test", "test", "test-model", old],
  );
  await ctx.repo.raw("INSERT INTO events (kind, created_at) VALUES (?, ?)", ["click", old]);
}

async function counts() {
  const q = async (sql: string) => Number((await ctx.repo.raw(sql))[0]?.count ?? 0);
  return {
    health: await q("SELECT COUNT(*) AS count FROM health_checks"),
    usage: await q("SELECT COUNT(*) AS count FROM llm_usage"),
    events: await q("SELECT COUNT(*) AS count FROM events WHERE kind = 'click'"),
  };
}

async function lastRetentionEventMeta(): Promise<Record<string, unknown>> {
  const rows = await ctx.repo.raw(
    "SELECT meta FROM events WHERE kind = 'data_retention' ORDER BY id DESC LIMIT 1",
  );
  return JSON.parse(String(rows[0]?.meta ?? "{}")) as Record<string, unknown>;
}

describe("data_retention applyScope 灰度（DS-09）", () => {
  it("telemetry：遥测真删、events 明细仍在、事件落盘 applyScope=telemetry", async () => {
    const now = Date.now();
    await seedOldRows(now);
    expect(await counts()).toEqual({ health: 1, usage: 1, events: 1 });
    await handleDataRetention(ctx, { mode: "rollup", apply: false, applyScope: "telemetry", telemetryDays: 90 }, run());
    expect(await counts()).toEqual({ health: 0, usage: 0, events: 1 });
    const meta = await lastRetentionEventMeta();
    expect(meta.applyScope).toBe("telemetry");
    expect(meta.apply).toBe(false);
    expect((meta.telemetry as { healthChecks: number }).healthChecks).toBe(1);
    expect((meta.telemetry as { llmUsage: number }).llmUsage).toBe(1);
  });

  it("telemetry 配 cleanup 模式也放行（主阶段恒 dry-run），不抛错", async () => {
    const now = Date.now();
    await seedOldRows(now);
    await expect(
      handleDataRetention(ctx, { mode: "cleanup", apply: false, applyScope: "telemetry", telemetryDays: 90 }, run()),
    ).resolves.toBeUndefined();
    // 测试 1 残留的 1 条 click 明细 + 本轮新种的 1 条，都必须还在
    expect(await counts()).toEqual({ health: 0, usage: 0, events: 2 });
    expect((await lastRetentionEventMeta()).applyScope).toBe("telemetry");
  });

  it("previewDataRetention 剥掉 applyScope：什么都不删", async () => {
    const now = Date.now();
    await seedOldRows(now);
    const preview = await previewDataRetention(ctx, { mode: "rollup", apply: false, applyScope: "telemetry", telemetryDays: 90 });
    expect(preview.apply).toBe(false);
    // 前两轮残留的 2 条 click 明细 + 本轮新种的 1 条，预览一行都不删
    expect(await counts()).toEqual({ health: 1, usage: 1, events: 3 });
  });
});
