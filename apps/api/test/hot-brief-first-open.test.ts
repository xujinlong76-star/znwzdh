/**
 * 热榜/简报首开可用守卫（58q8 巡检 ①③④ 的 API 侧）：
 *
 * ③ 站内热度榜组装去重：同名同主机的历史重复行（Codeium/Devin 各两次）
 *    在 /api/rank/trending 组装层合并，只保留热度最高的一条，
 *    且去重后仍凑满 limit（组装层多取再截断，不因去重缩水）。
 * ② 简报热榜精选与全网热榜同口径：hotPicks 必须透传 hotLabel，
 *    同一条目在「精选」与「全网热榜」两处展示的热度信息一致。
 * ④ 简报请求路径不等慢模型：开场白生成有请求级时限，模型挂住时
 *    快速回落模板开场白并落库，首访不被 60s 模型预算拖到 web 超时。
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import {
  REQUEST_OPENING_DEADLINE_MS,
  briefDateKey,
  generateDailyBrief,
  getOrGenerateTodayBrief,
} from "../src/brief/brief.ts";

const here = dirname(fileURLToPath(import.meta.url));
void here;

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-hot-first-"));
  ctx = await createContext(loadConfig({ mode: "lite", sqlitePath: join(dir, "api.db"), corsOrigins: ["*"] }));
  app = await buildServer(ctx);
  await app.ready();

  const cat = await ctx.repo.createCategory({ title: "AI 工具", slug: "hot-first-ai" });
  // 同名同主机不同路径：入库去重键不同（路径不同），历史重复行就是这样漏进来的
  await ctx.repo.createSite({ url: "https://codeium.example.com/", title: "Codeium", tags: ["AI"], categoryId: cat.id });
  await ctx.repo.createSite({ url: "https://codeium.example.com/windsurf", title: "Codeium", tags: ["AI"], categoryId: cat.id });
  await ctx.repo.createSite({ url: "https://devin.example.com/", title: "Devin", tags: ["AI"], categoryId: cat.id });
  await ctx.repo.createSite({ url: "https://devin.example.com/pricing", title: "Devin", tags: ["AI"], categoryId: cat.id });
  await ctx.repo.createSite({ url: "https://other.example.com/", title: "别的站", tags: ["AI"], categoryId: cat.id });

  // 给两条 Codeium 行不同的热度：组装去重应保留热度高（排序靠前）的那条
  const sites = await ctx.repo.listSites({ limit: 50 });
  const codeium = sites.filter((s) => s.title === "Codeium");
  expect(codeium.length).toBe(2);
  await ctx.repo.run("UPDATE sites SET trend_score = ? WHERE id = ?", [9, codeium[0]!.id]);
  await ctx.repo.run("UPDATE sites SET trend_score = ? WHERE id = ?", [5, codeium[1]!.id]);

  // 热榜缓存种子：微博一条带 hotLabel，简报精选必须原样透传
  await ctx.repo.replaceHotlistSource(
    "weibo",
    [{ rank: 1, title: "测试热搜条目", url: "https://s.weibo.com/weibo?q=x", hotValue: 1234567, hotLabel: "沸", summary: null }],
    Date.now(),
  );
});

afterAll(async () => {
  if (app) await app.close();
  if (ctx) await ctx.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("站内热度榜组装去重（③）", () => {
  it("/api/rank/trending：同名同主机只出现一次，保留热度最高行", async () => {
    const res = await app.inject({ method: "GET", url: "/api/rank/trending?limit=30" });
    expect(res.statusCode).toBe(200);
    const hits = res.json().hits as Array<{ site: { id: string; title: string }; trend: { trendScore: number } }>;
    const titles = hits.map((h) => h.site.title);
    expect(titles.filter((t) => t === "Codeium").length).toBe(1);
    expect(titles.filter((t) => t === "Devin").length).toBe(1);
    const kept = hits.find((h) => h.site.title === "Codeium");
    expect(kept?.trend.trendScore).toBe(9);
  });

  it("去重后仍凑满 limit（多取再截断，不缩水）", async () => {
    const res = await app.inject({ method: "GET", url: "/api/rank/trending?limit=3" });
    const hits = res.json().hits as Array<{ site: { title: string } }>;
    expect(hits.length).toBe(3);
    expect(new Set(hits.map((h) => h.site.title)).size).toBe(3);
  });
});

describe("简报热度口径与全网热榜一致（②）", () => {
  it("hotPicks 透传 hotLabel（与 /api/hotlist 同一条目同展示）", async () => {
    const brief = await generateDailyBrief(ctx, {
      now: new Date(Date.now() - 5 * 86_400_000),
      openingCaller: async () => null,
    });
    const pick = brief.payload.hotPicks.find((p) => p.source === "weibo");
    expect(pick?.hotValue).toBe(1234567);
    expect(pick?.hotLabel).toBe("沸");
  });
});

describe("热榜空缓存首访自愈（①）", () => {
  it("缓存全空时 GET /api/hotlist 后台入队 hotlist_refresh，且如实下发 empty", async () => {
    await ctx.repo.run("DELETE FROM hotlist_entries");
    await ctx.repo.run("DELETE FROM jobs WHERE kind = 'hotlist_refresh'");
    const res = await app.inject({ method: "GET", url: "/api/hotlist" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.sources.every((s: { status: string }) => s.status === "empty")).toBe(true);
    const jobs = await ctx.repo.raw(
      "SELECT kind, status FROM jobs WHERE kind = 'hotlist_refresh'",
    );
    expect(jobs.length).toBe(1);
    expect(String(jobs[0]?.status)).toBe("pending");
    // 恢复种子，供后续用例使用
    await ctx.repo.replaceHotlistSource(
      "weibo",
      [{ rank: 1, title: "测试热搜条目", url: "https://s.weibo.com/weibo?q=x", hotValue: 1234567, hotLabel: "沸", summary: null }],
      Date.now(),
    );
  });

  it("空缓存时入队失败不阻断读路径：仍 200 下发 empty（排期任务会按小时补抓）", async () => {
    await ctx.repo.run("DELETE FROM hotlist_entries");
    const spy = vi
      .spyOn(ctx.repo, "enqueueJobIfAbsent")
      .mockRejectedValueOnce(new Error("jobs 表暂时不可写"));
    try {
      const res = await app.inject({ method: "GET", url: "/api/hotlist" });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.ok).toBe(true);
      expect(body.sources.every((s: { status: string }) => s.status === "empty")).toBe(true);
      expect(spy).toHaveBeenCalledWith("hotlist_refresh", { trigger: "hotlist-empty-cache" });
    } finally {
      spy.mockRestore();
    }
    // 恢复种子，供后续用例使用
    await ctx.repo.replaceHotlistSource(
      "weibo",
      [{ rank: 1, title: "测试热搜条目", url: "https://s.weibo.com/weibo?q=x", hotValue: 1234567, hotLabel: "沸", summary: null }],
      Date.now(),
    );
  });
});

describe("简报请求路径不等慢模型（④）", () => {
  it("请求级开场白时限远小于 web 侧 hubGet 的 10s 超时", () => {
    expect(REQUEST_OPENING_DEADLINE_MS).toBeGreaterThan(0);
    expect(REQUEST_OPENING_DEADLINE_MS).toBeLessThan(10_000);
  });

  it("开场白生成挂住时按时限回落模板并落库，不拖住首访", async () => {
    const started = Date.now();
    const brief = await generateDailyBrief(ctx, {
      now: new Date(Date.now() - 6 * 86_400_000),
      openingDeadlineMs: 50,
      openingCaller: () => new Promise<string | null>(() => {}),
    });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(brief.openingMode).toBe("template");
    const stored = await ctx.repo.getDailyBrief(brief.date);
    expect(stored?.opening).toBe(brief.opening);
  });

  it("getOrGenerateTodayBrief 首访即生成可用简报（不依赖任务先跑）", async () => {
    const today = briefDateKey(Date.now());
    await ctx.repo.run("DELETE FROM daily_briefs WHERE date = ?", [today]);
    const brief = await getOrGenerateTodayBrief(ctx, {
      openingDeadlineMs: 50,
      openingCaller: () => new Promise<string | null>(() => {}),
    });
    expect(brief.date).toBe(today);
    expect(brief.openingMode).toBe("template");
    expect(brief.payload.hotPicks.length).toBeGreaterThan(0);
  });
});
