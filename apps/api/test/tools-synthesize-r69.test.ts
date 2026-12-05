/**
 * R69：动态 REST 工具注册（POST /api/tools/synthesize）收紧验证。
 *
 * 修复前：开放模式下匿名可注册任意公网 URL + 任意方法的服务端代发工具
 * （identityAllowed 对匿名恒真，且匿名身份名义上持全部 scope）。
 * 修复后：默认要求持 write 权限的真实令牌，不限于鉴权开启时；
 * 每身份速率（30 次/小时）+ 配额（50 个私有工具）+ 成功注册写审计日志。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { hashToken } from "../src/auth.ts";
import {
  isSynthesizeRateLimited,
  SYNTHESIZE_PER_OWNER_TOOL_QUOTA,
  SYNTHESIZE_RATE_MAX_PER_HOUR,
  SYNTHESIZE_RATE_WINDOW_MS,
} from "../src/routes/agents.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let readRaw: string;
let writeRaw: string;

async function mintToken(scopes: string): Promise<string> {
  const raw = randomBytes(32).toString("base64url");
  await ctx.repo.createApiToken({ name: "r69-" + scopes, tokenHash: hashToken(raw), scopes });
  return raw;
}

function synthesizePayload(name: string, method = "GET") {
  return {
    kind: "rest",
    restSpec: {
      name,
      description: "R69 测试工具",
      url: "https://example.com/api/" + name,
      method,
    },
  };
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-r69-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "r69.db"),
    embedding: { model: "Xenova/bge-small-zh-v1.5", endpoint: "https://hf-mirror.com", dtype: "q8", cacheDir: join(dir, "models"), dim: 512, enabled: false },
    llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
    fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
    corsOrigins: ["*"],
  });
  ctx = await createContext(config);
  app = await buildServer(ctx);
  await app.ready();
  readRaw = await mintToken("read");
  writeRaw = await mintToken("write");
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("R69 动态工具注册默认要求 write 令牌（开放模式同样生效）", () => {
  it("开放模式匿名注册被拒 401（修复前为 200）", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/tools/synthesize",
      payload: synthesizePayload("r69_anon_tool"),
    });
    expect(res.statusCode).toBe(401);
  });

  it("开放模式匿名注册 GET 工具同样被拒（弱档只拦写方法不够）", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/tools/synthesize",
      payload: {
        kind: "site_search",
        siteSearchSpec: {
          siteId: "r69-anon",
          siteName: "匿名",
          searchUrlTemplate: "https://example.com/search?q={query}",
        },
      },
    });
    expect(res.statusCode).toBe(401);
  });

  it("read 令牌注册被拒 403", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/tools/synthesize",
      headers: { authorization: "Bearer " + readRaw },
      payload: synthesizePayload("r69_read_tool"),
    });
    expect(res.statusCode).toBe(403);
  });

  it("write 令牌注册 GET 工具成功", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/tools/synthesize",
      headers: { authorization: "Bearer " + writeRaw },
      payload: synthesizePayload("r69_get_tool", "GET"),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().registered).toBe(true);
    expect(res.json().tool.name).toBe("r69_get_tool");
  });

  it("write 令牌注册 POST 写工具成功", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/tools/synthesize",
      headers: { authorization: "Bearer " + writeRaw },
      payload: synthesizePayload("r69_post_tool", "POST"),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().registered).toBe(true);
  });

  it("成功注册写审计日志（tools.synthesize.register，不含完整 URL）", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/tools/synthesize",
      headers: { authorization: "Bearer " + writeRaw },
      payload: synthesizePayload("r69_audit_tool", "GET"),
    });
    expect(res.statusCode).toBe(200);
    const logs = await ctx.repo.listAuditLogs({ action: "tools.synthesize.register" });
    const row = logs.items.find((l) => l.target === "r69_audit_tool");
    expect(row).toBeDefined();
    expect(row?.action).toBe("tools.synthesize.register");
  });
});

describe("R69 每身份配额（50 个私有工具）", () => {
  it("同一身份第 51 个工具注册返回 429", async () => {
    const headers = {
      authorization: "Bearer " + writeRaw,
      "x-navhub-anon-id": "r69-quota-user",
    };
    for (let i = 0; i < SYNTHESIZE_PER_OWNER_TOOL_QUOTA; i++) {
      const res = await app.inject({
        method: "POST",
        url: "/api/tools/synthesize",
        headers,
        payload: synthesizePayload(`r69_quota_tool_${i}`, "GET"),
      });
      expect(res.statusCode).toBe(200);
    }
    const over = await app.inject({
      method: "POST",
      url: "/api/tools/synthesize",
      headers,
      payload: synthesizePayload("r69_quota_tool_over", "GET"),
    });
    expect(over.statusCode).toBe(429);
  }, 60_000);
});

describe("R69 每身份速率（单元级：滑动窗口计数）", () => {
  it("阈值内放行、超限 429、窗口外恢复", () => {
    const key = "r69-rate-unit-" + randomBytes(4).toString("hex");
    const t0 = Date.now();
    for (let i = 0; i < 3; i++) {
      expect(isSynthesizeRateLimited(key, t0, 3)).toBe(false);
    }
    expect(isSynthesizeRateLimited(key, t0, 3)).toBe(true);
    // 窗口外首试重新计数
    expect(isSynthesizeRateLimited(key, t0 + SYNTHESIZE_RATE_WINDOW_MS + 1, 3)).toBe(false);
  });

  it("常量口径：30 次/小时", () => {
    expect(SYNTHESIZE_RATE_MAX_PER_HOUR).toBe(30);
    expect(SYNTHESIZE_RATE_WINDOW_MS).toBe(60 * 60 * 1000);
    expect(SYNTHESIZE_PER_OWNER_TOOL_QUOTA).toBe(50);
  });
});
