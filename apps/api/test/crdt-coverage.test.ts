/**
 * CRDT 覆盖率补测：覆盖率门禁 run 47748868789 报
 * crdt.ts lines 95.24% < floor 95.31%（缺 1 行）。
 *
 * 缺口定位（按源码逐行核对）：DELETE  handler 里 corrupt payload 的
 * catch 分支 `deletedOperations = null;` 从未执行——既有测试只覆盖
 * 正常 payload（operations 数组）与无日志两种情形。
 * 本文件只补 corrupt payload 情形：DELETE 审计记 operations=null；
 * 另补 operations 非数组的 payload。GET 损坏行为已于 2026-12-30 改为
 * fail-closed 500（旧容错读空会诱导客户端以空日志重推覆盖存量），
 * 详见 crdt-corrupt-fail-closed.test.ts。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

const ID = "anon-crdt-coverage-0001";
const H = { "x-navhub-anon-id": ID };

const base = {
  mode: "lite" as const,
  embedding: { model: "none", endpoint: "", dtype: "q8" as const, dim: 512, enabled: false },
  llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
  fetch: { timeoutMs: 1500, maxBytes: 65536, maxRedirects: 1, allowPrivateNetworks: false, userAgent: "NavHubCrdtCovTest/0.1" },
  corsOrigins: ["*"],
};

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-crdt-coverage-"));
  ctx = await createContext(loadConfig({ ...base, sqlitePath: join(dir, "crdt.db") } as never));
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await new Promise((r) => setTimeout(r, 30));
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Windows 上 SQLite 句柄释放有延迟：临时目录交给系统回收，不让清理失败判红
  }
});

describe("CRDT corrupt payload 容错（覆盖率补测）", () => {
  it("GET 读到坏 JSON：fail-closed 500 crdt_log_corrupt，不假装空日志", async () => {
    await ctx.repo.saveUserVault("crdt:" + ID, "{not json");
    const res = await app.inject({ method: "GET", url: "/api/crdt/sync", headers: H });
    expect(res.statusCode).toBe(500);
    expect(res.json().code).toBe("crdt_log_corrupt");
  });

  it("DELETE 坏 JSON 日志：审计 operations=null，不谎报条数", async () => {
    await ctx.repo.saveUserVault("crdt:" + ID, "{not json");
    const res = await app.inject({ method: "DELETE", url: "/api/crdt/sync", headers: H });
    expect(res.statusCode).toBe(200);
    const page = await ctx.repo.listAuditLogs({ actor: ID, action: "crdt.delete", limit: 10 });
    expect(page.items.length).toBe(1);
    expect(page.items[0].diff).toMatchObject({ hadLog: true, operations: null });
  });

  it("DELETE operations 非数组的 payload：审计 operations=null", async () => {
    await ctx.repo.saveUserVault("crdt:" + ID, JSON.stringify({ version: 1, operations: "nope" }));
    const res = await app.inject({ method: "DELETE", url: "/api/crdt/sync", headers: H });
    expect(res.statusCode).toBe(200);
    const page = await ctx.repo.listAuditLogs({ actor: ID, action: "crdt.delete", limit: 10 });
    expect(page.items[0].diff).toMatchObject({ hadLog: true, operations: null });
  });
});
