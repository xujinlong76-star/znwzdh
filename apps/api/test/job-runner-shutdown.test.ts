/**
 * JobRunner 停机中止的回归测试。
 * 使用真实 SQLite 仓储，验证 shutdown → cancelling → cancelled 的状态顺序。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { JobRunner, isJobInFlight } from "../src/jobs.ts";

let dir: string;
let ctx: AppContext;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-shutdown-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "shutdown.db"),
    embedding: { model: "Xenova/bge-small-zh-v1.5", endpoint: "https://hf-mirror.com", dtype: "q8", cacheDir: join(dir, "models"), dim: 512, enabled: false },
    llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
    fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
    corsOrigins: ["*"],
    auth: { enabled: false },
  });
  ctx = await createContext(config);
});

afterAll(async () => {
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("JobRunner 优雅停机", () => {
  it("stop 立即中止本 Runner 的在途任务，handler 结算后收 cancelled", async () => {
    const jobId = await ctx.repo.enqueueJob("recompute_rank", {});
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let started!: () => void;
    const handlerStarted = new Promise<void>((resolve) => { started = resolve; });
    let signal: AbortSignal | undefined;
    const runner = new JobRunner(ctx);
    runner.taskRegistry.register("recompute_rank", async ({ run }) => {
      signal = run.signal;
      started();
      await gate;
    });

    const ticking = runner.tick();
    try {
      await handlerStarted;
      expect(signal?.aborted).toBe(false);
      runner.stop();
      expect(signal?.aborted).toBe(true);

      const deadline = Date.now() + 2_000;
      while (Date.now() < deadline) {
        const row = (await ctx.repo.raw("SELECT status FROM jobs WHERE id = ?", [jobId]))[0];
        if (String(row?.status) === "cancelling") break;
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
      expect(String((await ctx.repo.raw("SELECT status FROM jobs WHERE id = ?", [jobId]))[0]?.status)).toBe("cancelling");
      expect(isJobInFlight(jobId)).toBe(true);
    } finally {
      release();
      await ticking;
    }

    expect(isJobInFlight(jobId)).toBe(false);
    expect(String((await ctx.repo.raw("SELECT status FROM jobs WHERE id = ?", [jobId]))[0]?.status)).toBe("cancelled");
    expect(String((await ctx.repo.raw("SELECT error FROM jobs WHERE id = ?", [jobId]))[0]?.error)).toContain("服务停机");
  });
});
