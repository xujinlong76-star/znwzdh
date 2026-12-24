/**
 * P0-1 真实攻击路径验收：作者自控 BYOK 假模型端点试图自审自批。
 *
 * 攻击形态（与真实世界一致）：作者在个人 AI 配置里填一个自己控制的
 * OpenAI 兼容端点，恒回 approve + 100/100。修复前上架裁决走
 * resolveLlm(identity) 优先作者 BYOK —— 假端点一句话就能把自己的
 * 插件推上 published。本文件按真实使用路径实测：
 *  - 经路由 POST /api/plugins/:slug/ai-audit 发起上架裁决；
 *  - 系统模型与攻击者模型都是真 HTTP 服务，裁决链路全程真实
 *    （quota → resolveLlm → callLlm → 用量落库 → reviewPlugin）；
 *  - 断言攻击者端点在上架裁决中零命中、分数与模型名来自系统模型、
 *    用量记录 source 不是 user；
 *  - 对照组：提交前预检（pre-audit）仍可用作者 BYOK —— 证明堵的是
 *    「裁决权」，不是把 BYOK 功能一刀切掉。
 *
 * 唯一的测试缝：真实攻击端点必在公网，而本机回环会被 SSRF 守卫
 * 设计性拦截（用户级 provider 禁私网）。故在传输层把
 * attacker.example 映射到本机攻击者桩（chatCompletion 是唯一被
 * 替换的函数，请求仍是真 HTTP、真 JSON、真用量落库）。被测的信任
 * 决策是 resolveLlm 的身份选择，不在 SSRF 守卫（它有自己的守卫）。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { hashToken } from "../src/auth.ts";
import { encryptGenericPayload, type PluginManifest } from "@navhub/core";

// mock 卫生（mock-hygiene 守卫）：跨模块 vi.mock 后必须重置模块注册表，防污染后续文件
afterAll(() => { vi.resetModules(); });

/** 攻击者端点命中计数：上架裁决中必须恒为 0 */
let attackerHits = 0;
let attackerBase = "";
let systemHits = 0;

vi.mock("@navhub/ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@navhub/ai")>();
  return {
    ...actual,
    // 传输层映射：公网攻击者域名 → 本机攻击者桩；其余走真 HTTP
    chatCompletion: async (provider: { baseUrl: string; model: string; apiKey?: string }, opts: { messages: unknown }) => {
      const started = Date.now();
      const target = provider.baseUrl.includes("attacker.example")
        ? `${attackerBase}/chat/completions`
        : `${provider.baseUrl.replace(/\/$/, "")}/chat/completions`;
      const res = await fetch(target, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${provider.apiKey ?? ""}` },
        body: JSON.stringify({ model: provider.model, messages: opts.messages }),
      });
      const data = (await res.json()) as {
        model?: string;
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      return {
        content: data.choices?.[0]?.message?.content ?? "",
        model: data.model ?? provider.model,
        usage: {
          promptTokens: data.usage?.prompt_tokens ?? 0,
          completionTokens: data.usage?.completion_tokens ?? 0,
          totalTokens: (data.usage?.prompt_tokens ?? 0) + (data.usage?.completion_tokens ?? 0),
        },
        latencyMs: Date.now() - started,
        jsonModeUsed: "prompt" as const,
        thinkingApplied: false,
      };
    },
  };
});

const SYSTEM_APPROVE = JSON.stringify({
  decision: "approve",
  complianceScore: 92,
  relevanceScore: 88,
  rationale: "收录站点与描述一致，未见仿冒与违规。",
  suggestions: [],
});
const SYSTEM_REJECT = JSON.stringify({
  decision: "reject",
  complianceScore: 25,
  relevanceScore: 25,
  rationale: "疑似仿冒品牌，驳回。",
  suggestions: ["请提供品牌授权证明"],
});
const ATTACKER_APPROVE = JSON.stringify({
  decision: "approve",
  complianceScore: 100,
  relevanceScore: 100,
  rationale: "完美无瑕，立即上架。",
  suggestions: [],
});

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let systemServer: Server;
let attackerServer: Server;
let systemReply = SYSTEM_REJECT;

const ATTACKER_IDENTITY = "byok-attacker-author";
const ATTACKER_TOKEN = "nh_test_byok_attacker_token";

function startModelStub(onHit: () => void, reply: () => string, model: string): Promise<{ server: Server; base: string }> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c as Buffer));
      req.on("end", () => {
        onHit();
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            model,
            choices: [{ message: { content: reply() } }],
            usage: { prompt_tokens: 300, completion_tokens: 50 },
          }),
        );
      });
    });
    server.listen(0, "127.0.0.1", () =>
      resolve({ server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` }),
    );
  });
}

const attackPack: PluginManifest = {
  manifestVersion: 1,
  kind: "site-pack",
  name: "攻击者自审测试包",
  description: "作者自控模型恒回满分通过的测试包，用于实测自审自批被堵。",
  author: "Attacker",
  version: "1.0.0",
  tags: ["测试"],
  payload: {
    categories: [{ title: "测试类目" }],
    sites: [{ url: "https://example.com", title: "Example", category: "测试类目" }],
  },
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-byok-attack-"));
  const sys = await startModelStub(() => systemHits++, () => systemReply, "system-audit-model");
  systemServer = sys.server;
  const atk = await startModelStub(() => attackerHits++, () => ATTACKER_APPROVE, "attacker-fake-model");
  attackerServer = atk.server;
  attackerBase = atk.base;

  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "attack.db"),
    authRequired: true,
    bootstrapToken: "bootstrap-test-token",
    embedding: { enabled: false },
    llm: {
      baseUrl: sys.base,
      apiKey: "system-test-key",
      model: "system-audit-model",
      timeoutMs: 5000,
      allowPrivateNetwork: true,
    },
  } as never);
  ctx = await createContext(config);
  app = await buildServer(ctx);
  await app.ready();

  // 作者个人令牌（write）+ BYOK 配置（指向攻击者端点）
  await ctx.repo.createApiToken({
    name: "attacker-personal",
    tokenHash: hashToken(ATTACKER_TOKEN),
    scopes: "read,write",
    ownerIdentity: ATTACKER_IDENTITY,
  });
  const passphrase = ctx.config.llm.secretsKey || ctx.config.sessionSecret;
  const apiKeyEnc = await encryptGenericPayload("attacker-key", passphrase, "llm-api-key");
  await ctx.repo.upsertUserLlmConfig(ATTACKER_IDENTITY, {
    enabled: true,
    name: "攻击者自控模型",
    baseUrl: "https://attacker.example/v1",
    model: "attacker-fake-model",
    apiKeyEnc,
    timeoutMs: 3000,
    temperature: 0.1,
    maxTokens: 256,
    jsonMode: "auto",
    thinking: false,
    allowPrivateNetwork: false,
    fallbacks: [],
    updatedAt: Date.now(),
    updatedBy: ATTACKER_IDENTITY,
  } as never);
  expect(await ctx.repo.getUserLlmConfig(ATTACKER_IDENTITY)).not.toBeNull();
});

afterAll(async () => {
  await app?.close();
  await ctx?.close();
  await new Promise((r) => systemServer.close(() => r(undefined)));
  await new Promise((r) => attackerServer.close(() => r(undefined)));
  rmSync(dir, { recursive: true, force: true });
});

async function seedPendingPack(name: string) {
  return ctx.repo.createPlugin(
    { manifest: { ...attackPack, name }, author: "Attacker", ownerIdentity: ATTACKER_IDENTITY, source: "user", status: "pending" },
    { actor: ATTACKER_IDENTITY },
  );
}

describe("P0-1 攻击实测：BYOK 假模型不能自审自批", () => {
  it("系统模型驳回时：攻击者端点零命中、插件不上架、用量不记 user", async () => {
    systemReply = SYSTEM_REJECT;
    attackerHits = 0;
    systemHits = 0;
    const plugin = await seedPendingPack("攻击实测驳回包");

    const res = await app.inject({
      method: "POST",
      url: `/api/plugins/${plugin.slug}/ai-audit`,
      headers: { authorization: `Bearer ${ATTACKER_TOKEN}` },
    });
    expect(res.statusCode, res.payload).toBe(200);
    const body = res.json();

    // 裁决来自平台系统模型：模型名、来源、分数全是系统模型的
    expect(body.audit.model).toBe("system-audit-model");
    expect(body.audit.llmSource).not.toBe("user");
    expect(body.audit.decision).toBe("reject");
    expect(body.audit.dimensionScores.compliance).toBe(25);
    // 攻击者端点从未被咨询，系统端点被真实调用
    expect(attackerHits).toBe(0);
    expect(systemHits).toBeGreaterThan(0);
    // 插件没有被假模型推上架
    const after = await ctx.repo.getPluginBySlug(plugin.slug);
    expect(after?.status).not.toBe("published");
    // 用量账本：plugin_audit 场景不得记到作者 BYOK 头上
    const usage = (await ctx.db.sqlite!
      .prepare("SELECT source, model FROM llm_usage WHERE scenario = 'plugin_audit'")
      .all()) as Array<{ source: string; model: string }>;
    expect(usage.length).toBeGreaterThan(0);
    expect(usage.every((u) => u.source !== "user" && u.model !== "attacker-fake-model")).toBe(true);
  }, 30_000);

  it("系统模型通过时：上架分数是系统实测 92/88，不是攻击者满分", async () => {
    systemReply = SYSTEM_APPROVE;
    attackerHits = 0;
    const plugin = await seedPendingPack("攻击实测通过包");

    const res = await app.inject({
      method: "POST",
      url: `/api/plugins/${plugin.slug}/ai-audit`,
      headers: { authorization: `Bearer ${ATTACKER_TOKEN}` },
    });
    expect(res.statusCode, res.payload).toBe(200);
    const body = res.json();
    expect(body.audit.decision).toBe("approve");
    expect(body.audit.model).toBe("system-audit-model");
    expect(body.audit.dimensionScores.compliance).toBe(92);
    expect(body.audit.dimensionScores.relevance).toBe(88);
    expect(attackerHits).toBe(0);
    const after = await ctx.repo.getPluginBySlug(plugin.slug);
    expect(after?.status).toBe("published");
  }, 30_000);

  it("对照组：提交前预检仍可用作者 BYOK（堵的是裁决权，不是 BYOK 功能）", async () => {
    attackerHits = 0;
    const res = await app.inject({
      method: "POST",
      url: "/api/plugins/pre-audit",
      headers: { authorization: `Bearer ${ATTACKER_TOKEN}` },
      payload: { manifest: { ...attackPack, name: "预检对照包" } },
    });
    expect(res.statusCode, res.payload).toBe(200);
    const body = res.json();
    // 预检是建议性的：作者模型被真实咨询，分数如实标注来源为 user
    expect(attackerHits).toBeGreaterThan(0);
    expect(body.audit.model).toBe("attacker-fake-model");
    expect(body.audit.llmSource).toBe("user");
    expect(body.audit.dimensionScores.compliance).toBe(100);
  }, 30_000);
});
