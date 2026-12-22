/**
 * 插件六处路由 offset 无上界漏网（fixall 2026-12-22 11:47 周期，#844）。
 *
 * p1-market-browse 五处 + p3-versions-and-reviews 一处手写
 * `Math.max(0, parseInt(q.offset) || 0)` 无上界，绕过 shared.ts
 * parsePagination 的 100_000 钳制；仓储层 listPlugins/listPluginReviews
 * 同样只钳下界。offset=999999999999999999999（parseInt → 1e21）原样进
 * SQL OFFSET：PG bigint 溢出、SQLite REAL 绑参 datatype mismatch → 500。
 * 修复后六处统一 Math.min(100_000, …)，回显钳后值、正常分页不变。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-plugin-offset-clamp-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "api.db"),
    auth: { enabled: false },
    embedding: { enabled: false },
  });
  ctx = await createContext(config);
  app = await buildServer(ctx);
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("插件列表 offset 上界钳制", () => {
  it("公开列表超大 offset 不 500，回显钳到 100000", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/plugins?offset=999999999999999999999",
    });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.offset).toBe(100_000);
    expect(body.items).toEqual([]);
  });

  it("正常 offset 与负数语义不变", async () => {
    const normal = await app.inject({ method: "GET", url: "/api/plugins?offset=5" });
    expect(normal.statusCode, normal.body).toBe(200);
    expect(normal.json().offset).toBe(5);

    const negative = await app.inject({ method: "GET", url: "/api/plugins?offset=-3" });
    expect(negative.statusCode, negative.body).toBe(200);
    expect(negative.json().offset).toBe(0);
  });
});
