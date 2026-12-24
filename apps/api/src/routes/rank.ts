/**
 * 推荐排序（热度/新品/相似/双曲平替/LinUCB）
 *
 * 由 server.ts 单体按域拆分而来（升级改造方案 P1-3，行为与原实现逐字节一致）。
 */
import type { FastifyPluginAsync } from "fastify";
import {
  computeHyperbolicAlternativeScore,
  dedupeRankedSites,
  isBotBlockedHealthRecord,
  isBotBlockedStatus,
  lorentzDistance,
  poincareToLorentz,
  projectEmbeddingToBall,
} from "@navhub/core";

import { parsePagination, siteVisibleToCaller } from "./shared.ts";
import type { AppContext } from "../context.ts";
import { sendError } from "../error-envelope.ts";

/**
 * 平替目标存活门槛（149 规格 §5，2026-12-24）。
 *
 * 分级宣称不冒充：A 关系平替（relations alternative）不在本端点，
 * 本端点永不宣称 A/「对标平替」；B 向量兜底只宣称「同类替代」，
 * C 同分类/标签启发式只宣称「同类站点」。alternativeScore 只排序，
 * 不是相似度百分比，消费方不得对外宣称精确度。
 *
 * 目标门槛：status=broken 或巡检 dead 档一律剔除——dead 档与前端
 * site-health 同口径（已巡检 ∧ 连续失败>=2 ∧ 失效语义状态码
 * 404/410/451/5xx；API 侧 SiteHealth 无 auditStatus，审计高置信
 * 分支不在此复刻）。suspect-bot（巡检被拒）保留但标注、不写可用；
 * stale（>7 天）/未巡检/单次疑似保留但不冒充可用。carryover
 * 「仍可正常使用」宣称资格（carryoverUsable）仅当至少一条返回
 * 目标 status=active、fresh（0<=age<=7 天，与前端
 * hasUsableCarryoverTarget/site-decision 健康新鲜度 SLA 同口径，
 * 未来时间戳不算 fresh）且巡检 ok 时成立。
 */
const ALTERNATIVE_FRESH_MS = 7 * 24 * 60 * 60 * 1000;

interface AlternativeTargetLike {
  status: string;
  health?:
    | {
        ok?: boolean | null | undefined;
        httpStatus?: number | null | undefined;
        error?: string | null | undefined;
        lastCheckedAt?: number | null | undefined;
        consecutiveFailures?: number | undefined;
      }
    | null
    | undefined;
}

export type AlternativeHealthState =
  | "fresh-accessible"
  | "suspect-bot"
  | "stale"
  | "unchecked"
  | "suspect"
  | "dead";

function isDeadSemanticsStatus(httpStatus: number | null | undefined): boolean {
  if (typeof httpStatus !== "number" || !Number.isFinite(httpStatus)) return false;
  return httpStatus === 404 || httpStatus === 410 || httpStatus === 451 || (httpStatus >= 500 && httpStatus <= 599);
}

/** 巡检 dead 档：单次失败永不定性，bot-blocked 永不进本档。 */
function alternativeHealthState(site: AlternativeTargetLike, now: number): AlternativeHealthState {
  const health = site.health;
  const checkedAt =
    typeof health?.lastCheckedAt === "number" && Number.isFinite(health.lastCheckedAt) && health.lastCheckedAt > 0
      ? health.lastCheckedAt
      : null;
  if (checkedAt === null) return "unchecked";
  // bot-blocked 永不进 dead 档（234 小项②）：判定前置于 dead——
  // error=BOT_BLOCKED 且 httpStatus 为 5xx、连续>=2 时归 suspect-bot 保留，
  // 不因 5xx 失效语义被剔除。
  if (
    isBotBlockedHealthRecord(health?.error) ||
    (typeof health?.httpStatus === "number" && isBotBlockedStatus(health.httpStatus))
  ) {
    return "suspect-bot";
  }
  const consecutiveFailures = health?.consecutiveFailures ?? 1;
  if (consecutiveFailures >= 2 && isDeadSemanticsStatus(health?.httpStatus)) return "dead";
  if (health?.ok !== true) return "suspect";
  // 可用宣称与前端 hasUsableCarryoverTarget 同口径（234 小项①）：须
  // status 明确 active（pending/archived 的 fresh+ok 不冒充可用）且
  // 时间戳不在未来（age>=0，拒时钟漂移/脏数据恒真 fresh）。
  const ageMs = now - checkedAt;
  if (site.status !== "active" || ageMs < 0) return "suspect";
  return ageMs <= ALTERNATIVE_FRESH_MS ? "fresh-accessible" : "stale";
}

function alternativeHealthGate(site: AlternativeTargetLike, now: number) {
  const state = alternativeHealthState(site, now);
  const checkedAt = site.health?.lastCheckedAt;
  return {
    state,
    // 只有 fresh 且巡检 ok 的目标才支撑「仍可正常使用」宣称
    usableClaim: state === "fresh-accessible",
    lastCheckedAt: typeof checkedAt === "number" && Number.isFinite(checkedAt) && checkedAt > 0 ? checkedAt : null,
  };
}

/** broken 或巡检 dead 档的目标不得作为平替推荐（宁少不编）。 */
function isExcludedAlternativeTarget(site: AlternativeTargetLike, now: number): boolean {
  return site.status === "broken" || alternativeHealthState(site, now) === "dead";
}

// 注册榜单路由：趋势 / 新站 / 相似 / 替代（公开）
export const rankRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  /* ------------------------ 推荐排序 ------------------------ */

  /** 热度榜（trend_score 由 recompute_rank 任务重算） */
  app.get("/api/rank/trending", { config: { cache: { maxAge: 60, etag: true } } }, async (req) => {
    const q = (req.query ?? {}) as Record<string, string>;
    const { limit } = parsePagination(q, { defaultLimit: 20, maxLimit: 100 });
    // 组装去重（58q8 ③）：存量重复行（URL 变体/同名同主机）会让同一站点
    // 在榜内出现两次。先多取 3 倍再去重截断——只取 limit 条再去重会缩水，
    // 榜单条数必须凑满。SQL 已按热度降序，去重保留首次出现即最高热度行。
    const sites = dedupeRankedSites(await ctx.repo.hotSites(limit * 3)).slice(0, limit);
    return {
      hits: sites.map((s) => ({
        site: s,
        // 可解释的热度分量：前端 tooltip 展示「为什么排在这儿」
        trend: { visits: s.visitCount ?? 0, trendScore: s.trendScore ?? 0, lastVisitedAt: s.lastVisitedAt ?? null },
      })),
      // 上次热度重算时刻（epoch 毫秒）：无事件行时 null，不编造
      recomputedAt: await ctx.repo.lastRecomputeRankAt(),
    };
  });

  /** 新品榜 */
  app.get("/api/rank/new", { config: { cache: { maxAge: 60, etag: true } } }, async (req) => {
    const q = (req.query ?? {}) as Record<string, string>;
    const { limit } = parsePagination(q, { defaultLimit: 20, maxLimit: 100 });
    // 与热度榜同口径组装去重（多取 3 倍再截断，保留最新一行）
    const sites = dedupeRankedSites(await ctx.repo.newestSites(limit * 3)).slice(0, limit);
    return { hits: sites.map((s) => ({ site: s })) };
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
    // 可见性闸（C2-F4）：未发布站点不作为平替推理的公开入口。
    if (!targetSite || !siteVisibleToCaller(ctx, req as never, targetSite)) {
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

          const now = Date.now();
          const scored = [];
          for (let i = 0; i < candidates.length; i++) {
            const candId = candidates[i]!.siteId;
            const candSite = candSiteMap.get(candId);
            // broken 与巡检 dead 档目标一律剔除（149 §5），不把已失效站推成平替
            if (!candSite || isExcludedAlternativeTarget(candSite, now)) continue;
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
              // B 级向量兜底：只宣称「同类替代」，不冒充 A 级策展平替
              tier: "B" as const,
              claimLabel: "同类替代",
              healthGate: alternativeHealthGate(candSite, now),
            });
          }
          scored.sort((a, b) => b.alternativeScore - a.alternativeScore);
          const hits = scored.slice(0, limit);
          return {
            hits,
            manifold: "lorentz-hyperboloid",
            semanticAvailable: true,
            // carryover「仍可正常使用」须至少一条 fresh+ok 目标支撑
            carryoverUsable: hits.some((h) => h.healthGate.usableClaim),
          };
        }
      }

      // 启发式双曲特征投影兜底（无本地向量时按同分类 + 标签 Jaccard 构造双曲坐标）
      // 无向量证据即 C 级同类承接：只宣称「同类站点」，不冒充 B 级向量兜底。
      const now = Date.now();
      const allSites = await ctx.repo.listSites({ limit: 200 });
      const targetTags = new Set(targetSite.tags ?? []);
      const fallbackHits = allSites
        .filter((s) => s.id !== siteId && !isExcludedAlternativeTarget(s, now))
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
            tier: "C" as const,
            claimLabel: "同类站点",
            healthGate: alternativeHealthGate(cand, now),
          };
        })
        .sort((a, b) => b.alternativeScore - a.alternativeScore)
        .slice(0, limit);

      return {
        hits: fallbackHits,
        manifold: "lorentz-heuristic",
        semanticAvailable: false,
        carryoverUsable: fallbackHits.some((h) => h.healthGate.usableClaim),
      };
    } catch {
      return { hits: [], manifold: "none", semanticAvailable: false, carryoverUsable: false };
    }
  });

};
