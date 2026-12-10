/**
 * 订阅源同步异步化（B3）：POST /api/plugins/taps/:id/sync 改为 202 入队。
 *
 * 旧契约是「请求内拉一次远端清单、逐条校验导入、返回 200 + 全量结果」——
 * 清单长度来自远端，单次请求能拖成几分钟，超时/中断会丢一半进度。
 * 新契约（与 seed-sync 同款，沿用 backup_restore 的既有模式）：
 *   POST /api/plugins/taps/:id/sync → 202 { jobId, statusUrl, deduplicated }
 *   GET  /api/plugins/taps/sync/status/:jobId → { status, progress, result? }
 *   取消 / 重试复用通用 POST /api/jobs/:id/cancel|retry。
 * 在途去重按 (kind, tapId)：同一订阅源的二次提交返回同一个 jobId，
 * 不同订阅源可并行（各拿自己的 jobId）。
 *
 * guardedFetch 的 SSRF 守卫会拦掉 127.0.0.1，所以这里替换掉这一个导出
 * （其余 @navhub/ai 导出保持原样），把"远端清单"变成可控字符串
 * （与 tap-sync-import.test.ts 同款做法）。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const hoisted = vi.hoisted(() => {
  return { body: "[]", status: 200, calls: 0 };
});

vi.mock("@navhub/ai", async (importOriginal) => {
  const mod = (await importOriginal()) as Record<string, unknown>;
  return {
    ...mod,
    guardedFetch: async () => {
      hoisted.calls++;
      return { status: hoisted.status, body: hoisted.body, url: "mocked://tap", redirects: [], headers: {} };
    },
  };
});

const { validateAndCleanPluginManifest } = await import("@navhub/core");
const { buildServer } = await import("../src/server.ts");
const { createContext } = await import("../src/context.ts");
const { loadConfig } = await import("../src/config.ts");
const { JobRunner } = await import("../src/jobs.ts");

let dir: string;
let ctx: any;
let app: any;

function themeManifest(name: string) {
  const validated = validateAndCleanPluginManifest({
    manifestVersion: 1,
    kind: "theme",
    name,
    description: "集成测试用主题",
    version: "1.0.0",
    tags: ["测试"],
    payload: { accent: "violet", tokens: { "--primary": "262 83% 58%" } },
  });
  if (!validated.ok) throw new Error("清单不合法：" + validated.errors.join("; "));
  return validated.manifest;
}

function tapPayload(names: string[]): string {
  return JSON.stringify(
    names.map((name) => ({
      manifestVersion: 1,
      kind: "theme",
      name,
      description: "远端清单条目",
      version: "1.0.0",
      tags: ["测试"],
      payload: { accent: "violet", tokens: { "--primary": "262 83% 58%" } },
    })),
  );
}

async function getTap(id: string): Promise<any> {
  // P14-C2 拆表后订阅源落 plugin_taps 表（上方 Blob 种子在首访时迁移）；
  // 表内无值是 null，对外契约是省略键——在此归一成 undefined 与旧断言同口径。
  const tap = await ctx.repo.getPluginTap(id);
  return tap ? { ...tap, lastSyncedAt: tap.lastSyncedAt ?? undefined } : tap;
}

/** 认领并跑完所有待办任务（与 backup-async-api.test.ts 同款驱动方式） */
async function tick(): Promise<void> {
  await new JobRunner(ctx, { enableCron: false }).tick();
}

async function postTapSync(id: string): Promise<{ statusCode: number; body: any }> {
  const res = await app.inject({ method: "POST", url: `/api/plugins/taps/${id}/sync` });
  return { statusCode: res.statusCode, body: res.json() };
}

async function getTapSyncStatus(jobId: string): Promise<{ statusCode: number; body: any }> {
  const res = await app.inject({ method: "GET", url: `/api/plugins/taps/sync/status/${jobId}` });
  return { statusCode: res.statusCode, body: res.json() };
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-tap-sync-async-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "api.db"),
    auth: { enabled: false },
    embedding: { enabled: false },
  });
  ctx = await createContext(config);
  app = await buildServer(ctx);
  await app.ready();

  await ctx.repo.setSystemState("plugins:taps", [
    { id: "tap-1", name: "测试订阅源一", url: "https://tap-1.invalid/list.json", description: "" },
    { id: "tap-2", name: "测试订阅源二", url: "https://tap-2.invalid/list.json", description: "" },
  ]);
});

afterAll(async () => {
  vi.resetModules();
  if (app) await app.close();
  if (ctx) await ctx.close();
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Windows 上 SQLite 文件句柄异步释放
  }
});

describe("POST /api/plugins/taps/:id/sync 异步入队", () => {
  it("返回 202 + jobId + statusUrl，请求内不再同步执行", async () => {
    hoisted.body = tapPayload(["Tap 新甲", "Tap 新乙"]);
    const { statusCode, body } = await postTapSync("tap-1");
    expect(statusCode).toBe(202);
    expect(body.ok).toBe(true);
    expect(typeof body.jobId).toBe("string");
    expect(String(body.statusUrl)).toContain(body.jobId);
    expect(body.deduplicated).toBe(false);

    // 异步的证据：请求已返回，但订阅源尚未同步（lastSyncedAt 仍未写）
    expect((await getTap("tap-1")).lastSyncedAt).toBeUndefined();

    // job 行真实落库
    const rows = await ctx.repo.raw("SELECT kind, status, payload FROM jobs WHERE id = ?", [body.jobId]);
    expect(rows).toHaveLength(1);
    expect(String(rows[0]!.kind)).toBe("plugin_tap_sync");
    expect(String(rows[0]!.status)).toBe("pending");
    expect(JSON.parse(String(rows[0]!.payload)).tapId).toBe("tap-1");
  });

  it("同源在途二次提交去重：返回同一个 jobId，不另起任务", async () => {
    const first = await postTapSync("tap-1");
    expect(first.statusCode).toBe(202);
    const second = await postTapSync("tap-1");
    expect(second.statusCode).toBe(202);
    expect(second.body.jobId).toBe(first.body.jobId);
    expect(second.body.deduplicated).toBe(true);

    const rows = await ctx.repo.raw("SELECT COUNT(*) AS c FROM jobs WHERE kind = 'plugin_tap_sync'");
    expect(Number(rows[0]!.c)).toBe(1);
  });

  it("不同订阅源可并行：各拿自己的 jobId", async () => {
    const first = await postTapSync("tap-1");
    expect(first.statusCode).toBe(202);
    const other = await postTapSync("tap-2");
    expect(other.statusCode).toBe(202);
    expect(other.body.jobId).not.toBe(first.body.jobId);
    expect(other.body.deduplicated).toBe(false);

    // 两条都跑完，不污染后续用例的 tick
    await tick();
    const st1 = await getTapSyncStatus(first.body.jobId);
    const st2 = await getTapSyncStatus(other.body.jobId);
    expect(st1.body.status).toBe("done");
    expect(st2.body.status).toBe("done");
  });

  it("tick 执行后 status 变 done，结果与旧同步口径一致", async () => {
    // 预置一个同名插件：清单里同名的那条应被记为 skippedDuplicate
    await ctx.repo.createPlugin({
      manifest: themeManifest("去重种子"),
      status: "published",
      source: "user",
      author: "测试",
    });
    hoisted.body = tapPayload(["同步甲", "同步乙", "去重种子"]);
    const { body } = await postTapSync("tap-1");
    await tick();

    const { statusCode, body: st } = await getTapSyncStatus(body.jobId);
    expect(statusCode).toBe(200);
    expect(st.status).toBe("done");
    expect(st.result).toBeTruthy();
    expect(st.result.fetchedCount).toBe(3);
    expect(st.result.processedCount).toBe(3);
    expect(st.result.importedCount).toBe(2);
    expect(st.result.skippedDuplicate).toBe(1);
    expect(st.result.rejectedInvalid).toBe(0);
    expect(st.result.failedWrite).toBe(0);
    expect(st.result.truncated).toBe(false);
    expect(st.result.tap.id).toBe("tap-1");
    expect(st.result.tap.pluginCount).toBe(3);

    // 落盘的证据：订阅源记录已回写
    const tap = await getTap("tap-1");
    expect(tap.lastSyncedAt).toBeGreaterThan(0);
    expect(tap.pluginCount).toBe(3);
  });

  it("status 端点只认 plugin_tap_sync：未知 id 与其它 kind 一律 404", async () => {
    const unknown = await getTapSyncStatus("00000000-0000-0000-0000-000000000000");
    expect(unknown.statusCode).toBe(404);

    const otherId = await ctx.repo.enqueueJob("recompute_rank", {});
    const other = await getTapSyncStatus(otherId);
    expect(other.statusCode).toBe(404);
    await ctx.repo.cancelJob(otherId);
  });

  it("不存在的订阅源 404，不入队", async () => {
    const { statusCode } = await postTapSync("tap-missing");
    expect(statusCode).toBe(404);
    const rows = await ctx.repo.raw(
      "SELECT COUNT(*) AS c FROM jobs WHERE kind = 'plugin_tap_sync' AND status IN ('pending', 'running', 'retrying', 'cancelling')",
    );
    expect(Number(rows[0]!.c)).toBe(0);
  });

  it("pending 任务取消后不再执行，订阅源记录不动", async () => {
    const before = await getTap("tap-1");
    const { body } = await postTapSync("tap-1");
    const cancelRes = await app.inject({ method: "POST", url: `/api/jobs/${body.jobId}/cancel` });
    expect(cancelRes.statusCode).toBe(200);
    expect(cancelRes.json().status).toBe("cancelled");

    await tick();
    const st = await getTapSyncStatus(body.jobId);
    expect(st.body.status).toBe("cancelled");
    expect(st.body.result).toBeNull();

    const after = await getTap("tap-1");
    expect(after.lastSyncedAt).toBe(before.lastSyncedAt);
    expect(after.pluginCount).toBe(before.pluginCount);
  });

  it("远端响应异常：任务不落假成功，error 原文进状态端点", async () => {
    hoisted.status = 500;
    hoisted.body = "";
    try {
      const { body } = await postTapSync("tap-1");
      await tick();
      const st = await getTapSyncStatus(body.jobId);
      // 首败不落 failed 也不落 'retrying'：Runner 的 completeJob 把未耗尽的失败
      // 写回 'pending' + error + next_run_at（等退避后自动重跑），'retrying'
      // 只出现在事件总线推送里、库里没有这一态。状态端点如实报库值。
      expect(st.body.status).toBe("pending");
      expect(st.body.result).toBeNull();
      expect(String(st.body.error)).toContain("订阅源响应异常 (HTTP 500)");
      expect(st.body.attempts).toBe(1);
      expect(st.body.nextRunAt).toBeGreaterThan(Date.now());
      // 已在自动重试队列里：手动重试无意义（retryJob 只认 failed/cancelled）
      expect(st.body.retryable).toBe(false);
    } finally {
      hoisted.status = 200;
    }
  });
});

describe("Runner 关闭（NAVHUB_JOBS_ENABLED=0）时请求内跑完", () => {
  // round9 E2E 实证：Runner 关闭时入队任务无人认领，状态端点一直 pending，
  // 前端轮询 10 分钟才报错。修复：入队后请求内认领执行并落终态。
  it("远端 404：POST 返回后状态已是 failed，error 原文可读", async () => {
    process.env.NAVHUB_JOBS_ENABLED = "0";
    hoisted.status = 404;
    hoisted.body = "";
    try {
      const { statusCode, body } = await postTapSync("tap-2");
      expect(statusCode).toBe(202);
      const st = await getTapSyncStatus(body.jobId);
      expect(st.body.status).toBe("failed");
      expect(String(st.body.error)).toContain("订阅源响应异常 (HTTP 404)");
      expect(st.body.result).toBeNull();
      expect(st.body.retryable).toBe(true);
    } finally {
      hoisted.status = 200;
      delete process.env.NAVHUB_JOBS_ENABLED;
    }
  });

  it("远端 403：error 带真实状态码（不写死 404，出口不同状态码不同）", async () => {
    // 2026-12-09 CI 实证：example.com 对 CI 出口回 403 而非 404，
    // 服务端如实报 HTTP 403 是正确行为；写死 404 的断言在 E2E 侧假红。
    process.env.NAVHUB_JOBS_ENABLED = "0";
    hoisted.status = 403;
    hoisted.body = "";
    try {
      const { statusCode, body } = await postTapSync("tap-2");
      expect(statusCode).toBe(202);
      const st = await getTapSyncStatus(body.jobId);
      expect(st.body.status).toBe("failed");
      expect(String(st.body.error)).toContain("订阅源响应异常 (HTTP 403)");
      expect(st.body.result).toBeNull();
    } finally {
      hoisted.status = 200;
      delete process.env.NAVHUB_JOBS_ENABLED;
    }
  });

  it("远端 200 但清单不是 JSON：failed 且 error 是人话原因", async () => {
    process.env.NAVHUB_JOBS_ENABLED = "0";
    hoisted.status = 200;
    hoisted.body = "<!doctype html><html><body>portal</body></html>";
    try {
      const { statusCode, body } = await postTapSync("tap-2");
      expect(statusCode).toBe(202);
      const st = await getTapSyncStatus(body.jobId);
      expect(st.body.status).toBe("failed");
      expect(String(st.body.error)).toContain("订阅源清单不是有效的 JSON");
      expect(String(st.body.error)).not.toContain("Unexpected token");
      expect(st.body.result).toBeNull();
    } finally {
      delete process.env.NAVHUB_JOBS_ENABLED;
    }
  });

  it("远端正常：POST 返回后状态已是 done，结果与异步口径一致", async () => {
    process.env.NAVHUB_JOBS_ENABLED = "0";
    hoisted.body = tapPayload(["内联同步甲"]);
    try {
      const { statusCode, body } = await postTapSync("tap-2");
      expect(statusCode).toBe(202);
      const st = await getTapSyncStatus(body.jobId);
      expect(st.body.status).toBe("done");
      expect(st.body.result.importedCount).toBe(1);
      expect(st.body.result.tap.id).toBe("tap-2");
    } finally {
      delete process.env.NAVHUB_JOBS_ENABLED;
    }
  });
});
