/**
 * 公开 LLM 端点 prompt 输入封顶判据。
 *
 * scaffold 匿名可达、走系统 key、配额按固定 2048 token 预留；layers 内部
 * 字段此前无上限，原样拼进 prompt，匿名可塞近 4MB（bodyLimit）文本放大
 * 输入费用。batch-classify 的 item.id 同理未截断（title/url/folder 已截）。
 * 断言：超限请求 400 且不打模型；正常请求照常 200；大 id 截断到 128。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

const dir = mkdtempSync(join(tmpdir(), "navhub-llm-caps-"));
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let llmCalls = 0;
let lastLlmBody = "";

beforeAll(async () => {
  ctx = await createContext(
    loadConfig({
      mode: "lite" as const,
      embedding: { model: "m", endpoint: "https://hf-mirror.com", dtype: "q8" as const, cacheDir: join(dir, "models"), dim: 512, enabled: false },
      llm: { baseUrl: "https://93.184.216.34/v1", apiKey: "test-key", model: "caps-test-model", timeoutMs: 3000 },
      fetch: { timeoutMs: 1000, maxBytes: 65536, maxRedirects: 1, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
      corsOrigins: ["*"],
      sqlitePath: join(dir, "caps.db"),
    }),
  );
  ctx.config.llm.fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof init?.body === "string") lastLlmBody = init.body;
    if (!String(input).includes("/chat/completions")) {
      return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    llmCalls += 1;
    const content = JSON.stringify({
      recipeType: "coding_tech",
      envTemplate: "X=1",
      cliQuickStart: "pnpm add x",
      sopChecklist: [{ step: 1, title: "t", toolName: "x", action: "a", pitfallWarning: "p" }],
      results: [],
    });
    return new Response(
      JSON.stringify({ model: "caps-test-model", choices: [{ message: { role: "assistant", content } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

const baseLayer = { layerName: "采集层", recommended: { title: "工具甲", url: "https://a.example.com", description: "负责采集" } };

describe("LLM prompt 输入封顶", () => {
  it("scaffold 超限 description 回 400 且不打模型", async () => {
    const before = llmCalls;
    const res = await app.inject({
      method: "POST",
      url: "/api/recipes/scaffold",
      payload: {
        recipeTitle: "配方",
        targetGoal: "目标",
        layers: [{ ...baseLayer, recommended: { ...baseLayer.recommended, description: "x".repeat(1001) } }],
      },
    });
    expect(res.statusCode, res.body).toBe(400);
    expect(llmCalls).toBe(before);
  });

  it("scaffold alternatives 超过 10 条回 400", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/recipes/scaffold",
      payload: {
        recipeTitle: "配方",
        targetGoal: "目标",
        layers: [{ ...baseLayer, alternatives: Array.from({ length: 11 }, (_, i) => ({ title: `备选${i}` })) }],
      },
    });
    expect(res.statusCode, res.body).toBe(400);
  });

  it("scaffold 正常 layers 照常 200", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/recipes/scaffold",
      payload: { recipeTitle: "配方", targetGoal: "目标", layers: [baseLayer] },
    });
    expect(res.statusCode, res.body).toBe(200);
  });

  it("batch-classify 大 id 截断到 128 后返回", async () => {
    const longId = "i".repeat(500);
    const res = await app.inject({
      method: "POST",
      url: "/api/sites/batch-classify",
      payload: { items: [{ id: longId, title: "示例站", url: "https://example.com" }] },
    });
    expect(res.statusCode, res.body).toBe(200);
    const results = res.json().results as Array<{ id: string }>;
    expect(results).toHaveLength(1);
    expect(results[0]!.id).toBe("i".repeat(128));
  });

  it("plugin/generate 深嵌套 existingManifest 进 prompt 不得美化放大", async () => {
    // 2000 层嵌套：紧凑约 4KB 通过 64KB 判定，美化打印会膨胀到约 8MB。
    const before = llmCalls;
    let nested: unknown = 1;
    for (let i = 0; i < 2000; i += 1) nested = [nested];
    const res = await app.inject({
      method: "POST",
      url: "/api/user/ai/plugin/generate",
      headers: { "x-navhub-user-id": "caps-test-user" },
      payload: { prompt: "增量微调一下", existingManifest: { a: nested } },
    });
    // mock 模型回的是配方形状、清单后置校验回 400 属预期；本例只判
    // prompt 体积：模型已被调用且请求体未被美化打印放大。
    expect([200, 400]).toContain(res.statusCode);
    expect(llmCalls).toBe(before + 1);
    expect(lastLlmBody.length).toBeLessThan(100_000);
  });

  it("plugin/generate existingManifest 超 64KB 回 400 且不打模型", async () => {
    const before = llmCalls;
    const res = await app.inject({
      method: "POST",
      url: "/api/user/ai/plugin/generate",
      headers: { "x-navhub-user-id": "caps-test-user" },
      payload: { prompt: "增量微调一下", existingManifest: { blob: "x".repeat(70_000) } },
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(400);
    expect(llmCalls).toBe(before);
  });
});
