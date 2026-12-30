import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { signIdentity } from "../src/identity-signature.ts";
import {
  aggregateSearchTelemetry,
  buildSearchTelemetryMeta,
  hashDailyUv,
} from "../src/search-telemetry.ts";

const SECRET = "test-secret-please-rotate-telemetry";
const USER = "github:u-search-telemetry";
const TEST_IP = "203.0.113.42";
const TEST_IP_2 = "203.0.113.99";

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

const signed = (identity: string) => ({
  "x-navhub-user-id": identity,
  "x-navhub-identity-signature": signIdentity(SECRET, identity),
});

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-search-telemetry-"));
  ctx = await createContext(
    loadConfig({
      ...base,
      sqlitePath: join(dir, "telemetry.db"),
      identitySecret: SECRET,
      identitySignatureStrict: false,
    }),
  );
  app = await buildServer(ctx);
  await app.ready();
  const cat = await ctx.repo.createCategory({ title: "量测测试分类" });
  await ctx.repo.createSite({
    url: "https://telemetry-alpha.example.com",
    title: "量测 Alpha",
    description: "用于验证搜索量测聚合与日盐哈希 UV",
    categoryId: cat.id,
  });
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("日盐 UV 哈希与隐私白名单（纯函数）", () => {
  it("同日同访客稳定、同日不同访客不同、跨日盐轮换不可关联", () => {
    const h1 = hashDailyUv("2026-12-30", TEST_IP, SECRET);
    const h1Repeat = hashDailyUv("2026-12-30", TEST_IP, SECRET);
    const h2 = hashDailyUv("2026-12-30", TEST_IP_2, SECRET);
    const hNextDay = hashDailyUv("2026-12-31", TEST_IP, SECRET);

    expect(h1).toMatch(/^[0-9a-f]{24}$/);
    expect(h1).toBe(h1Repeat);
    expect(h1).not.toBe(h2);
    expect(h1).not.toBe(hNextDay);
    expect(h1).not.toContain(TEST_IP);
  });

  it("buildSearchTelemetryMeta 严格白名单，绝不携带 IP 或非法哈希", () => {
    const meta = buildSearchTelemetryMeta({
      dayKey: "2026-12-30",
      uvHash: "not-a-valid-hash",
      zeroResult: false,
    });
    expect(meta).toEqual({ uvDay: "2026-12-30", zeroResult: false });
    expect("ip" in meta).toBe(false);
    expect("uvHash" in meta).toBe(false);
  });

  it("aggregateSearchTelemetry 按日去重 UV 并正确计算零结果率", () => {
    const now = Date.UTC(2026, 11, 30, 12, 0, 0);
    const yesterday = now - 86_400_000;
    const hA = "a".repeat(24);
    const hB = "b".repeat(24);
    const summary = aggregateSearchTelemetry(
      [
        { kind: "search", query: "GitHub", meta: JSON.stringify({ uvDay: "2026-12-30", uvHash: hA }), created_at: now },
        { kind: "search", query: "github", meta: JSON.stringify({ uvDay: "2026-12-30", uvHash: hA }), created_at: now },
        { kind: "search", query: "无结果词", meta: JSON.stringify({ uvDay: "2026-12-30", uvHash: hB }), created_at: now },
        { kind: "zero_result", query: "无结果词", meta: JSON.stringify({ uvDay: "2026-12-30", uvHash: hB }), created_at: now },
        { kind: "search", query: "GitHub", meta: JSON.stringify({ uvDay: "2026-12-29", uvHash: hA }), created_at: yesterday },
      ],
      { days: 2, limit: 10, nowMs: now },
    );
    expect(summary.totalSearches).toBe(4);
    expect(summary.zeroResultCount).toBe(1);
    expect(summary.zeroResultRate).toBe(0.25);
    expect(summary.uvCount).toBe(3); // 12-29: 1 + 12-30: 2 (daily-sum)
    expect(summary.topQueries[0]).toEqual({ query: "GitHub", count: 3, uv: 2 });
    expect(summary.topZeroResults[0]).toMatchObject({ query: "无结果词", count: 1, uv: 1 });
    expect(JSON.stringify(summary)).not.toContain(hA);
    expect(JSON.stringify(summary)).not.toContain(hB);
  });
});

describe("GET /api/telemetry/search/summary 端到端隐私与聚合", () => {
  it("记录真实搜索与零结果、生成日盐 UV 哈希、库与响应均零 IP 明细且不暴露哈希/身份", async () => {
    const r1 = await app.inject({
      method: "GET",
      url: "/api/search?q=" + encodeURIComponent("量测 Alpha"),
      remoteAddress: TEST_IP,
    });
    expect(r1.statusCode).toBe(200);
    const r2 = await app.inject({
      method: "GET",
      url: "/api/search?q=" + encodeURIComponent("量测 Alpha"),
      remoteAddress: TEST_IP,
    });
    expect(r2.statusCode).toBe(200);
    const r3 = await app.inject({
      method: "GET",
      url: "/api/search?q=" + encodeURIComponent("zzz-不存在量测词"),
      remoteAddress: TEST_IP_2,
    });
    expect(r3.statusCode).toBe(200);
    expect((r3.json() as { hits: unknown[] }).hits).toHaveLength(0);

    // 探针请求 record=0 不得计入聚合与 UV
    const rProbe = await app.inject({
      method: "GET",
      url: "/api/search?q=" + encodeURIComponent("zzz-探针不记账") + "&record=0",
      remoteAddress: "198.51.100.77",
    });
    expect(rProbe.statusCode).toBe(200);

    // SQLite 原始表内不得存在任何明文 IP
    const rows = (await ctx.repo.raw(
      "SELECT kind, query, meta, identity FROM events WHERE kind IN ('search', 'zero_result')",
    )) as Array<{ kind: string; query: string | null; meta: string | null; identity: string | null }>;
    const rawDump = JSON.stringify(rows);
    expect(rawDump).not.toContain(TEST_IP);
    expect(rawDump).not.toContain(TEST_IP_2);
    expect(rawDump).not.toContain("198.51.100.77");
    expect(rawDump).not.toContain("zzz-探针不记账");

    // 聚合端点响应：总量 3 / 零结果 1 / UV 2，且绝不泄露哈希或身份或 IP
    const res = await app.inject({ method: "GET", url: "/api/telemetry/search/summary?days=7&limit=10" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.totalSearches).toBe(3);
    expect(body.zeroResultCount).toBe(1);
    expect(body.zeroResultRate).toBe(0.3333);
    expect(body.uvCount).toBe(2);
    expect(body.uvCoveredSearches).toBe(3);
    expect(body.topZeroResults[0]).toMatchObject({ query: "zzz-不存在量测词", count: 1, uv: 1 });
    expect(body.privacy).toEqual({
      uvMethod: "daily-salted-hmac-sha256",
      uvScope: "daily-sum",
      storesIp: false,
      exposesHashes: false,
      exposesIdentity: false,
    });
    const text = res.body;
    expect(text).not.toContain(TEST_IP);
    expect(text).not.toContain(TEST_IP_2);
    expect(text).not.toMatch(/[0-9a-f]{24}/);
  });

  it("关闭遥测的用户不写入 uvHash 也不留 identity", async () => {
    await ctx.repo.updateUserSettings(USER, { telemetryEnabled: false });
    try {
      const r = await app.inject({
        method: "GET",
        url: "/api/search?q=" + encodeURIComponent("隐私退订查询"),
        headers: signed(USER),
        remoteAddress: "198.51.100.55",
      });
      expect(r.statusCode).toBe(200);
      const rows = (await ctx.repo.raw(
        "SELECT identity, meta FROM events WHERE kind = 'search' AND query = ?",
        ["隐私退订查询"],
      )) as Array<{ identity: string | null; meta: string | null }>;
      expect(rows).toHaveLength(1);
      expect(rows[0].identity).toBeNull();
      const meta = rows[0].meta ? JSON.parse(rows[0].meta) : {};
      expect(meta.uvHash).toBeUndefined();
      expect(JSON.stringify(meta)).not.toContain("198.51.100.55");
    } finally {
      await ctx.repo.updateUserSettings(USER, { telemetryEnabled: true });
    }
  });
});
