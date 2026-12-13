/**
 * 推荐排序（热度/新品/相似/双曲平替/LinUCB/联邦隐私）
 *
 * 由 server.ts 单体按域拆分而来（升级改造方案 P1-3，行为与原实现逐字节一致）。
 */
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import {
  computeHyperbolicAlternativeScore,
  dedupeRankedSites,
  lorentzDistance,
  poincareToLorentz,
  projectEmbeddingToBall,
} from "@navhub/core";

import { privatizeVector, rankItemsWithPrivacy } from "@navhub/core";
import { parsePagination } from "./shared.ts";
import type { AppContext } from "../context.ts";
import { sendError } from "../error-envelope.ts";

/**
 * 「可推荐」口径：只有正常上架、且没有被手动下架的站点才允许出现在平替里。
 *
 * 旧实现只挡 `status === "broken"`，于是 `pending`（编辑中/待审核）、`archived`（归档）
 * 和 `enabled = false`（手动下架）的站点都会被正常推荐——它们连列表页都进不去，
 * 却能被塞进别站的「同类产品」。生产库当前这类行是 2 条 pending + 40 条 broken，
 * 量小但性质是「推荐了不该出现的东西」。
 */
function isRecommendableSite(site: { status?: string; enabled?: boolean }): boolean {
  return site.status === "active" && site.enabled !== false;
}

// 注册榜单路由：趋势 / 新站 / 相似 / 替代 / 联邦榜（公开）
export const rankRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  // 进程内短 TTL 缓存 + 并发去重（30s）：吸收 /hot 与 /search 突发流量与冷启并发读，
  // 避免同窗口内反复扫全表排序；测试环境自动绕过以保持断言确定性。
  const RANK_CACHE_TTL_MS = 30_000;
  const RANK_CACHE_MAX = 32;
  const rankCache = new Map<string, { at: number; data: unknown }>();
  const rankInflight = new Map<string, Promise<unknown>>();

  async function cachedRank<T>(key: string, loader: () => Promise<T>): Promise<T> {
    if (process.env.NODE_ENV === "test") return loader();
    const now = Date.now();
    const hit = rankCache.get(key);
    if (hit && now - hit.at < RANK_CACHE_TTL_MS) return hit.data as T;
    const pending = rankInflight.get(key);
    if (pending) return pending as Promise<T>;
    const promise = loader()
      .then((data) => {
        if (rankCache.size >= RANK_CACHE_MAX) {
          const oldest = rankCache.keys().next().value;
          if (oldest !== undefined) rankCache.delete(oldest);
        }
        rankCache.set(key, { at: Date.now(), data });
        return data;
      })
      .finally(() => {
        rankInflight.delete(key);
      });
    rankInflight.set(key, promise);
    return promise;
  }

  /* ------------------------ 推荐排序 ------------------------ */

  /** 热度榜（trend_score 由 recompute_rank 任务重算） */
  app.get("/api/rank/trending", { config: { cache: { maxAge: 60, etag: true } } }, async (req) => {
    const q = (req.query ?? {}) as Record<string, string>;
    const { limit } = parsePagination(q, { defaultLimit: 20, maxLimit: 100 });
    return cachedRank(`trending:${limit}`, async () => {
      // 组装去重（58q8 ③）：存量重复行（URL 变体/同名同主机）会让同一站点
      // 在榜内出现两次。先多取 3 倍再去重截断——只取 limit 条再去重会缩水，
      // 榜单条数必须凑满。SQL 已按热度降序，去重保留首次出现即最高热度行。
      const [rawSites, recomputedAt] = await Promise.all([
        ctx.repo.hotSites(limit * 3),
        ctx.repo.lastRecomputeRankAt(),
      ]);
      const sites = dedupeRankedSites(rawSites).slice(0, limit);
      return {
        hits: sites.map((s) => ({
          site: s,
          // 可解释的热度分量：前端 tooltip 展示「为什么排在这儿」
          trend: { visits: s.visitCount ?? 0, trendScore: s.trendScore ?? 0, lastVisitedAt: s.lastVisitedAt ?? null },
        })),
        // 上次热度重算时刻（epoch 毫秒）：无事件行时 null，不编造
        recomputedAt,
      };
    });
  });

  /** 新品榜 */
  app.get("/api/rank/new", { config: { cache: { maxAge: 60, etag: true } } }, async (req) => {
    const q = (req.query ?? {}) as Record<string, string>;
    const { limit } = parsePagination(q, { defaultLimit: 20, maxLimit: 100 });
    return cachedRank(`new:${limit}`, async () => {
      // 与热度榜同口径组装去重（多取 3 倍再截断，保留最新一行）
      const sites = dedupeRankedSites(await ctx.repo.newestSites(limit * 3)).slice(0, limit);
      return { hits: sites.map((s) => ({ site: s })) };
    });
  });

  /**
   * 相似站点（向量 KNN，零新依赖的相关推荐）
   *
   * 站点无关（不含任何身份字段），每次请求都要走一遍向量检索 + 批量取站点，
   * 因此给最短的一档缓存：60s + ETag。降级/不可用的空结果最多也只错 60s。
   */
  app.get("/api/rank/similar/:siteId", { config: { cache: { maxAge: 60, etag: true } } }, async (req) => {
    const { siteId } = req.params as { siteId: string };
    const q = (req.query ?? {}) as Record<string, string>;
    const { limit } = parsePagination(q, { defaultLimit: 6, maxLimit: 20 });
    if (!ctx.embedding || !ctx.vectors) {
      return { hits: [], semanticAvailable: false, reason: "语义检索不可用" };
    }
    try {
      const vec = await ctx.repo.getEmbedding(siteId);
      if (!vec) return { hits: [], semanticAvailable: true, reason: "该站点暂无向量" };
      const matches = await ctx.vectors.search(vec, limit + 1);
      // 批量取站点：matches 逐个 getSite 是 N+1，改为一次 IN 查询
      const wanted = matches.filter((m) => m.siteId !== siteId).slice(0, limit);
      const similarMap = await ctx.repo.getSitesByIds(wanted.map((m) => m.siteId));
      const hits = wanted.map((m) => ({ site: similarMap.get(m.siteId) ?? null, distance: m.distance }));
      return { hits: hits.filter((h) => h.site), semanticAvailable: true };
    } catch {
      // 模型不可用不该让推荐端点 5xx
      return { hits: [], semanticAvailable: false, reason: "向量检索失败" };
    }
  });

  /**
   * 洛伦兹/庞加莱双曲空间平替推理端点（Hyperbolic Alternative Inference）
   * 结合真实 BGE 语义向量（或标签/类目特征降级投影）计算双曲测地线距离与同层级平替得分。
   * 与 similar 同为「站点无关的重计算」公开端点，缓存口径一致（60s + ETag）。
   */
  app.get("/api/rank/alternatives/:siteId", { config: { scope: "public", cache: { maxAge: 60, etag: true } } }, async (req, reply) => {
    const { siteId } = req.params as { siteId: string };
    const q = (req.query ?? {}) as Record<string, string>;
    const { limit } = parsePagination(q, { defaultLimit: 6, maxLimit: 20 });

    const targetSite = await ctx.repo.getSite(siteId);
    if (!targetSite) {
      return sendError(reply, 404, undefined, "站点不存在");
    }

    try {
      // 优先尝试真实向量召回 + 洛伦兹双曲流形重排
      if (ctx.embedding && ctx.vectors) {
        const vec = await ctx.repo.getEmbedding(siteId);
        // 投影用**全维**归一化到固定半径。旧写法取前 16 维再乘 0.6：bge 的语义摊在 512 维上，
        // 前 16 维是随机子空间，用它算测地线距离会把真近邻的次序打乱（见 projectEmbeddingToBall 的实测）。
        const targetBall = vec ? projectEmbeddingToBall(vec) : null;
        if (vec && targetBall) {
          const matches = await ctx.vectors.search(vec, Math.max(limit * 3, 24));
          const targetLorentz = poincareToLorentz(targetBall);

          // 候选集原本逐条 getSite + getEmbedding：默认 24 个候选就是 48 次串行往返
          // （getSite 还各带一个标签子查询）。站点改成一次 IN 批量、向量按候选集并发取，
          // 串行等待从 2N 批到 1 + 1。soft-delete 过滤口径与 getSite 一致（deleted_at IS NULL）。
          const candidates = matches.filter((m) => m.siteId !== siteId);
          const candSiteMap = await ctx.repo.getSitesByIds(candidates.map((m) => m.siteId));
          const candVecs = await Promise.all(candidates.map((m) => ctx.repo.getEmbedding(m.siteId)));

          const scored = [];
          for (let i = 0; i < candidates.length; i++) {
            const candId = candidates[i]!.siteId;
            const candSite = candSiteMap.get(candId);
            if (!candSite || !isRecommendableSite(candSite)) continue;
            // 缺向量的候选以前用「目标坐标 × 系数」造一个假近邻：它和自身的距离恒为 0，
            // 索引与 embeddings 表一旦漂移，那个站点就会出现在所有站点的「同类产品」首位。
            // 现在跳过——没有向量就没有语义证据，宁可少给几条也不编。
            const candBall = projectEmbeddingToBall(candVecs[i]);
            if (!candBall) continue;
            const candLorentz = poincareToLorentz(candBall);
            const lDist = lorentzDistance(targetLorentz, candLorentz);
            const altScore = computeHyperbolicAlternativeScore(targetBall, candBall);
            scored.push({
              site: candSite,
              geodesicDistance: Number(lDist.toFixed(4)),
              alternativeScore: altScore,
              sameCategory: candSite.categoryId === targetSite.categoryId,
            });
          }
          scored.sort((a, b) => b.alternativeScore - a.alternativeScore);
          return {
            hits: scored.slice(0, limit),
            manifold: "lorentz-hyperboloid",
            semanticAvailable: true,
          };
        }
      }

      // 启发式双曲特征投影兜底（无本地向量时按同分类 + 标签 Jaccard 构造双曲坐标）
      // 先取同类目一页，再补一页全站：只取全站前 200 时，排序按知名度走，
      // 垂直类目深处的站点整批排不进去，「同分类热门」实际给不出同分类的。
      const [sameCategorySites, globalSites] = await Promise.all([
        ctx.repo.listSites({ categoryId: targetSite.categoryId, limit: 200 }),
        ctx.repo.listSites({ limit: 200 }),
      ]);
      const allSitesById = new Map<string, (typeof globalSites)[number]>();
      for (const s of sameCategorySites) allSitesById.set(s.id, s);
      for (const s of globalSites) allSitesById.set(s.id, s);
      const allSites = [...allSitesById.values()];
      const targetTags = new Set(targetSite.tags ?? []);
      const fallbackHits = allSites
        .filter((s) => s.id !== siteId && isRecommendableSite(s))
        .map((cand) => {
          const candTags = new Set(cand.tags ?? []);
          let overlap = 0;
          for (const t of targetTags) if (candTags.has(t)) overlap++;
          const union = new Set([...targetTags, ...candTags]).size || 1;
          const jaccard = overlap / union;
          const catMatch = cand.categoryId === targetSite.categoryId ? 1 : 0;

          const uBall = [0.45, 0.35, 0.25];
          const vBall = [
            0.45 + (1 - catMatch) * 0.25,
            0.35 + (1 - jaccard) * 0.3,
            0.25,
          ];
          const lDist = lorentzDistance(poincareToLorentz(uBall), poincareToLorentz(vBall));
          const altScore = computeHyperbolicAlternativeScore(uBall, vBall);
          return {
            site: cand,
            geodesicDistance: Number(lDist.toFixed(4)),
            alternativeScore: Number((altScore + catMatch * 0.15 + jaccard * 0.2).toFixed(4)),
            sameCategory: Boolean(catMatch),
          };
        })
        .sort((a, b) => b.alternativeScore - a.alternativeScore)
        .slice(0, limit);

      return {
        hits: fallbackHits,
        manifold: "lorentz-heuristic",
        semanticAvailable: false,
      };
    } catch {
      return { hits: [], manifold: "none", semanticAvailable: false };
    }
  });

  /**
   * 客户端本地差分隐私 (Local Differential Privacy, LDP Laplace) 联邦协同推荐排序端点
   */
  app.post("/api/rank/federated", {
    config: {
      scope: "public",
      // 联邦排序是公开计算端点：60 次/分钟覆盖正常客户端交互，测试进程放宽
      rateLimit: { max: process.env.NODE_ENV === "test" ? 10_000 : 60, timeWindow: "1 minute" },
    },
    // 50 个候选 × 256 维已在百 KB 量级；再大属于批量跑分，应走离线计算而不是公开端点
    bodyLimit: 512 * 1024,
  }, async (req, reply) => {
    const body = z.object({
      localVector: z.array(z.number().finite()).max(256),
      globalVector: z.array(z.number().finite()).max(256).optional(),
      candidates: z.array(z.object({
        id: z.string().max(128),
        name: z.string().max(200),
        featureVector: z.array(z.number().finite()).max(256),
      })).max(50).optional(),
      personalWeight: z.number().min(0).max(1).default(0.6),
      privatize: z.boolean().default(false),
      epsilon: z.number().positive().default(1.0),
    }).safeParse(req.body ?? {});

    if (!body.success) {
      return sendError(reply, 400, undefined, "参数无效", body.error.issues);
    }

    let candidates = body.data.candidates;
    if (!candidates || candidates.length === 0) {
      // 调用方没给候选就没有可排序的对象。旧实现拿站内前 30 个站点、再用
      // Math.sin 现编特征向量打分下发——分数全是假的，推荐再像样也是编造。
      // 如实回空并标注原因，等调用方带真实候选再算。
      return {
        ok: true,
        count: 0,
        recommendations: [],
        degraded: "no_candidates",
        notice: "未提供候选站点及其特征向量，无法计算联邦推荐；本站不使用编造的特征向量凑结果。",
        privacy: body.data.privatize
          ? { epsilon: body.data.epsilon, privatizedVector: privatizeVector(body.data.localVector, body.data.epsilon) }
          : undefined,
      };
    }

    const globalVec = body.data.globalVector ?? body.data.localVector.map(() => 0.5);
    const results = rankItemsWithPrivacy(
      body.data.localVector,
      globalVec,
      candidates,
      body.data.personalWeight
    );

    const privatized = body.data.privatize ? privatizeVector(body.data.localVector, body.data.epsilon) : undefined;
    return {
      ok: true,
      count: results.length,
      recommendations: results,
      privacy: body.data.privatize ? { epsilon: body.data.epsilon, privatizedVector: privatized } : undefined,
    };
  });
};
