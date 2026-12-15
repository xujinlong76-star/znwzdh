/**
 * ADR-0009 · PG 向量自愈闭环真库验证。
 *
 * 背景：Standard（PG）模式在换 embedding 模型或跨进程写向量后，pgvector 表
 * 不自愈——旧模型向量残留静默污染 KNN（维度相同时），或计数永远对不上。
 * SQLite（lite）有 migrateSchema/rehydrateIndex/rebuildVectors 三件套，
 * 本文件钉住 PG 侧同语义闭环：
 *   ① 维度不符时 init 安全重建（不静默报错、不留旧维度表）；
 *   ② 条数不一致时 rehydrateIndex 返回 true，rebuildVectors 后恢复；
 *   ③ 换模型后旧向量清除，搜索只命中新模型向量；
 *   ④ EXPLAIN 命中 HNSW Index Scan；
 *   ⑤ upsert 批量化（一条 INSERT 完成整批，消除逐条 N+1）；
 *   ⑥ context.ts standard 分支装配期自愈（制造残留后新建 context 自动修复）。
 *
 * 未设置 NAVHUB_TEST_DATABASE_URL 时整体 skip（不误伤本机），CI 由
 * test-postgres 作业注入连接串。本文件必须登记进 scripts/run-pg-suite.mjs
 * 的入口清单，否则本地 skip、CI 也不跑（伪绿）；pg-suite-entry.test.ts
 * 用目录扫描钉住登记。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../../../apps/api/src/config.ts";
import { createContext, type AppContext } from "../../../apps/api/src/context.ts";
import { PgVectorStore, type PgLike } from "../src/vector/pgvector.ts";
import { hashSiteId, type VectorRecord } from "../src/vector/types.ts";
import { announcePgSkip, pgEnvSkipReason } from "./pg-guard.ts";

const DATABASE_URL = process.env.NAVHUB_TEST_DATABASE_URL;
if (!DATABASE_URL) announcePgSkip("pg-vector-rehydrate.e2e", pgEnvSkipReason());

let ctx: AppContext | null = null;
try {
  if (DATABASE_URL) {
    ctx = await createContext(loadConfig({
      mode: "standard",
      databaseUrl: DATABASE_URL,
      embedding: { model: "pg-rh-model-a", endpoint: "https://hf-mirror.com", dtype: "q8", cacheDir: "./data/models", dim: 512, enabled: false },
      llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 3000 },
      fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubPgVectorRehydrateTest/0.1" },
      corsOrigins: ["*"],
    }));
  }
} catch {
  ctx = null;
}

type PgClient = { query(sql: string, params?: unknown[]): Promise<{ rows: unknown[]; rowCount: number | null }> };
function pgOf(c: AppContext): PgClient {
  return (c.repo.db as { pg: PgClient }).pg;
}

// 隔离表：与共享库里其他套件的 sites_vec 互不干扰
const TABLE = "vec_rehydrate_test";
const DIM = 4;

function rec(siteId: string, seed: number): VectorRecord {
  const v = new Float32Array(DIM);
  for (let i = 0; i < DIM; i++) v[i] = Math.sin(seed * 31 + i * 7) + (i === seed % DIM ? 2 : 0);
  return { key: hashSiteId(siteId), siteId, vector: v };
}
const indexOf = (records: VectorRecord[]) => records.map((r) => ({ key: r.key, siteId: r.siteId }));

afterAll(async () => {
  if (ctx) {
    await pgOf(ctx).query(`DROP TABLE IF EXISTS ${TABLE}`).catch(() => undefined);
    await ctx.close();
  }
});

describe.skipIf(!ctx)("PG 向量自愈闭环（ADR-0009）", () => {
  let pg: PgClient;
  let store: PgVectorStore;

  beforeAll(async () => {
    pg = pgOf(ctx!);
    await pg.query(`DROP TABLE IF EXISTS ${TABLE}`);
    store = new PgVectorStore({ db: pg as PgLike, dim: DIM, table: TABLE });
    await store.init();
  });

  it("冷库 init 后 count=0，rehydrateIndex 空索引返回 false", async () => {
    expect(await store.count()).toBe(0);
    expect(await store.rehydrateIndex([])).toBe(false);
  });

  it("计数一致时 rehydrateIndex 返回 false（不触发重灌）", async () => {
    const records = [rec("rh-a", 1), rec("rh-b", 2), rec("rh-c", 3)];
    await store.upsert(records);
    expect(await store.count()).toBe(3);
    expect(await store.rehydrateIndex(indexOf(records))).toBe(false);
  });

  it("条数不一致（手工删一行）触发 rebuild，rebuild 后恢复且搜索命中", async () => {
    const records = [rec("rh-a", 1), rec("rh-b", 2), rec("rh-c", 3)];
    await pg.query(`DELETE FROM ${TABLE} WHERE site_id = $1`, ["rh-b"]);
    expect(await store.count()).toBe(2);
    expect(await store.rehydrateIndex(indexOf(records))).toBe(true);
    await store.rebuildVectors(records);
    expect(await store.count()).toBe(3);
    const hits = await store.search(rec("rh-b", 2).vector, 1);
    expect(hits[0]?.siteId).toBe("rh-b");
    expect(hits[0]?.similarity).toBeGreaterThan(0.99);
  });

  it("换模型：持久层切到新模型后旧向量全清，搜索只命中新模型向量", async () => {
    // 旧模型向量已在表内（上一用例的 rh-*）；新模型持久层只有 rh-new-*
    const newRecords = [rec("rh-new-a", 11), rec("rh-new-b", 12)];
    expect(await store.rehydrateIndex(indexOf(newRecords))).toBe(true);
    await store.rebuildVectors(newRecords);
    expect(await store.count()).toBe(2);
    const hits = await store.search(rec("rh-a", 1).vector, 5);
    expect(hits.map((h) => h.siteId).sort()).toEqual(["rh-new-a", "rh-new-b"]);
  });

  it("持久层为 0 条时 rebuild 无条件清空残留（不能因 length=0 跳过）", async () => {
    expect(await store.rehydrateIndex([])).toBe(true);
    await store.rebuildVectors([]);
    expect(await store.count()).toBe(0);
    expect(await store.search(rec("rh-new-a", 11).vector, 5)).toEqual([]);
  });

  it("维度不符：旧 vector(3) 表被 init 安全重建为 vector(4)，不静默报错", async () => {
    await pg.query(`DROP TABLE IF EXISTS ${TABLE}`);
    await pg.query(
      `CREATE TABLE ${TABLE} (site_key integer PRIMARY KEY, site_id text NOT NULL UNIQUE, embedding vector(3) NOT NULL)`,
    );
    const fresh = new PgVectorStore({ db: pg as PgLike, dim: DIM, table: TABLE });
    await fresh.init();
    const res = await pg.query(
      `SELECT format_type(a.atttypid, a.atttypmod) AS t
         FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
        WHERE c.relname = $1 AND a.attname = 'embedding'`,
      [TABLE],
    );
    expect((res.rows[0] as { t: string }).t).toBe("vector(4)");
    await fresh.upsert([rec("rh-dim", 5)]);
    expect(await fresh.count()).toBe(1);
    store = fresh;
  });

  it("upsert 批量化：50 条记录只发一条 INSERT（消除逐条 N+1）", async () => {
    let insertCount = 0;
    const counting: PgLike = {
      query: async (sql, params) => {
        if (/^\s*INSERT INTO/i.test(sql)) insertCount++;
        return pg.query(sql, params);
      },
    };
    const s = new PgVectorStore({ db: counting, dim: DIM, table: TABLE });
    const records = Array.from({ length: 50 }, (_, i) => rec(`rh-batch-${i}`, i + 1));
    await s.upsert(records);
    expect(insertCount).toBe(1);
    expect(await s.count()).toBe(51);
  });

  it("EXPLAIN 命中 HNSW Index Scan（非 Seq Scan）", async () => {
    await pg.query("SET enable_seqscan = off");
    try {
      const res = await pg.query(
        `EXPLAIN (FORMAT TEXT) SELECT site_id, embedding <=> $1::vector AS d FROM ${TABLE} ORDER BY d LIMIT $2`,
        ["[1,0,0,0]", 5],
      );
      const plan = (res.rows as Array<{ "QUERY PLAN": string }>).map((r) => r["QUERY PLAN"]).join("\n");
      // eslint-disable-next-line no-console
      console.log("[ADR-0009 PG EXPLAIN]\n" + plan);
      expect(plan).toContain(`Index Scan using ${TABLE}_embedding_idx`);
      expect(plan).not.toContain("Seq Scan");
    } finally {
      await pg.query("RESET enable_seqscan");
    }
  });

  it("context 装配期自愈：sites_vec 残留/缺行时新建 standard context 自动修复", async () => {
    const repo = ctx!.repo;
    const model = "pg-rh-model-a";
    const dim = 512;
    const mk = (seed: number) => {
      const v = new Float32Array(dim);
      for (let i = 0; i < dim; i++) v[i] = Math.sin(seed + i);
      return v;
    };
    await repo.saveEmbedding("pg-rh-site-1", model, mk(1));
    await repo.saveEmbedding("pg-rh-site-2", model, mk(2));
    // 制造不一致：sites_vec 里塞一条持久层没有的残留，并确保两条真向量不在表内
    await pg.query("DELETE FROM sites_vec WHERE site_id IN ('pg-rh-site-1','pg-rh-site-2','pg-rh-stale')");
    await pg.query(
      "INSERT INTO sites_vec(site_key, site_id, embedding) VALUES ($1, 'pg-rh-stale', $2::vector)",
      [hashSiteId("pg-rh-stale"), `[${Array.from(mk(9)).join(",")}]`],
    );

    const ctx2 = await createContext(loadConfig({
      mode: "standard",
      databaseUrl: DATABASE_URL,
      embedding: { model, endpoint: "https://hf-mirror.com", dtype: "q8", cacheDir: "./data/models", dim, enabled: false },
      llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 3000 },
      fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubPgVectorRehydrateTest/0.1" },
      corsOrigins: ["*"],
    }));
    try {
      const res = await pg.query(
        "SELECT site_id FROM sites_vec WHERE site_id LIKE 'pg-rh-%' ORDER BY site_id",
      );
      expect((res.rows as Array<{ site_id: string }>).map((r) => r.site_id)).toEqual([
        "pg-rh-site-1",
        "pg-rh-site-2",
      ]);
      const hits = await ctx2.vectors.search(mk(1), 1);
      expect(hits[0]?.siteId).toBe("pg-rh-site-1");
    } finally {
      await ctx2.close();
      await pg.query("DELETE FROM sites_vec WHERE site_id LIKE 'pg-rh-%'");
      await pg.query("DELETE FROM embeddings WHERE site_id LIKE 'pg-rh-%'");
    }
  });
});
