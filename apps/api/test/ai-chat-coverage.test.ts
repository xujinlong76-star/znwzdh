/**
 * 小猫猫 AI 助手（POST /api/ai/chat）覆盖率补测：模型错误路径。
 *
 * 背景：覆盖率门禁 run 47723867390（2026-12-07）报 ai-chat.ts lines 96.23%
 * （floor 96.29%），只差一行。既有 ai-chat.test.ts 已覆盖本地降级、模型
 * 正常回复、多轮上下文；本文件补模型侧的失败分支：模型输出解析不出 JSON
 * （output 为 null → degraded "error"）、模型端 500（callLlm 抛错 →
 * catch 置 degraded "error"）——两者都必须落到本地兜底话术，不崩页。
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

type HubMode = "non-json" | "http500";
let hubMode: HubMode = "non-json";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let pptSiteId = "";
const pptSiteUrl = "https://www.zhaozhanzhe.example/ppt-master";

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-ai-chat-coverage-"));
  ctx = await createContext(loadConfig({ mode: "lite", sqlitePath: join(dir, "api.db"), corsOrigins: ["*"], embedding: { enabled: false } }));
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

describe("模型错误路径：解析失败与调用抛错一律降级 error", () => {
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
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          id: "chatcmpl-chat-cov", object: "chat.completion", created: 1, model: "fake-chat",
          choices: [{ index: 0, message: { role: "assistant", content: "这不是 JSON，模型说胡话了" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
        }));
      });
    });
    await new Promise<void>((r) => hub.listen(0, "127.0.0.1", r));
    const port = (hub.address() as { port: number }).port;
    await saveSystemLlmConfig(ctx, {
      enabled: true,
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: "fake-chat",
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

  it("模型输出解析不出 JSON：output 为 null → degraded error，本地话术兜底", async () => {
    hubMode = "non-json";
    const res = await app.inject({ method: "POST", url: "/api/ai/chat", payload: { message: "做 PPT 用什么网站" } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.mode).toBe("local");
    expect(body.degraded).toBe("error");
    expect(typeof body.reply).toBe("string");
    expect(body.reply.length).toBeGreaterThan(0);
    expect(JSON.stringify(body)).not.toContain("说胡话");
  });

  it("模型端 500：callLlm 抛错 → degraded error，不崩页", async () => {
    hubMode = "http500";
    const res = await app.inject({ method: "POST", url: "/api/ai/chat", payload: { message: "做 PPT 用什么网站" } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.mode).toBe("local");
    expect(body.degraded).toBe("error");
    expect(typeof body.reply).toBe("string");
    expect(body.reply.length).toBeGreaterThan(0);
  });
});
