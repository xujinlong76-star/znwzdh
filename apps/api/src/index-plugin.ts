/**
 * 插件语义索引（共享）。
 *
 * 与 index-site.ts 同构：审核上架 / 导入 / 种子导入后重建插件向量；
 * 向量写入失败不算错误（模型可能不可用），但记进 capabilities.notes，不静默失效。
 *
 * 与站点的关键差异：插件使用**独立的向量表**（plugins_vec / plugin_embeddings），
 * 不与站点共享 top-N 名额；业务 id 统一为 "plugin:<slug>"（见 @navhub/store 的
 * pluginVectorId），search 结果靠该前缀无歧义映射回插件。
 */

import { pluginEmbeddingText } from "@navhub/ai";
import { hashSiteId, pluginVectorId } from "@navhub/store";
import type { PluginManifest } from "@navhub/core";
import type { AppContext } from "./context.ts";

/**
 * note 去重（2026-12-29 全站审计 A4）：熔断本体已收敛到 embedding
 * 服务层统一处理，本调用点只保证同型失败 note 只记一条——此前无去重
 * 无上限 push，模型永久不可用时 health notes 堆积、响应放大。
 */
function pushNoteOnce(ctx: AppContext, note: string): void {
  if (!ctx.capabilities.notes.includes(note)) {
    ctx.capabilities.notes.push(note);
  }
}

export interface IndexPluginItem {
  slug: string;
  name: string;
  description: string | null;
  kind: string;
  tags: string[];
  /** site-pack 的站点标题样例（强语义信号；取前 12 个） */
  sampleTitles?: string[] | undefined;
}

/** 从已校验清单构造索引条目（审核 / 导入 / 种子 / reindex 共用，避免多份漂移） */
export function indexItemFromManifest(slug: string, manifest: PluginManifest): IndexPluginItem {
  const payload = manifest.payload as { sites?: Array<{ title?: string }> } | undefined;
  const sampleTitles =
    manifest.kind === "site-pack" && Array.isArray(payload?.sites)
      ? payload.sites
          .map((s) => s?.title)
          .filter((t): t is string => Boolean(t))
          .slice(0, 12)
      : undefined;
  return {
    slug,
    name: manifest.name,
    description: manifest.description ?? null,
    kind: manifest.kind,
    tags: manifest.tags ?? [],
    sampleTitles,
  };
}

/**
 * 索引单个插件：转调批量接口。
 * @param ctx 应用上下文
 * @param item 插件索引条目
 */
export async function indexPlugin(ctx: AppContext, item: IndexPluginItem): Promise<void> {
  await indexPluginsBatch(ctx, [item]);
}

/**
 * 批量索引插件：编码文本写独立插件向量表并持久化；无 embedding 或空列表直接返回，向量写入失败只记能力备注不抛错。
 * @param ctx 应用上下文
 * @param plugins 插件索引条目
 */
export async function indexPluginsBatch(
  ctx: AppContext,
  plugins: IndexPluginItem[],
): Promise<void> {
  if (!ctx.embedding || plugins.length === 0) return;
  try {
    const texts = plugins.map((p) =>
      pluginEmbeddingText({
        name: p.name,
        description: p.description,
        kind: p.kind,
        tags: p.tags,
        sampleTitles: p.sampleTitles,
      })
    );
    // 索引编码是离线批工作（reindex/种子同步/发布后建索引）：background，
    // 给在线搜索/问答让路；无在线负载时照常全速消化。
    const vecs =
      typeof ctx.embedding.encodeBatch === "function"
        ? await ctx.embedding.encodeBatch(texts, { priority: "background" })
        : await Promise.all(texts.map((t) => ctx.embedding!.encode(t, { priority: "background" })));

    const vectorRecords = plugins
      .map((p, idx) => {
        const v = vecs[idx];
        return v
          ? { key: hashSiteId(pluginVectorId(p.slug)), siteId: pluginVectorId(p.slug), vector: v }
          : null;
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);

    if (vectorRecords.length > 0) {
      await ctx.pluginVectors.upsert(vectorRecords);
      await ctx.repo.withTransaction(async () => {
        for (let i = 0; i < plugins.length; i++) {
          const v = vecs[i];
          const p = plugins[i];
          if (v && p) {
            await ctx.repo.savePluginEmbedding(p.slug, ctx.config.embedding.model, v);
          }
        }
      });
    }
  } catch (err) {
    pushNoteOnce(
      ctx,
      "插件向量化失败：" + (err instanceof Error ? err.message : String(err)),
    );
  }
}

/**
 * 插件离开上架状态（驳回 / 下架 / 更新回待审）时清掉向量。
 * 检索侧本就有 published 门禁，这里清掉是为了不让陈旧向量继续占 KNN 名额。
 */
export async function removePluginIndex(ctx: AppContext, slug: string): Promise<void> {
  try {
    await ctx.pluginVectors.remove([pluginVectorId(slug)]);
    await ctx.repo.deletePluginEmbedding(slug);
    // 删除与发布可跨请求竞态；若期间已重新上架，按当前清单恢复索引。
    const current = await ctx.repo.getPluginBySlug(slug);
    if (current?.status === "published" && ctx.embedding) {
      await indexPlugin(ctx, indexItemFromManifest(current.slug, current.manifest));
    }
  } catch (err) {
    pushNoteOnce(
      ctx,
      "插件向量清理失败：" + (err instanceof Error ? err.message : String(err)),
    );
  }
}
