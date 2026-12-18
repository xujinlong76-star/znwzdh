/**
 * 深测 1217 守卫：插件市场 kind=workspace-preset / sort=popular / sort=rating
 * 在公网返回空壳。复核结论：API 层过滤与排序本身正确（公网 /api/hub 直测
 * kind=workspace-preset total=8、popular/rating total=77），空壳来自网页 SSR
 * 冷缓存取数超时（见 web 侧 market-seed-plan 守卫）。本文件把 API 层口径钉住，
 * 防止以后把「网页超时」误修成改 API 过滤、或 API 真退化时无守卫：
 *   - kind=workspace-preset 只返回该 kind 的已上架插件（8 个，与公网库同数）；
 *   - sort=popular 按 install_count 倒序、非空；
 *   - sort=rating 按贝叶斯平滑评分倒序、非空（无评价的排在有评价之后）。
 *
 * 种子走 repo.createPlugin(status:"published") 直接建行（发布路由有限流，
 * 与 plugin-author-stats-limit.test.ts 同款）；install_count 与评价行用
 * repo.run 置数，只为给排序提供已知键，不绕过被测的列表逻辑。断言全走 HTTP。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

const preset = (name: string) => ({
  manifestVersion: 1,
  kind: "workspace-preset",
  name,
  description: "深测 1217 守卫用工作台预设",
  version: "1.0.0",
  tags: ["测试"],
  payload: { boards: [{ name: "主看板", widgets: [{ type: "quick-search", colSpan: 6, rowSpan: 1 }] }] },
});

const sitePack = (name: string) => ({
  manifestVersion: 1,
  kind: "site-pack",
  name,
  description: "深测 1217 守卫用网址包",
  version: "1.0.0",
  tags: ["测试"],
  payload: { categories: [{ title: "测试类目" }], sites: [{ url: "https://kind-sort-1217.example.com", title: "A" }] },
});

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-plugin-kind-sort-1217-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "api.db"),
    auth: { enabled: false },
    embedding: { enabled: false },
  });
  ctx = await createContext(config);
  app = await buildServer(ctx);

  // 8 个工作台预设（与公网库同数）+ 3 个网址包，全部已上架。
  for (let i = 1; i <= 8; i++) {
    await ctx.repo.createPlugin({
      manifest: preset(`1217 工作台预设 ${i}`) as never,
      slug: `kind-sort-1217-preset-${i}`,
      status: "published",
    });
  }
  for (let i = 1; i <= 3; i++) {
    await ctx.repo.createPlugin({
      manifest: sitePack(`1217 网址包 ${i}`) as never,
      slug: `kind-sort-1217-pack-${i}`,
      status: "published",
    });
  }
  // 安装量拉开差距：pack-1 最高（30），preset-1 次之（20），其余 0。
  await ctx.repo.run("UPDATE plugins SET install_count = 30 WHERE slug = ?", ["kind-sort-1217-pack-1"]);
  await ctx.repo.run("UPDATE plugins SET install_count = 20 WHERE slug = ?", ["kind-sort-1217-preset-1"]);
  // 评价：preset-2 两条 5 星（贝叶斯 (10+10.5)/5=4.1），pack-2 一条 5 星（(5+10.5)/4=3.875）。
  const rows = (await ctx.repo.raw("SELECT id, slug FROM plugins WHERE slug IN (?, ?)", [
    "kind-sort-1217-preset-2",
    "kind-sort-1217-pack-2",
  ])) as Array<{ id: string; slug: string }>;
  const idOf = (slug: string) => rows.find((r) => r.slug === slug)!.id;
  const now = Date.now();
  const review = (pluginId: string, identity: string, rating: number) =>
    ctx.repo.run(
      "INSERT INTO plugin_reviews (id, plugin_id, identity, rating, title, content, installed_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [randomUUID(), pluginId, identity, rating, "好", "好用", "1.0.0", now, now],
    );
  await review(idOf("kind-sort-1217-preset-2"), "kind-sort-1217-user-a", 5);
  await review(idOf("kind-sort-1217-preset-2"), "kind-sort-1217-user-b", 5);
  await review(idOf("kind-sort-1217-pack-2"), "kind-sort-1217-user-a", 5);
}, 180_000);

afterAll(async () => {
  await app.close();
  await ctx.close();
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // 忽略 Windows 上 SQLite 文件 handle 异步释放产生的短暂占用
  }
});

describe("深测 1217：kind/sort 列表口径", () => {
  it("kind=workspace-preset 返回全部 8 个工作台预设，不混入其他 kind", async () => {
    const res = await app.inject({ method: "GET", url: "/api/plugins?kind=workspace-preset&sort=trending&limit=100" });
    expect(res.statusCode, res.body).toBe(200);
    const data = res.json();
    expect(data.total).toBe(8);
    expect(data.items).toHaveLength(8);
    expect(data.items.every((p: { kind: string }) => p.kind === "workspace-preset")).toBe(true);
  });

  it("sort=popular 非空且按安装量倒序", async () => {
    const res = await app.inject({ method: "GET", url: "/api/plugins?sort=popular&limit=100" });
    expect(res.statusCode, res.body).toBe(200);
    const data = res.json();
    expect(data.total).toBe(11);
    expect(data.items.length).toBeGreaterThan(0);
    expect(data.items[0].slug).toBe("kind-sort-1217-pack-1");
    expect(data.items[1].slug).toBe("kind-sort-1217-preset-1");
    const counts = data.items.map((p: { installCount: number }) => p.installCount);
    expect(counts).toEqual([...counts].sort((a: number, b: number) => b - a));
  });

  it("sort=rating 非空且按贝叶斯评分倒序（有评价在前）", async () => {
    const res = await app.inject({ method: "GET", url: "/api/plugins?sort=rating&limit=100" });
    expect(res.statusCode, res.body).toBe(200);
    const data = res.json();
    expect(data.total).toBe(11);
    expect(data.items.length).toBeGreaterThan(0);
    expect(data.items[0].slug).toBe("kind-sort-1217-preset-2");
    expect(data.items[1].slug).toBe("kind-sort-1217-pack-2");
  });
});
