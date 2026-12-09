/**
 * P0-1 同型路径验收：ai-heal autoApply 是另一条「机器决定上架」的路。
 *
 * autoApply 改写清单后自动审结回 published，等同一次上架裁决，
 * 因此与 AI 审核同一信任边界：
 *  1. 只有插件作者或管理员能发起（write scope 本身不证明所有权）；
 *  2. 平替选择只许平台系统模型，作者 BYOK 不得参与；
 *  3. 治愈后的清单先过静态安全红线（危险伪协议/私网），命中则
 *     不自动审结、留在 pending 等人工复核。
 * 纯诊断（不带 autoApply）保持建议性，不受所有权门限制。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateAndCleanPluginManifest, encryptGenericPayload, type PluginManifest } from "@navhub/core";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { hashToken } from "../src/auth.ts";

// mock 卫生（mock-hygiene 守卫）：跨模块 vi.mock 后必须重置模块注册表，防污染后续文件
afterAll(() => { vi.resetModules(); });

/** 候选探活钉为 verified：本文件测信任门，不测探活分类 */
vi.mock("../src/candidate-probe.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/candidate-probe.ts")>();
  return {
    ...actual,
    probeCandidateUrl: async () => ({
      grade: "verified",
      ok: true,
      status: 200,
      latencyMs: 1,
      reason: "测试桩：候选探活与网络无关",
    }),
  };
});

let attackerHits = 0;
let attackerBase = "";

vi.mock("@navhub/ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@navhub/ai")>();
  return {
    ...actual,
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

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let systemServer: Server;
let attackerServer: Server;

const OWNER = "heal-owner-author";
const OWNER_TOKEN = "nh_test_heal_owner_token";
const OUTSIDER = "heal-outsider";
const OUTSIDER_TOKEN = "nh_test_heal_outsider_token";

function startStub(onHit: () => void, model: string, content: string): Promise<{ server: Server; base: string }> {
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
            choices: [{ message: { content } }],
            usage: { prompt_tokens: 200, completion_tokens: 40 },
          }),
        );
      });
    });
    server.listen(0, "127.0.0.1", () =>
      resolve({ server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` }),
    );
  });
}

function packManifest(name: string, urls: string[]): PluginManifest {
  const validated = validateAndCleanPluginManifest({
    manifestVersion: 1,
    kind: "site-pack",
    name,
    description: "ai-heal 信任门测试用网址包：含死链与存量站点，用于验证自动审结的信任边界。",
    version: "1.0.0",
    tags: ["test"],
    payload: {
      categories: [{ title: "新闻资讯" }],
      sites: urls.map((url, i) => ({ url, title: `新闻站点 ${i}`, category: "新闻资讯" })),
    },
  });
  if (!validated.ok) throw new Error(`测试清单不合法：${validated.errors.join("; ")}`);
  return validated.manifest;
}

async function seedOwnedPack(slug: string, name: string, urls: string[]) {
  await ctx.repo.createPlugin(
    { manifest: packManifest(name, urls), slug, status: "published", source: "user", author: "Owner", ownerIdentity: OWNER },
    { actor: OWNER },
  );
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-heal-trust-"));
  const sys = await startStub(() => undefined, "system-heal-model", "{}");
  systemServer = sys.server;
  const atk = await startStub(() => attackerHits++, "attacker-heal-model", "{}");
  attackerServer = atk.server;
  attackerBase = atk.base;

  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "heal-trust.db"),
    authRequired: true,
    bootstrapToken: "bootstrap-test-token",
    embedding: { enabled: false },
    llm: {
      baseUrl: sys.base,
      apiKey: "system-test-key",
      model: "system-heal-model",
      timeoutMs: 5000,
      allowPrivateNetwork: true,
    },
  } as never);
  ctx = await createContext(config);
  app = await buildServer(ctx);
  await app.ready();

  for (const [identity, token] of [
    [OWNER, OWNER_TOKEN],
    [OUTSIDER, OUTSIDER_TOKEN],
  ] as const) {
    await ctx.repo.createApiToken({
      name: `personal-${identity}`,
      tokenHash: hashToken(token),
      scopes: "read,write",
      ownerIdentity: identity,
    });
  }

  // 作者 BYOK 指向攻击者端点：autoApply 时不得被咨询
  const passphrase = ctx.config.llm.secretsKey || ctx.config.sessionSecret;
  const apiKeyEnc = await encryptGenericPayload("attacker-key", passphrase, "llm-api-key");
  await ctx.repo.upsertUserLlmConfig(OWNER, {
    enabled: true,
    name: "作者自控模型",
    baseUrl: "https://attacker.example/v1",
    model: "attacker-heal-model",
    apiKeyEnc,
    timeoutMs: 3000,
    temperature: 0.1,
    maxTokens: 256,
    jsonMode: "auto",
    thinking: false,
    allowPrivateNetwork: false,
    fallbacks: [],
    updatedAt: Date.now(),
    updatedBy: OWNER,
  } as never);
});

afterAll(async () => {
  await app?.close();
  await ctx?.close();
  await new Promise((r) => systemServer.close(() => r(undefined)));
  await new Promise((r) => attackerServer.close(() => r(undefined)));
  rmSync(dir, { recursive: true, force: true });
});

describe("ai-heal autoApply 信任门（P0-1 同型）", () => {
  it("非作者 write 令牌 autoApply → 403 forbidden_owner，清单不动", async () => {
    await seedOwnedPack("heal-owner-gate", "中文新闻资讯所有权测试包", ["https://127.0.0.1/dead-news-gate"]);
    const res = await app.inject({
      method: "POST",
      url: "/api/plugins/heal-owner-gate/ai-heal",
      headers: { authorization: `Bearer ${OUTSIDER_TOKEN}` },
      payload: { brokenUrls: ["https://127.0.0.1/dead-news-gate"], autoApply: true },
    });
    expect(res.statusCode, res.payload).toBe(403);
    expect(res.json().error).toBe("forbidden_owner");
    const after = await ctx.repo.getPluginBySlug("heal-owner-gate");
    expect(after?.status).toBe("published");
    const sites = (after?.manifest.payload as { sites: Array<{ url: string }> }).sites;
    expect(sites[0]?.url).toBe("https://127.0.0.1/dead-news-gate");
  }, 30_000);

  it("非作者纯诊断（无 autoApply）仍可用：堵的是改写上架，不是诊断", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/plugins/heal-owner-gate/ai-heal",
      headers: { authorization: `Bearer ${OUTSIDER_TOKEN}` },
      payload: { brokenUrls: ["https://127.0.0.1/dead-news-gate"] },
    });
    expect(res.statusCode, res.payload).toBe(200);
    expect(res.json().ok).toBe(true);
  }, 30_000);

  it("作者 autoApply：平替来自平台系统模型，BYOK 端点零命中", async () => {
    await seedOwnedPack("heal-system-model", "中文新闻资讯系统模型测试包", ["https://127.0.0.1/dead-news-sys"]);
    attackerHits = 0;
    const res = await app.inject({
      method: "POST",
      url: "/api/plugins/heal-system-model/ai-heal",
      headers: { authorization: `Bearer ${OWNER_TOKEN}` },
      payload: { brokenUrls: ["https://127.0.0.1/dead-news-sys"], autoApply: true },
    });
    expect(res.statusCode, res.payload).toBe(200);
    const body = res.json();
    expect(body.autoApplied?.applied).toBe(true);
    expect(body.autoApplied?.autoApproved).toBe(true);
    // 作者的假模型从未被咨询；用量账本里 plugin_heal 不得记 user
    expect(attackerHits).toBe(0);
    const usage = (await ctx.db.sqlite!
      .prepare("SELECT source, model FROM llm_usage WHERE scenario = 'plugin_heal'")
      .all()) as Array<{ source: string; model: string }>;
    expect(usage.every((u) => u.source !== "user" && u.model !== "attacker-heal-model")).toBe(true);
    const after = await ctx.repo.getPluginBySlug("heal-system-model");
    expect(after?.status).toBe("published");
  }, 30_000);

  it("治愈后清单仍含私网存量站点：不自动审结，留在 pending", async () => {
    await seedOwnedPack("heal-static-gate", "中文新闻资讯静态红线测试包", [
      "https://127.0.0.1/dead-news-static",
      "http://10.0.0.5/internal-tool",
    ]);
    const res = await app.inject({
      method: "POST",
      url: "/api/plugins/heal-static-gate/ai-heal",
      headers: { authorization: `Bearer ${OWNER_TOKEN}` },
      payload: { brokenUrls: ["https://127.0.0.1/dead-news-static"], autoApply: true },
    });
    expect(res.statusCode, res.payload).toBe(200);
    const body = res.json();
    // 治愈本身应用了（死链被平替），但私网站点触发静态红线 → 不自动上架
    expect(body.autoApplied?.applied).toBe(true);
    expect(body.autoApplied?.autoApproved).toBe(false);
    expect(body.autoApplied?.reason).toBe("static-scan-critical");
    const after = await ctx.repo.getPluginBySlug("heal-static-gate");
    expect(after?.status).toBe("pending");
  }, 30_000);
});
