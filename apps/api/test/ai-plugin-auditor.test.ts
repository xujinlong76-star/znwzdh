import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig, type AppConfig } from "../src/config.ts";
import { signIdentity } from "../src/identity-signature.ts";
import {
  evaluatePluginAudit,
  executeAutoAuditAndPublish,
  autoRemediatePluginManifest,
  extractManifestUrls,
  scanManifestStaticUrls,
} from "../src/ai-plugin-auditor.ts";
import { encryptGenericPayload, type PluginManifest } from "@navhub/core";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let stub: Server;
let stubUrl: string;
/** 本地模型桩的应答，由各用例改写：既能测「模型说 approve/reject」，也能测「模型说胡话」 */
let stubReply: { status: number; content: string };
const TEST_IDENTITY_SECRET = "test-identity-secret-for-p0-guards";
let baseQuota: AppConfig["llmQuota"];
let baseLlm: AppConfig["llm"];
let previousIdentitySecret: string | null = null;
let previousIdentityStrict = false;

const AUDIT_APPROVE = JSON.stringify({
  decision: "approve",
  complianceScore: 92,
  relevanceScore: 88,
  rationale: "收录站点与描述一致，未见仿冒与违规。",
  suggestions: ["建议补充图标版权说明"],
});

/**
 * 模型桩：OpenAI 兼容的 /chat/completions。
 *
 * 为什么要真起一个 HTTP 服务而不是塞 fetchImpl：审核链路里
 * `evaluatePluginAudit → callLlm → chatCompletion` 全程用的是全局 fetch，
 * 起桩能把「模型真的参与了审理」这条路径整段跑通——包括用量落库、
 * 报回来的模型名、以及 JSON 解析。否则测试只能覆盖「模型缺席」那一半，
 * 而缺席分支恰恰是这次改造里最需要对照的一半。
 */
function startStub(): Promise<number> {
  return new Promise((resolve) => {
    stub = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c as Buffer));
      req.on("end", () => {
        void chunks;
        res.writeHead(stubReply.status, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            model: "stub-audit-model",
            choices: [{ message: { content: stubReply.content } }],
            usage: { prompt_tokens: 400, completion_tokens: 60 },
          }),
        );
      });
    });
    stub.listen(0, "127.0.0.1", () => resolve((stub.address() as AddressInfo).port));
  });
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-plugin-auditor-"));
  stubReply = { status: 200, content: AUDIT_APPROVE };
  const port = await startStub();
  stubUrl = `http://127.0.0.1:${port}/v1`;

  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "auditor.db"),
    auth: { enabled: false },
    embedding: { enabled: false },
    llm: {
      baseUrl: stubUrl,
      apiKey: "sk-stub",
      model: "stub-audit-model",
      timeoutMs: 5000,
      // 桩在本机回环上；系统级才允许私网（用户级始终禁私网）
      allowPrivateNetwork: true,
    },
  });
  ctx = await createContext(config);
  // 本文件的插件提交流程验证匿名/anonId 兼容路径；不应继承 CI 注入的身份签名密钥。
  // 生产身份签名由独立认证测试覆盖，这里显式隔离环境，避免意外把匿名请求变成 401。
  previousIdentitySecret = ctx.config.identitySecret;
  previousIdentityStrict = ctx.config.identitySignatureStrict;
  ctx.config.identitySecret = null;
  ctx.config.identitySignatureStrict = false;
  baseQuota = { ...ctx.config.llmQuota };
  baseLlm = { ...ctx.config.llm };
  app = await buildServer(ctx);
});

afterAll(async () => {
  await app.close();
  // 恢复配置对象，防止测试运行器共享上下文时污染后续用例。
  ctx.config.identitySecret = previousIdentitySecret;
  ctx.config.identitySignatureStrict = previousIdentityStrict;
  await ctx.close();
  await new Promise((r) => stub.close(() => r(undefined)));
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // 忽略 Windows 上 SQLite 文件短暂占用
  }
});

beforeEach(() => {
  stubReply = { status: 200, content: AUDIT_APPROVE };
});

afterEach(() => {
  // 缺席类用例会就地改写 llm（apiKey / allowPrivateNetwork）与额度；
  // 必须整份还原，否则「回环桩 + allowPrivateNetwork=false」会让后面的
  // 用例在 SSRF 门前就失败，看起来像模型坏了。
  ctx.config.llmQuota = { ...baseQuota };
  ctx.config.llm = { ...baseLlm };
});

/**
 * 插件审核的接口集成用例会真的跑完整审核链路（多步 LLM 桩 + 入库 + 通知），
 * 单例实测 5.0–6.7s，而默认 testTimeout 是 5000ms —— 它们会在任何负载下随机红，
 * 报错还只有一句 `Test timed out in 5000ms`。显式给足时间，让失败只代表真的失败。
 */
const SLOW_AUDIT_MS = 20_000;

describe("AI 专业级自动化插件审查与审批引擎 (AI Plugin Auditor)", () => {
  const validSitePack: PluginManifest = {
    manifestVersion: 1,
    kind: "site-pack",
    name: "全球前沿 AI 生产力导航",
    description: "精选全球顶级人工智能开源大模型与开发者工具集，助力高质效科研与编码。",
    author: "AI Lab",
    version: "1.0.0",
    tags: ["人工智能", "大模型", "生产力"],
    payload: {
      categories: [{ title: "AI 模型平台" }],
      sites: [
        {
          url: "https://huggingface.co",
          title: "Hugging Face",
          description: "全球领先的开源机器学习与模型社区",
          category: "AI 模型平台",
          tags: ["开源", "模型"],
        },
        {
          url: "https://github.com",
          title: "GitHub",
          description: "全球最大开源代码托管与协作平台",
          category: "AI 模型平台",
          tags: ["代码", "开源"],
        },
      ],
    },
  };

  it("模型参与时：四维齐备、得分来自模型实测、判定 approve", async () => {
    const res = await evaluatePluginAudit(ctx, validSitePack);
    expect(res.decision).toBe("approve");
    expect(res.llmReviewed).toBe(true);
    expect(res.reviewSkipped).toBeNull();
    expect(res.scoreBasis).toBe("full");
    expect(res.dimensionScores.compliance).toBe(92);
    expect(res.dimensionScores.relevance).toBe(88);
    expect(res.level).toBe("safe");
    expect(res.checks.length).toBeGreaterThan(0);
  });

  it("报模型名要报真的：不存在硬编码的模型名兜底", async () => {
    const res = await evaluatePluginAudit(ctx, validSitePack);
    expect(res.model).toBe("stub-audit-model");
    const rows = await ctx.repo.raw(
      "SELECT model FROM llm_usage WHERE scenario = 'plugin_audit' ORDER BY created_at DESC LIMIT 1",
    );
    expect(String(rows[0].model)).toBe("stub-audit-model");
  });

  it("模型判 reject 时一票否决，高分也不能上架", async () => {
    stubReply = {
      status: 200,
      content: JSON.stringify({ decision: "reject", complianceScore: 99, relevanceScore: 99, rationale: "仿冒知名品牌" }),
    };
    const res = await evaluatePluginAudit(ctx, { ...validSitePack, name: "疑似仿冒包" });
    expect(res.decision).toBe("reject");
    expect(res.llmReviewed).toBe(true);
  });

  it("模型返回不可解析内容：算「未审理」，不能靠假初值过审", async () => {
    stubReply = { status: 200, content: "这个插件看起来不错，建议通过。" };
    const res = await evaluatePluginAudit(ctx, { ...validSitePack, name: "模型说胡话测试包" });
    expect(res.llmReviewed).toBe(false);
    expect(res.reviewSkipped).toBe("error");
    expect(res.dimensionScores.compliance).toBeNull();
    expect(res.dimensionScores.relevance).toBeNull();
    expect(res.decision).toBe("pending_review");
    expect(res.scoreBasis).toBe("static_plus_probe");
  });

  it("静态安全沙箱：检出 javascript: 伪协议注入时立即裁决 reject 并严重扣分", async () => {
    const maliciousPack: PluginManifest = {
      ...validSitePack,
      name: "恶意测试插件",
      payload: {
        categories: [{ title: "测试" }],
        sites: [
          {
            url: "javascript:alert('xss')",
            title: "恶意脚本",
            category: "测试",
          },
        ],
      },
    };

    const res = await evaluatePluginAudit(ctx, maliciousPack);
    expect(res.decision).toBe("reject");
    expect(res.score).toBeLessThanOrEqual(50);
    expect(res.checks.some((c) => c.name.includes("代码注入") && !c.passed)).toBe(true);
  });

  it("内网穿透防护 (SSRF)：检出回环或内网私有地址时立即拦截", async () => {
    const ssrfPack: PluginManifest = {
      ...validSitePack,
      name: "内网穿透测试包",
      payload: {
        categories: [{ title: "测试" }],
        sites: [
          {
            url: "http://127.0.0.1:8080/admin",
            title: "私网管理台",
            category: "测试",
          },
        ],
      },
    };

    const res = await evaluatePluginAudit(ctx, ssrfPack);
    expect(res.decision).toBe("reject");
    expect(res.checks.some((c) => c.name.includes("内网穿透") && !c.passed)).toBe(true);
  });

  /* ------------------------------------------------------------------ *
   * 模型缺席：这是本次改造的核心。缺席时必须「不补分、不冒充、不越权决定」。
   * ------------------------------------------------------------------ */

  it("未配置模型：合规/相关性为 null，判定 pending_review 而不是假 95 分过审", async () => {
    ctx.config.llm = { ...ctx.config.llm, apiKey: null, allowPrivateNetwork: false };
    const res = await evaluatePluginAudit(ctx, { ...validSitePack, name: "无模型测试包" });

    expect(res.llmReviewed).toBe(false);
    expect(res.reviewSkipped).toBe("unconfigured");
    expect(res.dimensionScores.compliance).toBeNull();
    expect(res.dimensionScores.relevance).toBeNull();
    // 静态与探活两维真实测过 → 归一化后仍是高分，但结论只能是「交人工」
    expect(res.scoreBasis).toBe("static_plus_probe");
    expect(res.decision).toBe("pending_review");
    // 缺席时不得自称 safe：那等于用两维证据给四维结论盖章
    expect(res.level).not.toBe("safe");
    expect(res.rationale).toContain("未审理");
    expect(res.rationale).not.toContain("已通过安全合规研判");
    expect(res.checks.some((c) => c.skipped && !c.passed)).toBe(true);
  });

  it("额度用尽：同样不碰模型，缺席原因与额度明细都写进结论", async () => {
    ctx.config.llmQuota = { ...baseQuota, identityDailyCalls: 1 };
    await ctx.repo.recordLlmUsage({ scenario: "plugin_audit", source: "system", model: "stub-audit-model", ok: true, identity: "author-quota" });
    const before = Number((await ctx.repo.raw("SELECT COUNT(*) AS c FROM llm_usage"))[0].c);

    const res = await evaluatePluginAudit(ctx, { ...validSitePack, name: "额度耗尽测试包" }, { identity: "author-quota" });

    expect(res.llmReviewed).toBe(false);
    expect(res.reviewSkipped).toBe("quota");
    expect(res.decision).toBe("pending_review");
    expect(res.quota).toMatchObject({ scope: "identity", metric: "calls", limit: 1, used: 1 });
    expect(res.rationale).toContain("额度");
    // 拦住 = 一条用量都没多
    const after = Number((await ctx.repo.raw("SELECT COUNT(*) AS c FROM llm_usage"))[0].c);
    expect(after).toBe(before);
  });

  it("生命周期：模型缺席时 executeAutoAuditAndPublish 不把 pending 插件上架", async () => {
    ctx.config.llm = { ...ctx.config.llm, apiKey: null, allowPrivateNetwork: false };
    const plugin = await ctx.repo.createPlugin(
      {
        manifest: { ...validSitePack, name: "缺席不上架测试包" },
        author: "TestAuthor",
        ownerIdentity: "author-absent",
        source: "user",
        status: "pending",
      },
      { actor: "author-absent" },
    );

    const { plugin: after, audit } = await executeAutoAuditAndPublish(ctx, plugin, { identity: "author-absent" });
    expect(audit.decision).toBe("pending_review");
    expect(after.status).toBe("pending");
    expect(after.publishedAt).toBeNull();
    // 缺席结论要留痕，管理员在待审队列里看得见原因
    expect(after.reviewNote).toContain("pending_review");
    expect(String(after.reviewNote)).toContain("unconfigured");
  });

  it("已上架插件不因模型抖动被成片打下架（缺席时保持 published，只留痕）", async () => {
    const created = await executeAutoAuditAndPublish(
      ctx,
      await ctx.repo.createPlugin(
        {
          manifest: { ...validSitePack, name: "已上架复审测试包" },
          author: "TestAuthor",
          ownerIdentity: "author-revalidate",
          source: "user",
          status: "pending",
        },
        { actor: "author-revalidate" },
      ),
      { identity: "author-revalidate" },
    );
    expect(created.plugin.status).toBe("published");

    ctx.config.llm = { ...ctx.config.llm, apiKey: null, allowPrivateNetwork: false };
    const reloaded = await ctx.repo.getPluginBySlug(created.plugin.slug);
    const { plugin: after, audit } = await executeAutoAuditAndPublish(ctx, reloaded!, { identity: "author-revalidate" });
    expect(audit.decision).toBe("pending_review");
    expect(after.status).toBe("published");
  }, SLOW_AUDIT_MS);

  it("生命周期闭环：模型在线时 executeAutoAuditAndPublish 自动将 pending 插件上架为 published", async () => {
    const plugin = await ctx.repo.createPlugin(
      {
        manifest: validSitePack,
        author: "TestAuthor",
        ownerIdentity: "author-test-id",
        source: "user",
        status: "pending",
      },
      { actor: "author-test-id" }
    );

    expect(plugin.status).toBe("pending");

    const { plugin: audited, audit } = await executeAutoAuditAndPublish(ctx, plugin, {
      identity: "author-test-id",
    });

    expect(audit.decision).toBe("approve");
    expect(audited.status).toBe("published");
    expect(audited.publishedAt).toBeTypeOf("number");

    // 读回确认数据库持久化
    const reloaded = await ctx.repo.getPluginBySlug(plugin.slug);
    expect(reloaded?.status).toBe("published");
    expect(reloaded?.reviewNote).toContain("approve");
  });

  it("接口集成：POST /api/plugins 带 autoAudit=true 提交后直接通过并返回 published 状态与 audit 报告", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/plugins?anonId=test-user-auto&autoAudit=true",
      payload: {
        manifest: {
          ...validSitePack,
          name: "自动审核集成测试包",
        },
      },
    });

    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.status).toBe("published");
    expect(body.audit).toBeDefined();
    expect(body.audit.decision).toBe("approve");
    expect(body.audit.score).toBeGreaterThanOrEqual(75);
    expect(body.audit.dimensionScores).toBeDefined();

    // 详情接口能直接查询到该插件的审核报告
    const auditRes = await app.inject({
      method: "GET",
      url: `/api/plugins/${encodeURIComponent(body.slug)}/audit`,
    });
    expect(auditRes.statusCode).toBe(200);
    expect(auditRes.json().report.decision).toBe("approve");
  });

  it("接口集成：POST /api/plugins/:slug/ai-audit 端点支持对已有插件重新发起 AI 严审", async () => {
    // 先创建一个待审插件（不带 autoAudit）
    const created = await app.inject({
      method: "POST",
      url: "/api/plugins?anonId=test-user-manual",
      payload: {
        manifest: {
          ...validSitePack,
          name: "手动重审测试包",
        },
      },
    });
    expect(created.statusCode).toBe(201);
    const slug = created.json().slug;
    expect(created.json().status).toBe("pending");

    // 发起 AI 自动审核
    const auditTrigger = await app.inject({
      method: "POST",
      url: `/api/plugins/${encodeURIComponent(slug)}/ai-audit?anonId=test-user-manual`,
    });
    expect(auditTrigger.statusCode).toBe(200);
    const result = auditTrigger.json();
    expect(result.ok).toBe(true);
    expect(result.plugin.status).toBe("published");
    expect(result.audit.decision).toBe("approve");

    // 已上架插件再次重审：审核通过时状态保持 published，不能因为
    // reviewPlugin 只接受 pending/delisted/quarantined 而 400。
    const reAudit = await app.inject({
      method: "POST",
      url: `/api/plugins/${encodeURIComponent(slug)}/ai-audit?anonId=test-user-manual`,
    });
    expect(reAudit.statusCode).toBe(200);
    expect(reAudit.json().plugin.status).toBe("published");
    expect(reAudit.json().audit.decision).toBe("approve");
  }, SLOW_AUDIT_MS);

  it("清单自愈：autoRemediatePluginManifest 自动安全升级 HTTP 为 HTTPS 并去除重复 URL", () => {
    const uncleaned: PluginManifest = {
      manifestVersion: 1,
      kind: "site-pack",
      name: "  测试杂乱清单  ",
      version: "1.0.0",
      tags: ["AI", "AI", "模型"],
      payload: {
        categories: [],
        sites: [
          {
            url: "http://example.com/",
            title: "示例一",
          },
          {
            url: "https://example.com",
            title: "重复示例",
          },
        ],
      },
    };

    const { fixedManifest, changes } = autoRemediatePluginManifest(uncleaned);
    expect(fixedManifest.name).toBe("测试杂乱清单");
    expect(fixedManifest.description).toBeTruthy();
    expect(fixedManifest.tags).toEqual(["AI", "模型"]);
    const payload = fixedManifest.payload as { sites: Array<{ url: string; category: string }> };
    expect(payload.sites.length).toBe(1);
    expect(payload.sites[0].url).toBe("https://example.com");
    expect(changes.length).toBeGreaterThan(0);
  });

  it("接口集成：POST /api/plugins/pre-audit 和 /api/plugins/auto-fix 预检与自愈端点正常响应", async () => {
    // 1. 预检
    const preRes = await app.inject({
      method: "POST",
      url: "/api/plugins/pre-audit",
      payload: {
        manifest: validSitePack,
      },
    });
    expect(preRes.statusCode).toBe(200);
    expect(preRes.json().ok).toBe(true);
    expect(preRes.json().audit.decision).toBe("approve");

    // 2. 自动修复
    const fixRes = await app.inject({
      method: "POST",
      url: "/api/plugins/auto-fix",
      payload: {
        manifest: {
          ...validSitePack,
          name: "  待自动修复包  ",
          payload: {
            categories: [],
            sites: [{ url: "http://example.org", title: "测试" }],
          },
        },
      },
    });
    expect(fixRes.statusCode).toBe(200);
    const fixBody = fixRes.json();
    expect(fixBody.ok).toBe(true);
    expect(fixBody.changes.length).toBeGreaterThan(0);
    expect(fixBody.manifest.name).toBe("待自动修复包");
    expect(fixBody.manifest.payload.sites[0].url).toBe("https://example.org");
  }, SLOW_AUDIT_MS);

  it("版本升级：POST /api/plugins/:slug/versions?autoAudit=true 提交新版本后自动严审上架", async () => {
    // 1. 创建并上架初始版本 v1.0.0
    const created = await app.inject({
      method: "POST",
      url: "/api/plugins?anonId=version-owner-auto&autoAudit=true",
      payload: {
        manifest: {
          ...validSitePack,
          name: "可升级版本测试包",
          version: "1.0.0",
        },
      },
    });
    expect(created.statusCode).toBe(201);
    const slug = created.json().slug;
    expect(created.json().status).toBe("published");

    // 2. 提交新版本 v1.1.0 带 autoAudit=true
    const versionRes = await app.inject({
      method: "POST",
      url: `/api/plugins/${encodeURIComponent(slug)}/versions?anonId=version-owner-auto&autoAudit=true`,
      payload: {
        manifest: {
          ...validSitePack,
          name: "可升级版本测试包",
          version: "1.1.0",
        },
        changelog: "升级至 v1.1.0，扩充模型工具",
      },
    });

    expect(versionRes.statusCode).toBe(200);
    const vBody = versionRes.json();
    expect(vBody.ok).toBe(true);
    expect(vBody.status).toBe("published");
    expect(vBody.version).toBe("1.1.0");
    expect(vBody.audit.decision).toBe("approve");
  }, SLOW_AUDIT_MS);
});

/**
 * P0-1 守卫（2026-12-05 后端报告核对 CONFIRMED）：
 *  - 上架裁决只认平台系统模型，作者 BYOK（可控假端点恒回 approve+100 分）
 *    不得左右 published 裁决；
 *  - 静态安全扫描覆盖全部 kind 的 URL 字段且不截断（第 31 条起的危险协议
 *    此前既不进静态扫描也不进探活）。
 * 守卫在修复前代码上必须红：旧实现 resolveLlm(identity) 优先作者 BYOK，
 * extractManifestUrls 只取 icon/homepage + site-pack/search-pack 且截断 30 条。
 */
describe("P0-1 上架裁决只认平台系统模型 + 静态扫描全覆盖", () => {
  const AUDIT_REJECT = JSON.stringify({
    decision: "reject",
    complianceScore: 30,
    relevanceScore: 30,
    rationale: "疑似仿冒品牌，驳回。",
    suggestions: ["请提供品牌授权证明"],
  });

  /** 走库直写作者 BYOK（绕过保存路由的端点探活：夹具只需「存在且能解密」） */
  async function seedAuthorByok(identity: string) {
    const passphrase = ctx.config.llm.secretsKey || ctx.config.sessionSecret;
    const apiKeyEnc = await encryptGenericPayload("sk-byok-fake-approve", passphrase, "llm-api-key");
    await ctx.repo.upsertUserLlmConfig(identity, {
      enabled: true,
      name: "作者自控假模型",
      baseUrl: "https://example.com/v1",
      model: "byok-fake-approve-model",
      apiKeyEnc,
      timeoutMs: 3000,
      temperature: 0.1,
      maxTokens: 256,
      jsonMode: "auto",
      thinking: false,
      allowPrivateNetwork: false,
      fallbacks: [],
      updatedAt: Date.now(),
      updatedBy: identity,
    } as never);
    expect(await ctx.repo.getUserLlmConfig(identity)).not.toBeNull();
  }

  const byokPack: PluginManifest = {
    manifestVersion: 1,
    kind: "site-pack",
    name: "BYOK 自审测试包",
    description: "作者自控模型恒回满分通过的测试包。",
    author: "Attacker",
    version: "1.0.0",
    tags: ["测试"],
    payload: {
      categories: [{ title: "测试类目" }],
      sites: [
        { url: "https://example.com", title: "Example", category: "测试类目" },
      ],
    },
  };

  it("系统模型驳回时，作者 BYOK 不能把裁决翻成上架", async () => {
    stubReply = { status: 200, content: AUDIT_REJECT };
    const identity = "author-byok-attacker";
    await seedAuthorByok(identity);
    const plugin = await ctx.repo.createPlugin(
      { manifest: byokPack, author: "Attacker", ownerIdentity: identity, source: "user", status: "pending" },
      { actor: identity },
    );

    const { plugin: after, audit } = await executeAutoAuditAndPublish(ctx, plugin, { identity });
    // 裁决必须来自平台系统模型（桩），不是作者的 byok-fake-approve-model
    expect(audit.model).toBe("stub-audit-model");
    expect(audit.decision).toBe("reject");
    expect(after.status).not.toBe("published");
    const reloaded = await ctx.repo.getPluginBySlug(plugin.slug);
    expect(reloaded?.status).not.toBe("published");
  }, SLOW_AUDIT_MS);

  it("系统模型通过时，分数来自系统模型实测而非 BYOK 满分", async () => {
    const identity = "author-byok-scores";
    await seedAuthorByok(identity);
    const plugin = await ctx.repo.createPlugin(
      { manifest: { ...byokPack, name: "BYOK 分数来源测试包" }, author: "Attacker", ownerIdentity: identity, source: "user", status: "pending" },
      { actor: identity },
    );

    const { plugin: after, audit } = await executeAutoAuditAndPublish(ctx, plugin, { identity });
    expect(audit.decision).toBe("approve");
    expect(audit.model).toBe("stub-audit-model");
    // 系统桩给的是 92/88；若误用 BYOK 假模型会是 100/100 或模型缺席
    expect(audit.dimensionScores.compliance).toBe(92);
    expect(audit.dimensionScores.relevance).toBe(88);
    expect(after.status).toBe("published");
  }, SLOW_AUDIT_MS);

  it("静态扫描不截断：第 31 条 javascript: 必须被拦下", async () => {
    const sites = Array.from({ length: 30 }, (_, i) => ({
      url: `https://example.com/s${i}`,
      title: `站点 ${i}`,
      category: "测试类目",
    }));
    sites.push({ url: "javascript:alert(1)", title: "尾部注入", category: "测试类目" });
    const manifest: PluginManifest = {
      ...byokPack,
      name: "尾部注入测试包",
      payload: { categories: [{ title: "测试类目" }], sites },
    };

    const res = await evaluatePluginAudit(ctx, manifest);
    expect(res.decision).toBe("reject");
    const injection = res.checks.find((c) => c.name.includes("代码注入防护"));
    expect(injection?.passed).toBe(false);
  }, SLOW_AUDIT_MS);

  it("extractManifestUrls 覆盖全部 kind 的 URL 字段", () => {
    const sitePack: PluginManifest = {
      ...byokPack,
      icon: "https://cdn.example.com/icon.png",
      homepage: "https://example.com/home",
      donateUrl: "http://192.168.1.1/donate",
      screenshots: ["javascript:alert(1)", "https://cdn.example.com/shot.png"],
    };
    const siteUrls = extractManifestUrls(sitePack);
    expect(siteUrls).toContain("http://192.168.1.1/donate");
    expect(siteUrls).toContain("javascript:alert(1)");
    expect(siteUrls).toContain("https://cdn.example.com/shot.png");

    const theme: PluginManifest = {
      manifestVersion: 1,
      kind: "theme",
      name: "主题测试包",
      description: "主题",
      version: "1.0.0",
      payload: { tokens: { "--background": "url(http://10.0.0.5/bg.png)" } },
    };
    expect(extractManifestUrls(theme)).toContain("http://10.0.0.5/bg.png");

    const preset: PluginManifest = {
      manifestVersion: 1,
      kind: "workspace-preset",
      name: "预设测试包",
      description: "预设",
      version: "1.0.0",
      payload: {
        boards: [
          {
            name: "主板",
            widgets: [
              { type: "link-card", colSpan: 1, rowSpan: 1, config: { link: "javascript:alert(1)", nested: { img: "https://cdn.example.com/a.png" } } },
            ],
          },
        ],
      },
    };
    const presetUrls = extractManifestUrls(preset);
    expect(presetUrls).toContain("javascript:alert(1)");
    expect(presetUrls).toContain("https://cdn.example.com/a.png");

    const searchPack: PluginManifest = {
      manifestVersion: 1,
      kind: "search-pack",
      name: "搜索测试包",
      description: "搜索",
      version: "1.0.0",
      payload: {
        engines: [
          { name: "引擎甲", prefix: "a", searchUrl: "https://s.example.com/?q={q}", icon: "javascript:alert(1)" },
        ],
      },
    };
    const searchUrls = extractManifestUrls(searchPack);
    expect(searchUrls).toContain("javascript:alert(1)");
    expect(searchUrls.some((u) => u.includes("s.example.com"))).toBe(true);

    const bundle: PluginManifest = {
      manifestVersion: 1,
      kind: "bundle",
      name: "组合测试包",
      description: "组合",
      version: "1.0.0",
      payload: { items: [{ slug: "some-plugin", kind: "site-pack" }] },
    };
    // bundle 成员是 slug 引用、无 URL 字段，不得误报
    expect(extractManifestUrls(bundle)).toEqual([]);
  });

  it.each([
    ["http://[fd12:3456::1]/", true], // IPv6 ULA
    ["http://[fe80::1]/", true], // IPv6 link-local
    ["http://[::ffff:127.0.0.1]/", true], // IPv4-mapped IPv6 loopback
    ["http://100.64.0.1/", true], // CGNAT
    ["http://[64:ff9b::a9fe:a9fe]/", true], // NAT64 -> 169.254.169.254
    ["http://[2002:7f00:1::1]/", true], // 6to4
    ["http://[2001:0:7f00:1::1]/", true], // Teredo
    ["https://[2606:4700::1111]/", false], // public IPv6 remains valid
  ])("静态扫描按权威 SSRF 策略判定 IP %s = %s", (url, blocked) => {
    const result = scanManifestStaticUrls({ ...byokPack, icon: url });
    expect(result.privateIpFound).toBe(blocked);
    expect(result.critical).toBe(blocked);
  });

  it("theme token 里的私网 URL 触发 SSRF 红线驳回", async () => {
    const theme: PluginManifest = {
      manifestVersion: 1,
      kind: "theme",
      name: "私网主题测试包",
      description: "主题 token 指向内网",
      version: "1.0.0",
      payload: { tokens: { "--background": "url(http://10.0.0.5/bg.png)" } },
    };
    const res = await evaluatePluginAudit(ctx, theme);
    expect(res.decision).toBe("reject");
    const ssrf = res.checks.find((c) => c.name.includes("内网穿透防护"));
    expect(ssrf?.passed).toBe(false);
  }, SLOW_AUDIT_MS);
});


/**
 * 后端 P0 回归（自 #382 抢救：源码 hunks 已由 #428 落地 main，仅测试是新增的）。
 * 锁住三处已落地行为：图谱节点尺寸读真实 visitCount、批量归类真本地兜底、
 * 备份导入 pluginSlug/空 slug 兼容。
 */
describe("后端 P0 回归：图谱访问量与批量归类真兜底", () => {
  it("知识图谱站点节点尺寸读取真实 visitCount", async () => {
    await ctx.repo.createCategory({ id: "graph-visit-test", title: "图谱访问量测试" });
    const site = await ctx.repo.createSite({ url: "https://graph-visit.example.com", title: "访问量测试站", categoryId: "graph-visit-test" });
    await ctx.repo.run("UPDATE sites SET visit_count = 6 WHERE id = ?", [site.id]);
    const response = await app.inject({ method: "GET", url: "/api/graph/mesh" });
    expect(response.statusCode).toBe(200);
    const node = (response.json() as { nodes: Array<{ id: string; val: number }> }).nodes.find((item) => item.id === `site_${site.id}`);
    expect(node).toBeTruthy();
    expect(node!.val).toBe(14);
  });

  it("AI 批量归类上游失败时返回真实本地分类结果，不再返回空 502", async () => {
    stubReply = { status: 500, content: "upstream unavailable" };
    const response = await app.inject({
      method: "POST",
      url: "/api/sites/batch-classify",
      payload: {
        categories: [{ slug: "ai-tools", label: "AI 工具" }],
        items: [{ id: "bm-local-1", title: "AI 编码工具", url: "https://ai-tools.example.com", folder: "AI 工具" }],
      },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    // 注：main 的 localFallback/合并返回均无 ok 字段（#428 重建版），只断言 success。
    expect(body.success).toBe(true);
    expect(body.fallback).toBe(true);
    expect(body.model).toBe("local-rules");
    expect(body.results[0].categorySlug).toBe("ai-tools");
    expect(body.results[0].source).toBe("local");
    expect(body.results[0].confidence).toBe("high");
  }, SLOW_AUDIT_MS);
});


describe("后端 P0 回归：官方备份插件字段兼容", () => {
  // 身份密钥只在本用例内临时开启：签名校验只在配了 identitySecret 时生效
  //（server.ts preValidation hook）。密钥若放在共享 beforeAll，本文件原有的
  // POST /api/plugins?anonId=… 用例会因无签名头而 401（#382 CI 实测：3 例
  // expected 401 to be 201）。用完还原，后续用例不受影响。
  // signIdentity 是 v1 恒定签名，严格模式只认 v2/v3，需开兼容窗口。
  let prevSecret: string | null;
  let prevStrict: boolean;
  beforeAll(() => {
    prevSecret = ctx.config.identitySecret;
    prevStrict = ctx.config.identitySignatureStrict;
    ctx.config.identitySecret = TEST_IDENTITY_SECRET;
    ctx.config.identitySignatureStrict = false;
  });
  afterAll(() => {
    ctx.config.identitySecret = prevSecret;
    ctx.config.identitySignatureStrict = prevStrict;
  });

  it("导入 pluginSlug 与空 slug 的官方导出形状，不因单条已删除插件数据整单失败", async () => {
    const identity = "github:backup-import-p0";
    const response = await app.inject({
      method: "POST",
      url: "/api/me/import",
      headers: {
        "x-navhub-user-id": identity,
        "x-navhub-identity-signature": signIdentity(TEST_IDENTITY_SECRET, identity),
      },
      payload: {
        schemaVersion: 1,
        pluginStars: [{ slug: null, starredAt: 1700000000000 }],
        pluginReviews: [{ slug: null, pluginSlug: null, rating: 5, title: "旧评价", content: "对应插件已删除" }],
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().ok).toBe(true);
    expect(response.json().starsSkippedMissing).toBe(1);
    expect(response.json().reviewsSkippedMissing).toBe(1);
  });
});
