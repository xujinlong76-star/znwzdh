/**
 * W315 · GET /api/brief/history 契约测试（SPEC-brief-history-contract-2026-12-02）。
 *
 * 覆盖：AC-D1 按天取原值 / AC-D2 源码不查 hotlist_entries（锚函数体防误伤）/
 * AC-S1 空表 200 days:[] / AC-S3 DB 故障 500 不降级空数组 /
 * 分页边界（limit>60→60、beforeDate 严格早于、hasMore=limit+1 判定）。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

const brief = (date: string) => ({
  date,
  generatedAt: Date.parse(date + "T00:00:00Z"),
  opening: "开场白-" + date,
  openingMode: "template" as const,
  payload: JSON.stringify({
    date,
    hotPicks: [{ source: "weibo", title: "热点-" + date, url: "https://h.test", rank: 1 }],
    newSitesScope: "today" as const,
    newSites: [{ id: "n-" + date, title: "新站-" + date, url: "https://n.test", addedOn: date }],
  }),
});

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-brief-history-"));
  ctx = await createContext(loadConfig({
    mode: "lite", sqlitePath: join(dir, "history.db"), corsOrigins: ["*"],
  }));
  app = await buildServer(ctx);
  await app.ready();
  // 3 天数据（非连续，验证按 date 原值下发）
  for (const d of ["2026-12-01", "2026-12-02", "2026-12-03"]) {
    await ctx.repo.upsertDailyBrief(brief(d));
  }
});

afterAll(async () => {
  if (app) await app.close();
  if (ctx) await ctx.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("AC-D1 历史按 date 倒序、取 daily_briefs.date 原值", () => {
  it("默认返回 3 天，date 精确等于插入值，按倒序", async () => {
    const res = await app.inject({ method: "GET", url: "/api/brief/history" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.days.map((d: { date: string }) => d.date)).toEqual(["2026-12-03", "2026-12-02", "2026-12-01"]);
    expect(body.days[0].opening).toBe("开场白-2026-12-03");
    expect(body.days[0].newSites[0].title).toBe("新站-2026-12-03");
    expect(body.days[0].hotPicks[0].title).toBe("热点-2026-12-03");
  });
});

describe("AC-D2 源码级禁令：不查 hotlist_entries（锚函数体防误伤）", () => {
  it("listDailyBriefs 函数体内无 FROM hotlist_entries", async () => {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const apiTestDir = dirname(fileURLToPath(import.meta.url));
    // apps/api/test → 仓库根 → packages/store/src/repository/hotlist.ts
    const repoFile = resolve(apiTestDir, "..", "..", "..", "packages", "store", "src", "repository", "hotlist.ts");
    const src = readFileSync(repoFile, "utf8");
    const start = src.indexOf("export async function listDailyBriefs");
    expect(start).toBeGreaterThan(-1);
    const nextFn = src.indexOf("export async function getLatestDailyBrief", start);
    const body = src.slice(start, nextFn > start ? nextFn : undefined);
    expect(body).not.toMatch(/FROM\s+hotlist_entries/i);
  });
});

describe("AC-S1 空态与分页边界", () => {
  it("空表（指定极早日期之前）→ 200 {days:[],hasMore:false}", async () => {
    const res = await app.inject({ method: "GET", url: "/api/brief/history?beforeDate=2000-01-01" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, days: [], hasMore: false });
  });

  it("beforeDate 严格早于：不含当日，只返回更早的", async () => {
    const res = await app.inject({ method: "GET", url: "/api/brief/history?beforeDate=2026-12-03" });
    const body = res.json();
    expect(body.days.map((d: { date: string }) => d.date)).toEqual(["2026-12-02", "2026-12-01"]);
  });

  it("limit>60 截断为 60（不报错），hasMore=limit+1 判定", async () => {
    const res = await app.inject({ method: "GET", url: "/api/brief/history?limit=999" });
    expect(res.statusCode).toBe(200);
    expect(res.json().days.length).toBeLessThanOrEqual(60);
    // 3 天数据取 limit+1=61 条，只有 3 条 → hasMore=false
    expect(res.json().hasMore).toBe(false);
    const small = await app.inject({ method: "GET", url: "/api/brief/history?limit=2" });
    expect(small.json().days).toHaveLength(2);
    expect(small.json().hasMore).toBe(true); // 取到 3>2 条
  });

  it("beforeDate 格式非法 → 400（badRequest 包络）", async () => {
    const res = await app.inject({ method: "GET", url: "/api/brief/history?beforeDate=2026/12/01" });
    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(body.code).toBe("BAD_REQUEST");
    expect(body.requestId).toBeTruthy();
  });
});

describe("AC-S3 DB 故障不降级为空数组", () => {
  it("repo.listDailyBriefs 抛错 → 非 200，且 body.days===undefined", async () => {
    const spy = vi.spyOn(ctx.repo, "listDailyBriefs").mockRejectedValue(new Error("DB down"));
    try {
      const res = await app.inject({ method: "GET", url: "/api/brief/history" });
      expect(res.statusCode).toBeGreaterThanOrEqual(500);
      expect(res.json().days).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });
});
