/**
 * R83 / R93 回归：GET 不得变异（2026-12-05 第二轮审计）。
 *
 * R83 [Medium]：GET /api/sites/:id/radar 与 GET /api/sites/:id/localize 在缓存
 * 未命中时曾触发付费 LLM 调用并落库——跨站 <img> 即可烧共享 LLM 额度。
 * 修复后：GET 只读缓存，未命中返回 generated:false，不调 LLM、不写库；
 * 生成走 POST + 登录门禁（requireAskIdentity，匿名 401）。
 *
 * R93 [Low]：GET /api/sites/:id/archive 在无现成快照时曾现场合成并落库。
 * 修复后：GET 只读已落库的快照，无快照返回 404 / exists:false；生成落库
 * 走 POST /api/sites/:id/archive。
 *
 * 断言口径：LLM 调用以模型端点桩的调用次数（callLlm 的唯一可观测出口）
 * 计；写库以 site_radar / site_archives 行数与系统状态键直读计。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

const dir = mkdtempSync(join(tmpdir(), "navhub-r83-r93-"));
const base = {
  mode: "lite" as const,
  embedding: { model: "m", endpoint: "https://hf-mirror.com", dtype: "q8" as const, cacheDir: join(dir, "models"), dim: 512, enabled: false },
  llm: { baseUrl: "https://93.184.216.34/v1", apiKey: "test-key", model: "radar-test-model", timeoutMs: 3000 },
  fetch: { timeoutMs: 1000, maxBytes: 65536, maxRedirects: 1, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
  corsOrigins: ["*"],
};

let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let modelCalls: string[] = [];

// 生成（POST）只对登录用户开放；测试用 x-navhub-user-id 头模拟登录身份
//（本套件未配 NAVHUB_IDENTITY_SECRET，preValidation 不验签名；配了密钥的部署由 BFF 签发）。
const LOGIN_HEADERS = { "x-navhub-user-id": "github:r83-test-user" };

const RADAR = {
  summary: "回归结论：面向设计师的灵感采集工具",
  pricingType: "基础免费+进阶订阅",
  pricingWarning: "核心去水印需开通会员",
  accessRequirement: "需注册账号",
  bestForScenarios: ["灵感搜集", "情绪板"],
  pros: ["素材密度高"],
  cons: ["高级特性需订阅"],
  directAlternatives: ["平替A", "平替B"],
};

const LOCALIZE_JA = {
  localizedTitle: "テストツール",
  localizedTagline: "デザイナーのためのインスピレーション収集ツール",
  localizedDescription: "灵感を集めるためのツールです。",
  localizedScenarios: ["灵感搜集", "情绪板"],
  localizedCaveats: "公式サイトから直接利用できます",
  keywords: ["设计", "灵感"],
};

async function seedSite(id: string) {
  await ctx.repo.run("DELETE FROM site_radar WHERE site_id = ?", [id]);
  await ctx.repo.run("DELETE FROM sites WHERE id = ?", [id]);
  await ctx.repo.createSiteWithId({
    id,
    url: `https://${id}.example.com`,
    title: `回归测试站点 ${id}`,
    description: "用于验证 GET 不得变异",
    categoryId: "cat-r83",
  });
}

function stubLlm(content: string) {
  const original = ctx.config.llm.fetchImpl;
  modelCalls = [];
  ctx.config.llm.fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (!url.includes("/chat/completions")) {
      return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    modelCalls.push(url);
    return new Response(
      JSON.stringify({ model: "radar-test-model", choices: [{ message: { role: "assistant", content } }], usage: { prompt_tokens: 10, completion_tokens: 20 } }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;
  return () => {
    ctx.config.llm.fetchImpl = original;
  };
}

async function radarRows(siteId: string): Promise<number> {
  const rows = await ctx.repo.raw("SELECT COUNT(*) AS n FROM site_radar WHERE site_id = ?", [siteId]);
  return Number(rows[0]!.n);
}

async function archiveRows(siteId: string): Promise<number> {
  const rows = await ctx.repo.raw("SELECT COUNT(*) AS n FROM site_archives WHERE site_id = ?", [siteId]);
  return Number(rows[0]!.n);
}

beforeAll(async () => {
  ctx = await createContext(loadConfig({ ...base, sqlitePath: join(dir, "r83-r93.db") }));
  app = await buildServer(ctx);
  await app.ready();
  await ctx.repo.createCategory({ id: "cat-r83", title: "测试分类" });
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("R83：雷达 GET 只读缓存 / POST 登录生成", () => {
  it("匿名 GET 未命中返回 generated:false，不调 LLM、不写库", async () => {
    await seedSite("site-r83-anon-get");
    const restore = stubLlm(JSON.stringify(RADAR));
    try {
      const res = await app.inject({ method: "GET", url: "/api/sites/site-r83-anon-get/radar" });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.generated).toBe(false);
      expect(body.radar).toBeNull();
      // 零 LLM 调用：跨站 <img> 再也不能烧额度
      expect(modelCalls).toHaveLength(0);
      expect(await radarRows("site-r83-anon-get")).toBe(0);
    } finally {
      restore();
    }
  });

  it("匿名 POST 未命中返回 401，不调 LLM、不写库", async () => {
    await seedSite("site-r83-anon-post");
    const restore = stubLlm(JSON.stringify(RADAR));
    try {
      const res = await app.inject({ method: "POST", url: "/api/sites/site-r83-anon-post/radar" });
      expect(res.statusCode).toBe(401);
      expect(modelCalls).toHaveLength(0);
      expect(await radarRows("site-r83-anon-post")).toBe(0);
    } finally {
      restore();
    }
  });

  it("登录 POST 未命中可生成并落库；随后匿名 GET 命中缓存且不再打模型", async () => {
    await seedSite("site-r83-login-post");
    const restore = stubLlm(JSON.stringify(RADAR));
    try {
      const gen = await app.inject({ method: "POST", url: "/api/sites/site-r83-login-post/radar", headers: LOGIN_HEADERS });
      expect(gen.statusCode).toBe(200);
      expect(gen.json().radar).toMatchObject({ summary: RADAR.summary });
      expect(modelCalls).toHaveLength(1);
      expect(await radarRows("site-r83-login-post")).toBe(1);

      const read = await app.inject({ method: "GET", url: "/api/sites/site-r83-login-post/radar" });
      expect(read.statusCode).toBe(200);
      expect(read.json().cached).toBe(true);
      expect(read.json().radar.summary).toBe(RADAR.summary);
      expect(modelCalls).toHaveLength(1);
    } finally {
      restore();
    }
  });
});

describe("R83：本地化 GET 只读缓存 / POST 登录生成", () => {
  it("匿名 GET 未命中返回 generated:false，不调 LLM、不写系统状态", async () => {
    await seedSite("site-r83-loc-anon");
    const restore = stubLlm(JSON.stringify(LOCALIZE_JA));
    try {
      const res = await app.inject({ method: "GET", url: "/api/sites/site-r83-loc-anon/localize?lang=ja" });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.generated).toBe(false);
      expect(modelCalls).toHaveLength(0);
      const cacheKey = `site_localize:site-r83-loc-anon:ja:${createHash("sha256")
        .update(`回归测试站点 site-r83-loc-anon用于验证 GET 不得变异`)
        .digest("hex")
        .slice(0, 16)}`;
      expect(await ctx.repo.getSystemState(cacheKey)).toBeNull();
    } finally {
      restore();
    }
  });

  it("匿名 POST 未命中返回 401，不调 LLM", async () => {
    await seedSite("site-r83-loc-anon-post");
    const restore = stubLlm(JSON.stringify(LOCALIZE_JA));
    try {
      const res = await app.inject({ method: "POST", url: "/api/sites/site-r83-loc-anon-post/localize?lang=ja" });
      expect(res.statusCode).toBe(401);
      expect(modelCalls).toHaveLength(0);
    } finally {
      restore();
    }
  });

  it("登录 POST 未命中可生成并落库；随后匿名 GET 命中缓存且不再打模型", async () => {
    await seedSite("site-r83-loc-login");
    const restore = stubLlm(JSON.stringify(LOCALIZE_JA));
    try {
      const gen = await app.inject({ method: "POST", url: "/api/sites/site-r83-loc-login/localize?lang=ja", headers: LOGIN_HEADERS });
      expect(gen.statusCode).toBe(200);
      expect(gen.json().localizedTitle).toBe(LOCALIZE_JA.localizedTitle);
      expect(modelCalls).toHaveLength(1);

      const read = await app.inject({ method: "GET", url: "/api/sites/site-r83-loc-login/localize?lang=ja" });
      expect(read.statusCode).toBe(200);
      expect(read.json().cached).toBe(true);
      expect(read.json().localizedTitle).toBe(LOCALIZE_JA.localizedTitle);
      expect(modelCalls).toHaveLength(1);
    } finally {
      restore();
    }
  });
});

describe("R93：快照 GET 只读已落库快照", () => {
  it("无快照时 GET 返回 404 exists:false 且不写库", async () => {
    await seedSite("site-r93-no-snapshot");
    const res = await app.inject({ method: "GET", url: "/api/sites/site-r93-no-snapshot/archive" });
    expect(res.statusCode).toBe(404);
    expect(res.json().exists).toBe(false);
    expect(await archiveRows("site-r93-no-snapshot")).toBe(0);
  });

  it("站点不存在时 GET 返回 404 exists:false", async () => {
    const res = await app.inject({ method: "GET", url: "/api/sites/does-not-exist/archive" });
    expect(res.statusCode).toBe(404);
    expect(res.json().exists).toBe(false);
  });

  it("POST 生成落库后 GET 正常返回同一份快照", async () => {
    await seedSite("site-r93-with-snapshot");
    const created = await app.inject({ method: "POST", url: "/api/sites/site-r93-with-snapshot/archive" });
    expect(created.statusCode).toBe(200);
    expect(created.json().siteId).toBe("site-r93-with-snapshot");
    expect(await archiveRows("site-r93-with-snapshot")).toBe(1);

    const read = await app.inject({ method: "GET", url: "/api/sites/site-r93-with-snapshot/archive" });
    expect(read.statusCode).toBe(200);
    expect(read.json().siteId).toBe("site-r93-with-snapshot");
    expect(read.json().capturedAt).toBe(created.json().capturedAt);
    expect(await archiveRows("site-r93-with-snapshot")).toBe(1);
  });
});
