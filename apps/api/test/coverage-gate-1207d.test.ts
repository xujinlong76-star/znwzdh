/**
 * 覆盖率门禁补课（轮次 69）：#490 CI run 47931488654 覆盖率门禁剩余 14 项。
 *
 * 本地定向覆盖复核（96 个相关测试文件，含并行 coverage-gate-1207.test.ts）：
 * health 函数 / enrich 行 / rank / scenes / stats 的缺口均已被并行文件覆盖
 * （定向跑三者均已超 floor），本文件只补并行文件未覆盖的 4 处：
 *  - p1-market-browse.ts 函数 +1：seed-sync 审计失败容错回调（403-405 行）
 *  - p5-shortlinks-and-taps.ts 函数 +1：同 URL 订阅源去重谓词（246 行）
 *  - tokens.ts 行 +2：显式未来 expiresAt（86 行）、凭据上限 409（114/128 行）
 *  - video-bili-summary.ts 行 +2 / 分支 +2：字幕截断 break（87 行）、
 *    模型成功路径 cleanSummary（132-138/193-196 行）、模型 500 降级（200-201 行）
 *
 * 口径：每处新增断言只测真实行为（HTTP 注入或公开函数），不 mock 路由本身；
 * 需要桩的只桩外部依赖（repo.audit、远端模型走本地回环桩服务），不依赖外部
 * 网络与真实 LLM 调用。p5 去重用 IP 字面量 URL（93.184.216.34）：沙箱 DNS
 * 把一切域名都解析到 198.18/15 网关段，走域名必被 SSRF 守卫拦下；字面量
 * 公网 IP 不走 DNS，本地与 CI 行为一致。
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { resetSystemLlmConfig, saveSystemLlmConfig } from "../src/llm-config.ts";
import { buildVideoSummaryMaterial } from "../src/routes/video-bili-summary.ts";

function liteConfig(dir: string, db: string, extra: Parameters<typeof loadConfig>[0] = {}) {
  return loadConfig({
    mode: "lite",
    sqlitePath: join(dir, db),
    auth: { enabled: false },
    embedding: { enabled: false, cacheDir: join(dir, "models") },
    llm: { apiKey: null, baseUrl: "http://127.0.0.1:9/v1" },
    fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
    corsOrigins: ["*"],
    ...extra,
  });
}

async function boot(dir: string, db: string, extra: Parameters<typeof loadConfig>[0] = {}) {
  const ctx = await createContext(liteConfig(dir, db, extra));
  const app = await buildServer(ctx);
  await app.ready();
  return { ctx, app };
}

/* ------------------------------------------------------------------ *
 * p1-market-browse.ts：seed-sync 审计失败容错回调（403-405 行）
 * 审计写库失败时 .catch 回调必须跑，主流程仍返回 202。
 * ------------------------------------------------------------------ */
describe("coverage-gate p1-market-browse.ts seed-sync audit catch", () => {
  let dir: string;
  let ctx: AppContext;
  let app: Awaited<ReturnType<typeof buildServer>>;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-cov-p1-"));
    ({ ctx, app } = await boot(dir, "p1.db"));
  });

  afterAll(async () => {
    await app.close();
    await ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("POST /api/admin/plugins/seed-sync：审计写库失败仍 202，容错回调跑过", async () => {
    const auditSpy = vi.spyOn(ctx.repo, "audit").mockRejectedValue(new Error("audit down"));
    const res = await app.inject({ method: "POST", url: "/api/admin/plugins/seed-sync" });
    expect(res.statusCode).toBe(202);
    expect(res.json().ok).toBe(true);
    expect(typeof res.json().jobId).toBe("string");
    expect(auditSpy).toHaveBeenCalled();
    // void … .catch 回调是微任务：等一拍再断言覆盖落点已跑过
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(auditSpy.mock.results[0]?.type).toBe("return");
  });
});

/* ------------------------------------------------------------------ *
 * p5-shortlinks-and-taps.ts：同 URL 订阅源去重谓词（246 行）
 * 第二次提交同一 URL 时 .some 去重谓词跑过并返回 409。
 * ------------------------------------------------------------------ */
describe("coverage-gate p5-shortlinks-and-taps.ts taps dedupe", () => {
  let dir: string;
  let ctx: AppContext;
  let app: Awaited<ReturnType<typeof buildServer>>;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-cov-p5-"));
    ({ ctx, app } = await boot(dir, "p5.db"));
  });

  afterAll(async () => {
    await app.close();
    await ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("POST /api/plugins/taps：同一 URL 第二次提交 409（去重谓词跑过）", async () => {
    const payload = { name: "覆盖率补课源", url: "http://93.184.216.34/taps.json", description: "去重靶点" };
    const first = await app.inject({ method: "POST", url: "/api/plugins/taps", payload });
    expect(first.statusCode).toBe(200);
    expect(first.json().ok).toBe(true);
    expect(String(first.json().tap.id)).toMatch(/^tap-/);
    const second = await app.inject({ method: "POST", url: "/api/plugins/taps", payload });
    expect(second.statusCode).toBe(409);
    expect(second.json().message).toContain("已存在相同 URL");
  });
});

/* ------------------------------------------------------------------ *
 * tokens.ts：显式未来 expiresAt（86 行）+ 凭据上限 409（114/128 行）
 * ------------------------------------------------------------------ */
describe("coverage-gate tokens.ts expiry and limit", () => {
  let dir: string;
  let ctx: AppContext;
  let app: Awaited<ReturnType<typeof buildServer>>;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-cov-tokens-"));
    ({ ctx, app } = await boot(dir, "tokens.db"));
  });

  afterAll(async () => {
    await app.close();
    await ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("POST /api/tokens：显式未来 expiresAt 原样落库（86 行）", async () => {
    const expiresAt = Date.now() + 30 * 86_400_000;
    const res = await app.inject({
      method: "POST",
      url: "/api/tokens",
      payload: { name: "cov-explicit-expiry", scopes: "read", expiresAt },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().expiresAt).toBe(expiresAt);
    expect(typeof res.json().token).toBe("string");
  });

  it("POST /api/tokens：maxActiveTokens=1 时第二条创建 409 达上限（114/128 行）", async () => {
    const limitDir = mkdtempSync(join(tmpdir(), "navhub-cov-tokens-limit-"));
    const { ctx: limitCtx, app: limitApp } = await boot(limitDir, "tokens-limit.db", {
      tokenPolicy: { maxActiveTokens: 1 },
    });
    try {
      const first = await limitApp.inject({
        method: "POST",
        url: "/api/tokens",
        payload: { name: "cov-limit-1", scopes: "read" },
      });
      expect(first.statusCode).toBe(201);
      const second = await limitApp.inject({
        method: "POST",
        url: "/api/tokens",
        payload: { name: "cov-limit-2", scopes: "read" },
      });
      expect(second.statusCode).toBe(409);
      expect(second.json().message).toContain("已达上限");
    } finally {
      await limitApp.close();
      await limitCtx.close();
      rmSync(limitDir, { recursive: true, force: true });
    }
  });
});

/* ------------------------------------------------------------------ *
 * video-bili-summary.ts：字幕截断 break（87 行）+ 模型成功/失败两路
 * ------------------------------------------------------------------ */
describe("coverage-gate video-bili-summary.ts", () => {
  it("buildVideoSummaryMaterial：字幕超 3000 字预算时 break 截断（87 行）", () => {
    const transcript = Array.from({ length: 8 }, (_, i) => ({
      startSec: i * 60,
      text: `LINE${i}-` + "啊".repeat(480),
    }));
    const m = buildVideoSummaryMaterial({ title: "t", transcript });
    expect(m).not.toBeNull();
    expect(m!.transcriptExcerpt).toContain("LINE0-");
    expect(m!.transcriptExcerpt).not.toContain("LINE7-");
    expect(m!.transcriptExcerpt.length).toBeLessThanOrEqual(3000 + 600);
    expect(m!.sources).toEqual(["transcript"]);
  });
});

describe("coverage-gate video-bili-summary.ts llm paths", () => {
  let dir: string;
  let ctx: AppContext;
  let app: Awaited<ReturnType<typeof buildServer>>;
  let hub: http.Server;
  let hubMode: "ok" | "http500" = "ok";
  let baseUrl = "";

  const FULL = {
    bvid: "BV1114y1C7Uf",
    title: "PostgreSQL 中 autovacuum 的优化",
    description: "本期讲 PostgreSQL 自动清理的原理与调优，附课件领取方式。",
    chapters: [{ title: "什么是 autovacuum", startSec: 0 }],
    transcript: [{ startSec: 5, text: "大家好，今天讲 autovacuum。" }],
  };

  beforeAll(async () => {
    hub = http.createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        if (hubMode === "http500") {
          res.writeHead(500, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { message: "upstream boom" } }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          id: "chatcmpl-cov-bili",
          object: "chat.completion",
          created: 1,
          model: "fake-chat",
          choices: [{ index: 0, message: { role: "assistant", content: "要点一：自动清理按阈值触发；要点二：调优先看参数再动手。" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
        }));
      });
    });
    await new Promise<void>((resolve) => hub.listen(0, "127.0.0.1", resolve));
    const port = (hub.address() as AddressInfo).port;
    baseUrl = `http://127.0.0.1:${port}/v1`;
    dir = mkdtempSync(join(tmpdir(), "navhub-cov-bili-"));
    ({ ctx, app } = await boot(dir, "bili.db"));
    await saveSystemLlmConfig(ctx, {
      enabled: true,
      baseUrl,
      model: "fake-chat",
      apiKey: "sk-test",
      timeoutMs: 5000,
      thinking: false,
      allowPrivateNetwork: true,
    }, "test");
  });

  afterAll(async () => {
    await resetSystemLlmConfig(ctx, "test");
    await app.close();
    await ctx.close();
    await new Promise<void>((resolve) => hub.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });

  it("模型成功返回摘要：mode ai + cleanSummary 跑过（132-138/193-196 行）", async () => {
    hubMode = "ok";
    const res = await app.inject({ method: "POST", url: "/api/videos/bili-summary", payload: FULL });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.mode).toBe("ai");
    expect(body.degraded).toBeNull();
    expect(typeof body.summary).toBe("string");
    expect(body.summary).toContain("自动清理按阈值触发");
  });

  it("模型端 500：callLlm 抛错 → degraded error（200-201 行）", async () => {
    hubMode = "http500";
    // 换一份资料：响应缓存按提示词键存，沿用上一条的 FULL 会命中缓存、到不了桩服务。
    const other = {
      ...FULL,
      title: "Redis 缓存穿透的排查",
      description: "本期讲缓存穿透的成因与布隆过滤器解法。",
    };
    const res = await app.inject({ method: "POST", url: "/api/videos/bili-summary", payload: other });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.mode).toBe("local");
    expect(body.degraded).toBe("error");
    expect(body.summary).toBeNull();
  });
});
