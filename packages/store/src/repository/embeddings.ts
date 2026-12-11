import type { Repository } from "../repository.ts";
import { hashSiteId, pluginVectorId, vectorToBlob } from "../vector/types.ts";

// 保存站点向量（按 site_id UPSERT）：写前过 vectorToBlob 拦非有限值
export async function saveEmbedding(repo: Repository, siteId: string, model: string, vector: Float32Array): Promise<void> {
  // 过 vectorToBlob：非有限值会在 BLOB 里静默存活，之后 rehydrate
  // 把它灌回 vec0，整个 KNN 索引的距离都变成 NaN 且不报错
  const buf = vectorToBlob(vector);
  await repo.run(
    `INSERT INTO embeddings (site_id, model, dim, vector, updated_at) VALUES (?,?,?,?,?)
     ON CONFLICT (site_id) DO UPDATE SET model = excluded.model, dim = excluded.dim, vector = excluded.vector, updated_at = excluded.updated_at`,
    [siteId, model, vector.length, buf, Date.now()],
  );
}

/**
 * 单条语句的向量批量写入分片。
 *
 * 每行 5 个绑定参数，100 行 = 500 参数——对 SQLite 老构建的 999 上限留出余量，
 * 也远低于 PostgreSQL 的 65535。再大就要靠多语句，单语句的原子性收益会被抵消。
 */
const EMBEDDING_UPSERT_CHUNK = 100;

/**
 * 批量写入站点向量（同一事务语义，一条多值 UPSERT）。
 *
 * 背景：`indexSitesBatch` 原先是「事务内逐条 saveEmbedding」——200 条导入就是
 * 200 次 INSERT + 一个长事务。改成多值 UPSERT 后往返次数降到 2 次（200 条）。
 *
 * 语义与 `saveEmbedding` 严格一致，包括 `vectorToBlob` 的非有限值拦截：
 * NaN/Infinity 一旦进了 BLOB，rehydrate 后会让整个 KNN 索引的距离变成 NaN
 * 且不报错，所以校验必须保留在写入前，而不是依赖调用方。
 */
export async function saveEmbeddingsBatch(
  repo: Repository,
  records: Array<{ siteId: string; model: string; vector: Float32Array }>,
): Promise<void> {
  if (records.length === 0) return;
  const now = Date.now();
  for (let i = 0; i < records.length; i += EMBEDDING_UPSERT_CHUNK) {
    const slice = records.slice(i, i + EMBEDDING_UPSERT_CHUNK);
    const values: string[] = [];
    const params: unknown[] = [];
    for (const record of slice) {
      const buf = vectorToBlob(record.vector);
      values.push("(?,?,?,?,?)");
      params.push(record.siteId, record.model, record.vector.length, buf, now);
    }
    await repo.run(
      `INSERT INTO embeddings (site_id, model, dim, vector, updated_at) VALUES ${values.join(",")}
       ON CONFLICT (site_id) DO UPDATE SET model = excluded.model, dim = excluded.dim, vector = excluded.vector, updated_at = excluded.updated_at`,
      params,
    );
  }
}

/**
 * 读取持久层向量，可按模型/维度过滤。
 *
 * 过滤是必要的：换模型或换维度后旧向量仍在 embeddings 表里，若全量灌进
 * vec0，维度不符的记录会被 rehydrate 跳过，但计数已把它算进去 ——
 * 于是「表里条数」永远对不上「实际灌入条数」，每次启动都触发全量重建；
 * 若维度恰好相同，旧模型的向量则会混入 KNN，污染检索结果。
 */
export async function savedEmbeddings(
  repo: Repository,
  filter?: { model?: string; dim?: number },
): Promise<Array<{ key: number; siteId: string; vector: Float32Array }>> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (filter?.model) {
    conditions.push("model = ?");
    params.push(filter.model);
  }
  if (filter?.dim) {
    conditions.push("dim = ?");
    params.push(filter.dim);
  }
  const where = conditions.length > 0 ? ` WHERE ${conditions.join(" AND ")}` : "";
  // 别名必须全小写：PG 折叠未加引号别名且 io.raw 统一小写键，驼峰别名在 PG 上读不到（ADR-0009 实测）
  const rows = await repo.raw(`SELECT site_id AS siteid, vector FROM embeddings${where}`, params);
  const out: Array<{ key: number; siteId: string; vector: Float32Array }> = [];
  for (const r of rows) {
    const buf = r.vector as Buffer | Uint8Array | null;
    if (!buf) continue;
    const bytes = buf instanceof Uint8Array ? buf : Buffer.from(buf as ArrayBuffer);
    const copy = Buffer.from(bytes);
out.push({
      key: hashSiteId(String(r.siteid)),
      siteId: String(r.siteid),
      vector: new Float32Array(copy.buffer, copy.byteOffset, Math.floor(copy.byteLength / 4)),
    });
  }
  return out;
}

/**
 * 轻量向量索引：只取 `site_id`，用于启动时恢复进程内 key↔siteId 映射。
 *
 * 为什么需要：`savedEmbeddings` 会把每条向量 BLOB 读出并拷贝（O(N×dim) 读盘 +
 * 内存峰值），而 `SqliteVecStore.rehydrate` 只有在「vec0 计数与持久层不一致」时
 * 才真正需要向量。行集口径必须与 `savedEmbeddings` **完全一致**（同 model/dim
 * 过滤、同跳过 NULL 向量）——否则计数校验会永远不匹配、每次启动都触发全量重建。
 */
export async function savedEmbeddingIndex(
  repo: Repository,
  filter?: { model?: string; dim?: number },
): Promise<Array<{ key: number; siteId: string }>> {
  const conditions: string[] = ["vector IS NOT NULL"];
  const params: unknown[] = [];
  if (filter?.model) {
    conditions.push("model = ?");
    params.push(filter.model);
  }
  if (filter?.dim) {
    conditions.push("dim = ?");
    params.push(filter.dim);
  }
  const rows = await repo.raw(`SELECT site_id AS siteid FROM embeddings WHERE ${conditions.join(" AND ")}`, params);
  return rows.map((r) => ({ key: hashSiteId(String(r.siteid)), siteId: String(r.siteid) }));
}

/* ------------------------------------------------------------------ *
 * 插件向量：与站点同构，但落在独立的 plugin_embeddings 表 / plugins_vec 表
 * ------------------------------------------------------------------ */

export async function savePluginEmbedding(repo: Repository, slug: string, model: string, vector: Float32Array): Promise<void> {
  // 与 saveEmbedding 同口径：非有限值会在 BLOB 里静默存活，之后 rehydrate
  // 灌回 vec0，整个 KNN 索引的距离都变成 NaN 且不报错
  const buf = vectorToBlob(vector);
  await repo.run(
    `INSERT INTO plugin_embeddings (slug, model, dim, vector, updated_at) VALUES (?,?,?,?,?)
     ON CONFLICT (slug) DO UPDATE SET model = excluded.model, dim = excluded.dim, vector = excluded.vector, updated_at = excluded.updated_at`,
    [slug, model, vector.length, buf, Date.now()],
  );
}

/** 读插件持久化向量（可按模型 / 维度过滤）：siteId 用 plugin:<slug> 形态，便于与站点向量同批灌入 KNN。 */
export async function savedPluginEmbeddings(
  repo: Repository,
  filter?: { model?: string; dim?: number },
): Promise<Array<{ key: number; siteId: string; vector: Float32Array }>> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (filter?.model) {
    conditions.push("model = ?");
    params.push(filter.model);
  }
  if (filter?.dim) {
    conditions.push("dim = ?");
    params.push(filter.dim);
  }
  const where = conditions.length > 0 ? ` WHERE ${conditions.join(" AND ")}` : "";
  const rows = await repo.raw(`SELECT slug, vector FROM plugin_embeddings${where}`, params);
  const out: Array<{ key: number; siteId: string; vector: Float32Array }> = [];
  for (const r of rows) {
    const buf = r.vector as Buffer | Uint8Array | null;
    if (!buf) continue;
    const bytes = buf instanceof Uint8Array ? buf : Buffer.from(buf as ArrayBuffer);
    const copy = Buffer.from(bytes);
    const siteId = pluginVectorId(String(r.slug));
out.push({
      key: hashSiteId(siteId),
      siteId,
      vector: new Float32Array(copy.buffer, copy.byteOffset, Math.floor(copy.byteLength / 4)),
    });
  }
  return out;
}

/** 插件向量的轻量索引（同 `savedPluginEmbeddings` 行集口径；只取 slug）。 */
export async function savedPluginEmbeddingIndex(
  repo: Repository,
  filter?: { model?: string; dim?: number },
): Promise<Array<{ key: number; siteId: string }>> {
  const conditions: string[] = ["vector IS NOT NULL"];
  const params: unknown[] = [];
  if (filter?.model) {
    conditions.push("model = ?");
    params.push(filter.model);
  }
  if (filter?.dim) {
    conditions.push("dim = ?");
    params.push(filter.dim);
  }
  const rows = await repo.raw(`SELECT slug FROM plugin_embeddings WHERE ${conditions.join(" AND ")}`, params);
  return rows.map((r) => {
    const siteId = pluginVectorId(String(r.slug));
    return { key: hashSiteId(siteId), siteId };
  });
}

// 取某插件的持久化向量；没有或过短返回 null
export async function getPluginEmbedding(repo: Repository, slug: string): Promise<Float32Array | null> {
  const rows = await repo.raw("SELECT vector FROM plugin_embeddings WHERE slug = ? LIMIT 1", [slug]);
  const buf = rows[0]?.vector as Buffer | Uint8Array | null | undefined;
  if (!buf) return null;
  const bytes = buf instanceof Uint8Array ? buf : Buffer.from(buf as ArrayBuffer);
  const copy = Buffer.from(bytes);
  if (copy.byteLength < 4) return null;
  return new Float32Array(copy.buffer, copy.byteOffset, Math.floor(copy.byteLength / 4));
}

// 删除某插件的持久化向量
export async function deletePluginEmbedding(repo: Repository, slug: string): Promise<void> {
  await repo.run("DELETE FROM plugin_embeddings WHERE slug = ?", [slug]);
}
