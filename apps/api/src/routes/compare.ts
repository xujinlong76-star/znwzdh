/**
 * 跨站对照（GET /api/compare?siteIds=a,b,c，Batch 4 Phase 1 第 1 项；U-7 双模式）。
 *
 * 双模式（U-7 对比去门槛）：
 *   - favorites 模式：调用者有可信登录身份且请求站点全部在本人收藏里——
 *     旧口径全保留（备注/迁移/价格数值随收藏走）；任一收藏站 pending/
 *     archived → 整单通用 404（与旧口径一致）。
 *   - public 模式：匿名调用方，或登录但混选了非收藏站——只比公开真实
 *     数据（计费/平台/形态/健康/分类内名次/收藏量/标签/简介），
 *     note/migration 为空、价格数值无 owner 记录为空；站点须公开可见
 *     （enabled 且非 pending/archived，未软删由 getSitesByIds 保证），
 *     不可见/不存在 → 同一通用 404，不点名是哪个 id、不返回部分结果。
 * 模式按请求定：public 模式下连本人收藏站的备注也不出（不混出私有格）。
 *
 * 取数：一次 getSitesByIds +（登录时）一次 listFavorites + 一次价格批量
 * （仅 favorites 模式）+ 一次收藏量批量 + 分类名次（每分类一次），
 * 内存判定，不逐 id 查库。
 *
 * 维度组装走 core 的纯函数 buildSiteComparison（与 MCP compare_sites 共用）：
 * 11 维 × 每格 { value, source, verified, verifiedAt }，缺失标空值，
 * 不排名（名次格只呈现该站自身名次，不设 winner）、不打分。
 *
 * 缓存：private, max-age=60 + etag；Vary 含全部身份头（防串用户）；
 * 404/400 由 server.ts 的 onSend hook 强制 no-store。
 */
import type { FastifyPluginAsync } from "fastify";
import { buildSiteComparison, CompareSitesInput } from "@navhub/core";
import type { AppContext } from "../context.ts";
import { sendError } from "../error-envelope.ts";
import { optionalAskIdentity } from "./ask.ts";

/** 与 /api/search 的 SEARCH_VARY 同款：响应因人而异，必须逐身份头分缓存键。 */
const COMPARE_VARY = ["x-navhub-anon-id", "x-user-id", "x-navhub-user-id", "authorization", "cookie"];

// 注册对照路由：GET /api/compare（2–3 站并排事实对照）
export const compareRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  app.get(
    "/api/compare",
    {
      config: {
        scope: "public",
        rateLimit: { max: 120, timeWindow: "1 minute" },
        cache: { maxAge: 60, etag: true, vary: COMPARE_VARY },
      },
    },
    async (req, reply) => {
      // U-7：身份可选——有可信登录身份才可能进 favorites 模式；
      // 匿名直接走 public 模式，不再 401。
      const identity = await optionalAskIdentity(ctx, req);

      // 单参数走旧逗号切分；重复参数（?siteIds=a,b&siteIds=c）每个值就是
      // 一个完整标识、不再切分，含逗号标识靠此无损到达。trim、去重后喂 schema。
      const raw = (req.query as Record<string, unknown> | undefined)?.siteIds;
      const ids = Array.isArray(raw)
        ? raw.filter((s): s is string => typeof s === "string").map((s) => s.trim()).filter(Boolean)
        : typeof raw === "string"
          ? raw.split(",").map((s) => s.trim()).filter(Boolean)
          : [];
      const parsed = CompareSitesInput.safeParse({ siteIds: [...new Set(ids)] });
      if (!parsed.success) {
        return sendError(reply, 400, "BAD_REQUEST", "请勾选 2–4 个站点进行对比。");
      }
      const siteIds = parsed.data.siteIds;

      const sites = await ctx.repo.getSitesByIds(siteIds);
      const favorites = identity ? await ctx.repo.listFavorites(identity) : [];
      const favBySite = new Map(favorites.map((f) => [f.siteId, f]));

      // 模式判定：全部在本人收藏 → favorites；否则 public。
      const allFavorited = identity !== null && siteIds.every((id) => favBySite.has(id));
      const mode = allFavorited ? "favorites" : "public";

      // 可见性判定（两模式同码同 body，不点名 id）：
      //   favorites：站点存在且非 pending/archived（旧口径，broken 仍可比）；
      //   public：站点存在、enabled、非 pending/archived（目录可见口径）。
      const comparable = siteIds.every((id) => {
        const site = sites.get(id);
        if (!site || site.status === "pending" || site.status === "archived") return false;
        return mode === "favorites" ? true : site.enabled !== false;
      });
      if (!comparable) {
        // 两模式同一文案：404 不可区分（不因身份/模式不同而泄漏站点状态）
        return sendError(reply, 404, "NOT_FOUND", "其中有站点不存在，或已不在可对比状态。");
      }

      // 价格数值只在 favorites 模式取（owner 私有记录；public 模式无记录 → 空）。
      const prices =
        mode === "favorites" && identity
          ? await ctx.repo.getSitePricesBySiteIds(identity, siteIds)
          : new Map();
      // U-7 公开维度取数：收藏量一次批量 + 分类名次（每涉及分类一次）。
      const favoriteCounts = await ctx.repo.favoriteCountsBySiteIds(siteIds);
      const categoryRanks = await ctx.repo.categoryRanksForSites(
        siteIds.map((id) => sites.get(id)!),
      );

      const items = buildSiteComparison(
        siteIds.map((id) => {
          const site = sites.get(id)!;
          const fav = mode === "favorites" ? favBySite.get(id)! : null;
          return {
            site,
            favorite: fav
              ? { siteId: id, note: fav.note, tags: fav.tags, updatedAt: fav.updatedAt }
              : null,
            price: prices.get(id) ?? null,
            categoryRank: categoryRanks.get(id) ?? null,
            favoriteCount: favoriteCounts.get(id) ?? 0,
          };
        }),
      );
      return { ok: true, mode, items };
    },
  );
};
