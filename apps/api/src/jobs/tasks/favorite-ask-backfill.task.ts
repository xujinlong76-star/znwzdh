/**
 * 收藏问答向量回填任务（favorite_ask_backfill，P1-1 线A 1b）。
 *
 * 职责：把某用户缺失/过期的收藏问答向量补齐落库——首问时超出内联编码
 * 上限的条目、模型切换后的全量失效、备注批量编辑后的过期行，都靠它
 * 在后台收敛；问答请求路径只编码内联上限内的条目，不被全量编码拖住。
 *
 * 单飞：入队侧按 userId 查重（enqueueFavoriteAskBackfill），执行侧
 * maxConcurrency=1；限速：分批编码、批间短暂停顿，不与在线问答抢推理。
 * 幂等：每批写前按当时文本重算哈希——回填期间备注又被改的条目按新
 * 文本编码落库，不会把旧向量盖回去。
 */
import type { AppContext } from "../../context.ts";
import {
  askRetrievalText,
  askRetrievalTextHash,
  loadAskCorpus,
} from "../../ask-retrieval.ts";

/** 每批编码条数（与推理并发匹配，批间停顿限速）。 */
const BACKFILL_BATCH = 32;
const BACKFILL_PAUSE_MS = 50;

/**
 * 回填某用户的收藏问答向量：只编码缺失/过期条目并落库；模型未就绪时直接返回（下次入队再试）。
 * @param ctx 应用上下文
 * @param payload userId（规范化身份）
 */
export async function handleFavoriteAskBackfill(
  ctx: AppContext,
  payload: { userId?: string },
): Promise<void> {
  const userId = payload.userId;
  if (!userId) throw new Error("favorite_ask_backfill 需要 userId");
  const embed = ctx.embedding;
  if (!embed) return;

  const corpus = await loadAskCorpus(ctx, userId);
  if (corpus.length === 0) return;
  const persisted = await ctx.repo.getFavoriteAskEmbeddings(userId);

  const stale = corpus.filter((c) => {
    const row = persisted.get(c.siteId);
    return !row || row.model !== embed.model || row.dim !== embed.dim || row.textHash !== askRetrievalTextHash(c);
  });
  for (let i = 0; i < stale.length; i += BACKFILL_BATCH) {
    const batch = stale.slice(i, i + BACKFILL_BATCH);
    // 回填是离线批工作：background，不挤占在线问答/搜索的 interactive 槽位
    const vecs = await embed.encodeBatch(
      batch.map((c) => askRetrievalText(c)),
      { priority: "background" },
    );
    const records = batch.flatMap((c, j) => {
      const vec = vecs[j];
      return vec
        ? [{ siteId: c.siteId, model: embed.model, vector: vec, textHash: askRetrievalTextHash(c) }]
        : [];
    });
    await ctx.repo.saveFavoriteAskEmbeddingsBatch(userId, records);
    if (i + BACKFILL_BATCH < stale.length) {
      await new Promise((r) => setTimeout(r, BACKFILL_PAUSE_MS));
    }
  }
}
