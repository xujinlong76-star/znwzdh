import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

/**
 * 安全审计 2026-12-16 线C：未发布内容可见性闸遗漏（C2-F4 同型收尾）。
 * collections?all=1 匿名读停用草稿；relations/graph/wayback/cluster
 * 匿名读 pending 站点。修复后匿名一律按不存在/过滤处理。
 */

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let pendingId = "";
let activeId = "";

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-sec-vis-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "sec.db"),
    authRequired: true,
    bootstrapToken: "sec-boot-secret-please-rotate-32",
    adminToken: "sec-admin-secret-please-rotate-32",
    identitySecret: "sec-identity-secret-please-rotate",
    embedding: { enabled: false },
  } as never);
  ctx = await createContext(config);
  app = await buildServer(ctx);
  await app.ready();

  await ctx.repo.createCategory({ id: "root-sec", title: "安全测试根" });
  await ctx.repo.createCategory({ id: "cat-sec", title: "安全测试类目", parentId: "root-sec" });
  const pending = await ctx.repo.createSite({
    url: "https://pending-sec.example.com/",
    title: "待审站点-SECRET",
    categoryId: "cat-sec",
    tags: ["sec"],
  } as never);
  pendingId = pending.id;
  await ctx.repo.updateSite(pendingId, { status: "pending" } as never);
  const active = await ctx.repo.createSite({
    url: "https://active-sec.example.com/",
    title: "已发布站点",
    categoryId: "cat-sec",
    tags: ["sec"],
  } as never);
  activeId = active.id;

  await ctx.repo.run(
    "INSERT INTO collections (id, slug, title, description, enabled, sort, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0, ?, ?)",
    ["col-draft-sec", "draft-sec", "停用草稿专题-SECRET", "草稿", Date.now(), Date.now()],
  );
});

afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("未发布可见性闸（2026-12-16）", () => {
  it("collections?all=1 匿名不返回停用草稿", async () => {
    const res = await app.inject({ method: "GET", url: "/api/collections?all=1" });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain("停用草稿专题-SECRET");
  });

  it("relations/graph/wayback 对 pending 站点匿名 404", async () => {
    for (const url of [
      `/api/sites/${pendingId}/relations`,
      `/api/sites/${pendingId}/graph`,
      `/api/sites/${pendingId}/wayback`,
    ]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode, url).toBe(404);
      expect(res.body).not.toContain("待审站点-SECRET");
    }
  });

  it("cluster siteIds 过滤 pending 站点", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/sites/cluster",
      payload: { siteIds: [pendingId, activeId], targetK: 1 },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain("待审站点-SECRET");
    expect(res.body).not.toContain("pending-sec.example.com");
  });

  it("已发布站点 relations 仍 200（不过度拦截）", async () => {
    const res = await app.inject({ method: "GET", url: `/api/sites/${activeId}/relations` });
    expect(res.statusCode).toBe(200);
  });
});
