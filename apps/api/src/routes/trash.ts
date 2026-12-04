/**
 * 回收站（软删除与恢复）
 *
 * 由 server.ts 单体按域拆分而来（升级改造方案 P1-3，行为与原实现逐字节一致）。
 */
import type { FastifyPluginAsync } from "fastify";

import { indexSite } from "../index-site.ts";
import type { AppContext } from "../context.ts";
import { recordPurgedSiteIds } from "../storage.ts";

export const trashRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  /* ---------------------------- 回收站 ---------------------------- */

  /** 回收站列表（软删站点，倒序） */
  app.get("/api/trash", { config: { scope: "read" } }, async (req) => {
    const q = (req.query ?? {}) as Record<string, string>;
    const limit = Math.min(Math.max(Number(q.limit) || 100, 1), 500);
    return { items: await ctx.repo.listDeletedSites(limit) };
  });

  /** 恢复软删站点；URL 已被新站点占用时拒绝（避免恢复出重复 URL） */
  app.post("/api/trash/:id/restore", { config: { scope: "write" } }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const deleted = await ctx.repo.getDeletedSite(id);
    if (!deleted) { reply.code(404); return { error: "回收站中不存在该站点（可能已恢复或已永久删除）" }; }

    const clash = await ctx.repo.findSiteByUrl(deleted.url);
    if (clash) {
      reply.code(409);
      return { error: "同网址已存在新站点，无法恢复（可先删除新站点）", existingSiteId: clash.id };
    }

    // 若原类目在软删期间已被物理删除，安全回退至未分类（防孤儿站点）
    let fallbackCatId: string | undefined;
    if (deleted.categoryId) {
      const cat = await ctx.repo.getCategory(deleted.categoryId);
      if (!cat) {
        fallbackCatId = await ctx.repo.ensureUncategorized();
      }
    }

    /**
     * 恢复 + 类目回退必须在同一事务里。
     *
     * 原实现两步分提交：恢复成功、改类目失败时留下「已恢复但仍挂在已删类目」
     * 的半恢复状态；随后又对可能为 null 的 site 强解引用（`site!.id`），
     * 并发删除会让这里抛 TypeError → 500。现在先判空再索引。
     */
    let site = null as Awaited<ReturnType<typeof ctx.repo.restoreSite>>;
    try {
      site = await ctx.repo.withTransaction(async () => {
        const restored = await ctx.repo.restoreSite(id);
        if (!restored) return null;
        if (fallbackCatId) {
          return await ctx.repo.updateSite(id, { categoryId: fallbackCatId });
        }
        return restored;
      });
    } catch (err) {
      req.log.error({ err, id }, "回收站恢复失败，事务已回滚");
      reply.code(409);
      return { error: "恢复失败：同网址或分类约束冲突，请刷新后重试" };
    }
    if (!site) {
      reply.code(404);
      return { error: "站点已不存在（可能已被并发永久删除）" };
    }
    // 向量在软删期间保留，恢复即生效；保险起见重建一次（幂等）
    await indexSite(ctx, site.id, site.title, site.description ?? null, site.url);
    await ctx.repo.audit({ ip: req.ip, actor: req.auth.actor, actorKind: req.auth.kind, action: "site.restore", target: id });
    return site;
  });

  /** 永久删除：从回收站彻底清除（不可撤销） */
  app.delete("/api/trash/:id", { config: { scope: "admin" } }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const deleted = await ctx.repo.getDeletedSite(id);
    if (!deleted) { reply.code(404); return { error: "回收站中不存在该站点" }; }

    await ctx.repo.purgeSite(id);
    await ctx.vectors.remove([id]).catch(() => {
      // 尽力而为的附带操作：失败不影响主流程。
    });   // 永久删除才清向量
    await ctx.repo.audit({ ip: req.ip, actor: req.auth.actor, actorKind: req.auth.kind, action: "site.purge", target: id, diff: { url: deleted.url, title: deleted.title } });
    // 墓碑：purge 是物理删除，行已不存在，增量补录靠它才不会把该站复活
    // （audit 兜底会聚合，墓碑文档本身不受保留任务影响）；写失败只记日志，
    // 不阻断本次删除——审计行仍在，补录的 audit 兜底能接住。
    await recordPurgedSiteIds(ctx, [id]).catch((err) => {
      req.log.error({ err, id }, "墓碑写入失败（audit 兜底仍在）");
    });
    reply.code(204);
    return null;
  });

};
