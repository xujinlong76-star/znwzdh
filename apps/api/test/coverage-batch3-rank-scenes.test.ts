/**
 * 覆盖率补测 batch 3（rank / scenes / bili-summary）：公开推荐面与场景投稿分支。
 *
 * 背景：W5 criticalFiles 中 rank.ts lines 50.00%（floor 53.26）、scenes.ts
 * lines 83.82%（floor 100，差投稿身份分支）、video-bili-summary.ts lines
 * 81.82%（floor 83.58，cleanSummary 从未执行）。本文件用本地 LLM 桩
 * （OpenAI 兼容 /chat/completions）打通模型成功/短摘要/超长/报错四路，
 * 其余全部走真实 HTTP 路径。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { signIdentity } from "../src/identity-signature.ts";

const SECRET = "test-secret-cov3-scenes";
const USER = "github:cov3-user";

/** LLM 桩：按 mode 返回不同 content；mode 可在用例间切换。 */
let llmMode: "ok" | "short" | "long" | "invalid-items" | "not-json" | "http500" = "ok";
let llmServer: Server;
let llmBase = "";

async function startLlmStub(): Promise<void> {
  llmServer = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      if (llmMode === "http500") {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "stub boom" } }));
        return;
      }
      const content =
        llmMode === "short" ? "短"
        : llmMode === "long" ? "要点：".repeat(500)
        : llmMode === "invalid-items" ? JSON.stringify([{ title: "", url: "not-a-url", reason: "" }])
        : llmMode === "not-json" ? "这不是 JSON"
        : "要点一：视频讲清了核心流程与关键结论，资料完整可信。\n要点二：章节安排合理，适合按步骤跟做。";
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        id: "chatcmpl-stub", object: "chat.completion", model: "stub-model",
        choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
      }));
    });
  });
  await new Promise<void>((resolve) => llmServer.listen(0, "127.0.0.1", resolve));
  const addr = llmServer.address();
  llmBase = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}/v1`;
}

const base = {
  mode: "lite" as const,
  embedding: { model: "none", endpoint: "", dtype: "q8", dim: 512, enabled: false },
  fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
  corsOrigins: ["*"],
};

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let dir2: string;
let app2: Awaited<ReturnType<typeof buildServer>>;
let ctx2: AppContext;
let siteA = "";
let siteB = "";

const signed = { "x-navhub-user-id": USER, "x-navhub-identity-signature": signIdentity(SECRET, USER) };

beforeAll(async () => {
  await startLlmStub();
  dir = mkdtempSync(join(tmpdir(), "navhub-cov3-rank-"));
  ctx = await createContext(loadConfig({
    ...base, sqlitePath: join(dir, "api.db"), identitySecret: SECRET, identitySignatureStrict: false,
    llm: { baseUrl: llmBase, apiKey: "stub-key", model: "stub-model", timeoutMs: 5000, allowPrivateNetwork: true },
  }));
  app = await buildServer(ctx);
  await app.ready();

  const categoryId = await ctx.repo.ensureUncategorized();
  const a = await ctx.repo.createSite({ url: "https://rank-a.example.com", title: "排榜 A 站", description: "A 描述", categoryId, tags: ["工具", "效率"] });
  const b = await ctx.repo.createSite({ url: "https://rank-b.example.com", title: "排榜 B 站", description: "B 描述", categoryId, tags: ["工具"] });
  const c = await ctx.repo.createSite({ url: "https://rank-c.example.com", title: "排榜 C 站", description: "C 描述", categoryId, tags: ["娱乐"] });
  await ctx.repo.updateSite(c.id, { status: "broken" });
  siteA = a.id; siteB = b.id;

  // 鉴权模式上下文：投稿身份「有自称、无可信」分支（identityTrusted=false）
  dir2 = mkdtempSync(join(tmpdir(), "navhub-cov3-scenes-auth-"));
  ctx2 = await createContext(loadConfig({
    ...base, sqlitePath: join(dir2, "api.db"), authRequired: true,
    llm: { baseUrl: llmBase, apiKey: "stub-key", model: "stub-model", timeoutMs: 5000, allowPrivateNetwork: true },
  }));
  app2 = await buildServer(ctx2);
  await app2.ready();
});

afterAll(async () => {
  await app.close(); await ctx.close(); rmSync(dir, { recursive: true, force: true });
  await app2.close(); await ctx2.close(); rmSync(dir2, { recursive: true, force: true });
  await new Promise<void>((resolve) => llmServer.close(() => resolve()));
});

describe("rank 公开榜单", () => {
  it("热度榜与新品榜返回种子站点", async () => {
    const trending = await app.inject({ method: "GET", url: "/api/rank/trending?limit=5" });
    expect(trending.statusCode).toBe(200);
    expect(trending.json().hits.length).toBeGreaterThan(0);
    expect(trending.json().hits[0].trend).toBeDefined();
    const fresh = await app.inject({ method: "GET", url: "/api/rank/new?limit=5" });
    expect(fresh.statusCode).toBe(200);
    expect(fresh.json().hits.length).toBeGreaterThan(0);
  });

  it("相似站点：无语义向量时如实降级", async () => {
    const res = await app.inject({ method: "GET", url: `/api/rank/similar/${siteA}` });
    expect(res.statusCode).toBe(200);
    expect(res.json().semanticAvailable).toBe(false);
    expect(res.json().hits).toEqual([]);
  });

  it("平替：启发式双曲兜底按同分类+标签排序，坏站被排除；不存在 404", async () => {
    const res = await app.inject({ method: "GET", url: `/api/rank/alternatives/${siteA}?limit=5` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.manifold).toBe("lorentz-heuristic");
    const ids = body.hits.map((h: { site: { id: string } }) => h.site.id);
    expect(ids).toContain(siteB);
    expect(body.hits[0].sameCategory).toBe(true);
    const missing = await app.inject({ method: "GET", url: "/api/rank/alternatives/no-such-site" });
    expect(missing.statusCode).toBe(404);
  });

  it("联邦排序：参数非法 400；无候选如实降级；带候选+隐私化返回排序", async () => {
    const bad = await app.inject({ method: "POST", url: "/api/rank/federated", payload: { localVector: "nope" } });
    expect(bad.statusCode).toBe(400);
    const empty = await app.inject({ method: "POST", url: "/api/rank/federated", payload: { localVector: [0.1, 0.2], privatize: true, epsilon: 1 } });
    expect(empty.statusCode).toBe(200);
    expect(empty.json()).toMatchObject({ count: 0, degraded: "no_candidates" });
    expect(empty.json().privacy.privatizedVector).toHaveLength(2);
    const ranked = await app.inject({
      method: "POST", url: "/api/rank/federated",
      payload: {
        localVector: [1, 0], globalVector: [0, 1], personalWeight: 0.6, privatize: true, epsilon: 2,
        candidates: [
          { id: "c1", name: "候选一", featureVector: [1, 0] },
          { id: "c2", name: "候选二", featureVector: [0, 1] },
        ],
      },
    });
    expect(ranked.statusCode).toBe(200);
    expect(ranked.json().count).toBe(2);
    expect(ranked.json().recommendations[0].itemId).toBe("c1");
  });
});

describe("scenes 场景包与投稿", () => {
  it("列表/详情/未知 id/生成清单缺失", async () => {
    const list = await app.inject({ method: "GET", url: "/api/scenes" });
    expect(list.statusCode).toBe(200);
    expect(list.json().total).toBeGreaterThan(0);
    const firstId = list.json().scenes[0].id;
    const detail = await app.inject({ method: "GET", url: `/api/scenes/${firstId}` });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().scene.id).toBe(firstId);
    const missing = await app.inject({ method: "GET", url: "/api/scenes/no-such-scene" });
    expect(missing.statusCode).toBe(404);
    const genMissing = await app.inject({ method: "GET", url: "/api/scenes/g/no-such-id" });
    expect(genMissing.statusCode).toBe(404);
  });

  it("生成：参数非法 400；匿名生成可用；匿名保存 401；登录保存拿到 shareId 且可打开", async () => {
    const bad = await app.inject({ method: "POST", url: "/api/scenes/generate", payload: { query: "x" } });
    expect(bad.statusCode).toBe(400);
    const anon = await app.inject({ method: "POST", url: "/api/scenes/generate", payload: { query: "做一份演示文稿" } });
    expect(anon.statusCode).toBe(200);
    expect(anon.json().shareId).toBeNull();
    const anonSave = await app.inject({ method: "POST", url: "/api/scenes/generate", payload: { query: "做一份演示文稿", save: true } });
    expect(anonSave.statusCode).toBe(401);
    const saved = await app.inject({ method: "POST", url: "/api/scenes/generate", headers: signed, payload: { query: "整理会议纪要", save: true } });
    expect(saved.statusCode).toBe(200);
    const shareId = saved.json().shareId as string;
    expect(shareId).toBeTruthy();
    const opened = await app.inject({ method: "GET", url: `/api/scenes/g/${shareId}` });
    expect(opened.statusCode).toBe(200);
    expect(opened.json().scene.generated).toBe(true);
  });

  it("投稿：无身份 400；签名身份+未知 sceneId 400；合法投稿 201；我的投稿可查", async () => {
    const noIdentity = await app.inject({ method: "POST", url: "/api/scenes/submissions", payload: { title: "我的场景" } });
    expect(noIdentity.statusCode).toBe(400);
    expect(noIdentity.json().error).toBe("MISSING_IDENTITY");
    const badScene = await app.inject({ method: "POST", url: "/api/scenes/submissions", headers: signed, payload: { title: "我的场景", sceneId: "no-such" } });
    expect(badScene.statusCode).toBe(400);
    const badTitle = await app.inject({ method: "POST", url: "/api/scenes/submissions", headers: signed, payload: { title: "x" } });
    expect(badTitle.statusCode).toBe(400);
    const ok = await app.inject({ method: "POST", url: "/api/scenes/submissions", headers: signed, payload: { title: "cov3 投稿场景", description: "补测", steps: ["第一步", "第二步"] } });
    expect(ok.statusCode).toBe(201);
    const mine = await app.inject({ method: "GET", url: "/api/scenes/submissions/mine", headers: signed });
    expect(mine.statusCode).toBe(200);
    expect(JSON.stringify(mine.json())).toContain("cov3 投稿场景");
    const mineNoIdentity = await app.inject({ method: "GET", url: "/api/scenes/submissions/mine" });
    expect(mineNoIdentity.statusCode).toBe(400);
  });

  it("只读个人令牌投稿 → 403 READONLY_TOKEN", async () => {
    const created = await app.inject({ method: "POST", url: "/api/me/tokens", headers: signed, payload: { name: "cov3-readonly", permission: "read" } });
    expect(created.statusCode).toBe(200);
    const token = created.json().token as string;
    const res = await app.inject({
      method: "POST", url: "/api/scenes/submissions",
      headers: { authorization: `Bearer ${token}` },
      payload: { title: "只读投稿" },
    });
    expect(res.statusCode).toBe(403);
  });

  it("鉴权模式自称身份不可信：投稿与我的投稿均 401", async () => {
    const anonHeaders = { "x-navhub-anon-id": "cov3-anon" };
    const submit = await app2.inject({ method: "POST", url: "/api/scenes/submissions", headers: anonHeaders, payload: { title: "自称投稿" } });
    expect(submit.statusCode).toBe(401);
    const mine = await app2.inject({ method: "GET", url: "/api/scenes/submissions/mine", headers: anonHeaders });
    expect(mine.statusCode).toBe(401);
  });
});

describe("bili 视频摘要（LLM 桩）", () => {
  const payload = {
    title: "测试视频标题",
    description: "这是一段足够长的视频简介，介绍核心内容与背景信息，供摘要使用。",
    chapters: [{ title: "开场", startSec: 0 }, { title: "核心讲解", startSec: 60 }],
    transcript: Array.from({ length: 80 }, (_, i) => ({ startSec: i * 30, text: `第 ${i} 句字幕内容，包含足够多的文字用于触发截断预算。` })),
  };

  // 每路换标题避开 LLM 响应缓存：同提示词会命中首路成功缓存，测不到降级分支。
  const payloadFor = (tag: string) => ({ ...payload, title: `${payload.title}-${tag}` });

  it("资料不足 400；参数非法 400", async () => {
    const empty = await app.inject({ method: "POST", url: "/api/videos/bili-summary", payload: { title: "只有标题" } });
    expect(empty.statusCode).toBe(400);
    const bad = await app.inject({ method: "POST", url: "/api/videos/bili-summary", payload: { title: "" } });
    expect(bad.statusCode).toBe(400);
  });

  it("模型成功 → mode=ai 且摘要为清洗后文本", async () => {
    llmMode = "ok";
    const res = await app.inject({ method: "POST", url: "/api/videos/bili-summary", payload: payloadFor("ok") });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ mode: "ai", degraded: null });
    expect(String(res.json().summary)).toContain("要点一");
  });

  it("模型回太短 → 清洗判空，降级 error", async () => {
    llmMode = "short";
    const res = await app.inject({ method: "POST", url: "/api/videos/bili-summary", payload: payloadFor("short") });
    expect(res.statusCode).toBe(200);
    expect(res.json().degraded).toBe("error");
  });

  it("模型回超长 → 截断到 1200 字带省略号", async () => {
    llmMode = "long";
    const res = await app.inject({ method: "POST", url: "/api/videos/bili-summary", payload: payloadFor("long") });
    expect(res.statusCode).toBe(200);
    expect(res.json().mode).toBe("ai");
    expect(String(res.json().summary).length).toBeLessThanOrEqual(1201);
    expect(String(res.json().summary).endsWith("…")).toBe(true);
  });

  it("模型 500 → 降级 error 不 5xx", async () => {
    llmMode = "http500";
    const res = await app.inject({ method: "POST", url: "/api/videos/bili-summary", payload: payloadFor("http500") });
    expect(res.statusCode).toBe(200);
    expect(res.json().degraded).toBe("error");
    llmMode = "ok";
  });
});
