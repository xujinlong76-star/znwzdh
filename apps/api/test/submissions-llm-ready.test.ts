/**
 * 投稿两处 LLM 入口的「模型可用」判定守卫（后端深度研究 2026-12-05 P0-6 同型）。
 *
 * 缺陷：prefill 与审核原因生成只查 `provider.apiKey`，把两类本来能跑的配置
 * 误判成未配置、永远走启发式/模板降级：
 *  1. 本地 Ollama 等自托管网关不需要密钥（allowPrivateNetwork=true，配置页
 *     预设明确写着「可留空」）；
 *  2. 主模型没配密钥、备用池有可用候选（callLlm 会按序尝试并跳过不可用者）。
 * 判定口径必须与全站一致：llmProviderReadyAny（llm-config.ts）。
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const FETCH_RESULT = {
  body: `<html lang="zh-CN"><head><title>可用性测试站</title>
    <meta name="description" content="用于验证模型可用判定的站点">
    </head><body>可用性测试站是一款在线效率工具。</body></html>`,
  finalUrl: "https://ready-submit.example/",
  status: 200,
  headers: new Headers(),
};

vi.mock("@navhub/ai", async (importOriginal) => {
  const orig = await importOriginal<typeof import("@navhub/ai")>();
  return { ...orig, guardedFetch: vi.fn(async () => FETCH_RESULT) };
});

type MockProvider = {
  apiKey: string;
  model: string;
  baseUrl: string;
  provider: string;
  allowPrivateNetwork?: boolean;
};
let mockProvider: MockProvider;
let mockFallbacks: MockProvider[] = [];

vi.mock("../src/llm-config.ts", async (importOriginal) => {
  const orig = await importOriginal<typeof import("../src/llm-config.ts")>();
  return {
    ...orig,
    resolveLlm: vi.fn(async () => ({
      provider: mockProvider,
      fallbacks: mockFallbacks,
      source: "env",
    })),
  };
});

vi.mock("../src/llm-usage.ts", async (importOriginal) => {
  const orig = await importOriginal<typeof import("../src/llm-usage.ts")>();
  return {
    ...orig,
    callLlm: vi.fn(async (_ctx: unknown, _llm: unknown, opts: { scenario?: string }) => ({
      content:
        opts.scenario === "submission_review_reason"
          ? "内容与定位清晰，具有明确的实用价值，予以收录。"
          : JSON.stringify({
              title: "可用性测试站",
              description: "在线效率工具",
              category: "cat-ai",
              subcategory: "",
              submitterNote: "#效率工具",
              confidence: 0.9,
              candidates: [],
            }),
      model: "test-model",
    })),
  };
});

import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { callLlm } from "../src/llm-usage.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

const CATS = [{ id: "cat-ai", title: "AI 工具", description: "AI 对话与编程助手" }];

const OLLAMA_NO_KEY: MockProvider = {
  apiKey: "",
  model: "llama3.1",
  baseUrl: "http://127.0.0.1:11434/v1",
  provider: "openai",
  allowPrivateNetwork: true,
};
const KEYED: MockProvider = {
  apiKey: "test-key",
  model: "test-model",
  baseUrl: "https://api.example.com/v1",
  provider: "openai",
};
const UNCONFIGURED: MockProvider = {
  apiKey: "",
  model: "test-model",
  baseUrl: "",
  provider: "openai",
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-submissions-ready-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "ready.db"),
    auth: { enabled: false },
    embedding: { enabled: false },
    llm: { baseUrl: "https://api.example.com", apiKey: "test-key", model: "test-model" },
    corsOrigins: ["*"],
  });
  ctx = await createContext(config);
  app = await buildServer(ctx);
  await app.ready();
  await ctx.repo.createCategory({ id: "cat-ai", title: "AI 工具" });
});

afterEach(async () => {
  vi.mocked(callLlm).mockClear();
  mockFallbacks = [];
  await ctx.repo.run("DELETE FROM llm_usage");
  await ctx.repo.run("DELETE FROM llm_quota_reservations");
});

afterAll(async () => {
  await app?.close();
  await ctx?.close();
  rmSync(dir, { recursive: true, force: true });
});

// mock 卫生兜底：isolate:false 下同 worker 的后续文件会看到本文件留下的
// 跨模块 mock 与 process.env 改写，这里统一清掉。
afterAll(() => {
  vi.resetModules();
});

async function prefill() {
  const res = await app.inject({
    method: "POST",
    url: "/api/submissions/prefill",
    payload: { url: "https://ready-submit.example/", categories: CATS },
  });
  expect(res.statusCode).toBe(200);
  return res.json();
}

describe("投稿 prefill 的模型可用判定", () => {
  it("本地无密钥模型（allowPrivateNetwork）：应调用模型而非启发式降级", async () => {
    mockProvider = OLLAMA_NO_KEY;
    const body = await prefill();
    expect(vi.mocked(callLlm)).toHaveBeenCalledTimes(1);
    expect(body.prefill.category).toBe("cat-ai");
    expect(body.fallback).toBeUndefined();
  });

  it("主模型无密钥、备用池可用：应调用模型而非启发式降级", async () => {
    mockProvider = UNCONFIGURED;
    mockFallbacks = [KEYED];
    const body = await prefill();
    expect(vi.mocked(callLlm)).toHaveBeenCalledTimes(1);
    expect(body.prefill.category).toBe("cat-ai");
    expect(body.fallback).toBeUndefined();
  });

  it("真正未配置（无密钥、无内网放行、无备用）：仍走启发式降级且不调模型", async () => {
    mockProvider = UNCONFIGURED;
    const body = await prefill();
    expect(vi.mocked(callLlm)).not.toHaveBeenCalled();
    expect(body.fallback).toBe(true);
    expect(body.prefill.category).toBe("");
  });
});

describe("审核原因生成的模型可用判定", () => {
  async function submitAndApprove(n: number) {
    const site = await ctx.repo.createSiteWithId({
      id: `ready-review-${n}`,
      url: `https://ready-review-${n}.example/`,
      title: `可用性审核 ${n}`,
      description: "在线效率工具",
      categoryId: "cat-ai",
      status: "pending",
      source: "submission",
    });
    const res = await app.inject({
      method: "PATCH",
      url: `/api/submissions/${site.id}`,
      payload: { action: "approve" },
    });
    expect(res.statusCode).toBe(200);
    return res.json();
  }

  it("本地无密钥模型：审核原因应由 AI 生成（reasonSource=ai）", async () => {
    mockProvider = OLLAMA_NO_KEY;
    const body = await submitAndApprove(1);
    expect(vi.mocked(callLlm)).toHaveBeenCalledTimes(1);
    expect(body.reasonSource).toBe("ai");
  });

  it("主模型无密钥、备用池可用：审核原因应由 AI 生成", async () => {
    mockProvider = UNCONFIGURED;
    mockFallbacks = [KEYED];
    const body = await submitAndApprove(2);
    expect(vi.mocked(callLlm)).toHaveBeenCalledTimes(1);
    expect(body.reasonSource).toBe("ai");
  });

  it("真正未配置：审核原因走模板且不调模型", async () => {
    mockProvider = UNCONFIGURED;
    const body = await submitAndApprove(3);
    expect(vi.mocked(callLlm)).not.toHaveBeenCalled();
    expect(body.reasonSource).toBe("template");
  });
});
