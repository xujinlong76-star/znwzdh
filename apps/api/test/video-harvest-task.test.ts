/**
 * 视频采集任务（video_harvest，W4-05）。
 *
 * 覆盖：
 *  1. 调度登记：DEFAULT_CRON_SCHEDULES 每 6 小时一轮、DEFAULT_SCHEDULES 声明 X6H、
 *     cron 别名与 intervalMs 一致（与旧 GitHub Actions 每 6 小时定时同频）；
 *  2. 注册表：JobRunner 构造即登记 handler（漏登记会在构造时抛错）；
 *  3. 触发：桩 fetch 下成功返回计数并记事件流；非 200 / 409 / 缺配置均抛错走重试；
 *  4. 手动触发：POST /api/jobs 的入队校验接受本 kind（RunJobInput + validateJobPayload），
 *     拼错 mode 被 strict 挡住。
 *
 * 真实出网触发不在单测里做（CI 不应依赖 web 服务与外网）；真实一轮的验证见任务模块
 * 头注释的手动触发方式，用临时库跑一次后查事件流。
 */
import { afterAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import {
  DEFAULT_CRON_SCHEDULES,
  DEFAULT_SCHEDULES,
  JobRunner,
  cronDue,
  scheduleCronOf,
} from "../src/jobs.ts";
import {
  VIDEO_HARVEST_EVENT_KIND,
  handleVideoHarvest,
  resolveVideoHarvestTrigger,
  triggerVideoHarvest,
} from "../src/jobs/tasks/video-harvest.task.ts";
import { RunJobInput, validateJobPayload } from "@navhub/core";

const dirs: string[] = [];
const contexts: AppContext[] = [];

async function makeCtx(): Promise<AppContext> {
  const dir = mkdtempSync(join(tmpdir(), "navhub-video-harvest-"));
  dirs.push(dir);
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "video-harvest.db"),
    embedding: {
      model: "X",
      endpoint: "https://hf-mirror.com",
      dtype: "q8",
      cacheDir: join(dir, "m"),
      dim: 512,
      enabled: false,
    },
    llm: { baseUrl: "https://x", apiKey: null, model: "m", timeoutMs: 1000 },
    fetch: { timeoutMs: 1000, maxBytes: 65536, maxRedirects: 1, allowPrivateNetworks: false, userAgent: "t" },
    corsOrigins: ["*"],
  });
  const ctx = await createContext(config);
  contexts.push(ctx);
  return ctx;
}

afterAll(async () => {
  for (const ctx of contexts) await ctx.close().catch(() => undefined);
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const HARVEST_OK_BODY = {
  success: true,
  mode: "hybrid",
  dryRun: false,
  indexNowSubmitted: 3,
  report: { totalAddedCount: 5, totalReplacedCount: 2, degradedKeywords: ["k1"] },
};

function stubFetchOk(capture: { url?: string; init?: Record<string, unknown> }) {
  return (async (url: string, init: Record<string, unknown>) => {
    capture.url = url;
    capture.init = init;
    return { status: 200, json: async () => HARVEST_OK_BODY };
  }) as unknown as typeof fetch;
}

describe("video_harvest：排期登记与 cron 别名", () => {
  it("每 6 小时一轮，声明 X6H，与 intervalMs 一致", () => {
    const entry = DEFAULT_CRON_SCHEDULES.find((s) => s.kind === "video_harvest");
    expect(entry).toBeDefined();
    expect(entry!.intervalMs).toBe(6 * 3_600_000);
    expect(DEFAULT_SCHEDULES.video_harvest.cron).toBe("X6H");
    expect(scheduleCronOf("video_harvest")).toBe("0 */6 * * *");
  });

  it("cronDue：6 点整到点，7 点整不到", () => {
    expect(cronDue(scheduleCronOf("video_harvest"), new Date(2026, 10, 30, 6, 0, 0))).toBe(true);
    expect(cronDue(scheduleCronOf("video_harvest"), new Date(2026, 10, 30, 7, 0, 0))).toBe(false);
    expect(cronDue(scheduleCronOf("video_harvest"), new Date(2026, 10, 30, 12, 0, 0))).toBe(true);
  });

  it("JobRunner 构造即登记 handler（漏登记会在构造时抛错）", async () => {
    const ctx = await makeCtx();
    const runner = new JobRunner(ctx, { intervalMs: 60_000 });
    expect(runner.taskRegistry.has("video_harvest")).toBe(true);
    expect(runner.taskRegistry.list()).toContain("video_harvest");
    runner.stop();
  });
});

describe("video_harvest：触发与事件流（桩 fetch，不出网）", () => {
  it("成功触发：POST web 端 cron 路由、带 Bearer 密钥，计数进事件流", async () => {
    const ctx = await makeCtx();
    const capture: { url?: string; init?: Record<string, unknown> } = {};
    const recordEvent = vi.fn().mockResolvedValue(undefined);
    const fakeCtx = { repo: { recordEvent } } as unknown as AppContext;
    await handleVideoHarvest(fakeCtx, {}, {
      fetchImpl: stubFetchOk(capture),
      webOrigin: "https://example.com/",
      cronSecret: "s3cret",
    });
    expect(capture.url).toBe("https://example.com/api/cron/video-harvest");
    const headers = capture.init?.["headers"] as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer s3cret");
    expect(capture.init?.["method"]).toBe("POST");
    expect(recordEvent).toHaveBeenCalledTimes(1);
    expect(recordEvent).toHaveBeenCalledWith(
      VIDEO_HARVEST_EVENT_KIND,
      expect.objectContaining({
        meta: expect.objectContaining({ added: 5, replaced: 2, degraded: 1, indexNowSubmitted: 3 }),
      }),
    );
    void ctx;
  });

  it("payload 透传：dryRun/categoryId/mode 进查询串", async () => {
    const capture: { url?: string } = {};
    const summary = await triggerVideoHarvest(
      { dryRun: true, categoryId: "cat-1", mode: "policy" },
      { fetchImpl: stubFetchOk(capture as never), webOrigin: "https://example.com", cronSecret: "s" },
    );
    expect(capture.url).toBe(
      "https://example.com/api/cron/video-harvest?dryRun=true&categoryId=cat-1&mode=policy",
    );
    expect(summary.added).toBe(5);
    expect(summary.mode).toBe("hybrid"); // 响应里的 mode 为准
  });

  it("非 200 / 409 撞锁都抛错（走 JobRunner 重试，不静默成功）", async () => {
    const failing = (status: number) =>
      (async () => ({ status, json: async () => ({ error: "x" }) })) as unknown as typeof fetch;
    await expect(
      triggerVideoHarvest({}, { fetchImpl: failing(500), webOrigin: "https://example.com", cronSecret: "s" }),
    ).rejects.toThrow("HTTP 500");
    await expect(
      triggerVideoHarvest({}, { fetchImpl: failing(409), webOrigin: "https://example.com", cronSecret: "s" }),
    ).rejects.toThrow("HTTP 409");
  });

  it("缺 web 地址 / 缺密钥都抛错（fail-closed，不静默跳过）", () => {
    const savedOrigin = process.env.NAVHUB_WEB_ORIGIN;
    const savedSite = process.env.NAVHUB_SITE_URL;
    const savedSecret = process.env.CRON_SECRET;
    try {
      delete process.env.NAVHUB_WEB_ORIGIN;
      delete process.env.NAVHUB_SITE_URL;
      delete process.env.CRON_SECRET;
      expect(() => resolveVideoHarvestTrigger({})).toThrow("NAVHUB_WEB_ORIGIN");
      expect(() => resolveVideoHarvestTrigger({ webOrigin: "https://example.com" })).toThrow("CRON_SECRET");
    } finally {
      if (savedOrigin !== undefined) process.env.NAVHUB_WEB_ORIGIN = savedOrigin;
      if (savedSite !== undefined) process.env.NAVHUB_SITE_URL = savedSite;
      if (savedSecret !== undefined) process.env.CRON_SECRET = savedSecret;
    }
  });
});

describe("video_harvest：手动触发入队校验", () => {
  it("RunJobInput + validateJobPayload 接受空 payload", () => {
    expect(RunJobInput.safeParse({ kind: "video_harvest", payload: {} }).success).toBe(true);
    expect(validateJobPayload("video_harvest", {})).toEqual({ ok: true, payload: {} });
    expect(
      validateJobPayload("video_harvest", { dryRun: true, mode: "autonomous" }),
    ).toEqual({ ok: true, payload: { dryRun: true, mode: "autonomous" } });
  });

  it("拼错 mode / 多余字段被 strict 挡住", () => {
    expect(validateJobPayload("video_harvest", { mode: "everything" }).ok).toBe(false);
    expect(validateJobPayload("video_harvest", { dryrun: true }).ok).toBe(false);
  });
});
