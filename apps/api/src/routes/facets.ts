/**
 * 分面管理与检索路由 (Faceted Taxonomy Routes)
 *
 * 负责受控分面词表定义、分类/标签下分面热度分布统计，
 * 以及单个站点的分面属性维护。
 */
import type { FastifyPluginAsync } from "fastify";
import { CONTROLLED_FACETS, FacetsUpdateInput } from "@navhub/core";
import type { AppContext } from "../context.ts";
import { badRequest, notFound, siteVisibleToCaller } from "./shared.ts";

// 注册分面路由：分面定义与取值分布、站点分面读写
export const facetRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  // 进程内短 TTL 缓存 + 并发去重（30s）：/api/facets 每次 /search 都会调用，
  // 写分面后立即失效，测试环境自动绕过。
  const FACETS_CACHE_TTL_MS = 30_000;
  const FACETS_CACHE_MAX = 64;
  const facetsCache = new Map<string, { at: number; data: unknown }>();
  const facetsInflight = new Map<string, Promise<unknown>>();

  /**
   * 获取分面体系定义及可选的类目/标签作用域下的取值分布频次
   */
  app.get(
    "/api/facets",
    { config: { scope: "public", cache: { maxAge: 60, etag: true } } },
    async (req) => {
      const q = (req.query ?? {}) as Record<string, string>;
      const rawCategoryId = q.categoryId?.trim() || undefined;
      const tag = q.tag?.trim() || undefined;
      const cacheKey = `${categoryId ?? ""}|${tag ?? ""}`;

      // A-13：Web 搜索页传的是分类 slug（URL 状态），仓储层按真实
      // category_id 统计。此前 slug 直达 SQL 导致分类作用域计数恒 0；
      // 这里与 /api/search 同口径解析 slug→id，未知值保留原样得零计数。
      const category = rawCategoryId
        ? (await ctx.repo.getCategory(rawCategoryId)) ??
          (await ctx.repo.getCategoryBySlug(rawCategoryId))
        : null;
      const categoryId = category?.id ?? rawCategoryId;

      if (process.env.NODE_ENV !== "test") {
        const hit = facetsCache.get(cacheKey);
        if (hit && Date.now() - hit.at < FACETS_CACHE_TTL_MS) return hit.data;
        const pending = facetsInflight.get(cacheKey);
        if (pending) return pending;
      }

      const promise = ctx.repo.listFacetsSummary({ categoryId, tag }).then((summary) => {
        const payload = {
          ok: true,
          definitions: CONTROLLED_FACETS,
          facets: summary,
        };
        if (process.env.NODE_ENV !== "test") {
          if (facetsCache.size >= FACETS_CACHE_MAX) {
            const oldest = facetsCache.keys().next().value;
            if (oldest !== undefined) facetsCache.delete(oldest);
          }
          facetsCache.set(cacheKey, { at: Date.now(), data: payload });
        }
        return payload;
      }).finally(() => {
        facetsInflight.delete(cacheKey);
      });
      if (process.env.NODE_ENV !== "test") facetsInflight.set(cacheKey, promise);
      return promise;
    }
  );

  /**
   * 获取指定站点的分面属性
   */
  app.get("/api/sites/:id/facets", { config: { scope: "public" } }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const site = await ctx.repo.getSite(id);
    // 可见性闸（C2-F4）：未发布站点分面不公开，按不存在处理。
    if (!site || !siteVisibleToCaller(ctx, req as never, site)) return notFound(reply, "站点不存在");

    const facets = await ctx.repo.getSiteFacets(id);
    return { ok: true, siteId: id, facets };
  });

  /**
   * 更新指定站点的分面属性
   */
  app.put("/api/sites/:id/facets", { config: { scope: "write" } }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const site = await ctx.repo.getSite(id);
    if (!site) return notFound(reply, "站点不存在");

    // 写入预算与查询过滤同源（packages/core/facets.ts）：存储允许什么，
    // /api/search 就必须接受什么，否则同一份条件在两个端点一过一拒。
    const body = FacetsUpdateInput.safeParse(req.body);

    if (!body.success) {
      return badRequest(reply, "参数无效", body.error.issues);
    }

    await ctx.repo.setSiteFacets(id, body.data.facets);
    facetsCache.clear();
    await ctx.repo.audit({
      ip: req.ip,
      actor: req.auth.actor,
      actorKind: req.auth.kind,
      action: "site.facets.update",
      target: id,
      diff: body.data.facets,
    });

    return { ok: true, siteId: id, facets: body.data.facets };
  });
};
