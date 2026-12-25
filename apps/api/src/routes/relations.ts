/**
 * 站点实体关系图谱与平替生态路由 (Site Relations & Knowledge Graph Routes)
 *
 * 负责站点间强类型关系（平替 alternative / 生态搭配 complementary / 套件 part_of / 基础 upstream / 镜像 mirror / 关联 related）、
 * 双向关联查询与局部自我中心图谱（Ego Knowledge Graph）API。
 */
import type { FastifyPluginAsync } from "fastify";
import { CONTROLLED_RELATION_TYPES, RelationsUpdateInput } from "@navhub/core";
import type { AppContext } from "../context.ts";
import { badRequest, canSeeUnpublishedSites, IDENTITY_VARY, notFound, parseIntParam, siteVisibleToCaller } from "./shared.ts";
import { isPubliclyVisibleSite } from "../storage.ts";
import { toolFactsOf } from "../site-decision.ts";

// 注册关系路由：关系类型、站点关系与关系图（读公开）
export const relationRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  /**
   * 获取支持的实体关系类型及其对称性、中英文说明
   */
  app.get("/api/relations/types", { config: { scope: "public", cache: { maxAge: 3600 } } }, async () => {
    return { types: Object.values(CONTROLLED_RELATION_TYPES) };
  });

  /**
   * 获取指定站点的双向实体关系
   */
  app.get("/api/sites/:id/relations", { config: { scope: "public", cache: { maxAge: 60, etag: true, vary: IDENTITY_VARY } } }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const site = await ctx.repo.getSite(id);
    if (!site || !siteVisibleToCaller(ctx, req as never, site)) {
      return notFound(reply, "站点不存在");
    }

    // PR-B：中心站可见不等于邻居可见——不能看未发布站的调用方只拿公开
    // 邻居（total 按过滤后 all 重算）；能看未发布保留编辑面全量。
    const detailed = await ctx.repo.getDetailedSiteRelations(
      id,
      canSeeUnpublishedSites(ctx, req as never) ? undefined : { isSiteVisible: isPubliclyVisibleSite },
    );
    // 战略轮次19：平替直答实验——给每条关系附目标站核验事实（按 targetUrl
    // 命中 tool-facts，未命中为 null）。前端双核验门控后才显示首选平替，
    // 无核验不下结论；此处只透传事实信封，不做推荐判断。
    const enrich = <T extends { targetUrl?: string | null }>(rows: T[]) =>
      rows.map((r) => ({ ...r, targetToolFacts: r.targetUrl ? toolFactsOf({ url: r.targetUrl }) : null }));
    return {
      siteId: id,
      siteTitle: site.title,
      outgoing: enrich(detailed.outgoing),
      incoming: enrich(detailed.incoming),
      all: enrich(detailed.all),
      total: detailed.all.length,
    };
  });

  /**
   * 覆盖设置站点的出边实体关系
   */
  app.put("/api/sites/:id/relations", { config: { scope: "write" } }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const site = await ctx.repo.getSite(id);
    if (!site) {
      return notFound(reply, "站点不存在");
    }

    const body = RelationsUpdateInput.safeParse(req.body ?? {});

    if (!body.success) {
      return badRequest(reply, "参数无效", body.error.issues);
    }

    await ctx.repo.setSiteRelations(id, body.data.relations);

    await ctx.repo.audit({
      ip: req.ip,
      actor: req.auth.actor,
      actorKind: req.auth.kind,
      action: "site.relations.update",
      target: id,
      diff: { count: body.data.relations.length },
    });

    const updated = await ctx.repo.getDetailedSiteRelations(id);
    return {
      ok: true,
      siteId: id,
      total: updated.all.length,
      relations: updated.all,
    };
  });

  /**
   * 获取以该站点为中心的局部知识图谱 (Ego-Graph)
   */
  app.get("/api/sites/:id/graph", { config: { scope: "public", cache: { maxAge: 60, etag: true, vary: IDENTITY_VARY } } }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const maxNeighbors = parseIntParam((req.query as Record<string, unknown>)?.maxNeighbors, 15, 1, 50);

    const site = await ctx.repo.getSite(id);
    if (!site || !siteVisibleToCaller(ctx, req as never, site)) {
      return notFound(reply, "站点不存在");
    }
    const graph = await ctx.repo.getSiteKnowledgeGraph(
      id,
      maxNeighbors,
      canSeeUnpublishedSites(ctx, req as never) ? undefined : { isSiteVisible: isPubliclyVisibleSite },
    );
    if (!graph) {
      return notFound(reply, "站点不存在");
    }

    return graph;
  });
};
