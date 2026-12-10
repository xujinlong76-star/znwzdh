/**
 * P0-7 残余修复守卫（2026-12-05 后端报告 D 线）：
 *  ① enrich 三个路由入口（/api/enrich、/api/sites/auto、POST /api/sites enrich:true）
 *     必须经 callLlm 治理层（备用池轮换 + RetryBudget + deadline + 用量记账），
 *     不再直连 chatCompletion + onLlmCall 回调绕过；
 *  ② 幂等高频场景（ai_find / video_summary / scene_generate / enrich /
 *     recipe_scaffold）启用响应缓存：命中不打上游、TTL 到期失效、
 *     用户文本场景按 identity 隔离、公共输入场景跨用户共享但按模型隔离、
 *     备用池应答不冒充主模型缓存、带 tools 的调用不缓存。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import {
  callLlm,
  createEnrichLlmCall,
  LlmResponseCache,
  LLM_RESPONSE_CACHE_POLICIES,
} from "../src/llm-usage.ts";
import type { ResolvedLlm } from "../src/llm-config.ts";
import { enrichLlmOf } from "../src/llm-config.ts";
import { RetryBudget, enrichUrl } from "@navhub/ai";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

let dir: string;
let ctx: AppContext;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-llm-cache-"));
  ctx = await createContext(
    loadConfig({ mode: "lite", sqlitePath: join(dir, "api.db"), corsOrigins: ["*"] }),
  );
});

afterAll(async () => {
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

function pool(tag: string, fallbackCount = 1): ResolvedLlm {
  const mk = (n: number) => ({
    name: "fake-" + tag + "-" + n,
    baseUrl: "http://127.0.0.1:1143" + n + "/v1",
    model: "fake-" + tag + "-" + n,
    apiKey: "sk-test",
    allowPrivateNetwork: true,
  });
  return {
    provider: mk(0),
    fallbacks: Array.from({ length: fallbackCount }, (_, i) => mk(i + 1)),
    source: "system",
  } as unknown as ResolvedLlm;
}

const okJson = (content: string) =>
  new Response(
    JSON.stringify({
      model: "fake",
      choices: [{ message: { role: "assistant", content } }],
      usage: { prompt_tokens: 11, completion_tokens: 7 },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );

function countingFetch(handler: (url: string) => Response) {
  const calls: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    return handler(url);
  };
  return { calls, fetchImpl };
}

const freshBudget = () => new RetryBudget({ ratio: 0.2, minRetries: 50 });
const noWait = { sleep: async () => true, random: () => 1 };

async function usageRows(scenario: string) {
  return ctx.repo.raw(
    "SELECT source, ok, prompt_tokens, completion_tokens FROM llm_usage WHERE scenario = ? ORDER BY rowid",
    [scenario],
  ) as Promise<Array<{ source: string; ok: number; prompt_tokens: number; completion_tokens: number }>>;
}

describe("源码守卫：enrich 入口走 callLlm 治理层", () => {
  it("routes/enrich.ts 两个入口都注入 llmCall 且不再用 onLlmCall", () => {
    const src = readFileSync(resolve(ROOT, "src/routes/enrich.ts"), "utf8");
    expect((src.match(/llmCall: createEnrichLlmCall/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(src).not.toContain("onLlmCall");
    expect(src).not.toContain("createEnrichUsageCallback");
  });

  it("routes/sites.ts enrich:true 分支注入 llmCall 并带端到端 deadline", () => {
    const src = readFileSync(resolve(ROOT, "src/routes/sites.ts"), "utf8");
    expect(src).toContain("llmCall: createEnrichLlmCall");
    expect(src).not.toContain("onLlmCall");
    expect(src).toContain("deadlineAt: Date.now() + INTERACTIVE_LLM_BUDGET_MS");
  });

  it("metadata-refetch 任务与路由共用同一适配器（不再手写 fallbacks:[] 的半治理版）", () => {
    const src = readFileSync(resolve(ROOT, "src/jobs/tasks/metadata-refetch.task.ts"), "utf8");
    expect(src).toContain("createEnrichLlmCall");
    expect(src).not.toContain("fallbacks: []");
  });

  it("缓存策略覆盖五个幂等场景且 TTL 在 10–30 分钟内", () => {
    for (const s of ["ai_find", "video_summary", "scene_generate", "enrich", "recipe_scaffold"]) {
      const p = LLM_RESPONSE_CACHE_POLICIES[s];
      expect(p, s).toBeDefined();
      expect(p!.ttlMs).toBeGreaterThanOrEqual(10 * 60_000);
      expect(p!.ttlMs).toBeLessThanOrEqual(30 * 60_000);
    }
  });

  it("enrich 适配器透传 responseCache，single-flight 只删自己登记的槽位", () => {
    const src = readFileSync(resolve(ROOT, "src/llm-usage.ts"), "utf8");
    // 适配器若漏透传 responseCache，显式注入的测试缓存与生产接缝都会被
    // fetchImpl 的默认关缓存逻辑盖掉，cacheOnly 命中用例会假红/假绿。
    expect(src).toContain("responseCache: opts.responseCache");
    // 等待者超时回落会登记新领队；旧领队成功/失败只能删自己那只 promise，
    // 不能把新槽位误删。行为竞态难稳定复现，用源码守卫锁定所有权判定。
    expect((src.match(/cache\.inflight\.get\(cacheKey\) === leaderPromise/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });
});

describe("callLlm 响应缓存", () => {
  it("video_summary（公共输入）：跨 identity 命中同一缓存，第二次不打上游", async () => {
    const cache = new LlmResponseCache();
    const { calls, fetchImpl } = countingFetch(() => okJson("摘要一"));
    const resolved = pool("vs");
    const base = {
      scenario: "video_summary",
      messages: [{ role: "user" as const, content: "视频 BV1xx 的字幕…" }],
      fetchImpl,
      responseCache: cache,
      retryBudget: freshBudget(),
      backoff: noWait,
    };
    const r1 = await callLlm(ctx, resolved, { ...base, identity: "user:a" });
    const r2 = await callLlm(ctx, resolved, { ...base, identity: "user:b" });
    expect(r1.content).toBe("摘要一");
    expect(r2.content).toBe("摘要一");
    expect(calls).toHaveLength(1);
    expect(cache.stats.hits).toBe(1);
    // 用量诚实记账：真实调用一行（带 token），缓存命中一行（source=cache、token 0）
    const rows = await usageRows("video_summary");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ source: "system", ok: 1, prompt_tokens: 11, completion_tokens: 7 });
    expect(rows[1]).toMatchObject({ source: "cache", ok: 1, prompt_tokens: 0, completion_tokens: 0 });
  });

  it("ai_find（用户文本）：identity 隔离——同用户命中、异用户不串缓存", async () => {
    const cache = new LlmResponseCache();
    const { calls, fetchImpl } = countingFetch(() => okJson('{"picks":[]}'));
    const resolved = pool("af");
    const base = {
      scenario: "ai_find",
      messages: [{ role: "user" as const, content: "需求：找个做图工具" }],
      json: true,
      fetchImpl,
      responseCache: cache,
      retryBudget: freshBudget(),
      backoff: noWait,
    };
    await callLlm(ctx, resolved, { ...base, identity: "user:a" });
    await callLlm(ctx, resolved, { ...base, identity: "user:a" });
    expect(calls).toHaveLength(1);
    await callLlm(ctx, resolved, { ...base, identity: "user:b" });
    expect(calls).toHaveLength(2);
  });

  it("模型不同不命中（BYOK 与系统模型互不串）", async () => {
    const cache = new LlmResponseCache();
    const { calls, fetchImpl } = countingFetch(() => okJson("摘要"));
    const base = {
      scenario: "video_summary",
      messages: [{ role: "user" as const, content: "同一视频" }],
      identity: null,
      fetchImpl,
      responseCache: cache,
      retryBudget: freshBudget(),
      backoff: noWait,
    };
    await callLlm(ctx, pool("m1"), base);
    await callLlm(ctx, pool("m2"), base);
    expect(calls).toHaveLength(2);
  });

  it("TTL 到期失效：过期后重新打上游", async () => {
    let now = 1_000_000;
    const cache = new LlmResponseCache({ now: () => now });
    const { calls, fetchImpl } = countingFetch(() => okJson("摘要"));
    const base = {
      scenario: "video_summary",
      messages: [{ role: "user" as const, content: "TTL 视频" }],
      identity: null,
      fetchImpl,
      responseCache: cache,
      retryBudget: freshBudget(),
      backoff: noWait,
    };
    await callLlm(ctx, pool("ttl"), base);
    now += LLM_RESPONSE_CACHE_POLICIES["video_summary"]!.ttlMs + 1;
    await callLlm(ctx, pool("ttl"), base);
    expect(calls).toHaveLength(2);
  });

  it("非白名单场景与带 tools 的调用不缓存", async () => {
    const cache = new LlmResponseCache();
    const { calls, fetchImpl } = countingFetch(() => okJson("hi"));
    const resolved = pool("nc");
    const chat = {
      scenario: "ai_chat",
      messages: [{ role: "user" as const, content: "你好" }],
      identity: null,
      fetchImpl,
      responseCache: cache,
      retryBudget: freshBudget(),
      backoff: noWait,
    };
    await callLlm(ctx, resolved, chat);
    await callLlm(ctx, resolved, chat);
    expect(calls).toHaveLength(2);

    const withTools = { ...chat, scenario: "ai_find", tools: [{ type: "function" }] };
    await callLlm(ctx, resolved, withTools);
    await callLlm(ctx, resolved, withTools);
    expect(calls).toHaveLength(4);
  });

  it("备用池应答不写入主模型缓存键（不冒充主模型结果）", async () => {
    const cache = new LlmResponseCache();
    const resolved = pool("fb");
    const { calls, fetchImpl } = countingFetch((url) =>
      url.includes("11430") ? new Response("err", { status: 500 }) : okJson("备用应答"),
    );
    const r = await callLlm(ctx, resolved, {
      scenario: "video_summary",
      messages: [{ role: "user" as const, content: "主模型挂了的视频" }],
      identity: null,
      fetchImpl,
      responseCache: cache,
      retryBudget: freshBudget(),
      backoff: noWait,
    });
    expect(r.content).toBe("备用应答");
    expect(calls).toHaveLength(2);
    expect(cache.size).toBe(0);
  });

  it("注入 fetchImpl 且未显式给缓存时默认不缓存（保护既有守卫测试的调用计数）", async () => {
    const { calls, fetchImpl } = countingFetch(() => okJson("摘要"));
    const base = {
      scenario: "video_summary",
      messages: [{ role: "user" as const, content: "默认关缓存" }],
      identity: null,
      fetchImpl,
      retryBudget: freshBudget(),
      backoff: noWait,
    };
    await callLlm(ctx, pool("dc"), base);
    await callLlm(ctx, pool("dc"), base);
    expect(calls).toHaveLength(2);
  });

  it("cacheOnly：未命中抛 quota 且零上游调用，预热后命中返回", async () => {
    const cache = new LlmResponseCache();
    const { calls, fetchImpl } = countingFetch(() => okJson("只读缓存摘要"));
    const base = {
      scenario: "video_summary",
      messages: [{ role: "user" as const, content: "cacheOnly 视频" }],
      identity: null,
      fetchImpl,
      responseCache: cache,
      retryBudget: freshBudget(),
      backoff: noWait,
    };
    await expect(callLlm(ctx, pool("conly"), { ...base, cacheOnly: true })).rejects.toMatchObject({ code: "quota" });
    expect(calls).toHaveLength(0);

    const warmed = await callLlm(ctx, pool("conly"), base);
    expect(warmed.content).toBe("只读缓存摘要");
    expect(calls).toHaveLength(1);

    const hit = await callLlm(ctx, pool("conly"), { ...base, cacheOnly: true });
    expect(hit.content).toBe("只读缓存摘要");
    expect(calls).toHaveLength(1);

    // cacheOnly 却显式禁用缓存时同样不许打上游（额度拒绝不能被接缝绕过）
    await expect(
      callLlm(ctx, pool("conly"), { ...base, cacheOnly: true, responseCache: null }),
    ).rejects.toMatchObject({ code: "quota" });
    expect(calls).toHaveLength(1);
  });

  it("single-flight：同键并发未命中只打一次上游，等待者记 cache 用量行", async () => {
    const cache = new LlmResponseCache();
    const calls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      calls.push(String(input));
      await new Promise((r) => setTimeout(r, 40));
      return okJson("并发摘要");
    };
    const before = await usageRows("video_summary");
    const base = {
      scenario: "video_summary",
      messages: [{ role: "user" as const, content: "并发同一视频" }],
      identity: null,
      fetchImpl,
      responseCache: cache,
      retryBudget: freshBudget(),
      backoff: noWait,
    };
    const [r1, r2] = await Promise.all([
      callLlm(ctx, pool("flight"), base),
      callLlm(ctx, pool("flight"), base),
    ]);
    expect(r1.content).toBe("并发摘要");
    expect(r2.content).toBe("并发摘要");
    expect(calls).toHaveLength(1);
    expect(cache.inflight.size).toBe(0);
    const added = (await usageRows("video_summary")).slice(before.length);
    expect(added).toHaveLength(2);
    expect(added.map((r) => r.source)).toEqual(["system", "cache"]);
    expect(added[1]).toMatchObject({ ok: 1, prompt_tokens: 0, completion_tokens: 0 });
  });

  it("额度口径：sumLlmUsage 不计 cache 行（命中不吃调用次数与 token 额度）", async () => {
    const identity = "quota-cache-test";
    const since = Date.now() - 1_000;
    await ctx.repo.recordLlmUsage({
      scenario: "video_summary",
      source: "system",
      model: "quota-model",
      identity,
      promptTokens: 11,
      completionTokens: 7,
      latencyMs: 5,
      ok: true,
    });
    await ctx.repo.recordLlmUsage({
      scenario: "video_summary",
      source: "cache",
      model: "quota-model",
      identity,
      promptTokens: 999,
      completionTokens: 999,
      latencyMs: 1,
      ok: true,
    });
    await ctx.repo.recordLlmUsage({
      scenario: "video_summary",
      source: "cache",
      model: "quota-model",
      identity,
      promptTokens: 1000,
      completionTokens: 1000,
      latencyMs: 1,
      ok: false,
      errorCode: "quota",
    });
    const rawCacheRows = await ctx.repo.raw(
      "SELECT COUNT(*) AS c FROM llm_usage WHERE identity = ? AND source = 'cache'",
      [identity],
    ) as Array<{ c: number }>;
    expect(Number(rawCacheRows[0]?.c ?? 0)).toBe(2);
    const totals = await ctx.repo.sumLlmUsage({ since, identity });
    expect(totals).toMatchObject({ calls: 1, tokens: 18, errorCalls: 0 });
  });

  it("工作量实测 ai_find：上游调用数 = 唯一 (identity, 输入, 参数) 数，异用户零串话", async () => {
    const cache = new LlmResponseCache();
    const { calls, fetchImpl } = countingFetch(() => okJson('{"picks":[]}'));
    const resolved = pool("workload");
    const ask = (identity: string, content: string, temperature?: number) =>
      callLlm(ctx, resolved, {
        scenario: "ai_find",
        messages: [{ role: "user" as const, content }],
        identity,
        json: true,
        temperature,
        fetchImpl,
        responseCache: cache,
        retryBudget: freshBudget(),
        backoff: noWait,
      });
    await ask("user:a", "需求：找个做图工具"); // miss 1
    await ask("user:a", "需求：找个做图工具"); // hit
    await ask("user:b", "需求：找个做图工具"); // 异用户同问句必 miss 2（零串话）
    await ask("user:b", "需求：找个做图工具"); // hit
    await ask("user:a", "需求：找个视频剪辑工具"); // 新输入 miss 3
    await ask("user:a", "  需求：找个做图工具  "); // 首尾空白规范化后 hit
    await ask("user:a", "需求：找个做图工具", 0.7); // 生成参数不同 miss 4
    expect(calls).toHaveLength(4);
    expect(cache.stats.misses).toBe(4);
    expect(cache.stats.hits).toBe(3);
    expect(cache.stats.hits / (cache.stats.hits + cache.stats.misses)).toBeCloseTo(3 / 7);
  });

  it("工作量实测 video_summary：共享域跨 identity 只打一次，内容变化必 miss", async () => {
    const cache = new LlmResponseCache();
    const { calls, fetchImpl } = countingFetch(() => okJson("共享摘要"));
    const resolved = pool("vswork");
    const ask = (identity: string, content: string) =>
      callLlm(ctx, resolved, {
        scenario: "video_summary",
        messages: [{ role: "user" as const, content }],
        identity,
        fetchImpl,
        responseCache: cache,
        retryBudget: freshBudget(),
        backoff: noWait,
      });
    await ask("user:a", "公开视频 BV-shared");
    await ask("user:b", "公开视频 BV-shared");
    await ask("user:c", "公开视频 BV-shared");
    expect(calls).toHaveLength(1);
    await ask("user:a", "公开视频 BV-other");
    expect(calls).toHaveLength(2);
    expect(cache.stats.hits).toBe(2);
    expect(cache.stats.misses).toBe(2);
  });
});

describe("enrich 经 callLlm 治理层：备用池轮换与用量记账", () => {
  let pageServer: Server;
  let pageUrl: string;

  beforeAll(async () => {
    pageServer = createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<html><head><title>示例工具站</title><meta name=\"description\" content=\"一个做图工具\"></head><body>hi</body></html>");
    });
    await new Promise<void>((r) => pageServer.listen(0, "127.0.0.1", r));
    pageUrl = `http://127.0.0.1:${(pageServer.address() as AddressInfo).port}/`;
  });

  afterAll(async () => {
    await new Promise<void>((r) => pageServer.close(() => r()));
  });

  const enrichJson = '{"title":"示例工具站","description":"一个在线做图工具，支持模板编辑。","tags":["做图"],"keywords":["image"],"category":"工具"}';

  it("主模型 500 → 备用池应答富化成功，用量由网关记账（失败行 + fallback 成功行）", async () => {
    const resolved = pool("en");
    const { calls, fetchImpl } = countingFetch((url) =>
      url.includes("11430") ? new Response("err", { status: 500 }) : okJson(enrichJson),
    );
    const result = await enrichUrl(pageUrl, {
      llm: enrichLlmOf(resolved),
      guard: { allowPrivateNetworks: true },
      llmCall: (provider, opts) =>
        createEnrichLlmCall(ctx, resolved, null)(provider, { ...opts, fetchImpl }),
    });
    expect(result.provenance).toBe("llm");
    expect(result.title).toBe("示例工具站");
    // 网关内部轮换：主、备各打一次（不是外层循环 × 网关的双重轮换）
    expect(calls.filter((u) => u.includes("11430"))).toHaveLength(1);
    expect(calls.filter((u) => u.includes("11431"))).toHaveLength(1);
    const rows = await usageRows("enrich");
    expect(rows.some((r) => r.ok === 0)).toBe(true);
    expect(rows.some((r) => r.ok === 1 && r.source === "fallback")).toBe(true);
  });

  it("全池失败只打一轮（不双重轮换、不 attempt2 重跑整池），降级启发式", async () => {
    const resolved = pool("enfail");
    const { calls, fetchImpl } = countingFetch(() => new Response("err", { status: 500 }));
    const result = await enrichUrl(pageUrl, {
      llm: enrichLlmOf(resolved),
      guard: { allowPrivateNetworks: true },
      llmCall: (provider, opts) =>
        createEnrichLlmCall(ctx, resolved, null)(provider, { ...opts, fetchImpl }),
    });
    expect(result.provenance).toBe("heuristic");
    expect(calls).toHaveLength(2); // 主 + 备各一次
  });

  it("额度到顶 cacheOnly：缓存命中照常富化、未命中降级启发式且不打上游", async () => {
    const resolved = pool("encache");
    const cache = new LlmResponseCache();
    const { calls, fetchImpl } = countingFetch(() => okJson(enrichJson));
    const adapter = (provider: never, opts: never) =>
      createEnrichLlmCall(ctx, resolved, null, "enrich", { responseCache: cache })(provider, { ...(opts as object), fetchImpl } as never);
    const first = await enrichUrl(pageUrl, {
      llm: enrichLlmOf(resolved),
      guard: { allowPrivateNetworks: true },
      llmCall: adapter as never,
    });
    expect(first.provenance).toBe("llm");
    const upstreamAfterFirst = calls.length;
    expect(upstreamAfterFirst).toBeGreaterThan(0);
    expect(cache.size).toBeGreaterThan(0);

    // 额度到顶：cacheOnly 命中同一缓存（同页面内容 → 同 messages），零上游调用
    const cacheOnlyAdapter = (provider: never, opts: never) =>
      createEnrichLlmCall(ctx, resolved, null, "enrich", { cacheOnly: true, responseCache: cache })(provider, { ...(opts as object), fetchImpl } as never);
    const second = await enrichUrl(pageUrl, {
      llm: enrichLlmOf(resolved),
      guard: { allowPrivateNetworks: true },
      llmCall: cacheOnlyAdapter as never,
    });
    expect(second.provenance).toBe("llm");
    expect(calls.length).toBe(upstreamAfterFirst);

    // 冷缓存 cacheOnly：未命中降级启发式，且绝不偷偷打上游
    const coldAdapter = (provider: never, opts: never) =>
      createEnrichLlmCall(ctx, resolved, null, "enrich", { cacheOnly: true, responseCache: new LlmResponseCache() })(provider, { ...(opts as object), fetchImpl } as never);
    const third = await enrichUrl(pageUrl, {
      llm: enrichLlmOf(resolved),
      guard: { allowPrivateNetworks: true },
      llmCall: coldAdapter as never,
    });
    expect(third.provenance).toBe("heuristic");
    expect(calls.length).toBe(upstreamAfterFirst);
  });

  it("ask_collection 不登记响应缓存（流式场景，开缓存须先过 identity 分键守卫）", () => {
    // P1-1 线A 1a 缓存策略登记：ask 走 callLlmStream，流式不查缓存；
    // 输入含用户收藏候选块，将来开缓存必须 identity 分键 + 候选块哈希进键，
    // 且要有「收藏变更不喂旧答案、不同用户不串」的测试——在此之前登记即红。
    expect(LLM_RESPONSE_CACHE_POLICIES.ask_collection).toBeUndefined();
  });

  it("schema 不合格时保留内容重试（attempt2 温度归零再问一次）", async () => {
    const resolved = pool("enschema", 0);
    let n = 0;
    const { fetchImpl } = countingFetch(() => okJson(++n === 1 ? "不是 JSON" : enrichJson));
    const result = await enrichUrl(pageUrl, {
      llm: enrichLlmOf(resolved),
      guard: { allowPrivateNetworks: true },
      llmCall: (provider, opts) =>
        createEnrichLlmCall(ctx, resolved, null)(provider, { ...opts, fetchImpl }),
    });
    expect(result.provenance).toBe("llm");
    expect(n).toBe(2);
  });
});
