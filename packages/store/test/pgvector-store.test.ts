import { describe, expect, it } from "vitest";
import { PgVectorStore, toPgVector, type PgLike } from "../src/vector/pgvector.ts";

/**
 * W331：PgVectorStore 行为级测试（0% 覆盖清偿）。
 * 用 mock PgLike 记录 SQL 与参数，逐条断言 SQL 形状与换算逻辑——
 * 不需要真 PG（本机无 NAVHUB_TEST_DATABASE_URL），但每条断言都能变异证伪。
 */
function mockPg(rows: unknown[] = [], rowCount = 0) {
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  const db: PgLike = {
    query: async (sql, params) => {
      calls.push({ sql, params });
      return { rows, rowCount };
    },
  };
  return { db, calls };
}

const vec = (n: number, dim = 3) => new Float32Array(dim).fill(n);

describe("PgVectorStore 行为契约", () => {
  it("kind/dim 与默认表名，init 幂等且建 HNSW 索引", async () => {
    const { db, calls } = mockPg();
    const s = new PgVectorStore({ db, dim: 3 });
    expect(s.kind).toBe("pgvector");
    expect(s.dim).toBe(3);
    await s.init();
    await s.init(); // 第二遍 ready 直接返回
    expect(calls).toHaveLength(3); // EXTENSION + TABLE + INDEX，幂等不重发
    expect(calls[0]!.sql).toContain("CREATE EXTENSION IF NOT EXISTS vector");
    expect(calls[1]!.sql).toContain("embedding vector(3)");
    expect(calls[2]!.sql).toContain("USING hnsw (embedding vector_cosine_ops)");
  });

  it("indexType=none 不建索引；ivfflat 走对应算法", async () => {
    const a = mockPg();
    await new PgVectorStore({ db: a.db, dim: 3, indexType: "none" }).init();
    expect(a.calls).toHaveLength(2);
    const b = mockPg();
    await new PgVectorStore({ db: b.db, dim: 3, indexType: "ivfflat" }).init();
    expect(b.calls[2]!.sql).toContain("USING ivfflat");
  });

  it("自定义表名贯穿所有 SQL", async () => {
    const { db, calls } = mockPg();
    const s = new PgVectorStore({ db, dim: 3, table: "plugins_vec" });
    await s.upsert([{ key: 1, siteId: "a", vector: vec(1) }]);
    expect(calls.some((c) => c.sql.includes("plugins_vec"))).toBe(true);
    expect(calls.every((c) => !c.sql.includes("sites_vec"))).toBe(true);
  });

  it("upsert 维度不符抛错且不发后续 INSERT", async () => {
    const { db, calls } = mockPg();
    const s = new PgVectorStore({ db, dim: 3 });
    await expect(s.upsert([{ key: 1, siteId: "bad", vector: vec(1, 2) }])).rejects.toThrow("向量维度 2 != 3");
    expect(calls.some((c) => c.sql.includes("INSERT INTO"))).toBe(false);
  });

  it("upsert 用 ON CONFLICT 且参数为归一化后的向量字符串", async () => {
    const { db, calls } = mockPg();
    const s = new PgVectorStore({ db, dim: 3 });
    await s.upsert([{ key: 7, siteId: "site-a", vector: vec(3) }]);
    const ins = calls.find((c) => c.sql.includes("INSERT INTO"));
    expect(ins?.sql).toContain("ON CONFLICT (site_key) DO UPDATE");
    expect(ins?.params?.[0]).toBe(7);
    expect(ins?.params?.[1]).toBe("site-a");
    expect(String(ins?.params?.[2])).toMatch(/^\[/); // $3::vector 文本
  });

  it("remove 空数组不发 DELETE；非空用 ANY($1)", async () => {
    const { db, calls } = mockPg();
    const s = new PgVectorStore({ db, dim: 3 });
    await s.remove([]);
    expect(calls.some((c) => c.sql.includes("DELETE"))).toBe(false);
    await s.remove(["a", "b"]);
    const del = calls.find((c) => c.sql.includes("DELETE"));
    expect(del?.sql).toContain("site_id = ANY($1)");
    expect(del?.params?.[0]).toEqual(["a", "b"]);
  });

  it("search limit<=0 直接返回空；正常查询换算 similarity=1-distance", async () => {
    const { db, calls } = mockPg([{ siteId: "s1", distance: 0.25 }, { siteId: "s2", distance: "0.5" }]);
    const s = new PgVectorStore({ db, dim: 3 });
    expect(await s.search(vec(1), 0)).toEqual([]);
    expect(calls.some((c) => c.sql.includes("SELECT"))).toBe(false);
    const hits = await s.search(vec(1), 5);
    expect(hits).toEqual([
      { siteId: "s1", distance: 0.25, similarity: 0.75 },
      { siteId: "s2", distance: 0.5, similarity: 0.5 },
    ]);
    const sel = calls.find((c) => c.sql.includes("SELECT"));
    expect(sel?.sql).toContain("embedding <=> $1::vector");
    expect(sel?.params?.[1]).toBe(5);
  });

  it("count 处理空结果与字符串数字；clear 发 DELETE", async () => {
    const empty = mockPg([]);
    expect(await new PgVectorStore({ db: empty.db, dim: 3 }).count()).toBe(0);
    const withRow = mockPg([{ c: "42" }]);
    expect(await new PgVectorStore({ db: withRow.db, dim: 3 }).count()).toBe(42);
    const clr = mockPg();
    await new PgVectorStore({ db: clr.db, dim: 3 }).clear();
    expect(clr.calls.some((c) => c.sql === "DELETE FROM sites_vec")).toBe(true);
  });

  it("toPgVector 委托 codec：非有限值被替换，输出合法 PG 数组", () => {
    const out = toPgVector(new Float32Array([1, Number.NaN, Number.POSITIVE_INFINITY]));
    expect(out).toMatch(/^\[/);
    expect(out).not.toContain("NaN");
    expect(out).not.toContain("Infinity");
  });
});
