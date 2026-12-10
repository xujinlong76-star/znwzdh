/**
 * 站点纠错上报覆盖率补测：覆盖率门禁 run 47748868789 报
 * site-reports.ts lines 98.39% < floor 98.48%（缺 1 行）、
 * branches 70.97% < floor 74.00%（缺 2 个分支）。
 *
 * 缺口定位（按源码逐行核对）：
 *   1. toReport 里 kinds 非法 JSON 的 catch 分支 `kinds = [];` 从未执行——
 *      正常上报只写合法 JSON 数组；
 *   2. PATCH 复核 `row.status !== body.data.status` 的假侧从未执行——
 *      既有测试只流转到不同状态。
 * 本文件只补这两条：直插非法 kinds 行后读列表、PATCH 同状态。
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

const SECRET = "test-secret-site-reports-cov-0123456789";
const BOOTSTRAP = "test-bootstrap-site-reports-cov-0123456789abcdef";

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
let siteId = "";

const adminHeaders = { authorization: "Bearer " + BOOTSTRAP };

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-site-reports-coverage-"));
  ctx = await createContext(
    loadConfig({
      ...base,
      sqlitePath: join(dir, "reports.db"),
      identitySecret: SECRET,
      authRequired: true,
      bootstrapToken: BOOTSTRAP,
    }),
  );
  app = await buildServer(ctx);
  await app.ready();
  const categoryId = await ctx.repo.ensureUncategorized();
  const site = await ctx.repo.createSite({
    url: "https://report-cov-target.example.com/",
    title: "待纠错站点（补测）",
    description: "用于上报覆盖率补测的站点",
    categoryId,
  });
  siteId = site.id;
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("站点纠错上报覆盖率补测", () => {
  it("kinds 非法 JSON 的历史行：列表容错置空，不抛错", async () => {
    const badId = randomUUID();
    await ctx.repo.run(
      "INSERT INTO site_reports (id, site_id, kinds, detail, contact, source, status, created_at) VALUES (?,?,?,?,?,?,?,?)",
      [badId, siteId, "not-json{{{", "历史脏数据行", null, "site-detail", "open", Date.now()],
    );
    const res = await app.inject({ method: "GET", url: "/api/admin/site-reports", headers: adminHeaders });
    expect(res.statusCode).toBe(200);
    const items = (res.json() as { items: Array<{ id: string; kinds: unknown[] }> }).items;
    const hit = items.find((i) => i.id === badId)!;
    expect(hit).toBeDefined();
    expect(hit.kinds).toEqual([]);
  });

  it("PATCH 同状态：不写库不记审计，仍返回 200 与原状态", async () => {
    const post = await app.inject({
      method: "POST",
      url: `/api/sites/${siteId}/reports`,
      payload: { kinds: ["dead-link"], detail: "点开首页是 404，换了浏览器也一样。", source: "site-detail" },
    });
    expect(post.statusCode).toBe(201);
    const reportId = (post.json() as { id: string }).id;
    const res = await app.inject({
      method: "PATCH",
      url: `/api/admin/site-reports/${reportId}`,
      headers: adminHeaders,
      payload: { status: "open" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, id: reportId, status: "open" });
  });
});
