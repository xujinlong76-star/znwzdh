/**
 * MCP 出口三道安全门真进程验收（ADR-0008，Accepted / 双签）。
 *
 * 真 HTTP 端口 + fetch 走完整链路（非 mock）——今天 P0 启动崩溃的教训：
 * vitest/esbuild 会去重 import，只有真进程能抓出生产启动问题。
 *
 * 覆盖：
 *  门一配额：同一 actor 第 N+1 次工具调用 429 + Retry-After + code=-32029，
 *            标准通道 POST /mcp 与兼容端点 POST /tools/<name> 两条路径都验。
 *  门二审计：N 次工具调用后按 actor+action 查 audit_logs 得 delta=N，
 *            diff 只含元数据、无站点正文。
 *  门三只读 token：表内只读 token 吊销后下一请求 401、调 create_site 被拒；
 *            静态 token 默认 scopes=read。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createContext, hashToken, loadConfig, type AppContext } from "@navhub/api";
import { createMcpHttpServer } from "../../../apps/mcp/src/http-server.ts";

let dir: string;
let ctx: AppContext;
let server: Server;
let base: string;

const STATIC_TOKEN = "egress-static-token";
const LOW_LIMIT = 3;

const INIT = {
  jsonrpc: "2.0", id: 1, method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "vitest", version: "1.0" } },
};

function listen(s: Server): Promise<string> {
  return new Promise((resolve) => {
    s.listen(0, "127.0.0.1", () => {
      resolve("http://127.0.0.1:" + (s.address() as AddressInfo).port);
    });
  });
}

async function mcpPost(body: unknown, token: string, sessionId?: string) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    Authorization: "Bearer " + token,
  };
  if (sessionId) headers["Mcp-Session-Id"] = sessionId;
  return fetch(base + "/mcp", { method: "POST", headers, body: JSON.stringify(body) });
}

async function newSession(token: string): Promise<string> {
  const res = await mcpPost(INIT, token);
  expect(res.status).toBe(200);
  return res.headers.get("mcp-session-id")!;
}

async function toolCall(sessionId: string, id: number, name: string, args: unknown = {}, token = STATIC_TOKEN) {
  return mcpPost({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }, token, sessionId);
}

/**
 * 配额是 60s 固定窗口（egress-gates DEFAULT_WINDOW_MS，窗口按 epoch 整分钟对齐）。
 * 跑满配额的用例若跨分钟边界，计数中途清零、永远打不出 429（CI 实证 flaky：
 * 兼容端点期望 429 得 200）。窗口剩余不足 minRemainingMs 时等到下一窗口再跑，
 * 保证整组调用落在同一窗口内；断言口径不变。
 */
async function waitForFreshWindow(minRemainingMs = 15_000): Promise<void> {
  const remaining = 60_000 - (Date.now() % 60_000);
  if (remaining < minRemainingMs) {
    await new Promise((r) => setTimeout(r, remaining + 50));
  }
}

async function auditCount(actor: string): Promise<number> {
  const rows = await ctx.repo.raw(
    "SELECT COUNT(*) AS n FROM audit_logs WHERE actor = ? AND action = 'mcp.tool.call'",
    [actor],
  );
  return Number(rows[0]?.n ?? 0);
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-mcp-egress-"));
  ctx = await createContext(loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "egress.db"),
    embedding: { model: "x", endpoint: "x", dtype: "q8", cacheDir: join(dir, "m"), dim: 512, enabled: false },
    llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 3000 },
    fetch: { timeoutMs: 1200, maxBytes: 131072, maxRedirects: 1, allowPrivateNetworks: false, userAgent: "NavHubTest" },
    corsOrigins: ["*"],
  }));
  await ctx.repo.createCategory({ id: "cat-egress", title: "出口测试" });
  await ctx.repo.createSite({ url: "https://egress.example.com", title: "出口测试站", description: "配额审计用", categoryId: "cat-egress" });
  // actor = opt.actor（默认 mcp:http）；低配额 3/窗口，静态 token 写权限显式开
  server = createMcpHttpServer({ ctx, token: STATIC_TOKEN, scopes: ["read", "write"], actor: "mcp:egress-test", rateLimit: LOW_LIMIT });
  base = await listen(server);
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("门一 · per-token 配额（标准通道）", () => {
  it("第 LOW_LIMIT+1 次工具调用 429 + Retry-After + code=-32029；初始化/列举不计数", async () => {
    const sid = await newSession(STATIC_TOKEN);
    // initialize / tools/list 不计数
    await mcpPost({ jsonrpc: "2.0", id: 100, method: "tools/list" }, STATIC_TOKEN, sid);
    const before = await auditCount("mcp:egress-test");
    await waitForFreshWindow();
    // 用 get_stats（read，不写库）跑满配额
    let last429: Response | null = null;
    for (let i = 1; i <= LOW_LIMIT + 1; i += 1) {
      const res = await toolCall(sid, 1000 + i, "get_stats", {});
      if (res.status === 429) last429 = res;
    }
    expect(last429).not.toBeNull();
    expect(last429!.headers.get("retry-after")).toMatch(/^\d+$/);
    const body = (await last429!.json()) as any;
    expect(body.error.code).toBe(-32029);
    expect(body.error.message).toBe("MCP_QUOTA_EXCEEDED");
    // 配额门跑了 LOW_LIMIT+1 次，审计也记了同样多（门二同点）
    expect(await auditCount("mcp:egress-test") - before).toBe(LOW_LIMIT + 1);
    // eslint-disable-next-line no-console
    console.log("@@POC@@ QUOTA_STANDARD 429=true code=-32029 calls=" + (LOW_LIMIT + 1));
  });
});

describe("门一 · per-token 配额（兼容端点）", () => {
  it("POST /tools/<name> 同样第 N+1 次 429（防绕道）", async () => {
    // 自备独立 actor/server 跑满配额，不依赖上一条测试在同一 60s 窗口内耗尽
    // （跨分钟边界计数清零会得 200，CI 实证 flaky）；独立跑满更严：
    // 前 LOW_LIMIT 次放行、第 LOW_LIMIT+1 次必须 429，证明兼容端点同门覆盖。
    const s = createMcpHttpServer({ ctx, token: "compat-quota-token", scopes: ["read"], actor: "mcp:compat-quota", rateLimit: LOW_LIMIT });
    const b = await listen(s);
    try {
      await waitForFreshWindow();
      let res: Response | null = null;
      for (let i = 1; i <= LOW_LIMIT + 1; i += 1) {
        res = await fetch(b + "/tools/get_stats", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer compat-quota-token" },
          body: JSON.stringify({}),
        });
        if (i <= LOW_LIMIT) expect(res.status).toBe(200);
      }
      expect(res!.status).toBe(429);
      const body = (await res!.json()) as any;
      expect(body.error).toBe("MCP_QUOTA_EXCEEDED");
      expect(body.retryAfterSeconds).toBeGreaterThanOrEqual(1);
      expect(res!.headers.get("retry-after")).toMatch(/^\d+$/);
      // eslint-disable-next-line no-console
      console.log("@@POC@@ QUOTA_COMPAT 429=true retryAfter=" + body.retryAfterSeconds);
    } finally {
      await new Promise<void>((r) => s.close(() => r()));
    }
  });
});

describe("门二 · 读工具审计（diff 不泄数据）", () => {
  it("每次工具调用落一条 mcp.tool.call，diff 只含元数据", async () => {
    // 用独立 actor 的新 server 避开已用满的配额
    const s = createMcpHttpServer({ ctx, token: "audit-token", scopes: ["read"], actor: "mcp:audit-subject", rateLimit: 50 });
    const b = await listen(s);
    try {
      const before = await auditCount("mcp:audit-subject");
      for (let i = 0; i < 5; i += 1) {
        const res = await fetch(b + "/tools/search_sites", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer audit-token" },
          body: JSON.stringify({ query: "出口" }),
        });
        expect(res.status).toBe(200);
      }
      expect(await auditCount("mcp:audit-subject") - before).toBe(5);
      const rows = await ctx.repo.raw(
        "SELECT diff FROM audit_logs WHERE actor = 'mcp:audit-subject' AND action = 'mcp.tool.call' LIMIT 1",
      );
      const diffText = String(rows[0]?.diff ?? "");
      expect(diffText).toContain("count");
      expect(diffText).toContain("scope");
      expect(diffText).not.toContain("egress.example.com"); // 站点网址不进 diff
      expect(diffText).not.toContain("出口测试站"); // 站点标题不进 diff
      // eslint-disable-next-line no-console
      console.log("@@POC@@ AUDIT delta=5 noDataLeak=true");
    } finally {
      await new Promise<void>((r) => s.close(() => r()));
    }
  });
});

describe("门三 · 只读可吊销 token", () => {
  it("静态 token 默认只读：不显式给 scopes 时 create_site 被拒", async () => {
    const s = createMcpHttpServer({ ctx, token: "default-scope-token" }); // 不传 scopes → 默认 read
    const b = await listen(s);
    try {
      const res = await fetch(b + "/tools/create_site", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer default-scope-token" },
        body: JSON.stringify({ url: "https://forbidden.example.com", title: "被拒" }),
      });
      expect(res.status).toBe(403); // 兼容端点把含"权限"的错误映射为 403
      const body = (await res.json()) as any;
      expect(JSON.stringify(body)).toMatch(/权限|scope|read/);
      // eslint-disable-next-line no-console
      console.log("@@POC@@ DEFAULT_SCOPE_READ create_site_denied=true");
    } finally {
      await new Promise<void>((r) => s.close(() => r()));
    }
  });

  it("表内只读 token 吊销后下一请求 401", async () => {
    const raw = "nh_egress_revoke_me";
    const rec = await ctx.repo.createApiToken({
      name: "revoke-subject", tokenHash: hashToken(raw), scopes: "read",
    });
    const s = createMcpHttpServer({ ctx, actor: "mcp:revoke-test" }); // 无静态 token 也走表内 token
    const b = await listen(s);
    try {
      const ok = await fetch(b + "/tools/get_stats", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + raw },
        body: "{}",
      });
      expect(ok.status).toBe(200);
      await ctx.repo.revokeApiToken(rec.id);
      const after = await fetch(b + "/tools/get_stats", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + raw },
        body: "{}",
      });
      expect(after.status).toBe(401);
      // eslint-disable-next-line no-console
      console.log("@@POC@@ REVOKE before=200 after=401");
    } finally {
      await new Promise<void>((r) => s.close(() => r()));
    }
  });

  it("表内只读 token 调 create_site 被拒（requireScope）", async () => {
    const raw = "nh_egress_readonly_writer";
    await ctx.repo.createApiToken({
      name: "readonly-writer", tokenHash: hashToken(raw), scopes: "read",
    });
    const s = createMcpHttpServer({ ctx, actor: "mcp:ro-test" });
    const b = await listen(s);
    try {
      const res = await fetch(b + "/tools/create_site", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + raw },
        body: JSON.stringify({ url: "https://ro-forbidden.example.com", title: "只读被拒" }),
      });
      const body = (await res.json()) as any;
      expect(JSON.stringify(body)).toMatch(/权限|scope|read/);
      // eslint-disable-next-line no-console
      console.log("@@POC@@ READONLY_CREATE_DENIED true");
    } finally {
      await new Promise<void>((r) => s.close(() => r()));
    }
  });
});
