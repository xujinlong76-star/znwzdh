/**
 * 站点索引（共享）。
 *
 * server.ts 与 jobs.ts 都要「写站点后重建检索线索」，抽成共享函数避免两份漂移。
 * 向量写入失败不算错误（模型可能不可用），但记进 capabilities.notes，不静默失效。
 */

import { siteEmbeddingText } from "@navhub/ai";
import { hashSiteId } from "@navhub/store";
import type { AppContext } from "./context.ts";

/**
 * 向量化失败处理：熔断本体已于 2026-12-29 收敛到 embedding 服务层
 * 统一处理（连续失败达阈值后快速抛 EmbeddingUnavailableError，所有
 * 调用点自动受益），本调用点不再复制一份本地熔断状态（双状态易漂移，
 * index-plugin 已证明复制会漂移）；这里只保留 note 去重——同型失败
 * 只记一条，不让 health notes 无界堆积。站点仍可被 FTS 检索，旧向量不删。
 */

export interface IndexSiteItem {
  id: string;
  title: string;
  description: string | null;
  url: string;
}

/**
 * 索引单个站点：转调批量接口。
 * @param ctx 应用上下文
 * @param id 站点 id
 * @param title 标题
 * @param description 描述
 * @param url 链接
 */
export async function indexSite(
  ctx: AppContext,
  id: string,
  title: string,
  description: string | null,
  url: string,
): Promise<void> {
  await indexSitesBatch(ctx, [{ id, title, description, url }]);
}

/**
 * 批量索引站点：编码文本写站点向量表并持久化；无 embedding 或空列表直接返回，向量写入失败只记能力备注不抛错。
 * @param ctx 应用上下文
 * @param sites 站点索引条目
 */
export async function indexSitesBatch(
  ctx: AppContext,
  sites: IndexSiteItem[],
): Promise<void> {
  if (!ctx.embedding || sites.length === 0) return;
  try {
    const texts = sites.map((s) =>
      siteEmbeddingText({ title: s.title, description: s.description, url: s.url })
    );
    // 索引编码是离线批工作（reindex/导入/发布后建索引）：background，
    // 给在线搜索/问答让路；无在线负载时照常全速消化。
    const vecs =
      typeof ctx.embedding.encodeBatch === "function"
        ? await ctx.embedding.encodeBatch(texts, { priority: "background" })
        : await Promise.all(texts.map((t) => ctx.embedding!.encode(t, { priority: "background" })));

    const vectorRecords = sites
      .map((s, idx) => {
        const v = vecs[idx];
        return v ? { key: hashSiteId(s.id), siteId: s.id, vector: v } : null;
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);

    if (vectorRecords.length > 0) {
      await ctx.vectors.upsert(vectorRecords);
      /**
       * 持久层批量写：原实现在事务内 for 循环逐条 saveEmbedding，
       * 批量导入时等于 N 次 INSERT + 一个长事务。多值 UPSERT 把往返压到
       * ceil(N/100)，且单条语句本身原子，不需要外层事务。
       */
      const persistable = sites.flatMap((site, idx) => {
        const vector = vecs[idx];
        return vector
          ? [{ siteId: site.id, model: ctx.config.embedding.model, vector }]
          : [];
      });
      await ctx.repo.saveEmbeddingsBatch(persistable);
    }
  } catch (err) {
    const note =
      "批量向量化失败：" + (err instanceof Error ? err.message : String(err));
    if (!ctx.capabilities.notes.includes(note)) {
      ctx.capabilities.notes.push(note);
    }
  }
}

