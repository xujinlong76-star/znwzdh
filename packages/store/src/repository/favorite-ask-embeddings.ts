/**
 * 问问我的收藏：收藏向量持久层（P1-1 线A 1b）。
 *
 * 与 embeddings / plugin_embeddings 同构的 BLOB 存法（vectorToBlob 拦非
 * 有限值），但键是 (user_id, site_id) 且多一列 text_hash：检索时按
 * 「模型 + 维度 + 文本哈希」三重校验复用，任一不符即视为过期重编码。
 * 这张表是派生数据——可由收藏本体（标题/描述/备注/标签）随时重算，
 * 因此不进导出包；注销时随用户删除（data-inventory 登记 delete）。
 */
import type { Repository } from "../repository.ts";
import { vectorToBlob } from "../vector/types.ts";

export interface FavoriteAskEmbeddingRow {
  siteId: string;
  model: string;
  dim: number;
  vector: Float32Array;
  textHash: string;
}

/** 读某用户全部收藏问答向量（按 siteId 建索引返回；向量为空/过短的行跳过）。 */
export async function getFavoriteAskEmbeddings(
  repo: Repository,
  userId: string,
): Promise<Map<string, FavoriteAskEmbeddingRow>> {
  const rows = await repo.raw(
    "SELECT site_id AS siteId, model, dim, vector, text_hash AS textHash FROM favorite_ask_embeddings WHERE user_id = ?",
    [userId],
  );
  const out = new Map<string, FavoriteAskEmbeddingRow>();
  for (const r of rows) {
    const buf = r.vector as Buffer | Uint8Array | null;
    if (!buf) continue;
    const bytes = buf instanceof Uint8Array ? buf : Buffer.from(buf as ArrayBuffer);
    const copy = Buffer.from(bytes);
    if (copy.byteLength < 4) continue;
    out.set(String(r.siteId), {
      siteId: String(r.siteId),
      model: String(r.model),
      dim: Number(r.dim),
      vector: new Float32Array(copy.buffer, copy.byteOffset, Math.floor(copy.byteLength / 4)),
      textHash: String(r.textHash),
    });
  }
  return out;
}

/**
 * 批量写入收藏问答向量（多值 UPSERT 分片，与 saveEmbeddingsBatch 同口径）。
 * 每行 7 个绑定参数，50 行 = 350 参数，对 SQLite 999 上限留余量。
 */
const FAVORITE_ASK_UPSERT_CHUNK = 50;

export async function saveFavoriteAskEmbeddingsBatch(
  repo: Repository,
  userId: string,
  records: Array<{ siteId: string; model: string; vector: Float32Array; textHash: string }>,
): Promise<void> {
  if (records.length === 0) return;
  const now = Date.now();
  for (let i = 0; i < records.length; i += FAVORITE_ASK_UPSERT_CHUNK) {
    const slice = records.slice(i, i + FAVORITE_ASK_UPSERT_CHUNK);
    const values: string[] = [];
    const params: unknown[] = [];
    for (const record of slice) {
      const buf = vectorToBlob(record.vector);
      values.push("(?,?,?,?,?,?,?)");
      params.push(userId, record.siteId, record.model, record.vector.length, buf, record.textHash, now);
    }
    await repo.run(
      `INSERT INTO favorite_ask_embeddings (user_id, site_id, model, dim, vector, text_hash, updated_at) VALUES ${values.join(",")}
       ON CONFLICT (user_id, site_id) DO UPDATE SET model = excluded.model, dim = excluded.dim, vector = excluded.vector, text_hash = excluded.text_hash, updated_at = excluded.updated_at`,
      params,
    );
  }
}

/** 删除某用户全部收藏问答向量（注销路径由 data-inventory 通用 delete 覆盖，此为显式清理入口）。 */
export async function deleteFavoriteAskEmbeddings(repo: Repository, userId: string): Promise<void> {
  await repo.run("DELETE FROM favorite_ask_embeddings WHERE user_id = ?", [userId]);
}
