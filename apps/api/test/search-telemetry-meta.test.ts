/**
 * P0-1 埋点 F1–F6 的服务端落库（Phase 0）。
 *
 * 钉的六件事（与 research/search-study/05-metrics.md §5.2 同口径）：
 *  ① F1 resultCount：search 行 meta 里的命中数与响应 hits 长度一致；
 *  ② F2 tookMs：服务端耗时在 meta 里，数值 ≥ 0；
 *  ③ F3 channelsUsed：实际走过的通道列表在 meta 里，非空；
 *  ④ F4 planner：early-exit / full 二值，缺席时记 "full"（不是缺失）；
 *  ⑤ F5/F6 透传：click 事件的 position 与 sessionId 进 meta；
 *  ⑥ 遥测闸门：关掉遥测的用户，行仍写、F1–F4 仍在，但 meta 里没有 sessionId、
 *     归属留 NULL（与 search-telemetry-identity.test.ts 同一闸门）。
 *
 * 断言全部落在「可观察行为」上：发请求 → 查库看行。
 * 会话头非法值（超长/含空格斜杠）按「没带」处理，搜索本身不受影响——
 * 遥测字段绝不能让一次正常搜索 400。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { signIdentity } from "../src/identity-signature.ts";

const SECRET = "test-secret-please-rotate";
const USER = "github:u-search-meta";
const SESSION = "sess-p01-abc-123";

const base = {
  mode: "lite" as const,
  embedding: {
    model: "Xenova/bge-small-zh-v1.5",
    endpoint: "https://hf-mirror.com",
    dtype: "q8",
    dim: 512,
    enabled: false,
  },
  llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
  fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
  corsOrigins: ["*"],
};

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let siteId: string;

const signed = (identity: string) => ({
  "x-navhub-user-id": identity,
  "x-navhub-identity-signature": signIdentity(SECRET, identity),
});

/** 最近一条某 kind 事件行的 meta（无行返回 "MISSING"，区分「没写」与「写了但空」） */
async function latestMeta(kind: string): Promise<Record<string, unknown> | null | "MISSING"> {
  const rows = (await ctx.repo.raw(
    "SELECT meta FROM events WHERE kind = ? ORDER BY created_at DESC, id DESC LIMIT 1",
    [kind],
  )) as Array<{ meta: string | null }>;
  if (!rows.length) return "MISSING";
  if (!rows[0].meta) return null;
  return JSON.parse(rows[0].meta) as Record<string, unknown>;
}

async function latestIdentity(kind: string): Promise<string | null | "MISSING"> {
  const rows = (await ctx.repo.raw(
    "SELECT identity FROM events WHERE kind = ? ORDER BY created_at DESC, id DESC LIMIT 1",
    [kind],
  )) as Array<{ identity: string | null }>;
  if (!rows.length) return "MISSING";
  return rows[0].identity;
}

async function search(q: string, headers?: Record<string, string>) {
  return app.inject({ method: "GET", url: `/api/search?q=${encodeURIComponent(q)}`, headers });
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-search-meta-"));
  ctx = await createContext(loadConfig({ ...base, sqlitePath: join(dir, "meta.db"), identitySecret: SECRET }));
  app = await buildServer(ctx);
  await app.ready();
  const cat = await ctx.repo.createCategory({ title: "埋点测试" });
  const site = await ctx.repo.createSite({ url: "https://meta-a.example.com", title: "埋点站点 A", categoryId: cat.id });
  siteId = site.id;
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("search 事件 meta：F1–F4 与会话键 F6", () => {
  it("F1–F4：命中数 / 耗时 / 通道 / 规划器与响应一致", async () => {
    const res = await search("埋点站点 A 测试词");
    expect(res.statusCode).toBe(200);
    const body = res.json() as { hits: unknown[]; tookMs: number; channelsUsed: string[]; planner?: string };
    expect(body.hits.length).toBeGreaterThan(0);
    const meta = await latestMeta("search");
    expect(meta).not.toBe("MISSING");
    expect(meta).not.toBeNull();
    // F1：命中数就是响应返回的命中数
    expect(meta!.resultCount).toBe(body.hits.length);
    // F2：服务端耗时，数值且 ≥ 0
    expect(typeof meta!.tookMs).toBe("number");
    expect(meta!.tookMs as number).toBeGreaterThanOrEqual(0);
    // F3：实际走过的通道，非空
    expect(Array.isArray(meta!.channelsUsed)).toBe(true);
    expect((meta!.channelsUsed as unknown[]).length).toBeGreaterThan(0);
    // F4：early-exit / full 二值，缺席即 "full"
    expect(["early-exit", "full"]).toContain(meta!.planner);
  });

  it("F6：带合法会话头，search 行 meta.sessionId 就是头的值", async () => {
    const res = await search("埋点站点 A 会话词", { "x-navhub-session-id": SESSION });
    expect(res.statusCode).toBe(200);
    const meta = await latestMeta("search");
    expect(meta).not.toBe("MISSING");
    expect(meta!.sessionId).toBe(SESSION);
  });

  it("F6：非法会话头按「没带」处理，搜索本身不受影响", async () => {
    const res = await search("埋点站点 A 脏头词", { "x-navhub-session-id": "带 空格/斜杠" });
    expect(res.statusCode).toBe(200);
    const meta = await latestMeta("search");
    expect(meta).not.toBe("MISSING");
    expect(meta!.sessionId).toBeUndefined();
  });

  it("F6 + 遥测闸门：关掉遥测的用户，行仍写、F1–F4 仍在，但无 sessionId、归属 NULL", async () => {
    await ctx.repo.updateUserSettings(USER, { telemetryEnabled: false });
    try {
      const res = await search("埋点站点 A 关遥测词", {
        ...signed(USER),
        "x-navhub-session-id": SESSION,
      });
      expect(res.statusCode).toBe(200);
      const meta = await latestMeta("search");
      expect(meta).not.toBe("MISSING");
      expect(meta!.resultCount).toBeGreaterThan(0);
      expect(meta!.sessionId).toBeUndefined();
      expect(await latestIdentity("search")).toBe(null);
    } finally {
      await ctx.repo.updateUserSettings(USER, { telemetryEnabled: true });
    }
  });
});

describe("click 事件 meta：F5 位置与 F6 会话键透传", () => {
  it("F5+F6：position 与 sessionId 一起进 click 行 meta", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/events",
      payload: { kind: "click", siteId, query: "埋点站点 A", position: 3, sessionId: SESSION },
    });
    expect(res.statusCode).toBe(200);
    const meta = await latestMeta("click");
    expect(meta).not.toBe("MISSING");
    expect(meta!.position).toBe(3);
    expect(meta!.sessionId).toBe(SESSION);
  });

  it("F6 + 遥测闸门：关掉遥测的用户，click 行有 position 但无 sessionId", async () => {
    await ctx.repo.updateUserSettings(USER, { telemetryEnabled: false });
    try {
      const res = await app.inject({
        method: "POST",
        url: "/api/events",
        headers: signed(USER),
        payload: { kind: "click", siteId, query: "埋点站点 A", position: 1, sessionId: SESSION },
      });
      expect(res.statusCode).toBe(200);
      const meta = await latestMeta("click");
      expect(meta).not.toBe("MISSING");
      expect(meta!.position).toBe(1);
      expect(meta!.sessionId).toBeUndefined();
    } finally {
      await ctx.repo.updateUserSettings(USER, { telemetryEnabled: true });
    }
  });
});
