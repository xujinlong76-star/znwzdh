/**
 * 静态 token 成功鉴权落审计（SEC-08）：bootstrap/admin token 成功通过后，
 * audit_logs 应有 action='auth.static_token'（按 IP + 凭据类型节流，避免不同静态凭据互相吞日志）。
 * 独立文件：节流 Map 是 server.ts 模块级状态，独立 worker 才能保证首条请求必落审计。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

const BOOTSTRAP = "boot-secret-please-rotate";

const dir = mkdtempSync(join(tmpdir(), "navhub-static-audit-"));
const base = {
  mode: "lite" as const,
  embedding: { model: "m", endpoint: "https://hf-mirror.com", dtype: "q8" as const, cacheDir: join(dir, "models"), dim: 512, enabled: false },
  llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 3000 },
  fetch: { timeoutMs: 1000, maxBytes: 65536, maxRedirects: 1, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
  corsOrigins: ["*"],
};

let authCtx: AppContext;
let authApp: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  authCtx = await createContext(loadConfig({ ...base, sqlitePath: join(dir, "auth.db"), authRequired: true, bootstrapToken: BOOTSTRAP, adminToken: "admin-secret" }));
  authApp = await buildServer(authCtx);
  await authApp.ready();
});

afterAll(async () => {
  await authApp.close(); await authCtx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("静态 token 成功鉴权落审计（SEC-08）", () => {
  it("同 IP 不同静态凭据分别留痕，且审计路径不记录 query", async () => {
    const bootstrap = await authApp.inject({
      method: "GET",
      url: "/api/sites?api_key=bootstrap-secret-must-not-be-logged",
      headers: { authorization: "Bearer " + BOOTSTRAP },
    });
    const admin = await authApp.inject({
      method: "GET",
      url: "/api/sites?access_token=admin-secret-must-not-be-logged",
      headers: { authorization: "Bearer admin-secret" },
    });
    expect(bootstrap.statusCode).toBe(200);
    expect(admin.statusCode).toBe(200);
    // 审计写库是 fire-and-forget：轮询等两条记录落库（最多 1s），避免时序 flake。
    let rows: Array<{ actor: string; actor_kind: string; action: string; diff: string }> = [];
    for (let i = 0; i < 20; i++) {
      rows = await authCtx.db.sqlite!.prepare(
        "SELECT actor, actor_kind, action, diff FROM audit_logs WHERE action = 'auth.static_token' ORDER BY id ASC",
      ).all() as Array<{ actor: string; actor_kind: string; action: string; diff: string }>;
      if (rows.length >= 2) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(rows.map((row) => row.actor)).toEqual(expect.arrayContaining(["bootstrap", "admin_token"]));
    expect(rows.every((row) => row.actor_kind === "static")).toBe(true);
    for (const row of rows) {
      const diff = JSON.parse(row.diff) as { path?: string };
      expect(diff.path).toBe("/api/sites");
      expect(diff.path).not.toContain("api_key");
      expect(diff.path).not.toContain("access_token");
    }
  });
});
