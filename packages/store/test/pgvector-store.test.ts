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
    // ADR-0009：init 新增维度探针（pg_attribute）与索引探针（pg_indexes），
    // 调用序列为 EXTENSION + 维度探针 + TABLE + 索引探针 + INDEX，幂等不重发
    expect(calls).toHaveLength(5);
    expect(calls[0]!.sql).toContain("CREATE EXTENSION IF NOT EXISTS vector");
    expect(calls[1]!.sql).toContain("pg_attribute");
    expect(calls[2]!.sql).toContain("embedding vector(3)");
    expect(calls[3]!.sql).toContain("pg_indexes");
    expect(calls[4]!.sql).toContain("USING hnsw (embedding vector_cosine_ops)");
  });

  it("indexType=none 不建索引；ivfflat 走对应算法", async () => {
    const a = mockPg();
    await new PgVectorStore({ db: a.db, dim: 3, indexType: "none" }).init();
    // ADR-0009 后 none 模式仍做维度探针：EXTENSION + 探针 + TABLE，不发索引探针
    expect(a.calls).toHaveLength(3);
    expect(a.calls.some((c) => c.sql.includes("pg_indexes"))).toBe(false);
    const b = mockPg();
    await new PgVectorStore({ db: b.db, dim: 3, indexType: "ivfflat" }).init();
    expect(b.calls[4]!.sql).toContain("USING ivfflat");
  });

  it("维度不符的旧表被 DROP 重建；维度一致不 DROP", async () => {
    // 探针返回旧表列定义：embedding 为 vector(2)，当前 dim=3
    const stale = mockPg([
      { name: "site_key", t: "integer" },
      { name: "site_id", t: "text" },
      { name: "embedding", t: "vector(2)" },
    ]);
    await new PgVectorStore({ db: stale.db, dim: 3 }).init();
    expect(stale.calls.some((c) => c.sql === "DROP TABLE IF EXISTS sites_vec")).toBe(true);

    const fresh = mockPg([
      { name: "site_key", t: "integer" },
      { name: "site_id", t: "text" },
      { name: "embedding", t: "vector(3)" },
    ]);
    await new PgVectorStore({ db: fresh.db, dim: 3 }).init();
    expect(fresh.calls.some((c) => c.sql.includes("DROP TABLE"))).toBe(false);
  });

  it("索引访问方法不符时 DROP INDEX 后按当前类型重建", async () => {
    const calls: Array<{ sql: string; params?: unknown[] }> = [];
    const db: PgLike = {
      query: async (sql, params) => {
        calls.push({ sql, params });
        if (sql.includes("pg_indexes")) {
          return { rows: [{ indexdef: "CREATE INDEX sites_vec_embedding_idx ON public.sites_vec USING ivfflat (embedding vector_cosine_ops)" }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
    };
    await new PgVectorStore({ db, dim: 3 }).init();
    expect(calls.some((c) => c.sql === "DROP INDEX IF EXISTS sites_vec_embedding_idx")).toBe(true);
    expect(calls.some((c) => c.sql.includes("USING hnsw"))).toBe(true);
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
    // ADR-0009 后 init 会先发 pg_attribute/pg_indexes 元数据 SELECT 探针，
    // 搜索查询按 <=> 运算符定位，不再取第一条 SELECT。
    const sel = calls.find((c) => c.sql.includes("<=>"));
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

  it("upsert 批量化：多条记录只发一条多值 INSERT", async () => {
    const { db, calls } = mockPg();
    const s = new PgVectorStore({ db, dim: 3 });
    await s.upsert([
      { key: 1, siteId: "a", vector: vec(1) },
      { key: 2, siteId: "b", vector: vec(2) },
      { key: 3, siteId: "c", vector: vec(3) },
    ]);
    const inserts = calls.filter((c) => c.sql.includes("INSERT INTO"));
    expect(inserts).toHaveLength(1);
    expect(inserts[0]!.sql).toContain("($1, $2, $3::vector),($4, $5, $6::vector),($7, $8, $9::vector)");
    expect(inserts[0]!.params).toHaveLength(9);
  });

  it("upsert 同批重复 key 去重（后写胜出），避免 ON CONFLICT 二次命中同一行", async () => {
    const { db, calls } = mockPg();
    const s = new PgVectorStore({ db, dim: 3 });
    await s.upsert([
      { key: 1, siteId: "a", vector: vec(1) },
      { key: 1, siteId: "a2", vector: vec(2) },
      { key: 2, siteId: "b", vector: vec(3) },
    ]);
    const inserts = calls.filter((c) => c.sql.includes("INSERT INTO"));
    expect(inserts).toHaveLength(1);
    expect(inserts[0]!.params).toHaveLength(6);
    expect(inserts[0]!.params).toContain("a2");
    expect(inserts[0]!.params).not.toContain("a");
  });

  it("rehydrateIndex 按计数判定：一致 false、不一致 true", async () => {
    const match = mockPg([{ c: 2 }]);
    const s1 = new PgVectorStore({ db: match.db, dim: 3 });
    expect(await s1.rehydrateIndex([{ key: 1, siteId: "a" }, { key: 2, siteId: "b" }])).toBe(false);

    const mismatch = mockPg([{ c: 1 }]);
    const s2 = new PgVectorStore({ db: mismatch.db, dim: 3 });
    expect(await s2.rehydrateIndex([{ key: 1, siteId: "a" }, { key: 2, siteId: "b" }])).toBe(true);
  });

  it("rebuildVectors 无 connect 时顺序 DELETE + 批量 INSERT（避开同快照 CTE 撞键）；空记录只 DELETE", async () => {
    const { db, calls } = mockPg();
    const s = new PgVectorStore({ db, dim: 3 });
    await s.rebuildVectors([
      { key: 1, siteId: "a", vector: vec(1) },
      { key: 2, siteId: "bad-dim", vector: vec(1, 2) }, // 维度不符跳过，不整批失败
    ]);
    const delIdx = calls.findIndex((c) => c.sql === "DELETE FROM sites_vec");
    const insIdx = calls.findIndex((c) => c.sql.includes("INSERT INTO sites_vec"));
    expect(delIdx).toBeGreaterThanOrEqual(0);
    expect(insIdx).toBeGreaterThan(delIdx);
    expect(calls[insIdx]!.sql).not.toContain("WITH cleared");
    expect(calls[insIdx]!.params).toHaveLength(3); // 只灌了维度正确的 1 条

    const empty = mockPg();
    await new PgVectorStore({ db: empty.db, dim: 3 }).rebuildVectors([]);
    expect(empty.calls.some((c) => c.sql === "DELETE FROM sites_vec")).toBe(true);
    expect(empty.calls.some((c) => c.sql.includes("INSERT INTO"))).toBe(false);
  });

  it("init 有 connect 时用 pg_advisory_xact_lock 串行化多副本建表与迁移", async () => {
    const seq: string[] = [];
    let released = false;
    const client: PgLike & { release: () => void } = {
      query: async (sql: string) => {
        seq.push(sql.trim().split(/\s+/).slice(0, 3).join(" "));
        return { rows: [], rowCount: 0 };
      },
      release: () => {
        released = true;
      },
    };
    const db: PgLike = {
      query: async () => ({ rows: [], rowCount: 0 }),
      connect: async () => client,
    };
    await new PgVectorStore({ db, dim: 3 }).init();
    expect(seq[0]).toBe("BEGIN");
    expect(seq.some((s) => s.includes("pg_advisory_xact_lock"))).toBe(true);
    expect(seq[seq.length - 1]).toBe("COMMIT");
    expect(released).toBe(true);
  });

  it("rebuildVectors 有 connect 时走专用连接单事务，失败回滚并释放连接", async () => {
    const seq: string[] = [];
    let released = false;
    const client: PgLike & { release: () => void } = {
      query: async (sql) => {
        seq.push(sql.split("\n")[0]!.trim());
        if (sql.includes("INSERT INTO")) throw new Error("boom");
        return { rows: [], rowCount: 0 };
      },
      release: () => { released = true; },
    };
    const db: PgLike = {
      query: async () => ({ rows: [], rowCount: 0 }),
      connect: async () => client,
    };
    const s = new PgVectorStore({ db, dim: 3 });
    await s.init();
    seq.length = 0;
    released = false;
    await expect(s.rebuildVectors([{ key: 1, siteId: "a", vector: vec(1) }])).rejects.toThrow("boom");
    expect(seq[0]).toBe("BEGIN");
    expect(seq[1]).toBe("DELETE FROM sites_vec");
    expect(seq[seq.length - 1]).toBe("ROLLBACK");
    expect(released).toBe(true);
  });

  it("rehydrate 计数一致时不重灌、不一致时重灌", async () => {
    const ok = mockPg([{ c: 1 }]);
    await new PgVectorStore({ db: ok.db, dim: 3 }).rehydrate([{ key: 1, siteId: "a", vector: vec(1) }]);
    expect(ok.calls.some((c) => c.sql.includes("INSERT INTO"))).toBe(false);

    const stale = mockPg([{ c: 0 }]);
    await new PgVectorStore({ db: stale.db, dim: 3 }).rehydrate([{ key: 1, siteId: "a", vector: vec(1) }]);
    expect(stale.calls.some((c) => c.sql.includes("INSERT INTO"))).toBe(true);
  });

  it("toPgVector 委托 codec：非有限值被替换，输出合法 PG 数组", () => {
    const out = toPgVector(new Float32Array([1, Number.NaN, Number.POSITIVE_INFINITY]));
    expect(out).toMatch(/^\[/);
    expect(out).not.toContain("NaN");
    expect(out).not.toContain("Infinity");
  });
});
