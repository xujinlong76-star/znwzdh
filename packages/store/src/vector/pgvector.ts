import type { VectorMatch, VectorRecord, VectorStore } from "./types.ts";
import { clampSimilarity, normalize } from "./types.ts";
import { fitDimension, toPostgresParam } from "./codec.ts";

/**
 * pgvector 实现（standard 模式）。
 *
 * 与 sqlite-vec 的差异：
 *   - 主键是普通 integer，没有 BigInt 包袱
 *   - 相似度用 `<=>`（余弦距离），需要 `vector` 扩展
 *   - upsert 用原生 ON CONFLICT
 *
 * 对外行为必须与 SqliteVecStore 一致（同一套测试通过），包括启动自愈
 * 三件套（ADR-0009）：init 做维度/索引校验并安全重建旧 schema，
 * rehydrateIndex 按计数判定是否需要重灌，rebuildVectors 以持久层
 * （embeddings 表）为唯一事实源全量重灌。换模型或跨进程写向量后
 * 若不自愈，旧向量会残留在 HNSW 里静默污染 KNN。
 */
export interface PgLike {
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[]; rowCount: number | null }>;
  /**
   * 可选：从连接池借一条专用连接（pg.Pool.connect）。
   * rebuildVectors 的「清空+重灌」必须在同一条连接的事务里完成——
   * 直接对 Pool 发 BEGIN/COMMIT，每条 query 可能落在不同连接上，
   * 事务语义不存在。无 connect 的 PgLike（测试 mock 等）退化为
   * 单语句 CTE 原子路径（见 rebuildVectors）。
   */
  connect?: () => Promise<PgLike & { release?: () => void }>;
}

export interface PgVectorStoreOptions {
  db: PgLike;
  dim: number;
  table?: string;
  /** 建表时使用的距离索引类型；HNSW 需要 pgvector >= 0.5 */
  indexType?: "hnsw" | "ivfflat" | "none";
}

/**
 * 单条 INSERT 的行数上限。每行 3 个绑定参数，1000 行 = 3000 参数，
 * 远低于 PostgreSQL 的 65535 上限；站点向量全量重灌（~7k 行）也只需
 * 个位数语句，往返从逐条 N 次降到个位数。
 */
const UPSERT_CHUNK = 1000;

export class PgVectorStore implements VectorStore {
  readonly kind = "pgvector" as const;
  readonly dim: number;
  private db: PgLike;
  private table: string;
  private indexType: "hnsw" | "ivfflat" | "none";
  private ready = false;

// 默认表 sites_vec、HNSW 索引
  constructor(opts: PgVectorStoreOptions) {
    this.db = opts.db;
    this.dim = opts.dim;
    this.table = opts.table ?? "sites_vec";
    this.indexType = opts.indexType ?? "hnsw";
  }

  private indexName(): string {
    return `${this.table}_embedding_idx`;
  }

  private createTableSql(): string {
    return `CREATE TABLE IF NOT EXISTS ${this.table} (
         site_key integer PRIMARY KEY,
         site_id text NOT NULL UNIQUE,
         embedding vector(${this.dim}) NOT NULL
       )`;
  }

  private createIndexSql(): string {
    // HNSW 用余弦距离，与归一化后的向量语义一致
    return `CREATE INDEX IF NOT EXISTS ${this.indexName()}
           ON ${this.table} USING ${this.indexType} (embedding vector_cosine_ops)`;
  }

  /**
   * 检测旧 schema 并迁移（与 sqlite-vec migrateSchema 同语义）。
   *
   * 判断依据是 pg_attribute 里的实际列定义：表已存在但 embedding 列
   * 不是 vector(当前 dim)（换模型换维度），或缺 site_id 列（旧 schema），
   * 就 DROP 重建——重建后表是空的，由 rehydrateIndex/rebuildVectors
   * 用 embeddings 持久层重灌。直接 CREATE TABLE IF NOT EXISTS 会在
   * 维度不符时静默保留旧表，之后每次 upsert 都在 SQL 层炸
   * 「expected N dimensions」，且计数永远对不上。
   */
  private async migrateSchema(db: PgLike): Promise<void> {
    const res = await db.query(
      `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS t
         FROM pg_attribute a
         JOIN pg_class c ON c.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relname = $1 AND n.nspname = current_schema()
          AND a.attnum > 0 AND NOT a.attisdropped`,
      [this.table],
    );
    const cols = res.rows as Array<{ name: string; t: string }>;
    if (cols.length === 0) return; // 表不存在，交给 CREATE TABLE
    const embedding = cols.find((c) => c.name === "embedding");
    const hasSiteId = cols.some((c) => c.name === "site_id");
    if (!hasSiteId || embedding?.t !== `vector(${this.dim})`) {
      await db.query(`DROP TABLE IF EXISTS ${this.table}`);
    }
  }

  /**
   * 索引类型校验：索引已存在但访问方法与当前 indexType 不符时
   * （如历史 ivfflat 残留），DROP 后按当前类型重建；不存在则建。
   */
  private async ensureIndex(db: PgLike): Promise<void> {
    if (this.indexType === "none") return;
    const res = await db.query(
      `SELECT indexdef FROM pg_indexes WHERE tablename = $1 AND indexname = $2`,
      [this.table, this.indexName()],
    );
    const def = (res.rows[0] as { indexdef?: string } | undefined)?.indexdef ?? "";
    if (def && !def.includes(`USING ${this.indexType}`)) {
      await db.query(`DROP INDEX IF EXISTS ${this.indexName()}`);
    }
    await db.query(this.createIndexSql());
  }

// 幂等建扩展与表：建 vector 扩展、校验并迁移旧 schema、建表、建 HNSW 余弦索引（indexType=none 时不建索引）
// 多副本并发冷启动时，有 connect() 走专用连接事务 + pg_advisory_xact_lock 串行化建表/迁移，防止 DROP/CREATE 互踩。
  async init(): Promise<void> {
    if (this.ready) return;
    if (this.db.connect) {
      const client = await this.db.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`navhub_pgvec_init_${this.table}`]);
        await client.query("CREATE EXTENSION IF NOT EXISTS vector");
        await this.migrateSchema(client);
        await client.query(this.createTableSql());
        await this.ensureIndex(client);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw err;
      } finally {
        client.release?.();
      }
      this.ready = true;
      return;
    }
    await this.db.query("CREATE EXTENSION IF NOT EXISTS vector");
    await this.migrateSchema(this.db);
    await this.db.query(this.createTableSql());
    await this.ensureIndex(this.db);
    this.ready = true;
  }

  /** 批量 INSERT 的 VALUES 片段与参数（每行 3 个参数：key/siteId/向量文本）。 */
  private batchValues(records: VectorRecord[]): { values: string; params: unknown[] } {
    const parts: string[] = [];
    const params: unknown[] = [];
    records.forEach((r, i) => {
      const base = i * 3;
      parts.push(`($${base + 1}, $${base + 2}, $${base + 3}::vector)`);
      params.push(r.key, r.siteId, toPostgresParam(normalize(r.vector)));
    });
    return { values: parts.join(","), params };
  }

  private async insertBatch(db: PgLike, records: VectorRecord[]): Promise<void> {
    // 同批重复 site_key 在多值 ON CONFLICT 里会报 "cannot affect row a second time"；
    // 按 key 去重（后写胜出），与旧逐条 upsert 的容忍语义一致。
    const deduped = [...new Map(records.map((r) => [r.key, r])).values()];
    for (let i = 0; i < deduped.length; i += UPSERT_CHUNK) {
      const slice = deduped.slice(i, i + UPSERT_CHUNK);
      const { values, params } = this.batchValues(slice);
      await db.query(
        `INSERT INTO ${this.table}(site_key, site_id, embedding) VALUES ${values}
         ON CONFLICT (site_key) DO UPDATE SET site_id = EXCLUDED.site_id, embedding = EXCLUDED.embedding`,
        params,
      );
    }
  }

// 写入向量：维度不符抛错（校验先于任何 INSERT）；整批一条多值 INSERT 按 site_key ON CONFLICT 更新
  async upsert(records: VectorRecord[]): Promise<void> {
    await this.init();
    if (records.length === 0) return;
    for (const r of records) {
      if (r.vector.length !== this.dim) {
        throw new Error(`${r.siteId} 向量维度 ${r.vector.length} != ${this.dim}`);
      }
    }
    await this.insertBatch(this.db, records);
  }

  /**
   * 计数校验（不携带向量），返回「是否需要之后用持久层重灌」。
   *
   * 与 sqlite-vec 同口径：向量表条数 vs 持久层同 (model,dim) 条数，
   * 不一致才重灌——计数一致是绝大多数启动的常态，此时只花一次
   * COUNT 点查，不把全部向量读进内存（O(N×dim) 读盘只在真不一致时发生）。
   */
  async rehydrateIndex(entries: Array<{ key: number; siteId: string }>): Promise<boolean> {
    await this.init();
    const res = await this.db.query(`SELECT COUNT(*)::int AS c FROM ${this.table}`);
    const existing = Number((res.rows[0] as { c: number } | undefined)?.c ?? 0);
    return existing !== entries.length;
  }

  /**
   * 以持久层为唯一事实源重灌（仅在 rehydrateIndex 判定计数不一致时调用）。
   *
   * 必须无条件清空：持久层记录为 0 而向量表仍有行（删除/换模型残留）时，
   * 若因 records.length===0 跳过，残留向量会永远留在索引里污染 KNN。
   * 维度不符的记录跳过（与 sqlite-vec rebuildVectors 同语义：持久层过滤
   * 已按 model+dim 收口，这里再兜一层，避免一条坏数据整批失败）。
   *
   * 原子性：有 connect()（生产 pg.Pool）时借专用连接跑单事务
   * BEGIN→DELETE→批量 INSERT→COMMIT，失败整体回滚，索引不会停在半灌状态；
   * 无 connect（仅测试 mock / 单连接驱动）时顺序 DELETE + 分片 INSERT
   * （避免数据修改 CTE 同快照下 DELETE 与 INSERT ON CONFLICT 撞同元组报错），
   * 途中失败则计数仍不一致，下次启动 rehydrateIndex 会再次触发重灌自愈。
   */
  async rebuildVectors(records: VectorRecord[]): Promise<void> {
    await this.init();
    const valid = records.filter((r) => r.vector.length === this.dim);
    if (this.db.connect) {
      const client = await this.db.connect();
      try {
        await client.query("BEGIN");
        await client.query(`DELETE FROM ${this.table}`);
        await this.insertBatch(client, valid);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw err;
      } finally {
        client.release?.();
      }
      return;
    }
    await this.db.query(`DELETE FROM ${this.table}`);
    if (valid.length === 0) return;
    await this.insertBatch(this.db, valid);
  }

  /** 一次性重灌（计数校验 + 按需重建），与 sqlite-vec 同语义。 */
  async rehydrate(records: VectorRecord[]): Promise<void> {
    if (await this.rehydrateIndex(records)) await this.rebuildVectors(records);
  }

// 按站点 id 批量删除向量
  async remove(siteIds: string[]): Promise<void> {
    await this.init();
    if (siteIds.length === 0) return;
    await this.db.query(`DELETE FROM ${this.table} WHERE site_id = ANY($1)`, [siteIds]);
  }

// 余弦距离（<=>）KNN 查询，返回距离与相似度
  async search(query: Float32Array, limit: number): Promise<VectorMatch[]> {
    // 与 SQLite 版同语义：limit<=0 直接返回空，不触发 init/任何查询
    if (limit <= 0) return [];
    await this.init();
    const res = await this.db.query(
      `SELECT site_id AS "siteId", embedding <=> $1::vector AS distance
         FROM ${this.table}
        ORDER BY embedding <=> $1::vector
        LIMIT $2`,
      [toPostgresParam(normalize(fitDimension(query, this.dim))), limit],
    );
    return (res.rows as Array<{ siteId: string; distance: number | string }>).map((r) => {
      const distance = Number(r.distance); // `<=>` 即余弦距离
      return { siteId: r.siteId, distance, similarity: clampSimilarity(1 - distance) };
    });
  }

// 向量表总行数
  async count(): Promise<number> {
    await this.init();
    const res = await this.db.query(`SELECT COUNT(*)::int AS c FROM ${this.table}`);
    return Number((res.rows[0] as { c: number } | undefined)?.c ?? 0);
  }

// 删空向量表（表结构保留）
  async clear(): Promise<void> {
    await this.init();
    await this.db.query(`DELETE FROM ${this.table}`);
  }
}

/**
 * pgvector 的文本表示：[1,2,3]。
 *
 * 委托给 codec：非有限值必须被替换掉。PG 侧虽然会显式报
 * malformed array literal，但那是在 SQL 执行期才炸，堆栈里看不出
 * 是哪个站点的 embedding 出了问题。
 */
export function toPgVector(v: Float32Array): string {
  return toPostgresParam(v);
}
