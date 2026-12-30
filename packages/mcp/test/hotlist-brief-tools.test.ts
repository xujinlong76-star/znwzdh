/**
 * W298：MCP 两个新增只读工具的行为测试（get_hotlist / get_today_brief）。
 *
 * 为什么这两个工具：现有 search_sites / get_trending 已覆盖「站点检索」与
 * 「站点热度榜」，但全网热榜流（GET /api/hotlist）与每日简报（GET /api/brief/today）
 * 两个 REST 数据源此前没有 MCP 只读口。两工具纯读仓储，不触发任何写/生成。
 *
 * 覆盖：正常读取 / 空结果降级 / 指定来源过滤 / 指定日无简报 fail /
 * 当天未生成回退最近一份且 isToday=false+degraded / 只读身份也被拒（scope 守卫）。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, loadConfig, type AppContext } from "@navhub/api";
import { catalogHandlers } from "../src/handlers/catalog.ts";
import type { ToolContext } from "../src/tools.ts";

let dir: string;
let ctx: AppContext;
let tc: ToolContext;
const deps = () => ({ ctx, indexSite: async () => {}, withIdempotency: async () => {} });
const data = (res: { content: Array<{ text: string }> }) => JSON.parse(res.content[0].text);

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-mcp-hotlist-brief-"));
  ctx = await createContext(loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "mcp.db"),
    embedding: { model: "m", endpoint: "https://hf-mirror.com", dtype: "q8", cacheDir: join(dir, "models"), dim: 512, enabled: false },
    llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
    fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
    corsOrigins: ["*"],
  }));
  tc = { actor: "test", scopes: ["read"], has: (s) => s === "read" };
});

afterAll(async () => {
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("MCP get_hotlist（全网热榜，纯读）", () => {
  it("空库 → sources=[] 且 degraded=true（降级，不编造）", async () => {
    const res = await catalogHandlers.get_hotlist(deps(), {}, tc);
    expect(res.isError).toBeFalsy();
    const body = data(res);
    expect(body.sources).toEqual([]);
    expect(body.degraded).toBe(true);
  });

  it("有数据与状态后按源读取，limit 生效，正常态 degraded=false", async () => {
    await ctx.repo.run("INSERT INTO hotlist_sources (source,status,last_ok_at,last_attempt_at,last_error,item_count) VALUES (?,?,?,?,?,?)",
      ["test-source", "ok", Date.now(), Date.now(), null, 2]);
    const now = Date.now();
    for (const rank of [1, 2]) {
      await ctx.repo.run("INSERT INTO hotlist_entries (source,rank,title,url,hot_value,hot_label,fetched_at) VALUES (?,?,?,?,?,?,?)",
        ["test-source", rank, `热榜${rank}`, `https://hot${rank}.test`, rank, null, now]);
    }
    const res = await catalogHandlers.get_hotlist(deps(), { limit: 1 }, tc);
    expect(res.isError).toBeFalsy();
    const body = data(res);
    expect(body.degraded).toBe(false);
    expect(body.sources).toHaveLength(1);
    expect(body.sources[0].id).toBe("test-source");
    expect(body.sources[0].status).toBe("ok");
    expect(body.sources[0].items).toHaveLength(1); // limit=1 生效
    expect(body.sources[0].items[0].title).toBe("热榜1");
  });

  it("按 source 过滤：不存在的来源 → 空结果降级", async () => {
    const res = await catalogHandlers.get_hotlist(deps(), { source: "no-such-source" }, tc);
    const body = data(res);
    expect(body.sources).toEqual([]);
    expect(body.degraded).toBe(true);
  });
});

describe("MCP get_today_brief（简报，纯读不生成）", () => {
  it("指定日无简报 → fail（对齐 REST notFound，不触发生成）", async () => {
    const res = await catalogHandlers.get_today_brief(deps(), { date: "2000-01-01" }, tc);
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("还没有简报");
  });

  it("当天未生成但有历史 → 回退最近一份，isToday=false + degraded=true", async () => {
    await ctx.repo.upsertDailyBrief({
      date: "2000-01-02", generatedAt: 946800000000, opening: "历史版", openingMode: "template",
      payload: JSON.stringify({ date: "2000-01-02", hotPicks: [], newSitesScope: "recent", newSites: [] }),
    });
    const res = await catalogHandlers.get_today_brief(deps(), {}, tc);
    expect(res.isError).toBeFalsy();
    const body = data(res);
    expect(body.date).toBe("2000-01-02");
    expect(body.isToday).toBe(false);
    expect(body.degraded).toBe(true);
    expect(body.opening).toBe("历史版");
  });

  it("指定日命中 → 直读该日，degraded=false", async () => {
    const res = await catalogHandlers.get_today_brief(deps(), { date: "2000-01-02" }, tc);
    const body = data(res);
    expect(body.date).toBe("2000-01-02");
    expect(body.degraded).toBe(false);
    expect(Array.isArray(body.hotPicks)).toBe(true);
  });

  it("非法真实日期 → parse 期拒绝，不冒充无简报（与 REST isRealDateKey 同口径）", async () => {
    await expect(catalogHandlers.get_today_brief(deps(), { date: "2026-02-30" }, tc)).rejects.toThrow();
    await expect(catalogHandlers.get_today_brief(deps(), { date: "2023-02-29" }, tc)).rejects.toThrow();
  });

  it("闰日 2024-02-29 合法 → 走无简报 fail 而非参数拒绝", async () => {
    const res = await catalogHandlers.get_today_brief(deps(), { date: "2024-02-29" }, tc);
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("还没有简报");
  });

  it("无读权限身份 → McpAuthError（只读工具也走 scope 守卫）", async () => {
    const noRead = { actor: "x", scopes: [], has: () => false };
    await expect(catalogHandlers.get_today_brief(deps(), {}, noRead)).rejects.toThrow(/read/);
  });
});
