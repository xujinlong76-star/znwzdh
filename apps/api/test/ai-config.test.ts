/**
 * AI 模型配置接口测试（系统级 + 用户级四级解析链）。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { isIP } from "node:net";

// 保存配置会先对 baseUrl 做 SSRF 校验（解析域名后查 IP 网段）。本文件用例的
// 被测行为是「公网端点可保存、私网端点被拦」，不应依赖运行环境的真实 DNS：
// 假 IP 代理环境会把公网域名解析到 198.18.0.0/15（守卫按设计拦截的基准测试
// 网段），用例便与环境耦合误红（与 packages/ai/test/ai.test.ts、
// assets-icon-fallback.test.ts 同一处理范式）。处理：域名统一解析到一个确定
// 的公网 IP；字面 IP 走真实 lookup，保证 127.0.0.1 的拦截用例仍走原路径。
vi.mock("node:dns/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:dns/promises")>();
  return {
    ...actual,
    lookup: async (hostname: string, options?: { all?: boolean }) => {
      if (isIP(hostname)) return actual.lookup(hostname, options as never);
      const addr = { address: "93.184.216.34", family: 4 };
      return options?.all ? [addr] : addr;
    },
  };
});
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-ai-config-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "api.db"),
    auth: { required: false },
    embedding: {
      model: "Xenova/bge-small-zh-v1.5",
      endpoint: "https://hf-mirror.com",
      dtype: "q8",
      cacheDir: join(dir, "models"),
      dim: 512,
      enabled: false,
    },
    llm: {
      // 未配置：name/baseUrl/model 走 loadConfig 的空串默认值（2026-11-18 起
      // 无内置默认厂商，此前为 Agnes，已按用户决定彻底移除）。
      timeoutMs: 5000,
    },
    fetch: {
      timeoutMs: 2000,
      maxBytes: 262144,
      maxRedirects: 2,
      allowPrivateNetworks: false,
      userAgent: "NavHubTest/0.1",
    },
    corsOrigins: ["*"],
  });
  ctx = await createContext(config);
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
  // isolate:false 卫生：DNS mock 会驻留 worker 模块缓存，清理避免污染同 worker 后续文件
  vi.resetModules();
});

describe("AI 模型配置管理端接口（/api/admin/ai/config）", () => {
  // 2026-11-18 起无内置默认厂商（此前为 Agnes，已按用户决定彻底移除）：
  // 未配置时返回空 provider（name/baseUrl/model 均为 ""），source 为 default，
  // AI 功能降级为本地，绝不静默指向某个厂商。
  it("未配置时返回空 provider，且 source 为 default", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/admin/ai/config",
    });
    expect(res.statusCode).toBe(200);
    const data = res.json();
    expect(data.effective.source).toBe("default");
    expect(data.effective.model).toBe("");
    expect(data.effective.hasApiKey).toBe(false);
    // name/baseUrl 不在路由层 effective 里（它只有 source/model/hasApiKey），
    // 在嵌套的 config.effective 里；两处都钉空。
    expect(data.config.effective.name).toBe("");
    expect(data.config.effective.baseUrl).toBe("");
    expect(data.config.model).toBe("");
    expect(data.config.baseUrl).toBe("");
  });

  it("保存系统级配置并加密落库，返回掩码密钥与 system 来源", async () => {
    const putRes = await app.inject({
      method: "PUT",
      url: "/api/admin/ai/config",
      payload: {
        name: "自定义模型",
        baseUrl: "https://llm.example.com/v1",
        model: "test-model",
        apiKey: "sk-agnes-secret-1234567890",
        timeoutMs: 8000,
        temperature: 0.1,
      },
    });
    expect(putRes.statusCode).toBe(200);
    const putData = putRes.json();
    expect(putData.config.hasApiKey).toBe(true);
    expect(putData.config.apiKeyMasked).toContain("****");
    expect(putData.config.apiKeyMasked).not.toContain("secret");

    const getRes = await app.inject({
      method: "GET",
      url: "/api/admin/ai/config",
    });
    const getData = getRes.json();
    expect(getData.effective.source).toBe("system");
    expect(getData.effective.hasApiKey).toBe(true);
  });

  it("重置系统级配置恢复默认", async () => {
    const resetRes = await app.inject({
      method: "POST",
      url: "/api/admin/ai/config/reset",
    });
    expect(resetRes.statusCode).toBe(200);

    const getRes = await app.inject({
      method: "GET",
      url: "/api/admin/ai/config",
    });
    const getData = getRes.json();
    expect(getData.effective.source).toBe("default");
  });

  it("测试连通性：SSRF 拦截私网地址", async () => {
    const testRes = await app.inject({
      method: "POST",
      url: "/api/admin/ai/config/test",
      payload: {
        baseUrl: "http://127.0.0.1:8000/v1",
        model: "llama3",
        allowPrivateNetwork: false,
      },
    });
    expect(testRes.statusCode).toBe(400);
    const body = testRes.json();
    expect(body.message).toContain("受保护网段");
  });
});

describe("A7：SSRF 拦截报错人话化（给自救路径，不削弱校验）", () => {
  it("管理端测试连通性被拦：给出表单勾选与环境变量两条自救路径", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/admin/ai/config/test",
      payload: { baseUrl: "http://127.0.0.1:11434/v1", model: "llama3", allowPrivateNetwork: false },
    });
    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(body.code).toBe("ssrf");
    expect(body.message).toContain("允许内网接口地址（本地 Ollama 等）");
    expect(body.message).toContain("NAVHUB_LLM_ALLOW_PRIVATE=true");
    // 原始信息保留，便于排查
    expect(body.message).toContain("受保护网段");
  });

  it("管理端保存被拦：同样给出自救路径，且配置没有被存下", async () => {
    const res = await app.inject({
      method: "PUT",
      url: "/api/admin/ai/config",
      payload: {
        name: "本地 Ollama",
        baseUrl: "http://127.0.0.1:11434/v1",
        model: "llama3",
        apiKey: "sk-local-test",
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toContain("NAVHUB_LLM_ALLOW_PRIVATE=true");
  });

  it("用户级保存被拦：明说个人配置不支持内网，不给环境变量误导", async () => {
    const res = await app.inject({
      method: "PUT",
      url: "/api/user/ai/config?anonId=test-user-a7",
      payload: { baseUrl: "http://127.0.0.1:11434/v1", model: "llama3", apiKey: "sk-user-local" },
    });
    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(body.message).toContain("不支持内网");
    expect(body.message).toContain("公网");
    expect(body.message).not.toContain("NAVHUB_LLM_ALLOW_PRIVATE");
  });

  it("用户级测试被拦：同口径人话", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/user/ai/config/test?anonId=test-user-a7",
      payload: { baseUrl: "http://192.168.1.10:8000/v1", model: "llama3", apiKey: "sk-user-local" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toContain("不支持内网");
  });
});

describe("AI 模型用户级个人配置接口（/api/user/ai/config）", () => {
  it("无个人配置时 configured 为 false", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/user/ai/config?anonId=test-user-1",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().config.configured).toBe(false);
  });

  it("保存个人配置并按身份隔离与生效", async () => {
    const putRes = await app.inject({
      method: "PUT",
      url: "/api/user/ai/config?anonId=test-user-1",
      payload: {
        baseUrl: "https://api.openai.com/v1",
        model: "gpt-4o-mini",
        apiKey: "sk-user-test-token-abcdef",
      },
    });
    expect(putRes.statusCode).toBe(200);
    const saved = putRes.json().config;
    expect(saved.configured).toBe(true);
    expect(saved.model).toBe("gpt-4o-mini");
    expect(saved.hasApiKey).toBe(true);

    // 另一个用户不受影响
    const otherRes = await app.inject({
      method: "GET",
      url: "/api/user/ai/config?anonId=test-user-2",
    });
    expect(otherRes.json().config.configured).toBe(false);

    // 删除个人配置
    const delRes = await app.inject({
      method: "DELETE",
      url: "/api/user/ai/config?anonId=test-user-1",
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json().config.configured).toBe(false);

    const getRes = await app.inject({
      method: "GET",
      url: "/api/user/ai/config?anonId=test-user-1",
    });
    expect(getRes.json().config.configured).toBe(false);
  });
});
