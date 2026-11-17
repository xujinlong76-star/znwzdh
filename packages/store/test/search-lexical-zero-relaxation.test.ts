/**
 * 词法零命中时的分面放宽（Wave C 第 5 项回归）：
 *
 * 真实缺陷：搜「免费做 PPT」时，分面 pricing=free 把真 PPT 站全滤掉，
 * 词法通道零命中；但语义通道 KNN 永远有输出（FlowCV/Behance 两个
 * 近邻，余弦 ≥ 严格闸门 0.55），候选非空，于是旧的「零结果兜底」
 *（candidates.length === 0 才放宽）永远不触发——AI 找站只能拿着
 * 两个语义噪声当推荐，用户看到的是答非所问。
 *
 * 修复后的规则：第 1 级放宽按词法命中数判定，不按候选总数；放宽后
 * 只有确实找回词法命中才替换（放宽后仍是纯语义时，原先分面内的
 * 语义结果更可信，不混入付费近邻）。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { SearchEngine } from "../src/search.ts";
import { hashSiteId, MemoryVectorStore } from "../src/vector/index.ts";

const DIM = 2;
/** 查询向量固定 [1,0]，站点向量的第一分量就是它的余弦相似度 */
const QUERY_VEC = new Float32Array([1, 0]);

let db: Db;
let repo: Repository;
let vectors: MemoryVectorStore;
let pptSiteId: string;
let noiseSiteId: string;

beforeAll(async () => {
  db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
  repo = new Repository(db);
  vectors = new MemoryVectorStore(DIM);
  const cat = await repo.createCategory({ title: "效率办公" });
  // 真 PPT 站：词法对得上「做 PPT」，但计费未标注免费（pricing=unknown），
  // 会被「免费」推断出的 pricing=free 分面滤掉。向量相似度 0.10，
  // 低于基础闸门 0.4，只能走词法通道。
  const ppt = await repo.createSite({
    url: "https://ppt-master.example.com",
    title: "PPT 大师",
    description: "在线做 PPT 的演示文稿工具",
    categoryId: cat.id,
    facets: { pricing: ["unknown"] },
  });
  pptSiteId = ppt.id;
  await vectors.upsert([
    { key: hashSiteId(ppt.id), siteId: ppt.id, vector: new Float32Array([0.1, 0.995]) },
  ]);
  // 语义噪声站：词法与「做 PPT」无关，但标注了免费且向量相似度 1.0，
  // 两档语义闸门都拦不住，会在分面内幸存并掩盖词法零命中。
  const noise = await repo.createSite({
    url: "https://resume-noise.example.com",
    title: "免费简历工具",
    description: "免费在线简历工具，模板简洁专业",
    categoryId: cat.id,
    facets: { pricing: ["free"] },
  });
  noiseSiteId = noise.id;
  await vectors.upsert([
    { key: hashSiteId(noise.id), siteId: noise.id, vector: new Float32Array([1, 0]) },
  ]);
});

afterAll(async () => {
  await db.close();
});

function engine() {
  return new SearchEngine(
    { db, repo, fts: null, vectors, embed: async () => QUERY_VEC },
    { semanticMinSimilarity: 0.4, earlyExitExactHits: 5 },
  );
}

describe("词法零命中时的分面放宽", () => {
  it("免费做 PPT：语义噪声掩盖不住，放宽后给出真 PPT 站并点名", async () => {
    const res = await engine().search({ q: "免费做 PPT", limit: 10, disablePersonal: true });
    const ids = res.hits.map((h) => h.siteId);
    expect(ids).toContain(pptSiteId);
    // 真匹配排在语义噪声之前
    expect(ids[0]).toBe(pptSiteId);
    expect(ids).toContain(noiseSiteId);
    expect(res.fallback).toBe("filter");
    expect(res.relaxedFacets?.pricing).toEqual(["free"]);
  });

  it("放宽后仍是纯语义时不替换：分面内的语义结果保持严格", async () => {
    // 「免费冥想」：没有任何站点词法匹配冥想；放宽也找不回词法命中，
    // 于是保留分面内的免费语义近邻，不混入付费近邻，也不报放宽。
    const res = await engine().search({ q: "免费冥想", limit: 10, disablePersonal: true });
    expect(res.hits.map((h) => h.siteId)).toEqual([noiseSiteId]);
    expect(res.fallback).toBeUndefined();
    expect(res.relaxedFacets).toBeUndefined();
  });
});
