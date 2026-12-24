/**
 * AI 智能找站（POST /api/ai/find）覆盖率补测：模型错误路径。
 *
 * 背景：覆盖率门禁 run 47723867390（2026-12-07）报 ai-find.ts branches 70.24%
 * （floor 73.06%）、lines 94.59%（floor 94.66%）。既有 ai-find.test.ts 已覆盖
 * 本地降级、空参 400、无结果 none、场景包、模型正常挑站；本文件补模型侧的
 * 失败分支：模型输出非 JSON、空 picks、模型端 500——三者都必须降级为本地
 * 结果并如实标注 degraded:"error"，不得崩、不得编造站外站点。
 */
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { resetSystemLlmConfig, saveSystemLlmConfig } from "../src/llm-config.ts";

type HubMode = "non-json" | "empty-picks" | "http500" | "ok";
let hubMode: HubMode = "non-json";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let pptSiteId = "";
const pptSiteUrl = "https://www.zhaozhanzhe.example/ppt-master";

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-ai-find-coverage-"));
  ctx = await createContext(loadConfig({ mode: "lite", sqlitePath: join(dir, "api.db"), corsOrigins: ["*"] }));
  app = await buildServer(ctx);
  await app.ready();

  const office = await ctx.repo.createCategory({ title: "效率办公", slug: "office" });
  const ppt = await ctx.repo.createSite({
    url: pptSiteUrl,
    title: "PPT 大师在线制作",
    description: "在线做 PPT 的演示文稿工具",
    categoryId: office.id,
    tags: ["PPT", "幻灯片", "演示"],
  });
  pptSiteId = ppt.id;
});

afterAll(async () => {
  if (app) await app.close();
  if (ctx) await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("模型错误路径：输出解析失败与空挑选一律降级 error", () => {
  let hub: Server;

  beforeAll(async () => {
    hub = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        if (hubMode === "http500") {
          res.writeHead(500, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { message: "upstream boom" } }));
          return;
        }
        const content =
          hubMode === "ok"
            ? JSON.stringify({ picks: [{ siteId: pptSiteId, reason: "在线做 PPT 的首选" }] })
            : hubMode === "non-json"
              ? "这不是 JSON，模型说胡话了"
              : JSON.stringify({ picks: [] });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          id: "chatcmpl-find-cov", object: "chat.completion", created: 1, model: "fake-finder",
          choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
        }));
      });
    });
    await new Promise<void>((r) => hub.listen(0, "127.0.0.1", r));
    const port = (hub.address() as { port: number }).port;
    await saveSystemLlmConfig(ctx, {
      enabled: true,
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: "fake-finder",
      apiKey: "test-key",
      timeoutMs: 5000,
      thinking: false,
      allowPrivateNetwork: true,
    }, "test");
  });

  afterAll(async () => {
    await resetSystemLlmConfig(ctx, "test");
    await new Promise<void>((r) => hub.close(() => r()));
  });

  it("模型输出不是 JSON：JSON.parse 失败 → degraded error，本地兜底只出真站", async () => {
    hubMode = "non-json";
    const res = await app.inject({ method: "POST", url: "/api/ai/find", payload: { query: "做 PPT 用什么网站" } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.mode).toBe("local");
    expect(body.degraded).toBe("error");
    expect(body.recommendations.length).toBeGreaterThan(0);
    expect(body.recommendations[0]).toMatchObject({ siteId: pptSiteId, url: pptSiteUrl });
    expect(JSON.stringify(body)).not.toContain("说胡话");
  });

  it("模型返回空 picks：挑不到站 → degraded error，本地兜底补位", async () => {
    hubMode = "empty-picks";
    const res = await app.inject({ method: "POST", url: "/api/ai/find", payload: { query: "做 PPT 用什么网站" } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.mode).toBe("local");
    expect(body.degraded).toBe("error");
    expect(body.recommendations[0]).toMatchObject({ siteId: pptSiteId });
  });

  it("模型端 500：callLlm 抛错 → degraded error，不崩页", async () => {
    hubMode = "http500";
    const res = await app.inject({ method: "POST", url: "/api/ai/find", payload: { query: "做 PPT 用什么网站" } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.mode).toBe("local");
    expect(body.degraded).toBe("error");
    expect(body.recommendations[0]).toMatchObject({ siteId: pptSiteId });
  });

  it("额度到顶：reserve 失败 → degraded quota + quota 对象，cacheOnly 未命中不冒充模型故障", async () => {
    // 本文件前三个用例已以匿名身份调过 LLM（llm_usage 有当日记录）；
    // 把匿名日调用上限收到 1 后，下一次调用必被额度闸门拦住。
    // 不依赖先前用了几次：若此前用量已 ≥1，第一次调用即被拦；否则第一次
    // 调用记一次用量，第二次被拦。两种情形下第二次调用都应是 quota 降级。
    hubMode = "ok";
    const baseQuota = { ...ctx.config.llmQuota };
    ctx.config.llmQuota = { ...baseQuota, anonymousDailyCalls: 1 };
    try {
      const first = await app.inject({ method: "POST", url: "/api/ai/find", payload: { query: "做 PPT 用什么网站" } });
      expect(first.statusCode).toBe(200);
      // 第二次用不同 query：避免 cacheOnly 命中第一次调用的缓存响应。
      const second = await app.inject({ method: "POST", url: "/api/ai/find", payload: { query: "找个能做幻灯片的工具" } });
      expect(second.statusCode).toBe(200);
      const body = second.json();
      expect(body.mode).toBe("local");
      expect(body.degraded).toBe("quota");
      expect(body.notice).toContain("额度已用完");
      expect(body.quota).toMatchObject({ scope: "anonymous" });
      expect(body.recommendations[0]).toMatchObject({ siteId: pptSiteId });
    } finally {
      ctx.config.llmQuota = baseQuota;
    }
  });
});
