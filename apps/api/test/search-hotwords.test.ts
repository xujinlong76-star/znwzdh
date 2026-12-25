/**
 * 搜索框热词端点（W4-0622-1 收尾③）：GET /api/search/hotwords。
 *
 * 口径与零结果页 `popular` 相同：suggestableTopQueries（180 天、≥2 身份、
 * ≥2 行、形状闸）再排除零结果词，取前 8。这里从 HTTP 面钉住：
 *   1. 有 ≥2 身份的热词出现，且不超过 8 个；
 *   2. 零结果词被排除（搜了也没结果的词不许进热词）；
 *   3. 只有 1 个身份的词被排除（单人刷量不进榜）；
 *   4. 读侧失败不 5xx：降级为空 + suggestionsDegraded 标记 + 计数一次，
 *      另一侧可读时仍保留。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

const HOT_QUERY = "热词测试考研";
const ZERO_QUERY = "热词测试零结果词";
const SINGLE_QUERY = "热词测试单人词";

const base = {
  mode: "lite" as const,
  embedding: {
    model: "Xenova/bge-small-zh-v1.5",
    endpoint: "https://hf-mirror.com",
    dtype: "q8",
    dim: 512,
    enabled: false,
  },
  llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
  fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
  corsOrigins: ["*"],
};

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

async function hotwords() {
  return app.inject({ method: "GET", url: "/api/search/hotwords" });
}

async function degradedCount(): Promise<number> {
  const res = await app.inject({ method: "GET", url: "/api/metrics" });
  expect(res.statusCode).toBe(200);
  const m = /^navhub_search_suggestions_degraded_total (\d+)$/m.exec(res.body);
  expect(m, "缺少 navhub_search_suggestions_degraded_total 序列").not.toBeNull();
  return Number(m![1]);
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-search-hotwords-"));
  ctx = await createContext(loadConfig({ ...base, sqlitePath: join(dir, "hotwords.db") }));
  app = await buildServer(ctx);
  await app.ready();
  // 热词：三个身份各写一行（≥2 身份、≥2 行才进 suggestableTopQueries；
  // 3 身份让它在 9 个填充词（各 2 身份）之前排第一——排序先按身份数，
  // 同身份数时按 query 字母序，填充词会把只有 2 身份的词挤出前 8）。
  await ctx.repo.recordEvent("search", { query: HOT_QUERY, identity: "hotwords-person-a" });
  await ctx.repo.recordEvent("search", { query: HOT_QUERY, identity: "hotwords-person-b" });
  await ctx.repo.recordEvent("search", { query: HOT_QUERY, identity: "hotwords-person-c" });
  // 零结果词：同样两个身份搜过，但也进了零结果榜 → 必须被排除。
  await ctx.repo.recordEvent("search", { query: ZERO_QUERY, identity: "hotwords-person-a" });
  await ctx.repo.recordEvent("search", { query: ZERO_QUERY, identity: "hotwords-person-b" });
  await ctx.repo.recordEvent("zero_result", { query: ZERO_QUERY, identity: "hotwords-person-a" });
  await ctx.repo.recordEvent("zero_result", { query: ZERO_QUERY, identity: "hotwords-person-b" });
  // 单人词：只有一个身份搜过 → 门槛挡掉。
  await ctx.repo.recordEvent("search", { query: SINGLE_QUERY, identity: "hotwords-person-a" });
  await ctx.repo.recordEvent("search", { query: SINGLE_QUERY, identity: "hotwords-person-a" });
  // 再补 9 个热词（各 2 身份），把总量推过 8，验上限截断。
  for (let i = 1; i <= 9; i++) {
    const q = `热词测试填充${i}`;
    await ctx.repo.recordEvent("search", { query: q, identity: "hotwords-person-a" });
    await ctx.repo.recordEvent("search", { query: q, identity: "hotwords-person-b" });
  }
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("GET /api/search/hotwords（搜索框热词）", () => {
  it("返回热词：含多人热词、不超 8 个、不含零结果词与单人词", async () => {
    const res = await hotwords();
    expect(res.statusCode).toBe(200);
    const body = res.json() as { hotwords: string[]; suggestionsDegraded?: boolean };
    expect(Array.isArray(body.hotwords)).toBe(true);
    expect(body.hotwords.length).toBeLessThanOrEqual(8);
    expect(body.hotwords).toContain(HOT_QUERY);
    expect(body.hotwords).not.toContain(ZERO_QUERY);
    expect(body.hotwords).not.toContain(SINGLE_QUERY);
    expect(body.suggestionsDegraded).toBeUndefined();
  });

  it("A-08：零结果响应的 suggestions 与 popular 不重复同一批词", async () => {
    const res = await app.inject({ method: "GET", url: `/api/search?q=${encodeURIComponent("热词测试不存在的站zzzz")}` });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { suggestions?: string[]; popular?: string[] };
    const suggestions = body.suggestions ?? [];
    const popular = body.popular ?? [];
    expect(suggestions.length).toBeGreaterThan(0);
    expect(popular.length).toBeGreaterThan(0);
    const overlap = suggestions.filter((s) => popular.includes(s));
    expect(overlap, "两区前 5 词完全相同是 A-08 的复现形态").toEqual([]);
  });

  it("suggestableTopQueries 读失败：仍 200，热词为空并标记降级、计数一次", async () => {    const spy = vi.spyOn(ctx.repo, "suggestableTopQueries").mockRejectedValue(new Error("simulated hotwords read failure"));
    try {
      const before = await degradedCount();
      const res = await hotwords();
      expect(res.statusCode).toBe(200);
      const body = res.json() as { hotwords: string[]; suggestionsDegraded?: boolean };
      expect(body.hotwords).toEqual([]);
      expect(body.suggestionsDegraded).toBe(true);
      expect(await degradedCount()).toBe(before + 1);
    } finally {
      spy.mockRestore();
    }
  });

  it("zeroResultQueries 读失败：可读的一侧保留，仍标记降级、计数一次", async () => {
    const spy = vi.spyOn(ctx.repo, "zeroResultQueries").mockRejectedValue(new Error("simulated zero-result read failure"));
    try {
      const before = await degradedCount();
      const res = await hotwords();
      expect(res.statusCode).toBe(200);
      const body = res.json() as { hotwords: string[]; suggestionsDegraded?: boolean };
      expect(body.hotwords).toContain(HOT_QUERY);
      expect(body.suggestionsDegraded).toBe(true);
      expect(await degradedCount()).toBe(before + 1);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("GET /api/search/hotwords 截断洞（W8-CLEANUP-1225 zeroByKey 源头闸）", () => {
  let dir2: string;
  let ctx2: AppContext;
  let app2: Awaited<ReturnType<typeof buildServer>>;
  const TARGET = "截断洞目标词";

  beforeAll(async () => {
    dir2 = mkdtempSync(join(tmpdir(), "navhub-search-hotwords-trunc-"));
    ctx2 = await createContext(loadConfig({ ...base, sqlitePath: join(dir2, "hotwords.db") }));
    app2 = await buildServer(ctx2);
    await app2.ready();
    // 31 个高频零结果词（各 3 行 zero_result）把路由层 zero top-30 挤满，
    // 目标词的 2 行零结果排不进 zeroSet——旧口径靠路由第二道闸挡不住它。
    for (let i = 1; i <= 31; i++) {
      for (let j = 0; j < 3; j++) {
        await ctx2.repo.recordEvent("zero_result", { query: `截断洞填充词${i}`, identity: `trunc-person-${j}` });
      }
    }
    await ctx2.repo.recordEvent("search", { query: TARGET, identity: "trunc-person-a" });
    await ctx2.repo.recordEvent("search", { query: TARGET, identity: "trunc-person-b" });
    await ctx2.repo.recordEvent("zero_result", { query: TARGET, identity: "trunc-person-a" });
    await ctx2.repo.recordEvent("zero_result", { query: TARGET, identity: "trunc-person-b" });
    await ctx2.repo.recordEvent("search", { query: "截断洞真实热词", identity: "trunc-person-a" });
    await ctx2.repo.recordEvent("search", { query: "截断洞真实热词", identity: "trunc-person-b" });
  });

  afterAll(async () => {
    await app2.close();
    await ctx2.close();
    rmSync(dir2, { recursive: true, force: true });
  });

  it("100% 零结果目标词不进 hotwords（store 闸源头关闭，路由 top-30 保留第二道）", async () => {
    const res = await app2.inject({ method: "GET", url: "/api/search/hotwords" });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { hotwords: string[] };
    expect(body.hotwords).toContain("截断洞真实热词");
    expect(body.hotwords).not.toContain(TARGET);
  });
});
