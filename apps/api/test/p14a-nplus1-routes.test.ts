import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

/**
 * P1-4A 路由层 N+1 查询计数验收（真实接口路径）：
 *  - GET /api/admin/site-reports 50 行：站点摘要只走一条 IN 查询
 *    （旧实现逐行 getSite → 51+ 查询；现 count+list+摘要 ≤3 条业务查询）。
 *  - POST /api/admin/link-health/visibility 30 站：UPDATE sites 恰 1 条。
 *  - GET /api/workspaces：user_workspace_blobs 查询不随空间数增长。
 * 计数法：包装 ctx.repo.raw/run 记录 SQL 文本，按目标表/形态断言。
 */
const BOOTSTRAP = "test-bootstrap-p14a-0123456789abcdef0123";

const base = {
  mode: "lite" as const,
  embedding: { model: "m", endpoint: "https://hf-mirror.com", dtype: "q8" as const, dim: 512, enabled: false },
  llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 3000 },
  fetch: { timeoutMs: 1000, maxBytes: 65536, maxRedirects: 1, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
  corsOrigins: ["*"],
};

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
const siteIds: string[] = [];

const sqlLog: string[] = [];
function startCounting() {
  sqlLog.length = 0;
  const repo = ctx.repo as unknown as {
    raw: (sql: string, params?: unknown[]) => Promise<unknown>;
    run: (sql: string, params?: unknown[]) => Promise<unknown>;
    __origRaw?: unknown;
    __origRun?: unknown;
  };
  if (!repo.__origRaw) {
    repo.__origRaw = repo.raw.bind(ctx.repo);
    repo.__origRun = repo.run.bind(ctx.repo);
    repo.raw = async (sql: string, params?: unknown[]) => {
      sqlLog.push(sql);
      return (repo.__origRaw as (s: string, p?: unknown[]) => Promise<unknown>)(sql, params);
    };
    repo.run = async (sql: string, params?: unknown[]) => {
      sqlLog.push(sql);
      return (repo.__origRun as (s: string, p?: unknown[]) => Promise<unknown>)(sql, params);
    };
  }
}
function stopCounting() {
  const repo = ctx.repo as unknown as { raw: unknown; run: unknown; __origRaw?: unknown; __origRun?: unknown };
  if (repo.__origRaw) {
    repo.raw = repo.__origRaw;
    repo.run = repo.__origRun;
    delete repo.__origRaw;
    delete repo.__origRun;
  }
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-p14a-"));
  ctx = await createContext(loadConfig({
    ...base,
    sqlitePath: join(dir, "test.db"),
    bootstrapToken: BOOTSTRAP,
  } as never));
  app = await buildServer(ctx);
  await app.ready();

  await ctx.repo.createCategory({ id: "root-p14a", title: "P14A" });
  for (let i = 0; i < 50; i++) {
    const site = await ctx.repo.createSite({
      title: `计数站${i}`,
      url: `https://count${i}.example.com/`,
      categoryId: "root-p14a",
      source: "test",
    });
    siteIds.push(site.id);
    await ctx.repo.run(
      "INSERT INTO site_reports (id, site_id, kinds, detail, contact, source, status, created_at) VALUES (?,?,?,?,?,?,?,?)",
      [`rep-${i}`, site.id, JSON.stringify(["dead_link"]), "链接打不开需要复核处理", null, "test", "open", Date.now() - i],
    );
  }
});

afterAll(async () => {
  stopCounting();
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("P1-4A 路由查询计数", () => {
  it("site-reports 列表 50 行：站点摘要 IN 查询恰 1 条，无逐行 getSite", async () => {
    startCounting();
    const res = await app.inject({
      method: "GET",
      url: "/api/admin/site-reports?status=all&limit=50",
      headers: { authorization: `Bearer ${BOOTSTRAP}` },
    });
    stopCounting();
    expect(res.statusCode).toBe(200);
    const body = res.json() as { items: Array<{ siteTitle: string | null; siteUrl: string | null }> };
    expect(body.items.length).toBe(50);
    expect(body.items[0].siteTitle).toBeTruthy();
    expect(body.items.every((i) => i.siteTitle && i.siteUrl)).toBe(true);

    const summaryQueries = sqlLog.filter((s) => s.includes("SELECT id, title, url FROM sites"));
    const perRowGetSite = sqlLog.filter((s) => s.includes("FROM sites s WHERE s.id = ?"));
    const reportQueries = sqlLog.filter((s) => s.includes("FROM site_reports"));
    expect(summaryQueries.length).toBe(1);
    expect(perRowGetSite.length).toBe(0);
    // count + list + 摘要 = 3 条业务查询（旧实现 2 + 50 = 52）
    expect(reportQueries.length + summaryQueries.length).toBeLessThanOrEqual(3);
  });

  it("link-health visibility 30 站：UPDATE sites 恰 1 条，结果逐行正确", async () => {
    startCounting();
    const res = await app.inject({
      method: "POST",
      url: "/api/admin/link-health/visibility",
      headers: { authorization: `Bearer ${BOOTSTRAP}` },
      payload: { siteIds: [...siteIds.slice(0, 30), "no-such-site"], visible: false },
    });
    stopCounting();
    expect(res.statusCode).toBe(200);
    const body = res.json() as { updated: number; results: Array<{ siteId: string; ok: boolean }> };
    expect(body.updated).toBe(30);
    expect(body.results.find((r) => r.siteId === "no-such-site")?.ok).toBe(false);

    const updates = sqlLog.filter((s) => s.startsWith("UPDATE sites SET enabled"));
    expect(updates.length).toBe(1);
    const row = (await ctx.repo.raw("SELECT enabled FROM sites WHERE id = ?", [siteIds[0]]))[0];
    expect(Number(row.enabled)).toBe(0);
  });

  it("workspaces 列表：blob 查询不随空间数增长（≤2）", async () => {
    startCounting();
    const res = await app.inject({ method: "GET", url: "/api/workspaces" });
    stopCounting();
    expect(res.statusCode).toBe(200);
    const blobQueries = sqlLog.filter((s) => s.includes("user_workspace_blobs"));
    expect(blobQueries.length).toBeLessThanOrEqual(2);
  });
});
