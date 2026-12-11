/**
 * rank 向量路径补测（2026-12-11 删除批刷新）：similar / alternatives 的
 * 真实向量召回分支此前只有降级路径被测到，rank.ts functions/branches
 * 跌破 W5 floor。本文件用内存向量库 + 真实 embeddings 落库打通：
 *  - similar：命中排序、排除自身、幽灵 id 过滤、无向量站点、检索抛错降级；
 *  - alternatives：洛伦兹重排、broken 排除、缺向量候选跳过、同分类标记、
 *    向量检索抛错时 manifold=none 的兜底。
 * 向量为手工构造的确定性向量（近邻/远邻关系由构造保证，不依赖模型）。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashSiteId } from "@navhub/store";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

const base = {
  mode: "lite" as const,
  embedding: { model: "none", endpoint: "", dtype: "q8", dim: 512, enabled: false },
  fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
  corsOrigins: ["*"],
};

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let targetId = "";
let nearId = "";
let farId = "";
let brokenId = "";
let noVecId = "";
let plainId = "";

function vec(dim: number, hot: Record<number, number>): Float32Array {
  const v = new Float32Array(dim);
  for (const [i, x] of Object.entries(hot)) v[Number(i)] = x;
  return v;
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-rank-vec-"));
  ctx = await createContext(loadConfig({ ...base, sqlitePath: join(dir, "api.db") }));
  // 路由只判 ctx.embedding 真值；测试不加载真实模型，注入占位对象打通向量路径。
  (ctx as { embedding: unknown }).embedding = { stub: true };
  app = await buildServer(ctx);
  await app.ready();

  const categoryId = await ctx.repo.ensureUncategorized();
  const mk = (slug: string, title: string) =>
    ctx.repo.createSite({ url: `https://${slug}.example.com`, title, description: `${title} 描述`, categoryId, tags: ["工具"] });
  const target = await mk("rankvec-target", "向量目标站");
  const near = await mk("rankvec-near", "向量近邻站");
  const far = await mk("rankvec-far", "向量远邻站");
  const broken = await mk("rankvec-broken", "向量坏站");
  const noVec = await mk("rankvec-novec", "无向量候选站");
  const plain = await mk("rankvec-plain", "无向量普通站");
  await ctx.repo.updateSite(broken.id, { status: "broken" });
  targetId = target.id; nearId = near.id; farId = far.id;
  brokenId = broken.id; noVecId = noVec.id; plainId = plain.id;

  const dim = ctx.vectors.dim;
  const vectors: Record<string, Float32Array> = {
    [targetId]: vec(dim, { 0: 1, 1: 0.2 }),
    [nearId]: vec(dim, { 0: 0.95, 1: 0.25 }),
    [farId]: vec(dim, { 5: 1, 6: 0.3 }),
    [brokenId]: vec(dim, { 0: 0.99, 1: 0.2 }),
    [noVecId]: vec(dim, { 0: 0.9, 1: 0.3 }),
  };
  // embeddings 落库：noVec 故意只进向量索引不落库，验证 alternatives 跳过缺向量候选。
  for (const [id, v] of Object.entries(vectors)) {
    if (id !== noVecId) await ctx.repo.saveEmbedding(id, "none", v);
  }
  await ctx.vectors.upsert([
    ...Object.entries(vectors).map(([siteId, vector]) => ({ key: hashSiteId(siteId), siteId, vector })),
    // 幽灵 id：向量索引有、sites 表没有，similar 批量取站后应被过滤。
    { key: hashSiteId("rankvec-ghost"), siteId: "rankvec-ghost", vector: vec(dim, { 0: 0.98, 1: 0.2 }) },
  ]);
});

afterAll(async () => {
  await app.close(); await ctx.close(); rmSync(dir, { recursive: true, force: true });
});

describe("rank similar 向量路径", () => {
  it("命中近邻在前、排除自身与幽灵 id、距离为有限数", async () => {
    const res = await app.inject({ method: "GET", url: `/api/rank/similar/${targetId}?limit=5` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.semanticAvailable).toBe(true);
    const ids = body.hits.map((h: { site: { id: string } }) => h.site.id);
    expect(ids).not.toContain(targetId);
    expect(ids).not.toContain("rankvec-ghost");
    expect(ids[0]).toBe(brokenId); // broken 在 similar 不过滤（只在 alternatives 过滤），向量最接近
    expect(ids).toContain(nearId);
    for (const h of body.hits) expect(Number.isFinite(h.distance)).toBe(true);
  });

  it("limit 生效：limit=1 只回 1 条", async () => {
    const res = await app.inject({ method: "GET", url: `/api/rank/similar/${targetId}?limit=1` });
    expect(res.json().hits).toHaveLength(1);
  });

  it("站点无向量 → semanticAvailable=true 且说明原因", async () => {
    const res = await app.inject({ method: "GET", url: `/api/rank/similar/${plainId}` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ hits: [], semanticAvailable: true, reason: "该站点暂无向量" });
  });

  it("向量检索抛错 → 降级空结果不 5xx", async () => {
    const record = ctx as { vectors: unknown };
    const prev = record.vectors;
    record.vectors = { search: async () => { throw new Error("vec boom"); } };
    try {
      const res = await app.inject({ method: "GET", url: `/api/rank/similar/${targetId}` });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ hits: [], semanticAvailable: false, reason: "向量检索失败" });
    } finally {
      record.vectors = prev;
    }
  });
});

describe("rank alternatives 向量路径", () => {
  it("洛伦兹重排：broken 与缺向量候选被排除，分数降序，同分类标记真实", async () => {
    const res = await app.inject({ method: "GET", url: `/api/rank/alternatives/${targetId}?limit=5` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.manifold).toBe("lorentz-hyperboloid");
    expect(body.semanticAvailable).toBe(true);
    const ids = body.hits.map((h: { site: { id: string } }) => h.site.id);
    expect(ids).toContain(nearId);
    expect(ids).not.toContain(brokenId);
    expect(ids).not.toContain(noVecId);
    expect(ids).not.toContain(targetId);
    const scores = body.hits.map((h: { alternativeScore: number }) => h.alternativeScore);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
    expect(body.hits[0].site.id).toBe(nearId);
    expect(body.hits[0].sameCategory).toBe(true);
    for (const h of body.hits) expect(Number.isFinite(h.geodesicDistance)).toBe(true);
  });

  it("向量检索抛错 → manifold=none 空结果不 5xx", async () => {
    const record = ctx as { vectors: unknown };
    const prev = record.vectors;
    record.vectors = { search: async () => { throw new Error("vec boom"); } };
    try {
      const res = await app.inject({ method: "GET", url: `/api/rank/alternatives/${targetId}` });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ hits: [], manifold: "none", semanticAvailable: false });
    } finally {
      record.vectors = prev;
    }
  });

  it("目标站点不存在 → 404", async () => {
    const res = await app.inject({ method: "GET", url: "/api/rank/alternatives/no-such-site-vec" });
    expect(res.statusCode).toBe(404);
  });
});
