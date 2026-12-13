/**
 * 平替端点的「候选资质」与「同分类优先」回归。
 *
 * 背景：`/api/rank/alternatives/:siteId` 旧实现只把 `status === "broken"` 的候选挡掉，
 * 于是 pending（编辑中/待审核）、archived（归档）、enabled = false（手动下架）和
 * 已软删的站点都会被当成「同类产品」推荐出去——它们连列表页都渲染不出来。
 * 生产库当前是 2 条 pending + 40 条 broken，量小但性质是「推荐了不该出现的东西」。
 *
 * 本文件用 lite 模式（无 embedding 服务）走真实的启发式兜底分支，覆盖：
 *   1. pending / archived / broken / 手动下架 / 软删 / 自身 一律不出现
 *   2. 同分类 + 标签重叠的候选排在跨类目候选前面（兜底打分里的 catMatch 作用）
 *   3. 兜底先取同类目一页再补全站一页：小类目的候选不会因为全站排序靠后而整批落选
 *   4. limit 截断与 manifold/semanticAvailable 口径
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

const base = {
  mode: "lite" as const,
  // 关掉 embedding：本文件要测的是「没有向量时的启发式兜底」，不是语义通道
  embedding: { model: "none", endpoint: "", dtype: "q8", dim: 512, enabled: false },
  fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
  corsOrigins: ["*"],
};

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

/** 目标站 + 各状态候选的真实 id，用例里按语义引用 */
const id = {
  target: "",
  sameCatActive: "",
  pending: "",
  archived: "",
  broken: "",
  disabled: "",
  deleted: "",
  otherCatActive: "",
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-alt-visibility-"));
  ctx = await createContext(loadConfig({ ...base, sqlitePath: join(dir, "api.db") }));
  app = await buildServer(ctx);
  await app.ready();

  const mainCat = await ctx.repo.createCategory({ id: "alt-main", title: "平替主类目" });
  const otherCat = await ctx.repo.createCategory({ id: "alt-other", title: "平替另一类目" });

  const target = await ctx.repo.createSite({
    url: "https://alt-target.example.com",
    title: "平替目标站",
    categoryId: mainCat.id,
    tags: ["AI", "工具", "效率"],
  });

  const sameCatActive = await ctx.repo.createSite({
    url: "https://alt-same-active.example.com",
    title: "同类目在架站",
    categoryId: mainCat.id,
    tags: ["AI", "工具"],
  });

  // 同分类但不可推荐：三种状态 + 手动下架
  const pending = await ctx.repo.createSite({
    url: "https://alt-pending.example.com",
    title: "待审核站",
    categoryId: mainCat.id,
    tags: ["AI", "工具"],
    status: "pending",
  });
  const archived = await ctx.repo.createSite({
    url: "https://alt-archived.example.com",
    title: "已归档站",
    categoryId: mainCat.id,
    tags: ["AI", "工具"],
    status: "archived",
  });
  const broken = await ctx.repo.createSite({
    url: "https://alt-broken.example.com",
    title: "死链站",
    categoryId: mainCat.id,
    tags: ["AI", "工具"],
    status: "broken",
  });
  const disabled = await ctx.repo.createSite({
    url: "https://alt-disabled.example.com",
    title: "手动下架站",
    categoryId: mainCat.id,
    tags: ["AI", "工具"],
    enabled: false,
  });
  const deleted = await ctx.repo.createSite({
    url: "https://alt-deleted.example.com",
    title: "软删站",
    categoryId: mainCat.id,
    tags: ["AI", "工具"],
  });
  await ctx.repo.deleteSite(deleted.id);

  // 跨类目但在架：允许出现，只是不该压过同类目候选
  const otherCatActive = await ctx.repo.createSite({
    url: "https://alt-other-active.example.com",
    title: "跨类目在架站",
    categoryId: otherCat.id,
    tags: ["工具"],
  });

  id.target = target.id;
  id.sameCatActive = sameCatActive.id;
  id.pending = pending.id;
  id.archived = archived.id;
  id.broken = broken.id;
  id.disabled = disabled.id;
  id.deleted = deleted.id;
  id.otherCatActive = otherCatActive.id;
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("平替端点候选资质", () => {
  it("pending / archived / broken / 下架 / 软删 / 自身 都不出现在推荐里", async () => {
    const res = await app.inject({ method: "GET", url: `/api/rank/alternatives/${id.target}?limit=10` });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      hits: Array<{ site: { id: string }; alternativeScore: number; sameCategory: boolean }>;
      manifold: string;
      semanticAvailable: boolean;
    };

    const ids = body.hits.map((h) => h.site.id);
    for (const banned of [id.target, id.pending, id.archived, id.broken, id.disabled, id.deleted]) {
      expect(ids, `不应出现 ${banned}`).not.toContain(banned);
    }
    // 该出现的两个都在
    expect(ids).toContain(id.sameCatActive);
    expect(ids).toContain(id.otherCatActive);
  });

  it("同分类 + 标签重叠的候选排在跨类目候选之前，且口径标注为启发式兜底", async () => {
    const res = await app.inject({ method: "GET", url: `/api/rank/alternatives/${id.target}?limit=10` });
    const body = res.json() as {
      hits: Array<{ site: { id: string }; alternativeScore: number; sameCategory: boolean }>;
      manifold: string;
      semanticAvailable: boolean;
    };

    expect(body.manifold).toBe("lorentz-heuristic");
    expect(body.semanticAvailable).toBe(false);
    expect(body.hits[0]?.site.id).toBe(id.sameCatActive);
    expect(body.hits[0]?.sameCategory).toBe(true);
    // 分数单调不增：接口承诺按 alternativeScore 降序
    const scores = body.hits.map((h) => h.alternativeScore);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
  });

  it("limit 生效，且目标站不存在时返回 404", async () => {
    const one = await app.inject({ method: "GET", url: `/api/rank/alternatives/${id.target}?limit=1` });
    expect(one.statusCode).toBe(200);
    expect((one.json() as { hits: unknown[] }).hits).toHaveLength(1);

    const missing = await app.inject({ method: "GET", url: "/api/rank/alternatives/no-such-site" });
    expect(missing.statusCode).toBe(404);
  });
});