/**
 * 分类与标签体系智能治理路由 (Taxonomy Governance Routes)
 *
 * 提供全站分类/标签健康度审计、治理提案查询、单条/批量人工审核采纳与驳回接口。
 */
import type { FastifyPluginAsync } from "fastify";
import { TaxonomyApplyInput, TaxonomyAuditInput, TaxonomyBatchInput } from "@navhub/core";
import type { AppContext } from "../context.ts";
import { computeTagLongTailStats } from "@navhub/store";
import { badRequest, markCursorPaginationDeprecated, parsePagination } from "./shared.ts";

// 注册分类法路由：标签提案、统计、审计与应用（admin）
export const taxonomyRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  /**
   * 查询治理提案列表
   */
  app.get("/api/taxonomy/proposals", { config: { scope: "read" } }, async (req, reply) => {
    const query = req.query as Record<string, string | undefined>;
    const status = query.status;
    const kind = query.kind;
    const { limit, offset } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 200 });
    // Keyset 游标（M12）：`?cursor=` 走 WHERE (confidence,created_at,id) 谓词，
    // 不再 OFFSET；nextCursor 随页返回，无下一页时为 null。无效游标由全局
    // 错误处理器映射成 400 INVALID_CURSOR。
    // @deprecated 游标分页已废弃（仍可用）：请用 limit/offset 翻页。
    const cursor = typeof query.cursor === "string" && query.cursor ? query.cursor : undefined;
    if (cursor) markCursorPaginationDeprecated(reply);

    return ctx.repo.listTaxonomyProposals({ status, kind, limit, offset, cursor });
  });

  /**
   * 标签长尾分布统计（只读、公开）。
   *
   * 让运营看清「1047 个标签里 66% 只被 1 站使用、81% <=2、仅 7.5% >=5」的长尾现状，
   * 而不依赖跑全站审计。复用 store.computeTagLongTailStats，口径与前端 TAG_LINK_MIN 一致。
   */
  app.get("/api/taxonomy/tags/stats", {
    config: {
      scope: "public",
      // 公开只读聚合：每次调用全量 listTagsWithCounts 算长尾，响应无身份、随标签治理低频变化。
      // 60s + ETag（与 categories 同档），未声明 cache 会被 onSend 钩子一律改写 no-store。
      cache: { maxAge: 60, etag: true },
    },
  }, async () => {
    return computeTagLongTailStats(ctx.repo);
  });

  /**
   * 触发分类与标签全站健康度审计
   */
  app.post("/api/taxonomy/audit", { config: { scope: "write" } }, async (req, reply) => {
    const body = TaxonomyAuditInput.safeParse(req.body ?? {});

    if (!body.success) {
      return badRequest(reply, "参数无效", body.error.issues);
    }

    const result = await ctx.repo.runTaxonomyAudit(body.data);
    return {
      ok: true,
      dryRun: body.data.dryRun,
      proposalsCount: result.proposalsCount,
      byKind: result.byKind,
      proposals: result.proposals,
    };
  });

  /**
   * 采纳单条治理提案并执行相关业务变更
   *
   * body 可选：category_gap 需要审核人补齐「建在哪个父级下 / 英文名 / 图标」。
   * 一级根不由提案新增 —— 那必须是类目管理页上的显式决策。
   */
  app.post("/api/taxonomy/proposals/:id/apply", { config: { scope: "write" } }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const actor = req.auth.actor ?? "admin";
    const body = TaxonomyApplyInput.safeParse(req.body ?? {});
    if (!body.success) {
      return badRequest(reply, "参数无效", body.error.issues);
    }

    try {
      const result = await ctx.repo.applyTaxonomyProposal(id, actor, body.data);
      return { ok: true, message: result.message, proposal: result.proposal };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return badRequest(reply, msg);
    }
  });

  /**
   * 驳回单条治理提案
   */
  app.post("/api/taxonomy/proposals/:id/dismiss", { config: { scope: "write" } }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const actor = req.auth.actor ?? "admin";

    try {
      const result = await ctx.repo.dismissTaxonomyProposal(id, actor);
      return { ok: true, proposal: result.proposal };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return badRequest(reply, msg);
    }
  });

  /**
   * 批量采纳或驳回治理提案
   */
  app.post("/api/taxonomy/proposals/batch", { config: { scope: "write" } }, async (req, reply) => {
    const body = TaxonomyBatchInput.safeParse(req.body ?? {});

    if (!body.success) {
      return badRequest(reply, "参数无效", body.error.issues);
    }

    const { ids, action } = body.data;
    const actor = req.auth.actor ?? "admin";
    let successCount = 0;
    const errors: string[] = [];

    for (const id of ids) {
      try {
        if (action === "apply") {
          await ctx.repo.applyTaxonomyProposal(id, actor);
        } else {
          await ctx.repo.dismissTaxonomyProposal(id, actor);
        }
        successCount++;
      } catch (err) {
        errors.push(`${id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    return {
      ok: true,
      action,
      total: ids.length,
      successCount,
      failedCount: errors.length,
      errors,
    };
  });
};
