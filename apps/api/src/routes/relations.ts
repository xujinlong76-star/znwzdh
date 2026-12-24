/**
 * 站点实体关系图谱与平替生态路由 (Site Relations & Knowledge Graph Routes)
 *
 * 负责站点间强类型关系（平替 alternative / 生态搭配 complementary / 套件 part_of / 基础 upstream / 镜像 mirror / 关联 related）、
 * 双向关联查询与局部自我中心图谱（Ego Knowledge Graph）API。
 */
import type { FastifyPluginAsync } from "fastify";
import {
  CONTROLLED_RELATION_TYPES,
  RelationsUpdateInput,
  alternativeHealthGate,
  isExcludedAlternativeTarget,
  type SiteRelation,
} from "@navhub/core";
import type { AppContext } from "../context.ts";
import { badRequest, notFound, parseIntParam, siteVisibleToCaller } from "./shared.ts";
import { toolFactsOf } from "../site-decision.ts";

/**
 * A 级平替目标门槛（149 规格 §5，2026-12-24 第273线）：relations
 * alternative 是唯一可宣称「对标平替」的策展关系，目标存活门槛与
 * B/C 兜底（/api/rank/alternatives）共用 @navhub/core alternative-gate
 * 单源共享谓词，不另写一套——目标 status=broken 或巡检 dead 档一律剔除，
 * bot-blocked 永不进 dead 档（suspect-bot 保留、usableClaim=false），
 * usableClaim 仅 status=active + fresh(0<=age<=7 天) + 巡检 ok。
 * 每行按其自身 target 判定：outgoing 看目标站，incoming 看被指向的
 * 本站，all 里的反向推导行看推导后的目标站。非 alternative 关系
 * 不是平替宣称，不剔除、不标 tier。无 targetSiteId 的行（metadata
 * 兜底/站外策展）按 targetUrl 精确解析站内目标再判定；站外未知
 * 目标无存活证据，保留但 healthGate=unchecked、usableClaim=false。
 * targetSiteId 指向已软删/已消失的站内目标时剔除（目标已不在目录，
 * 不得继续作对标平替推荐）。只加字段向后兼容；PUT 写回显不走本
 * 门槛（运营须能看见自己刚写入的边，公开推荐面才剔除）。
 */
type GatedRelationRow = SiteRelation & {
  tier?: "A";
  claimLabel?: string;
  healthGate?: ReturnType<typeof alternativeHealthGate>;
};

type AlternativeTargetSite = Awaited<ReturnType<AppContext["repo"]["findSiteByUrl"]>>;

/**
 * 图谱超取量（369 B 方案）：store 先 slice 再由路由剔 dead/broken
 * alternative 时被剔边占位不补位，路由层超取 min(4N,200)、过门槛后
 * 截回 maxNeighbors。窗口剔除率 <=75% 且有货时填满 N；>75% 残余
 * 缩水有界登记，不冒充精确修复。封顶 200 不放大响应体（仍 <=N 边）。
 */
export function graphFetchNeighbors(maxNeighbors: number): number {
  return Math.min(maxNeighbors * 4, 200);
}

/** 图谱 ext- 边 findSiteByUrl 分片并发上限（仅图谱面，GET 面不动）。 */
export const GRAPH_EXT_RESOLVE_BATCH = 16;

/** 一次解析全部 alternative 行的目标站（id 批量 + 无 id 行按 URL 精确解析）。 */
async function resolveAlternativeTargets(
  ctx: AppContext,
  rows: SiteRelation[],
): Promise<{ byId: Map<string, AlternativeTargetSite>; byUrl: Map<string, AlternativeTargetSite> }> {
  const altRows = rows.filter((r) => r.relationType === "alternative");
  const targetIds = [...new Set(altRows.map((r) => r.targetSiteId).filter((v): v is string => Boolean(v)))];
  const byId = new Map<string, AlternativeTargetSite>(
    targetIds.length > 0 ? await ctx.repo.getSitesByIds(targetIds) : [],
  );
  const unresolvedUrls = [...new Set(altRows.filter((r) => !r.targetSiteId).map((r) => r.targetUrl))];
  const byUrl = new Map<string, AlternativeTargetSite>();
  await Promise.all(
    unresolvedUrls.map(async (url) => {
      byUrl.set(url, await ctx.repo.findSiteByUrl(url).catch(() => null));
    }),
  );
  return { byId, byUrl };
}

function gateAlternativeRelations(
  rows: SiteRelation[],
  targets: { byId: Map<string, AlternativeTargetSite>; byUrl: Map<string, AlternativeTargetSite> },
  now: number,
): GatedRelationRow[] {
  const gated: GatedRelationRow[] = [];
  for (const row of rows) {
    if (row.relationType !== "alternative") {
      gated.push(row);
      continue;
    }
    const target = row.targetSiteId ? targets.byId.get(row.targetSiteId) : targets.byUrl.get(row.targetUrl);
    if (row.targetSiteId && !target) continue;
    if (target && isExcludedAlternativeTarget(target, now)) continue;
    gated.push({
      ...row,
      tier: "A" as const,
      claimLabel: "对标平替",
      healthGate: target
        ? alternativeHealthGate(target, now)
        : { state: "unchecked" as const, usableClaim: false, lastCheckedAt: null },
    });
  }
  return gated;
}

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
  app.get("/api/sites/:id/relations", { config: { scope: "public", cache: { maxAge: 60, etag: true } } }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const site = await ctx.repo.getSite(id);
    if (!site || !siteVisibleToCaller(ctx, req as never, site)) {
      return notFound(reply, "站点不存在");
    }

    const detailed = await ctx.repo.getDetailedSiteRelations(id);
    // A 级门槛先行（broken/dead alternative 目标剔除），再附核验事实。
    const now = Date.now();
    const targets = await resolveAlternativeTargets(ctx, [
      ...detailed.outgoing,
      ...detailed.incoming,
      ...detailed.all,
    ]);
    const outgoing = gateAlternativeRelations(detailed.outgoing, targets, now);
    const incoming = gateAlternativeRelations(detailed.incoming, targets, now);
    const all = gateAlternativeRelations(detailed.all, targets, now);
    // 战略轮次19：平替直答实验——给每条关系附目标站核验事实（按 targetUrl
    // 命中 tool-facts，未命中为 null）。前端双核验门控后才显示首选平替，
    // 无核验不下结论；此处只透传事实信封，不做推荐判断。
    const enrich = <T extends { targetUrl?: string | null }>(rows: T[]) =>
      rows.map((r) => ({ ...r, targetToolFacts: r.targetUrl ? toolFactsOf({ url: r.targetUrl }) : null }));
    return {
      siteId: id,
      siteTitle: site.title,
      outgoing: enrich(outgoing),
      incoming: enrich(incoming),
      all: enrich(all),
      total: all.length,
      // carryover「下方平替仍可正常使用」宣称资格：all 中至少一条保留
      // alternative 目标 active+fresh+ok（与 rank 端点同字段同口径）。
      carryoverUsable: all.some((r) => r.relationType === "alternative" && r.healthGate?.usableClaim),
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
  app.get("/api/sites/:id/graph", { config: { scope: "public", cache: { maxAge: 60, etag: true } } }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const maxNeighbors = parseIntParam((req.query as Record<string, unknown>)?.maxNeighbors, 15, 1, 50);

    const site = await ctx.repo.getSite(id);
    if (!site || !siteVisibleToCaller(ctx, req as never, site)) {
      return notFound(reply, "站点不存在");
    }
    const graph = await ctx.repo.getSiteKnowledgeGraph(id, graphFetchNeighbors(maxNeighbors));
    if (!graph) {
      return notFound(reply, "站点不存在");
    }

    // 图谱 alternative 边同步 A 级门槛：broken/dead（或已软删消失）的
    // 站内目标边剔除并清孤儿节点。无 targetSiteId 的 ext- 边按节点 url
    // 经 findSiteByUrl 解析（与 relations GET 无 id 行同口径：只认未软删
    // 行）再判定——metadata 兜底行命中站内 dead/broken 时图谱与 GET
    // 一致剔除，命中可用目标标真实 healthGate；解析不到（站外未知或
    // 软删）无存活证据保留并标 unchecked，不另造「软删剔除」。ext- id
    // 是 targetUrl 哈希不可反推，必须用节点 url 解析。非 alternative 边
    // 不是平替宣称，不动。
    const now = Date.now();
    const altTargetIds = [
      ...new Set(
        graph.edges
          .filter((e) => e.relationType === "alternative" && !e.target.startsWith("ext-"))
          .map((e) => e.target),
      ),
    ];
    const byId = altTargetIds.length > 0 ? await ctx.repo.getSitesByIds(altTargetIds) : new Map();
    const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
    const extUrls = [
      ...new Set(
        graph.edges
          .filter((e) => e.relationType === "alternative" && e.target.startsWith("ext-"))
          .map((e) => nodeById.get(e.target)?.url)
          .filter((v): v is string => Boolean(v)),
      ),
    ];
    const byUrl = new Map<string, AlternativeTargetSite>();
    for (let i = 0; i < extUrls.length; i += GRAPH_EXT_RESOLVE_BATCH) {
      await Promise.all(
        extUrls.slice(i, i + GRAPH_EXT_RESOLVE_BATCH).map(async (url) => {
          byUrl.set(url, await ctx.repo.findSiteByUrl(url).catch(() => null));
        }),
      );
    }
    const gatedEdges = graph.edges.flatMap((edge) => {
      if (edge.relationType !== "alternative") return [edge];
      if (edge.target.startsWith("ext-")) {
        const url = nodeById.get(edge.target)?.url;
        const target = url ? byUrl.get(url) : null;
        if (target && isExcludedAlternativeTarget(target, now)) return [];
        return [
          {
            ...edge,
            tier: "A" as const,
            claimLabel: "对标平替",
            healthGate: target
              ? alternativeHealthGate(target, now)
              : { state: "unchecked" as const, usableClaim: false, lastCheckedAt: null },
          },
        ];
      }
      const target = byId.get(edge.target);
      if (!target || isExcludedAlternativeTarget(target, now)) return [];
      return [
        {
          ...edge,
          tier: "A" as const,
          claimLabel: "对标平替",
          healthGate: alternativeHealthGate(target, now),
        },
      ];
    });
    // 超取窗口过门槛后按原序截回 maxNeighbors，再清孤儿节点。
    const edges = gatedEdges.slice(0, maxNeighbors);
    const referenced = new Set<string>([graph.centerSiteId]);
    for (const edge of edges) {
      referenced.add(edge.source);
      referenced.add(edge.target);
    }
    return {
      ...graph,
      nodes: graph.nodes.filter((n) => referenced.has(n.id)),
      edges,
    };
  });
};
