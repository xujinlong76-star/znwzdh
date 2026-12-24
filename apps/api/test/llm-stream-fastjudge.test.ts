/**
 * 流式入口全候选不可用前置快判（后端升级 §5.3 残余）：
 *
 * 旧行为：ask / copilot 路由在 resolveLlm 后立刻 reserveLlmQuota（写预留行），
 * 检索跑完才发现「一个候选都不可用」，再 settleLlmQuota 删行——全候选不可用时
 * 白白制造两次配额 DB 写。修复后：候选池无一可用时跳过预留，直接走既有
 * degraded=unconfigured 本地兜底；有可用候选时预留/结算路径不变。
 *
 * 零写证据：包装 repo.reserveLlmQuota / settleLlmQuotaReservation 计数，
 * 并核对 llm_usage 行数与预留表活跃量。额度档位显式打开（非测试默认全关），
 * 保证旧代码路径下预留真的会写行——计数为 0 才有意义。
 */
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import {
  llmProviderReadyAny,
  resetSystemLlmConfig,
  resolveLlm,
  saveSystemLlmConfig,
} from "../src/llm-config.ts";
import { callLlmStream } from "../src/llm-usage.ts";
import { LlmError } from "@navhub/ai";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let hub: Server;
let hubPort = 0;

const USER = "fastjudge-user";
const userHeaders = { "x-navhub-user-id": USER };

/** 配额写计数：reserve/settle 在 repo 层的真实调用次数。 */
const quotaWrites = { reserve: 0, settle: 0 };
let restoreQuotaSpies: (() => void) | null = null;

function installQuotaSpies() {
  const repo = ctx.repo as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const origReserve = repo.reserveLlmQuota.bind(ctx.repo);
  const origSettle = repo.settleLlmQuotaReservation.bind(ctx.repo);
  repo.reserveLlmQuota = async (...args: unknown[]) => {
    quotaWrites.reserve += 1;
    return origReserve(...args);
  };
  repo.settleLlmQuotaReservation = async (...args: unknown[]) => {
    quotaWrites.settle += 1;
    return origSettle(...args);
  };
  restoreQuotaSpies = () => {
    repo.reserveLlmQuota = origReserve;
    repo.settleLlmQuotaReservation = origSettle;
  };
}

async function usageCount(scenario: string): Promise<number> {
  const rows = (await ctx.repo.raw("SELECT COUNT(*) AS n FROM llm_usage WHERE scenario = ?", [
    scenario,
  ])) as Array<{ n: number }>;
  return rows[0]?.n ?? 0;
}

async function activeReservations(): Promise<number> {
  const sum = await ctx.repo.sumAllLlmQuotaReservations();
  return sum.active;
}

const sseChunk = (text: string) =>
  "data: " +
  JSON.stringify({
    id: "chatcmpl-fastjudge",
    object: "chat.completion.chunk",
    created: 1,
    model: "fake-fastjudge",
    choices: [{ index: 0, delta: { content: text }, finish_reason: null }],
  }) +
  "\n\n";

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-fastjudge-"));
  ctx = await createContext(
    loadConfig({
      mode: "lite",
      sqlitePath: join(dir, "api.db"),
      corsOrigins: ["*"],
      // 关 embedding：本文件只验配额快判，语义检索不需要真模型；
      // 开着会让 SearchEngine 在 copilot 检索时触发模型下载（离线环境挂起）。
      embedding: { enabled: false },
      // 打开额度档位：预留会真实写 llm_quota_reservations 行，
      // 「零配额写」断言才有判别力（测试默认全关时预留本就不写行）。
      llmQuota: {
        identityDailyCalls: 100,
        identityDailyTokens: 1_000_000,
        anonymousDailyCalls: 100,
        anonymousDailyTokens: 1_000_000,
        systemDailyCalls: 10_000,
        systemDailyTokens: 10_000_000,
      },
    }),
  );
  installQuotaSpies();
  app = await buildServer(ctx);
  await app.ready();

  // ask 需要 ≥5 条收藏且检索有命中，才会走到 unconfigured 分支
  const office = await ctx.repo.createCategory({ title: "效率办公", slug: "office" });
  const sites: Array<[string, string, string, string[]]> = [
    ["https://ppt.example.com", "PPT 大师在线制作", "在线做 PPT 的演示文稿工具", ["PPT", "幻灯片"]],
    ["https://slides.example.com/free", "免费幻灯片模板站", "PPT 模板与幻灯片素材下载", ["PPT", "模板"]],
    ["https://pic.example.com/free", "免费图片素材库", "免费图片素材与图标下载", ["图片", "素材"]],
    ["https://movie.example.com", "免费电影站", "免费在线看电影", ["电影"]],
    ["https://notes.example.com", "在线笔记工具", "随时记笔记", ["笔记"]],
  ];
  for (const [url, title, description, tags] of sites) {
    const site = await ctx.repo.createSite({ url, title, description, categoryId: office.id, tags });
    await ctx.repo.addFavorite({ userId: USER, siteId: site.id, tags });
  }

  hub = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
      const answer = JSON.stringify({
        answer: [{ text: "做 PPT 可以用 PPT 大师在线制作。", citations: [] }],
      });
      res.write(sseChunk(answer));
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((r) => hub.listen(0, "127.0.0.1", r));
  hubPort = (hub.address() as { port: number }).port;

  // 前提：当前无任何可用候选（无系统配置、无 env key 泄漏）
  await resetSystemLlmConfig(ctx, "test");
  const resolved = await resolveLlm(ctx, USER);
  expect(llmProviderReadyAny(resolved)).toBe(false);
});

afterAll(async () => {
  restoreQuotaSpies?.();
  await resetSystemLlmConfig(ctx, "test");
  if (app) await app.close();
  if (ctx) await ctx.close();
  await new Promise<void>((r) => hub.close(() => r()));
  rmSync(dir, { recursive: true, force: true });
});

describe("全候选不可用：流式入口前置快判，零配额写", () => {
  it("POST /api/ask ⇒ degraded=unconfigured 且 reserve/settle 零调用、用量零行", async () => {
    quotaWrites.reserve = 0;
    quotaWrites.settle = 0;
    const usageBefore = await usageCount("ask_collection");
    const res = await app.inject({
      method: "POST",
      url: "/api/ask",
      headers: userHeaders,
      payload: { question: "做 PPT 用什么" },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.mode).toBe("local");
    expect(body.degraded).toBe("unconfigured");
    expect(body.citations.length).toBeGreaterThan(0);
    // 快判核心证据：没有候选可用 ⇒ 根本不该预留额度
    expect(quotaWrites.reserve).toBe(0);
    expect(quotaWrites.settle).toBe(0);
    expect(await usageCount("ask_collection")).toBe(usageBefore);
    expect(await activeReservations()).toBe(0);
  });

  it("POST /api/copilot/chat (stream:true) ⇒ JSON degraded=unconfigured 且零配额写", async () => {
    quotaWrites.reserve = 0;
    quotaWrites.settle = 0;
    const usageBefore = await usageCount("copilot");
    const res = await app.inject({
      method: "POST",
      url: "/api/copilot/chat",
      payload: { message: "做 PPT 用什么工具", stream: true },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).not.toContain("text/event-stream");
    const body = res.json();
    expect(body.degraded).toBe("unconfigured");
    expect(quotaWrites.reserve).toBe(0);
    expect(quotaWrites.settle).toBe(0);
    expect(await usageCount("copilot")).toBe(usageBefore);
    expect(await activeReservations()).toBe(0);
  });

  it("callLlmStream 全候选不可用 ⇒ 直接抛 config 错误，不发任何上游请求、不写用量", async () => {
    const resolved = await resolveLlm(ctx, USER);
    expect(llmProviderReadyAny(resolved)).toBe(false);
    let fetchCalls = 0;
    const usageBefore = await usageCount("fastjudge_unit");
    let caught: unknown = null;
    try {
      for await (const _event of callLlmStream(ctx, resolved, {
        scenario: "fastjudge_unit",
        identity: USER,
        messages: [{ role: "user", content: "你好" }],
        fetchImpl: (async () => {
          fetchCalls += 1;
          throw new Error("不应被调用");
        }) as never,
      })) {
        // 不应产出任何事件
      }
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(LlmError);
    expect((caught as LlmError).code).toBe("config");
    expect(fetchCalls).toBe(0);
    expect(await usageCount("fastjudge_unit")).toBe(usageBefore);
  });
});

describe("有可用候选：预留/结算路径不变", () => {
  it("POST /api/ask 配好假网关 ⇒ SSE 终稿 ok，reserve/settle 各一次、用量落一行", async () => {
    await saveSystemLlmConfig(
      ctx,
      {
        enabled: true,
        baseUrl: `http://127.0.0.1:${hubPort}/v1`,
        model: "fake-fastjudge",
        apiKey: "test-key",
        timeoutMs: 5000,
        thinking: false,
        allowPrivateNetwork: true,
      },
      "test",
    );
    try {
      quotaWrites.reserve = 0;
      quotaWrites.settle = 0;
      const usageBefore = await usageCount("ask_collection");
      const res = await app.inject({
        method: "POST",
        url: "/api/ask",
        headers: { ...userHeaders, accept: "text/event-stream, application/json" },
        payload: { question: "做 PPT 用什么" },
      });
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toContain("text/event-stream");
      expect(res.body).toContain('"type":"done"');
      expect(quotaWrites.reserve).toBe(1);
      expect(quotaWrites.settle).toBe(1);
      expect(await usageCount("ask_collection")).toBe(usageBefore + 1);
      expect(await activeReservations()).toBe(0);
    } finally {
      await resetSystemLlmConfig(ctx, "test");
    }
  });
});
