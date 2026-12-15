/**
 * 第 37 轮 health_check DNS 回退守卫（2026-12-12 采集实测）：
 * 巡检专用 8.8.8.8 在服务器网络被 UDP 拦截时，金丝雀恒失败会让
 * health_check 每天整轮失败。修复口径：专用解析器失败后，系统解析器
 * 再过同一金丝雀；系统解析器可信才继续巡检，两路都不可信才失败。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import type { JobRunHandle } from "../src/jobs.ts";
import { handleHealthCheck } from "../src/jobs/tasks/health-check.task.ts";

let dir: string;
let ctx: AppContext;

const runHandle = (): JobRunHandle => ({
  jobId: "test-round37-health-dns",
  runToken: "test-round37-health-dns-token",
  kind: "health_check",
  signal: new AbortController().signal,
  deadlineAt: 0,
  shouldStop: () => false,
});

const emptySelection = async () => ({
  targets: [],
  quota: { backfill: 0, refresh: 0 },
  picked: { backfill: 0, refresh: 0 },
  depth: { unchecked: 0, checked: 0 },
});

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-round37-health-dns-"));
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
    fetch: {
      timeoutMs: 1000,
      maxBytes: 262144,
      maxRedirects: 2,
      allowPrivateNetworks: false,
      userAgent: "NavHubTest/0.1",
    },
    corsOrigins: ["*"],
  });
  ctx = await createContext(config);
});

afterAll(async () => {
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("health_check DNS 金丝雀回退", () => {
  it("专用解析器不可达、系统解析器可信时继续巡检", async () => {
    await expect(
      handleHealthCheck(ctx, { limit: 1 }, runHandle(), emptySelection, {
        dnsResolver: {
          lookup: async () => {
            throw new Error("UDP 8.8.8.8 timeout");
          },
        },
        systemResolver: {
          lookup: async () => [{ address: "93.184.215.14" }],
        },
      }),
    ).resolves.toBeUndefined();
  });

  it("系统解析器落入受保护网段时仍整轮失败", async () => {
    await expect(
      handleHealthCheck(ctx, { limit: 1 }, runHandle(), emptySelection, {
        dnsResolver: {
          lookup: async () => {
            throw new Error("UDP 8.8.8.8 timeout");
          },
        },
        systemResolver: {
          // 198.18/15 是 Fake-IP 网关正常合成段（verify 已放行），改用私网
          // 地址模拟「系统解析器不可信」，保持断言语义。
          lookup: async () => [{ address: "10.0.0.1" }],
        },
      }),
    ).rejects.toThrow(/专用解析器.*系统解析器/);
  });
});
