/**
 * 搜索历史记录的本机开关（P1-⑧ 根子修复）。
 *
 * 根子：匿名用户的 searchHistoryEnabled 只存 localStorage（use-me-settings.ts
 * 匿名路径只写本机），服务端 getUserSettings 无行时永远返回默认值 true
 * （settings.ts:178），于是匿名用户关掉开关后服务端仍会记录——开关是摆设。
 *
 * 修复：搜索请求里带上本机开关（GET query "0"/"1"，POST body 布尔），
 * 服务端与云端设置取 AND：任一关都不记录。请求里的值只能关、不能替云端开。
 *
 * 断言全部落在「可观察行为」上：发请求 → 查 search_history 表看行数。
 * 「无服务端设置行」的身份即匿名用户的建模（服务端只按 identity 查行，
 * 不按身份格式区分匿名/登录；生产里匿名身份由 hub 代理签名，见 shared.ts）。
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
const ANON = "anon-flag-1";
const ANON2 = "anon-flag-2";
const USER = "github:u-flag-user";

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

/** 某身份在 search_history 表里的行数 */
async function historyCount(identity: string): Promise<number> {
  const rows = (await ctx.repo.raw(
    "SELECT COUNT(*) AS c FROM search_history WHERE user_id = ?",
    [identity],
  )) as Array<{ c: number }>;
  return rows[0].c;
}

/** 某身份最新一条历史记录的 result_count（A3：应记总数 total 而非当页条数） */
async function latestResultCount(identity: string): Promise<number | null> {
  const rows = (await ctx.repo.raw(
    "SELECT result_count AS c FROM search_history WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 1",
    [identity],
  )) as Array<{ c: number }>;
  return rows.length > 0 ? rows[0]!.c : null;
}

async function search(
  q: string,
  identity: string,
  extraQuery = "",
  method: "GET" | "POST" = "GET",
  payload?: Record<string, unknown>,
) {
  if (method === "POST") {
    return app.inject({
      method: "POST",
      url: "/api/search",
      headers: signed(identity),
      payload: { q, ...(payload ?? {}) },
    });
  }
  return app.inject({
    method: "GET",
    url: `/api/search?q=${encodeURIComponent(q)}${extraQuery}`,
    headers: signed(identity),
  });
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-search-history-flag-"));
  ctx = await createContext(loadConfig({ ...base, sqlitePath: join(dir, "flag.db"), identitySecret: SECRET }));
  app = await buildServer(ctx);
  await app.ready();
  const cat = await ctx.repo.createCategory({ title: "旗标测试" });
  await ctx.repo.createSite({ url: "https://flag-a.example.com", title: "旗标测试站", categoryId: cat.id });
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("本机搜索历史开关随请求带上", () => {
  it("匿名、不带开关：默认记录（默认值 true 不变）", async () => {
    const res = await search("旗标默认词", ANON);
    expect(res.statusCode).toBe(200);
    expect(await historyCount(ANON)).toBe(1);
  });

  it("匿名、开关关（GET query 0）：不记录", async () => {
    const res = await search("旗标关词", ANON2, "&searchHistoryEnabled=0");
    expect(res.statusCode).toBe(200);
    expect(await historyCount(ANON2)).toBe(0);
  });

  it("匿名、开关开（GET query 1）：记录", async () => {
    const res = await search("旗标开词", ANON2, "&searchHistoryEnabled=1");
    expect(res.statusCode).toBe(200);
    expect(await historyCount(ANON2)).toBe(1);
  });

  it("匿名、开关关（POST body false）：不记录", async () => {
    const res = await search("旗标 POST 关词", ANON2, "", "POST", { searchHistoryEnabled: false });
    expect(res.statusCode).toBe(200);
    // ANON2 只有上一条开词的 1 行，POST 关词不应再加行
    expect(await historyCount(ANON2)).toBe(1);
  });

  it("云端关 + 请求开：不记录（请求只能关、不能替云端开）", async () => {
    await ctx.repo.updateUserSettings(USER, { searchHistoryEnabled: false });
    try {
      const res = await search("旗标云端关词", USER, "&searchHistoryEnabled=1");
      expect(res.statusCode).toBe(200);
      expect(await historyCount(USER)).toBe(0);
    } finally {
      await ctx.repo.updateUserSettings(USER, { searchHistoryEnabled: true });
    }
  });

  it("云端开 + 请求关：不记录", async () => {
    const res = await search("旗标云端开请求关词", USER, "&searchHistoryEnabled=0");
    expect(res.statusCode).toBe(200);
    expect(await historyCount(USER)).toBe(0);
  });

  it("云端关 + 不带开关：不记录（既有行为不变）", async () => {
    await ctx.repo.updateUserSettings(USER, { searchHistoryEnabled: false });
    try {
      const res = await search("旗标云端关无开关词", USER);
      expect(res.statusCode).toBe(200);
      expect(await historyCount(USER)).toBe(0);
    } finally {
      await ctx.repo.updateUserSettings(USER, { searchHistoryEnabled: true });
    }
  });

  it("开关只影响记录，不影响检索本身", async () => {
    const res = await search("旗标", ANON2, "&searchHistoryEnabled=0");
    expect(res.statusCode).toBe(200);
    expect((res.json() as { hits: unknown[] }).hits.length).toBeGreaterThan(0);
  });

  it("历史记录记的是总数 total 而非当页条数（A3）", async () => {
    // 走查：/me/history 每条错写「12 条结果」——浮层 limit=12 时
    // hits.length 恒为 12。limit=2、匹配 3 条时，入库的应是 total=3。
    const cat = await ctx.repo.createCategory({ title: "计数回归分类" });
    for (const key of ["甲", "乙", "丙"]) {
      await ctx.repo.createSite({
        url: `https://count-regression.example.com/${key}`,
        title: `计数回归工具${key}`,
        categoryId: cat.id,
      });
    }
    const res = await search("计数回归", "anon-count-1", "&limit=2");
    expect(res.statusCode).toBe(200);
    expect((res.json() as { total?: number }).total).toBe(3);
    expect((res.json() as { hits: unknown[] }).hits.length).toBe(2);
    expect(await latestResultCount("anon-count-1")).toBe(3);
  });
});
