/**
 * CRDT 存量日志损坏 fail-closed（2026-12-30 维护轮）。
 *
 * 旧行为：GET/POST 对 existing.payload 坏 JSON / operations 非数组一律
 * catch 容错当空日志——POST 随即合流覆盖落库并报 ok，存量排版日志无声
 * 丢失；GET 当空下发还会诱导客户端以空日志为基线重推。
 * 本文件锁：损坏时 GET/POST 均 500 crdt_log_corrupt、原始行一字节不改；
 * 健康日志照常读写（fail-closed 不误伤正常路径）。
 * 用户显式 DELETE 仍是自助重置路径（见 crdt-coverage.test.ts）。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

const base = {
  mode: "lite" as const,
  embedding: { model: "none", endpoint: "", dtype: "q8" as const, dim: 512, enabled: false },
  llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
  fetch: { timeoutMs: 1500, maxBytes: 65536, maxRedirects: 1, allowPrivateNetworks: false, userAgent: "NavHubCrdtCorruptTest/0.1" },
  corsOrigins: ["*"],
};

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

function op(id: string) {
  return {
    id,
    type: "SET_CATEGORY_PIN",
    entityId: "cat-a",
    payload: { isPinned: true },
    timestamp: Date.now() - 1000,
    clientId: "client-a",
  };
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-crdt-corrupt-"));
  ctx = await createContext(loadConfig({ ...base, sqlitePath: join(dir, "corrupt.db") } as never));
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await new Promise((r) => setTimeout(r, 30));
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Windows 上 SQLite 句柄释放有延迟：临时目录交给系统回收
  }
});

describe("CRDT 存量日志损坏：fail-closed 不覆盖", () => {
  it("GET 坏 JSON：500 crdt_log_corrupt，不再假装空日志", async () => {
    const ID = "anon-crdt-corrupt-get-0001";
    await ctx.repo.saveUserVault("crdt:" + ID, "{not json");
    const res = await app.inject({ method: "GET", url: "/api/crdt/sync", headers: { "x-navhub-anon-id": ID } });
    expect(res.statusCode).toBe(500);
    expect(res.json().code).toBe("crdt_log_corrupt");
  });

  it("POST 坏 JSON：500 且原始行一字节不改，本次 op 不落库", async () => {
    const ID = "anon-crdt-corrupt-post-0001";
    await ctx.repo.saveUserVault("crdt:" + ID, "{not json");
    const before = await ctx.repo.getUserVault("crdt:" + ID);
    const res = await app.inject({
      method: "POST",
      url: "/api/crdt/sync",
      headers: { "x-navhub-anon-id": ID },
      payload: { operations: [op("op_corrupt_1")] },
    });
    expect(res.statusCode).toBe(500);
    expect(res.json().code).toBe("crdt_log_corrupt");
    const after = await ctx.repo.getUserVault("crdt:" + ID);
    expect(after?.payload).toBe("{not json");
    expect(after?.version).toBe(before?.version);
  });

  it("POST operations 非数组：同样 500 不覆盖", async () => {
    const ID = "anon-crdt-corrupt-shape-0001";
    const raw = JSON.stringify({ version: 1, operations: "nope" });
    await ctx.repo.saveUserVault("crdt:" + ID, raw);
    const res = await app.inject({
      method: "POST",
      url: "/api/crdt/sync",
      headers: { "x-navhub-anon-id": ID },
      payload: { operations: [op("op_corrupt_2")] },
    });
    expect(res.statusCode).toBe(500);
    expect(res.json().code).toBe("crdt_log_corrupt");
    expect((await ctx.repo.getUserVault("crdt:" + ID))?.payload).toBe(raw);
  });

  it("健康日志照常读写，fail-closed 不误伤正常路径", async () => {
    const ID = "anon-crdt-healthy-0001";
    const post = await app.inject({
      method: "POST",
      url: "/api/crdt/sync",
      headers: { "x-navhub-anon-id": ID },
      payload: { operations: [op("op_healthy_1")] },
    });
    expect(post.statusCode).toBe(200);
    const get = await app.inject({ method: "GET", url: "/api/crdt/sync", headers: { "x-navhub-anon-id": ID } });
    expect(get.statusCode).toBe(200);
    expect(get.json().operations.map((o: { id: string }) => o.id)).toContain("op_healthy_1");
  });
});
