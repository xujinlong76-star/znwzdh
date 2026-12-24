/**
 * 管理端手工序守卫（William 2026-12-09 定版：管理端按手工序读）。
 *
 * 缺陷：管理端拖拽把数组序写进 sites.sort，但 raw 快照投影用知名度比较器
 * （pin → popularity → sort）重排，手工序保存后读回被知名度序盖掉，
 * 管理员拖完刷新就「弹回去」。
 *
 * 定版口径：
 *   - raw（管理端）视图：手工序（sort）优先；sort 相同时回落
 *     pin → popularity → trend → visit → id；
 *   - public（前台）视图：保持知名度投影不变。
 *
 * 本测试在修复前应红（raw 读回知名度序），修复后绿。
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

const NAV = "src/navsphere/content/navigation.json";

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-manual-order-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "api.db"),
    embedding: { model: "Xenova/bge-small-zh-v1.5", endpoint: "https://hf-mirror.com", dtype: "q8", cacheDir: join(dir, "models"), dim: 512, enabled: false },
    llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
    fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
    corsOrigins: ["*"],
  });
  ctx = await createContext(config);
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

async function getSnapshot(view?: "public"): Promise<any> {
  const url = "/api/storage?path=" + encodeURIComponent(NAV) + (view ? `&view=${view}` : "");
  const res = await app.inject({ method: "GET", url });
  expect(res.statusCode).toBe(200);
  return res.json();
}

function categoryItemIds(data: any, categoryId: string): string[] {
  const node = (data.navigationItems ?? []).find((c: any) => c.id === categoryId);
  return (node?.items ?? []).map((i: any) => i.id);
}

describe("管理端按手工序读（raw 手工序优先，public 知名度序不变）", () => {
  it("拖拽保存的手工序在管理端读回一致，不被知名度投影盖掉", async () => {
    await ctx.repo.createCategory({ id: "manual-cat", title: "手工序类目", source: "seed" });
    const a = await ctx.repo.createSite({ url: "https://manual-a.example.com", title: "低知名站", categoryId: "manual-cat", source: "seed" });
    const b = await ctx.repo.createSite({ url: "https://manual-b.example.com", title: "高知名站", categoryId: "manual-cat", source: "seed" });
    const c = await ctx.repo.createSite({ url: "https://manual-c.example.com", title: "中知名站", categoryId: "manual-cat", source: "seed" });
    await ctx.repo.applyPopularityScores([
      { id: a.id, url: a.url, score: 10, source: "test" },
      { id: b.id, url: b.url, score: 90, source: "test" },
      { id: c.id, url: c.url, score: 50, source: "test" },
    ]);

    // 管理端拖拽保存：手工序 A → C → B（与知名度序 B → C → A 相反）
    const manualOrder = [a.id, c.id, b.id];
    const put = await app.inject({
      method: "PUT",
      url: "/api/storage",
      payload: {
        path: NAV,
        content: JSON.stringify({
          navigationItems: [
            {
              id: "manual-cat",
              title: "手工序类目",
              enabled: true,
              items: manualOrder.map((id) => {
                const s = [a, b, c].find((x) => x.id === id)!;
                return { id: s.id, title: s.title, href: s.url, enabled: true };
              }),
            },
          ],
        }),
      },
    });
    expect(put.statusCode).toBe(200);

    // 管理端（raw）读回必须与手工序逐位一致
    const raw = await getSnapshot();
    expect(categoryItemIds(raw, "manual-cat")).toEqual(manualOrder);

    // 前台（public）仍按知名度序：B(90) → C(50) → A(10)
    const pub = await getSnapshot("public");
    expect(categoryItemIds(pub, "manual-cat")).toEqual([b.id, c.id, a.id]);
  });

  it("手工序未区分（sort 相同）时管理端回落知名度序", async () => {
    await ctx.repo.createCategory({ id: "tie-cat", title: "未排类目", source: "seed" });
    const low = await ctx.repo.createSite({ url: "https://tie-low.example.com", title: "低分站", categoryId: "tie-cat", source: "seed" });
    const high = await ctx.repo.createSite({ url: "https://tie-high.example.com", title: "高分站", categoryId: "tie-cat", source: "seed" });
    await ctx.repo.applyPopularityScores([
      { id: low.id, url: low.url, score: 5, source: "test" },
      { id: high.id, url: high.url, score: 80, source: "test" },
    ]);
    // 经仓储直写相同 sort（模拟从未拖拽、sort 未区分的存量）
    await ctx.repo.reorderSites([
      { id: low.id, sort: 0 },
      { id: high.id, sort: 0 },
    ]);

    const raw = await getSnapshot();
    expect(categoryItemIds(raw, "tie-cat")).toEqual([high.id, low.id]);
  });
});
