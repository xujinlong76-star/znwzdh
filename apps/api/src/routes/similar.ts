/**
 * SimilarSites 级多信号相似站点发现与竞品洞察 API。
 *
 * 提供 3 个公开端点：
 *   1. GET /api/sites/:id/similar-insights —— 指定站点的全维度相似推荐分析报告
 *      （综合相似度百分比 + 5 维拆解 + 站内/类目排名 + 可解释理由 + 多维筛选/排序）
 *   2. GET /api/similar/lookup?q=...       —— SimilarSites 风格「输入任意网址/域名/站点名/主题」
 *      即时解析并输出相似站点报告（未收录外站自动走语义/词元主题发现兜底，绝不返回空死胡同）
 *   3. GET /api/similar/suggestions        —— 精选热门种子站点列表（供 /similar 发现页一键体验）
 */
import type { FastifyPluginAsync } from "fastify";
import { safeFetch } from "@navhub/ai";
import {
  alternativeHealthGate,
  classifySimilarScenario,
  computeSimilarSitesForTarget,
  computeTopicSimilarSites,
  extractDecisionAttributes,
  extractHtmlPageMetadata,
  formatSiteDisplayTarget,
  isExcludedAlternativeTarget,
  isSameBrandSite,
  looksLikeExternalDomainQuery,
  normalizeSiteHost,
  parseConstrainedSimilarQuery,
  resolveSiteByLookupQuery,
  sitePopularityScore,
  type Category,
  type SimilarDecisionAttributes,
  type SimilarExternalPreview,
  type SimilarScenarioGroup,
  type SimilarScopeFilter,
  type SimilarSortBy,
  type Site,
} from "@navhub/core";
import type { AppContext } from "../context.ts";
import { sendError } from "../error-envelope.ts";
import { isPubliclyVisibleSite } from "../storage.ts";

interface CatalogSnapshot {
  loadedAt: number;
  dataVersion: number | null;
  sites: Site[];
  categories: Category[];
}

const SNAPSHOT_TTL_MS = 30_000;
const SUGGESTIONS_TTL_MS = 120_000;
const EXTERNAL_LIVE_FETCH_TIMEOUT_MS = 3200;
const EXTERNAL_LIVE_FETCH_MAX_BYTES = 65_536;

interface SimilarSuggestionItem {
  id: string;
  title: string;
  url: string;
  displayTarget: string;
  iconKey: string | null;
  description: string | null;
  categoryName: string | null;
  tags: string[];
  scenarioGroup: Exclude<SimilarScenarioGroup, "featured">;
  decision: SimilarDecisionAttributes;
  similarCount: number;
  topAlternatives: Array<{
    id: string;
    title: string;
    url: string;
    iconKey: string | null;
    similarityPercent: number;
    /** suggestions 无策展边，一律 C「同类站点」不冒充 A「对标平替」 */
    tier: "C";
    claimLabel: string;
    healthGate: ReturnType<typeof alternativeHealthGate>;
  }>;
}

/** 轻量级单站 Top-3 平替预览计算（按同分类/同大类/共享标签快速剪枝，30 站总耗时 <15ms） */
function computeSuggestionTopAlternatives(
  target: Site,
  sitesByCategory: ReadonlyMap<string, Site[]>,
  sitesByParent: ReadonlyMap<string, Site[]>,
  sitesByTag: ReadonlyMap<string, Site[]>,
  catById: ReadonlyMap<string, Category>,
  now: number,
): {
  similarCount: number;
  topAlternatives: SimilarSuggestionItem["topAlternatives"];
} {
  const cat = catById.get(target.categoryId);
  const parentId = cat?.parentId ?? target.categoryId;
  const candidateMap = new Map<string, Site>();
  // 平替健康门槛（321 §3 A2）：候选池含 broken（isPubliclyVisibleSite），
  // 打分/池化截断之前先剔 broken/巡检 dead 档（core 单源谓词），
  // similarCount 与 Top-3 均按门槛后集计，召回不缩水。
  const addCandidate = (s: Site, cap: number) => {
    if (s.id === target.id || candidateMap.size >= cap) return;
    if (isExcludedAlternativeTarget(s, now)) return;
    candidateMap.set(s.id, s);
  };
  for (const s of sitesByCategory.get(target.categoryId) ?? []) {
    addCandidate(s, Number.POSITIVE_INFINITY);
  }
  for (const s of sitesByParent.get(parentId) ?? []) {
    addCandidate(s, 180);
  }
  const targetTags = new Set((target.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean));
  for (const tag of targetTags) {
    const tagged = sitesByTag.get(tag) ?? [];
    if (tagged.length > 260) continue; // 跳过过泛标签
    for (const s of tagged) {
      addCandidate(s, 220);
    }
  }

  const scored: Array<{ site: Site; score: number }> = [];
  for (const cand of candidateMap.values()) {
    if (isSameBrandSite(target, cand)) continue;
    const sameCat = cand.categoryId === target.categoryId;
    const candCat = catById.get(cand.categoryId);
    const sameParent = !sameCat && Boolean(parentId && (candCat?.parentId === parentId || cand.categoryId === parentId));
    let sharedTagCount = 0;
    for (const raw of cand.tags ?? []) {
      if (targetTags.has(raw.trim().toLowerCase())) sharedTagCount++;
    }
    const base =
      (sameCat ? 52 : sameParent ? 28 : 12) +
      Math.min(34, sharedTagCount * 14) +
      Math.min(12, Math.log1p(Math.max(0, Number(cand.visitCount ?? 0))) * 2.2);
    if (base < 35) continue;
    scored.push({ site: cand, score: Math.min(97, Math.round(base)) });
  }
  scored.sort((a, b) => b.score - a.score || sitePopularityScore(b.site) - sitePopularityScore(a.site));
  return {
    similarCount: scored.length,
    topAlternatives: scored.slice(0, 3).map(({ site, score }) => ({
      id: site.id,
      title: site.title,
      url: site.url,
      iconKey: site.iconKey ?? null,
      similarityPercent: score,
      tier: "C" as const,
      claimLabel: "同类站点",
      healthGate: alternativeHealthGate(site, now),
    })),
  };
}

/** 未收录外部域名 SSRF 安全实时页面元数据抓取（超时或拦截时静默降级，不阻塞主链路） */
async function fetchExternalSitePreviewSafe(rawUrl: string): Promise<SimilarExternalPreview> {
  const host = normalizeSiteHost(rawUrl);
  try {
    const res = await safeFetch(rawUrl, {
      method: "GET",
      allowPrivateNetworks: false,
      timeoutMs: EXTERNAL_LIVE_FETCH_TIMEOUT_MS,
      maxBytes: EXTERNAL_LIVE_FETCH_MAX_BYTES,
      maxRedirects: 2,
      truncateOnLimit: true,
      headers: {
        Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
      },
    });
    if (res.status >= 200 && res.status < 400) {
      const contentType = res.headers.get("content-type") ?? "";
      if (!contentType || /html|xml|text/i.test(contentType)) {
        const html = new TextDecoder("utf-8", { fatal: false }).decode(res.body);
        const meta = extractHtmlPageMetadata(html);
        if (meta.title || meta.description) {
          return {
            url: res.finalUrl || rawUrl,
            host: normalizeSiteHost(res.finalUrl || rawUrl) || host,
            title: meta.title,
            description: meta.description,
            liveFetched: true,
          };
        }
      }
    }
  } catch {
    // SSRF 拦截、超时、DNS 不可达均静默回退到纯域名/关键词语义发现
  }
  return {
    url: rawUrl,
    host,
    title: null,
    description: null,
    liveFetched: false,
  };
}

// 解析相似范围过滤：非法值回退到 all
function parseScope(raw: unknown): SimilarScopeFilter {
  if (raw === "same-category" || raw === "cross-category") return raw;
  return "all";
}

// 解析相似排序：非法值回退到 similarity
function parseSort(raw: unknown): SimilarSortBy {
  if (raw === "popularity" || raw === "latency" || raw === "tags") return raw;
  return "similarity";
}

// 解析布尔查询参数："1" 或 "true" 才为真
function parseBoolFlag(raw: unknown): boolean {
  return raw === "1" || raw === "true";
}

// 注册相似站点路由：相似站点推荐与建议（公开，30 秒快照缓存）
export const similarRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;
  let snapshotCache: CatalogSnapshot | null = null;
  let inflightSnapshot: Promise<CatalogSnapshot> | null = null;
  let suggestionsCache: {
    loadedAt: number;
    dataVersion: number | null;
    siteCount: number;
    limit: number;
    payload: { totalActiveSites: number; items: SimilarSuggestionItem[] };
  } | null = null;

  /**
   * 30s + dataVersion 双闸门内存快照：
   * 避免每次请求反复全表读 4,800+ 站点，同时站点/分类变更后立即失效。
   */
  async function loadCatalogSnapshot(): Promise<CatalogSnapshot> {
    const now = Date.now();
    const version = await ctx.repo.readNavDataVersion().catch(() => {
      // 候选库不可用时召回降级到词元路径即可，失败无需上报（loadVectorSimilaritiesForText 本身有兜底）。
      return null;
    });
    if (
      snapshotCache &&
      now - snapshotCache.loadedAt < SNAPSHOT_TTL_MS &&
      (version === null || snapshotCache.dataVersion === version)
    ) {
      return snapshotCache;
    }
    if (inflightSnapshot) return inflightSnapshot;
    // 在途快照飞行：并发请求复用同一份目录快照
    inflightSnapshot = (async () => {
      const [sites, categories] = await Promise.all([
        ctx.repo.listAllSites(undefined, { facets: true }),
        ctx.repo.listCategories(),
      ]);
      const next: CatalogSnapshot = {
        loadedAt: Date.now(),
        dataVersion: version,
        sites: sites.filter((s) => isPubliclyVisibleSite(s)),
        categories,
      };
      snapshotCache = next;
      return next;
    })();
    try {
      return await inflightSnapshot;
    } finally {
      inflightSnapshot = null;
    }
  }

  /** 读取真实向量余弦相似度（不可用时返回空 Map，由纯文本/标签/分类信号平滑接管） */
  async function loadVectorSimilaritiesForSite(siteId: string): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (!ctx.embedding || !ctx.vectors) return out;
    try {
      const vec = await ctx.repo.getEmbedding(siteId);
      if (!vec) return out;
      const matches = await ctx.vectors.search(vec, 64);
      for (const m of matches) {
        if (m.siteId === siteId) continue;
        if (typeof m.similarity === "number" && Number.isFinite(m.similarity) && m.similarity > 0) {
          out.set(m.siteId, Math.min(1, m.similarity));
        }
      }
    } catch {
      // 向量索引降级不影响主流程
    }
    return out;
  }

  /** 对未收录的外站/主题查询做在线向量召回 */
  async function loadVectorSimilaritiesForText(queryText: string): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (!ctx.embedding || !ctx.vectors) return out;
    try {
      // EmbeddingService 的真实接口是 encode/encodeBatch（见 index-site.ts）；
      // 采集子系统批次里的 embed() 调用是未落地 API 的笔误，2026-11-24 订正。
      const vec = await ctx.embedding.encode(queryText, { priority: "interactive" });
      if (!vec) return out;
      const matches = await ctx.vectors.search(vec, 64);
      for (const m of matches) {
        if (typeof m.similarity === "number" && Number.isFinite(m.similarity) && m.similarity > 0) {
          out.set(m.siteId, Math.min(1, m.similarity));
        }
      }
    } catch {
      // 语义嵌入降级不影响词元召回
    }
    return out;
  }

  /**
   * 真实受众共现信号（同收藏夹共现）：
   * 统计收藏了目标站点的用户同时收藏了哪些其它站点，换算为 0..1 的受众重合度。
   */
  async function loadAudienceOverlapForSite(siteId: string): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    try {
      const totalRows = await ctx.repo.raw(
        `SELECT COUNT(DISTINCT user_id) AS cnt FROM favorites WHERE site_id = ? AND deleted_at IS NULL`,
        [siteId],
      );
      const baseUsers = Number(totalRows?.[0]?.cnt ?? 0);
      if (baseUsers < 1) return out;

      const coRows = await ctx.repo.raw(
        `SELECT f2.site_id AS site_id, COUNT(DISTINCT f2.user_id) AS co_users
           FROM favorites f1
           JOIN favorites f2
             ON f2.user_id = f1.user_id
            AND f2.site_id <> f1.site_id
            AND f2.deleted_at IS NULL
          WHERE f1.site_id = ?
            AND f1.deleted_at IS NULL
          GROUP BY f2.site_id
          ORDER BY co_users DESC
          LIMIT 40`,
        [siteId],
      );
      for (const row of coRows ?? []) {
        const sid = String(row.site_id ?? "");
        const co = Number(row.co_users ?? 0);
        if (sid && co > 0) {
          // 至少 2 名共现用户才给高权重，单用户按柔和系数折算
          const ratio = co / Math.max(baseUsers, 2);
          out.set(sid, Math.min(1, ratio));
        }
      }
    } catch {
      // 表未初始化或方言异常时静默降级
    }
    return out;
  }

  /**
   * 1. 指定站点的多信号相似站点分析报告
   */
  app.get(
    "/api/sites/:id/similar-insights",
    { config: { scope: "public", cache: { maxAge: 60, etag: true } } },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const q = (req.query ?? {}) as Record<string, unknown>;
      const limit = Math.min(Math.max(Number(q.limit) || 24, 1), 48);

      const site = await ctx.repo.getSite(id);
      if (!site || !isPubliclyVisibleSite(site)) {
        return sendError(reply, 404, "NOT_FOUND", "站点不存在");
      }

      const [snapshot, relationsRes, vectorSim, audienceSim] = await Promise.all([
        loadCatalogSnapshot(),
        ctx.repo.getDetailedSiteRelations(site.id).catch(() => ({ outgoing: [], incoming: [], all: [] })),
        loadVectorSimilaritiesForSite(site.id),
        loadAudienceOverlapForSite(site.id),
      ]);

      return computeSimilarSitesForTarget(site, snapshot.sites, snapshot.categories, {
        limit,
        scope: parseScope(q.scope),
        categoryId: typeof q.categoryId === "string" ? q.categoryId : undefined,
        openSourceOnly: parseBoolFlag(q.openSource),
        healthyOnly: parseBoolFlag(q.healthyOnly),
        excludeSameBrand: parseBoolFlag(q.excludeSameBrand),
        tag: typeof q.tag === "string" ? q.tag : undefined,
        sort: parseSort(q.sort),
        vectorSimilarityById: vectorSim,
        audienceOverlapById: audienceSim,
        targetRelations: relationsRes.all,
      });
    },
  );

  /**
   * 2. SimilarSites.com 风格任意网址/域名/站点名/关键词/约束型自然语言查找相似站
   */
  app.get(
    "/api/similar/lookup",
    { config: { scope: "public", cache: { maxAge: 30, etag: true } } },
    async (req, reply) => {
      const q = (req.query ?? {}) as Record<string, unknown>;
      const rawQuery = typeof q.q === "string" ? q.q.trim().slice(0, 200) : "";
      if (!rawQuery) {
        return sendError(reply, 400, "BAD_REQUEST", "请输入要查询的网址、域名或站点名称");
      }
      const limit = Math.min(Math.max(Number(q.limit) || 24, 1), 48);
      const snapshot = await loadCatalogSnapshot();

      // 优先解析「自然语言约束型找平替」（如「类似 Cursor 的免费国产平替」）
      const parsedConstraints = parseConstrainedSimilarQuery(rawQuery);
      const resolved =
        (parsedConstraints ? resolveSiteByLookupQuery(parsedConstraints.baseQuery, snapshot.sites) : null) ??
        resolveSiteByLookupQuery(rawQuery, snapshot.sites);

      if (resolved) {
        const [relationsRes, vectorSim, audienceSim] = await Promise.all([
          ctx.repo.getDetailedSiteRelations(resolved.site.id).catch(() => ({ outgoing: [], incoming: [], all: [] })),
          loadVectorSimilaritiesForSite(resolved.site.id),
          loadAudienceOverlapForSite(resolved.site.id),
        ]);
        const report = computeSimilarSitesForTarget(resolved.site, snapshot.sites, snapshot.categories, {
          limit,
          scope: parseScope(q.scope),
          categoryId: typeof q.categoryId === "string" ? q.categoryId : undefined,
          openSourceOnly: parseBoolFlag(q.openSource),
          healthyOnly: parseBoolFlag(q.healthyOnly),
          excludeSameBrand: parseBoolFlag(q.excludeSameBrand),
          tag: typeof q.tag === "string" ? q.tag : undefined,
          sort: parseSort(q.sort),
          vectorSimilarityById: vectorSim,
          audienceOverlapById: audienceSim,
          targetRelations: relationsRes.all,
        });
        return {
          ...report,
          matchType: resolved.matchType,
          query: rawQuery,
          appliedConstraints: parsedConstraints,
          externalPreview: null,
        };
      }

      // 未收录外部域名：SSRF 安全实时拉取标题/描述，生成语义查询文本
      const externalUrl = looksLikeExternalDomainQuery(rawQuery);
      let externalPreview: SimilarExternalPreview | null = null;
      let effectiveTopicQuery = parsedConstraints?.baseQuery || rawQuery;

      if (externalUrl) {
        externalPreview = await fetchExternalSitePreviewSafe(externalUrl);
        if (externalPreview.liveFetched) {
          effectiveTopicQuery = [
            externalPreview.host,
            externalPreview.title ?? "",
            externalPreview.description ?? "",
          ]
            .filter(Boolean)
            .join(" ");
        }
      }

      // 未收录外站或自由主题词：融合语义向量 + 词元主题相似度
      const vectorSim = await loadVectorSimilaritiesForText(effectiveTopicQuery);
      const topicReport = computeTopicSimilarSites(effectiveTopicQuery, snapshot.sites, snapshot.categories, {
        limit,
        categoryId: typeof q.categoryId === "string" ? q.categoryId : undefined,
        openSourceOnly: parseBoolFlag(q.openSource),
        healthyOnly: parseBoolFlag(q.healthyOnly),
        sort: parseSort(q.sort),
        vectorSimilarityById: vectorSim,
      });
      return {
        ...topicReport,
        query: rawQuery,
        appliedConstraints: parsedConstraints,
        externalPreview,
      };
    },
  );

  /**
   * 3. 精选热门种子站点（按 5 大场景均衡抽样 + 附带高分平替预览与决策标签）
   */
  app.get(
    "/api/similar/suggestions",
    { config: { scope: "public", cache: { maxAge: 300, etag: true } } },
    async (req) => {
      const q = (req.query ?? {}) as Record<string, unknown>;
      const limit = Math.min(Math.max(Number(q.limit) || 24, 4), 48);
      const snapshot = await loadCatalogSnapshot();

      const now = Date.now();
      if (
        suggestionsCache &&
        now - suggestionsCache.loadedAt < SUGGESTIONS_TTL_MS &&
        suggestionsCache.dataVersion === snapshot.dataVersion &&
        suggestionsCache.siteCount === snapshot.sites.length &&
        suggestionsCache.limit === limit
      ) {
        return suggestionsCache.payload;
      }

      const catById = new Map<string, Category>();
      for (const c of snapshot.categories) catById.set(c.id, c);

      // 预建倒排索引加速单站 Top-3 平替预览计算
      const sitesByCategory = new Map<string, Site[]>();
      const sitesByParent = new Map<string, Site[]>();
      const sitesByTag = new Map<string, Site[]>();
      for (const s of snapshot.sites) {
        const catList = sitesByCategory.get(s.categoryId) ?? [];
        catList.push(s);
        sitesByCategory.set(s.categoryId, catList);

        const cat = catById.get(s.categoryId);
        const parentId = cat?.parentId ?? s.categoryId;
        const pList = sitesByParent.get(parentId) ?? [];
        pList.push(s);
        sitesByParent.set(parentId, pList);

        for (const raw of s.tags ?? []) {
          const t = raw.trim().toLowerCase();
          if (!t) continue;
          const tList = sitesByTag.get(t) ?? [];
          tList.push(s);
          sitesByTag.set(t, tList);
        }
      }

      const ranked = [...snapshot.sites].sort(
        (a, b) => sitePopularityScore(b) - sitePopularityScore(a),
      );

      // 按 5 大场景桶均衡抽样，保证每个场景 Tab 都有足够丰富的热门标杆
      const perScenarioCap = Math.max(2, Math.ceil(limit / 4));
      const perSubCatCap = limit >= 18 ? 3 : 2;
      const perScenarioCount = new Map<string, number>();
      const perSubCatCount = new Map<string, number>();
      const pickedSites: Array<{
        site: Site;
        categoryName: string | null;
        scenarioGroup: Exclude<SimilarScenarioGroup, "featured">;
      }> = [];
      const pickedIds = new Set<string>();

      for (const s of ranked) {
        const cat = catById.get(s.categoryId);
        const parent = cat?.parentId ? catById.get(cat.parentId) : undefined;
        const scenarioGroup = classifySimilarScenario(s, cat?.title ?? null, parent?.title ?? null);
        const sUsed = perScenarioCount.get(scenarioGroup) ?? 0;
        const subKey = cat?.id ?? s.categoryId;
        const subUsed = perSubCatCount.get(subKey) ?? 0;
        if (sUsed >= perScenarioCap || subUsed >= perSubCatCap) continue;

        perScenarioCount.set(scenarioGroup, sUsed + 1);
        perSubCatCount.set(subKey, subUsed + 1);
        pickedIds.add(s.id);
        pickedSites.push({
          site: s,
          categoryName: cat?.title ?? null,
          scenarioGroup,
        });
        if (pickedSites.length >= limit) break;
      }

      // 若按严格场景上限未凑够 limit（如极小测试库），按热度补齐
      if (pickedSites.length < limit) {
        for (const s of ranked) {
          if (pickedIds.has(s.id)) continue;
          const cat = catById.get(s.categoryId);
          const parent = cat?.parentId ? catById.get(cat.parentId) : undefined;
          pickedIds.add(s.id);
          pickedSites.push({
            site: s,
            categoryName: cat?.title ?? null,
            scenarioGroup: classifySimilarScenario(s, cat?.title ?? null, parent?.title ?? null),
          });
          if (pickedSites.length >= limit) break;
        }
      }

      const items: SimilarSuggestionItem[] = pickedSites.map(({ site: s, categoryName, scenarioGroup }) => {
        const preview = computeSuggestionTopAlternatives(
          s,
          sitesByCategory,
          sitesByParent,
          sitesByTag,
          catById,
          now,
        );
        return {
          id: s.id,
          title: s.title,
          url: s.url,
          displayTarget: formatSiteDisplayTarget(s.url),
          iconKey: s.iconKey ?? null,
          description: s.description ?? null,
          categoryName,
          tags: (s.tags ?? []).slice(0, 3),
          scenarioGroup,
          decision: extractDecisionAttributes(s),
          similarCount: preview.similarCount,
          topAlternatives: preview.topAlternatives,
        };
      });

      const payload = {
        totalActiveSites: snapshot.sites.length,
        items,
      };
      suggestionsCache = {
        loadedAt: now,
        dataVersion: snapshot.dataVersion,
        siteCount: snapshot.sites.length,
        limit,
        payload,
      };
      return payload;
    },
  );
};
