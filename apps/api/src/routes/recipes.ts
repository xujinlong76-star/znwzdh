/**
 * 架构配方 / 竞品对比 / 确定性 Favicon / 自洽愈合
 *
 * 由 server.ts 单体按域拆分而来（升级改造方案 P1-3，行为与原实现逐字节一致）。
 */
import type { FastifyPluginAsync } from "fastify";
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  analyzeStackCompatibility,
  assignComparisonProvenance,
  autoClusterSites,
  buildDynamicComparisonPrompt,
  buildStructuredComparisonContext,
  buildStructuredMatrix,
  computeGraphCentrality,
  DYNAMIC_COMPARISON_DIMENSIONS,
  findMatchingArchitectureRecipe,
  findShortestTechPath,
  generateDeterministicSvg,
  getFacetOptionLabel,
  isComparisonMatrixFullyAnnotated,
  parseTechComparisonQuery,
  splitLooseComparisonQuery,
  PRESET_RECIPES,
  PRESET_TECH_GRAPH,
  diagnoseBrokenCause,
  type ArchitectureRecipe,
  type TechComparisonMatrix,
} from "@navhub/core";

import { buildWaybackSaveUrl, buildWaybackSnapshotUrl, normalizeTargetUrl, parseWaybackAvailabilityResponse, resolveWaybackHealTarget, type WaybackSnapshotInfo } from "@navhub/core";
import { guardedFetch, LlmError } from "@navhub/ai";
import { indexSite } from "../index-site.ts";
import { llmProviderReadyAny, resolveLlm } from "../llm-config.ts";
import { callLlm } from "../llm-usage.ts";
import { replyQuotaBlocked, reserveLlmQuota, settleLlmQuota } from "../llm-quota.ts";
import type { AppContext } from "../context.ts";
import { identityTrusted, IDENTITY_VARY, requestIdentityOf, safeJsonParse, siteVisibleToCaller } from "./shared.ts";
import { sendError } from "../error-envelope.ts";

/** 动态配方候选（与 /api/ai/find 同一立场：模型只能在站内候选里挑） */
interface RecipeCandidate {
  id: string;
  title: string;
  url: string;
  description: string;
}

/**
 * 把模型给出的配方层逐条对回站内候选（与 ai-finder 的 validateModelPicks 同款纪律）：
 *  - recommended / alternatives 先按 id 精确命中候选，再按标题精确/互含兜底；
 *  - 命中后 id/title/url 一律换成候选的真实值（模型写错的网址不下发）；
 *  - 对不回任何候选的条目直接丢弃；整层丢空就整层不要，一层不剩则返回 null
 *    （调用方按「无动态配方」处理），不拿候选里的其他站点顶替——顶替出来
 *    的阶段名与工具对不上，是另一种编造。
 */
function sanitizeRecipeLayers(
  parsed: ArchitectureRecipe,
  candidates: RecipeCandidate[],
): ArchitectureRecipe | null {
  const byId = new Map(candidates.map((c) => [c.id, c]));
  const resolve = (entry: { id?: unknown; title?: unknown } | undefined): RecipeCandidate | null => {
    if (!entry || typeof entry !== "object") return null;
    if (typeof entry.id === "string" && byId.has(entry.id)) return byId.get(entry.id)!;
    if (typeof entry.title === "string" && entry.title.trim()) {
      const t = entry.title.trim().toLowerCase();
      return (
        candidates.find((c) => c.title.toLowerCase() === t) ??
        candidates.find((c) => c.title.toLowerCase().includes(t) || t.includes(c.title.toLowerCase())) ??
        null
      );
    }
    return null;
  };

  const layers: ArchitectureRecipe["layers"] = [];
  for (const layer of parsed.layers ?? []) {
    const rec = resolve(layer?.recommended as { id?: unknown; title?: unknown });
    if (!rec) continue;
    const alternatives: NonNullable<ArchitectureRecipe["layers"][number]["alternatives"]> = [];
    for (const alt of layer.alternatives ?? []) {
      const c = resolve(alt as { id?: unknown; title?: unknown });
      if (c && c.id !== rec.id && !alternatives.some((a) => a.id === c.id)) {
        alternatives.push({ id: c.id, title: c.title, url: c.url });
      }
    }
    layers.push({
      ...layer,
      recommended: {
        id: rec.id,
        title: rec.title,
        url: rec.url,
        description:
          typeof layer.recommended?.description === "string" && layer.recommended.description
            ? layer.recommended.description
            : rec.description,
        highlights: Array.isArray(layer.recommended?.highlights) ? layer.recommended.highlights : [],
      },
      alternatives,
    });
  }
  if (layers.length === 0) return null;
  return { ...parsed, layers };
}

/**
 * 把模型给出的动态对比矩阵规整成可标注的形状（Batch 4 Phase 2 P2-5）：
 *  - 维度白名单：只留 DYNAMIC_COMPARISON_DIMENSIONS 里的三维，模型新增的
 *    维度直接丢弃（“不许新增对照维度”是服务端规则，不只是 prompt 里的希望）；
 *  - winner 只留 A / B / TIE，其他值直接省略（依据不足时取 TIE 是模型的
 *    事，服务端只保证不合法的值不下发）；
 *  - 缺失字段补空值（空值在标注时落 unverified），不拿别的值顶替；
 *  - 模型自带的任何 provenance / aiGenerated 字段一律不复制：标注权在
 *    服务端（assignComparisonProvenance 从头重算），这里只建全新对象。
 * 维度过滤后一条不剩 → null（调用方按无结果处理）。
 */
function normalizeModelComparisonMatrix(
  parsed: TechComparisonMatrix,
  rawA: string,
  rawB: string,
): TechComparisonMatrix | null {
    // 归一化一项对比规格：缺失字段用 fallback 名与空值兜底
  const spec = (input: TechComparisonMatrix["itemA"] | undefined, fallbackName: string) => ({
    name: typeof input?.name === "string" && input.name.trim() ? input.name : fallbackName,
    category: typeof input?.category === "string" ? input.category : "",
    license: typeof input?.license === "string" ? input.license : "",
    primaryPros: Array.isArray(input?.primaryPros)
      ? input.primaryPros.filter((s): s is string => typeof s === "string")
      : [],
    tradeoffs: Array.isArray(input?.tradeoffs)
      ? input.tradeoffs.filter((s): s is string => typeof s === "string")
      : [],
    bestFor: typeof input?.bestFor === "string" ? input.bestFor : "",
  });
  const allowed = new Set<string>(DYNAMIC_COMPARISON_DIMENSIONS);
  const dimensions: TechComparisonMatrix["dimensions"] = [];
  for (const d of parsed.dimensions ?? []) {
    if (!d || !allowed.has(d.dimName)) continue;
    const dim: TechComparisonMatrix["dimensions"][number] = {
      dimName: d.dimName,
      valueA: typeof d.valueA === "string" ? d.valueA : "",
      valueB: typeof d.valueB === "string" ? d.valueB : "",
    };
    if (d.winner === "A" || d.winner === "B" || d.winner === "TIE") dim.winner = d.winner;
    dimensions.push(dim);
  }
  if (dimensions.length === 0) return null;
  return {
    id: typeof parsed.id === "string" && parsed.id ? parsed.id : `${rawA}__vs__${rawB}`,
    title:
      typeof parsed.title === "string" && parsed.title
        ? parsed.title
        : `${rawA} vs ${rawB} 深度选型对比`,
    itemA: spec(parsed.itemA, rawA),
    itemB: spec(parsed.itemB, rawB),
    dimensions,
    verdict: typeof parsed.verdict === "string" ? parsed.verdict : "",
  };
}

// 注册配方路由：技术对比矩阵等配方页数据（公开）
export const recipeRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  /**
   * 动态场景配方与对比矩阵内存缓存（避免高频搜索重复请求 LLM）。
   *
   * 失效口径（与 stats-cache 同源）：条目带写入时的导航 data_version 与
   * 时间戳——站点/分类写入 bump 版本号后旧条目立即失效（配方里的候选
   * 工具可能已下架/改名，继续供旧配方就是死链推荐）；版本号不可用时
   * 靠 10 分钟 TTL 兜底。旧实现是四个无 TTL 的裸 Map：永不过期、
   * 站点变更不失效，进程活多久供多久旧答案。
   */
  const RECIPES_AI_CACHE_TTL_MS = 10 * 60_000;
  const RECIPES_AI_CACHE_MAX = 100;
  interface VersionedEntry<V> { value: V; at: number; version: number | null }
  const makeVersionedCache = <V>() => {
    const map = new Map<string, VersionedEntry<V>>();
    return {
      get(key: string, version: number | null): V | undefined {
        const entry = map.get(key);
        if (!entry) return undefined;
        if (entry.version !== version || Date.now() - entry.at >= RECIPES_AI_CACHE_TTL_MS) {
          map.delete(key);
          return undefined;
        }
        return entry.value;
      },
      set(key: string, version: number | null, value: V): void {
        if (map.size >= RECIPES_AI_CACHE_MAX && !map.has(key)) {
          const oldest = map.keys().next().value;
          if (oldest) map.delete(oldest);
        }
        map.set(key, { value, at: Date.now(), version });
      },
      delete(key: string): void {
        map.delete(key);
      },
    };
  };
  /** 当前导航数据版本号；仓储能力缺失时返回 null（只靠 TTL 失效） */
  const navVersion = async (): Promise<number | null> =>
    typeof ctx.repo.readNavDataVersion === "function" ? await ctx.repo.readNavDataVersion() : null;
  const dynamicRecipeCache = makeVersionedCache<ArchitectureRecipe>();
  const dynamicComparisonCache = makeVersionedCache<TechComparisonMatrix>();
  const dynamicScaffoldCache = makeVersionedCache<any>();
  const actionIntentCache = makeVersionedCache<any>();

  /**
   * 四内存缓存的 source 分区段（PR-B）：自带 LLM 配置的用户（source=user）
   * 产物只进自己分区，另一自带配置用户/系统层同查询必须重算；系统/env/
   * default 层保留 shared 共享命中。分区含模型指纹（model+baseUrl），
   * 模型切换自动换桶。只哈希不落明文，apiKey 永不进键。配额语义不变：
   * 同分区命中不预留、跨分区各自预留。TTL/上限不变，分区增多淘汰加快可接受。
   */
  const cachePartition = (
    identity: string | null,
    llm: Awaited<ReturnType<typeof resolveLlm>>,
  ): string => {
    const fingerprint = [llm.provider.model, llm.provider.baseUrl].join("\n");
    if (llm.source === "user") {
      return `user:${createHash("sha256").update([identity ?? "", fingerprint].join("\n")).digest("hex").slice(0, 16)}`;
    }
    return `shared:${createHash("sha256").update(fingerprint).digest("hex").slice(0, 16)}`;
  };

  /* ----------------- 架构配方 & 竞品对比 & 确定性 Favicon ----------------- */

  /**
   * Graph-RAG 多跳技术栈链路配方查询 + AI 模型动态场景配方合成
   * 解决痛点：用户搜索任意业务/开发/创作场景（如“跨境电商出海”、“短视频创作”、“独立开发变现”）时，
   * 不再受限于 3 条静态预设，而是自动结合站内真实馆藏合成端到端分阶段工具链配方。
   */
  app.get(
    "/api/recipes",
    {
      config: {
        scope: "public",
        cache: { maxAge: 300, etag: true, vary: IDENTITY_VARY },
        rateLimit: { max: process.env.NODE_ENV === "test" ? 10_000 : 30, timeWindow: "1 minute" },
      },
    },
    async (req, reply) => {
    const queryObj = (req.query ?? {}) as Record<string, string>;
    const q = String(queryObj.q ?? queryObj.query ?? "").trim();
    if (!q) {
      return { items: PRESET_RECIPES };
    }
    const matched = findMatchingArchitectureRecipe(q);
    if (matched) {
      return { item: matched, items: [matched] };
    }

    const normKey = q.toLowerCase();

    // 当查询长度 >= 2 且配置了有效 AI 密钥时，结合馆藏检索动态合成场景工作流配方
    const identity = identityTrusted(ctx, req as never) ? requestIdentityOf(req as never) : null;
    const llm = await resolveLlm(ctx, identity);
    if (q.length < 2 || !llmProviderReadyAny(llm)) {
      return { item: null, items: [] };
    }

    let quotaHold: Awaited<ReturnType<typeof reserveLlmQuota>> | null = null;
    try {
      const searchRes = await ctx.search.search({ q, limit: 15, statuses: ["active"] });
      const hitIds = [...new Set((searchRes.hits ?? []).map((h) => h.siteId))];
      const byId = hitIds.length > 0 ? await ctx.repo.getSitesByIds(hitIds) : new Map();
      const matchedSites = hitIds.map((id) => byId.get(id)).filter((s) => Boolean(s));
      // 站内零召回就如实回空：旧实现会退到「全站前 15 个站点」让模型硬凑，
      // 那批站点与查询毫无关系，凑出来的配方再真诚也是答非所问。
      if (matchedSites.length === 0) {
        return { item: null, items: [] };
      }
      const candidates = matchedSites.map((s) => ({
        id: s!.id,
        title: s!.title,
        url: s!.url,
        description: s!.description || "",
      }));

      const candidateContext = candidates
        .slice(0, 8)
        .map((c) => `- [id:${c.id}] ${c.title} (${c.url}): ${c.description.slice(0, 45)}`)
        .join("\n");

      // 判据必须带上这次召回到的候选：配方里的 recommended.id/title/url 全部是从这批
      // 站点里挑出来的，只按 q 缓存会让馆藏变动之后继续供着旧候选集的配方。
      // q 的大小写归一保留在 key 前缀里，候选指纹只负责「同一批候选」这一件事。
      const cacheKey = `recipe:${normKey}::${createHash("sha256").update(candidateContext).digest("hex").slice(0, 32)}::${cachePartition(identity, llm)}`;
      const cacheVersion = await navVersion();
      const cached = dynamicRecipeCache.get(cacheKey, cacheVersion);
      if (cached) {
        return { item: cached, items: [cached], aiGenerated: true, cached: true };
      }

      quotaHold = await reserveLlmQuota(ctx, identity, { source: llm.source });
      if (!quotaHold.ok) return replyQuotaBlocked(reply, quotaHold.error);

      const prompt = `你是全球顶尖的场景化工具链架构师。用户搜索场景需求：「${q}」。
请结合以下站内工具，定制一套包含 3 个阶段的精炼「场景工作流配方 (ArchitectureRecipe)」。
硬约束：只能从下面的站内候选里选工具，recommended 与 alternatives 的 id 必须原样使用候选 id，title 与 url 必须与候选条目逐字一致；候选之外的工具一律不许出现。

【站内候选工具】
${candidateContext}

请严格返回以下 JSON 格式（包含 3 个阶段 layers，文字精炼）：
{
  "id": "ai-recipe-slug",
  "title": "「${q}」全流程实战工具链配方",
  "targetGoal": "一句话说明核心目标（25字内）",
  "description": "简述分阶段协同思路（35字内）",
  "keywords": ["关键词1", "关键词2"],
  "layers": [
    {
      "layerName": "1. 阶段名",
      "category": "阶段分类",
      "recommended": {
        "id": "工具ID",
        "title": "首选工具",
        "url": "https://真实网址",
        "description": "首选理由（25字内）",
        "highlights": ["亮点1", "亮点2"]
      },
      "alternatives": [
        { "id": "alt-1", "title": "平替工具", "url": "https://真实网址" }
      ]
    }
  ],
  "quickStartSnippet": "一步启动建议（30字内）"
}`;

      const res = await callLlm(ctx, llm, {
        scenario: "dynamic_recipe",
        identity,
        messages: [{ role: "user", content: prompt }],
        json: true,
        thinking: false,
        temperature: 0.2,
        maxTokens: 2048,
      });

      let parsed: ArchitectureRecipe | null = null;
      try {
        const raw = (res.content || "").replace(/```json/gi, "").replace(/```/g, "").trim();
        parsed = JSON.parse(raw) as ArchitectureRecipe;
      } catch {
        const m = (res.content || "").match(/\{[\s\S]*\}/);
        if (m) {
          // 解析失败即按「无解析结果」继续（外层还有 !parsed 分支兜底）；不再静默吞异常
          parsed = safeJsonParse(m[0], parsed);
        }
      }

      if (parsed && parsed.title && Array.isArray(parsed.layers) && parsed.layers.length > 0) {
        // 形状对不等于内容真：逐层对回站内候选，对不回的丢弃，一层不剩按无结果处理
        parsed = sanitizeRecipeLayers(parsed, candidates);
      } else {
        parsed = null;
      }

      if (parsed) {
        parsed.id = parsed.id || `ai-recipe-${Date.now()}`;
        parsed.keywords = Array.isArray(parsed.keywords) ? parsed.keywords : [q];
        dynamicRecipeCache.set(cacheKey, cacheVersion, parsed);
        return { item: parsed, items: [parsed], aiGenerated: true };
      }
    } catch (err) {
      req.log.warn({ err: String(err), q }, "动态 AI 场景配方合成降级");
    } finally {
      if (quotaHold?.ok) await settleLlmQuota(ctx, quotaHold.hold);
    }

    return { item: null, items: [] };
  });

  /**
   * 端侧竞品并排对比矩阵合成 + AI 模型动态任意工具 PK 矩阵
   * 解决痛点：用户输入任意两个工具对比（如 "ChatGPT vs Claude", "Notion vs Obsidian", "DeepSeek vs Kimi"）时，
   * 不再受限于 6 条预设，实时生成结构化优劣势、开源/收费协议与多维胜负裁决。
   */
  app.get(
    "/api/comparisons",
    {
      config: {
        scope: "public",
        cache: { maxAge: 300, etag: true, vary: IDENTITY_VARY },
        rateLimit: { max: process.env.NODE_ENV === "test" ? 10_000 : 30, timeWindow: "1 minute" },
      },
    },
    async (req, reply) => {
    const query = (req.query ?? {}) as Record<string, string>;
    const q = String(query.q ?? query.query ?? "").trim();
    if (!q) {
      return { ok: false, matrix: null };
    }
    const matrix = parseTechComparisonQuery(q);
    if (matrix) {
      return { ok: true, matrix };
    }

    // 识别任意 "A vs B" / "A 对比 B" / "A pk B" / "A 和 B 哪个好" 语法
    const vsMatch = splitLooseComparisonQuery(q);
    if (!vsMatch) {
      return { ok: false, matrix: null };
    }

    const rawA = vsMatch[0].trim();
    const rawB = vsMatch[1].trim();
    if (!rawA || !rawB || rawA.toLowerCase() === rawB.toLowerCase()) {
      return { ok: false, matrix: null };
    }

    // 双向共用一条：[a,b] 排序后拼 key，"A vs B" 与 "B vs A" 命中同一份矩阵
    const pairKey = [rawA.toLowerCase(), rawB.toLowerCase()].sort().join("__vs__");

    let quotaHold: Awaited<ReturnType<typeof reserveLlmQuota>> | null = null;
    try {
      const [resA, resB] = await Promise.all([
        ctx.search.search({ q: rawA, limit: 2, statuses: ["active"] }),
        ctx.search.search({ q: rawB, limit: 2, statuses: ["active"] }),
      ]);
      const idA = resA.hits?.[0]?.siteId;
      const idB = resB.hits?.[0]?.siteId;
      const [hitA, hitB] = await Promise.all([
        idA ? ctx.repo.getSite(idA) : Promise.resolve(null),
        idB ? ctx.repo.getSite(idB) : Promise.resolve(null),
      ]);

      // 两侧都不在站内收录里时，矩阵只能靠模型记忆现编定价与优劣——不生成，
      // 如实回「站内未收录，无法对比」；至少一侧有真实条目才允许展开。
      if (!hitA && !hitB) {
        return { ok: false, matrix: null };
      }

      // P2-5 第 1 步：结构化取数（公开站数据，不取用户备注/标签/价格数值——
      // 本路由是 public scope）。prompt 只喂这块结构化事实，title/url/
      // description 降为补充上下文。
      const context = buildStructuredComparisonContext(hitA, hitB, { facetLabel: getFacetOptionLabel });
      const infoA = hitA
        ? `${hitA.title} (${hitA.url}): ${hitA.description || ""}`
        : rawA;
      const infoB = hitB
        ? `${hitB.title} (${hitB.url}): ${hitB.description || ""}`
        : rawB;

      const identity = identityTrusted(ctx, req as never) ? requestIdentityOf(req as never) : null;
      const llm = await resolveLlm(ctx, identity);
      // P2-5 第 3 步：无 Key 不再回空，改为回结构化对照表本身（不调模型，
      // 不读 LLM 缓存——结构化表是纯函数，现场算即可）。
      if (!llmProviderReadyAny(llm)) {
        // 分类标题由路由查库传入（core 不查库）：有标题显示标题，查无标题
        // 的分类在结构化表里标“未验证”，不显示原始 categoryId。
        const categories = await ctx.repo.listCategories();
        const categoryTitle = new Map(categories.map((c) => [c.id, c.title]));
        const structured = buildStructuredMatrix(hitA, hitB, rawA, rawB, {
          facetLabel: getFacetOptionLabel,
          // 取分类标签：查无标题返回 null（结构化表标「未验证」）
          categoryLabel: (id) => categoryTitle.get(id) ?? null,
        });
        structured.id = pairKey;
        return { ok: true, matrix: structured, aiGenerated: false };
      }

      // 缓存判据是指纹输入：完整结构化上下文串（分面改了、健康巡检更新了，
      // 旧矩阵必须失效）。指纹本身已排序，保住 A/B 对称性。
      const cacheKey = `${pairKey}::${createHash("sha256")
        .update(context.fingerprint)
        .digest("hex")
        .slice(0, 32)}::${cachePartition(identity, llm)}`;
      const cacheVersion = await navVersion();
      const cached = dynamicComparisonCache.get(cacheKey, cacheVersion);
      if (cached) {
        // 只缓存标注完整的矩阵：读缓存时任一字段缺 provenance 视为 miss。
        if (isComparisonMatrixFullyAnnotated(cached)) {
          return { ok: true, matrix: cached, aiGenerated: cached.aiGenerated ?? true, cached: true };
        }
        dynamicComparisonCache.delete(cacheKey);
      }

      quotaHold = await reserveLlmQuota(ctx, identity, { source: llm.source });
      if (!quotaHold.ok) return replyQuotaBlocked(reply, quotaHold.error);

      const prompt = buildDynamicComparisonPrompt(rawA, rawB, context, infoA, infoB);

      const res = await callLlm(ctx, llm, {
        scenario: "dynamic_comparison",
        identity,
        messages: [{ role: "user", content: prompt }],
        json: true,
        thinking: false,
        temperature: 0.2,
        maxTokens: 2048,
      });

      let parsed: TechComparisonMatrix | null = null;
      try {
        const raw = (res.content || "").replace(/```json/gi, "").replace(/```/g, "").trim();
        parsed = JSON.parse(raw) as TechComparisonMatrix;
      } catch {
        const m = (res.content || "").match(/\{[\s\S]*\}/);
        if (m) {
          // 解析失败即按「无解析结果」继续（外层还有 !parsed 分支兜底）；不再静默吞异常
          parsed = safeJsonParse(m[0], parsed);
        }
      }

      if (parsed && parsed.itemA && parsed.itemB && Array.isArray(parsed.dimensions)) {
        // P2-5 第 2 步：模型输出先规整（白名单维度 + 合法 winner），再由服务端
        // 定夺三态标注（模型自标的 provenance 一律忽略）；标注不完整直接丢弃，
        // 不返回、不缓存。
        const normalized = normalizeModelComparisonMatrix(parsed, rawA, rawB);
        if (!normalized) {
          return { ok: false, matrix: null };
        }
        const annotated = assignComparisonProvenance(normalized, context);
        if (!isComparisonMatrixFullyAnnotated(annotated)) {
          return { ok: false, matrix: null };
        }
        annotated.id = pairKey;
        annotated.aiGenerated = true;
        dynamicComparisonCache.set(cacheKey, cacheVersion, annotated);
        return { ok: true, matrix: annotated, aiGenerated: true };
      }
    } catch (err) {
      req.log.warn({ err: String(err), q }, "动态 AI 竞品对比合成降级");
    } finally {
      if (quotaHold?.ok) await settleLlmQuota(ctx, quotaHold.hold);
    }

    return { ok: false, matrix: null };
  });

  /**
   * 结构化技术知识图谱：双向最短演进链路寻路 (Dijkstra)
   */
  app.get("/api/graph/path", { config: { scope: "public", cache: { maxAge: 60 } } }, async (req, reply) => {
    const q = (req.query ?? {}) as Record<string, string>;
    const from = String(q.from ?? q.start ?? "").trim();
    const to = String(q.to ?? q.target ?? "").trim();
    if (!from || !to) {
      return sendError(reply, 400, undefined, "需要指定 from (或 start) 与 to (或 target) 查询参数");
    }
    const pathResult = findShortestTechPath(from, to, PRESET_TECH_GRAPH);
    return { ok: true, result: pathResult, path: pathResult };
  });

  /**
   * 结构化技术知识图谱：技术栈兼容性诊断与补齐建议
   */
  app.get("/api/graph/compatibility", { config: { scope: "public", cache: { maxAge: 60 } } }, async (req) => {
    const q = (req.query ?? {}) as Record<string, string | string[]>;
    const rawTechs = (Array.isArray(q.techs) ? q.techs.join(",") : String(q.techs ?? "")).trim();
    const techList = rawTechs ? rawTechs.split(",").map((s) => s.trim()).filter(Boolean) : [];
    const report = analyzeStackCompatibility(techList, PRESET_TECH_GRAPH);
    return { ok: true, report };
  });

  /**
   * 结构化技术知识图谱：Kleinberg HITS 权威度与枢纽度分析
   */
  app.get("/api/graph/centrality", { config: { scope: "public", cache: { maxAge: 300 } } }, async () => {
    const centrality = computeGraphCentrality(PRESET_TECH_GRAPH);
    return { ok: true, ...centrality };
  });


  /**
   * 确定性 SVG Favicon 代理端点（解决小众/外网站点 Favicon 裂开或 CORS 阻断）
   *
   * 字母标是从**站点标题**推出来的，而 `max-age=86400` 让浏览器一整天不回源：
   * 改名之后列表已经换新标题，图标却还是旧首字母，用户只能硬刷新。
   * 压到 300 秒：页面内重复请求照样命中本地缓存，过期后用 ETag 走 304，
   * 改名最多 5 分钟就跟上（这条路由每次请求都要读库 + 生成 SVG，再验证并不贵）。
   *
   * 可见性闸（2026-12-26 线5312）：标题首字母与 URL 渐变种子都是站点
   * 数据，未发布站（pending/archived/disabled）对不可见调用方按不存在
   * 处理——只出由 id 推导的通用字母标，保住 <img> 占位契约且不以 404
   * 泄漏存在性；admin/static 仍见真首字母。响应自此随身份变化，同步
   * 声明 IDENTITY_VARY，防同机私有缓存把 admin 的真标串给匿名。
   */
  app.get("/api/favicon/:id", { config: { scope: "public", cache: { maxAge: 300, etag: true, vary: IDENTITY_VARY } } }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const site = await ctx.repo.getSite(id);
    const visible = site && siteVisibleToCaller(ctx, req as never, site) ? site : null;
    const title = visible ? visible.title : id;
    const url = visible ? visible.url : undefined;
    const svg = generateDeterministicSvg(title, url);
    reply.type("image/svg+xml; charset=utf-8");
    return svg;
  });

  /**
   * AI 自动自愈端点：对故障/失效站点诊断、提取 Wayback 快照并在同生态推荐最佳替代品
   *
   * P1-2 线C 收敛：不再现算 runAutonomousHealing（通配 wayback URL 恒真、
   * peers 未探活、结果不落库），改走落库提案服务——broken 站当场生成/刷新
   * 提案（真查快照 + 平替实测），响应报告由提案证据组装；非 broken 站返回
   * 已恢复口径并顺手失效残留提案。报告形状保留旧字段（waybackFallbackUrl
   * 只给真快照、无快照为空串），新增 proposal 字段带落库提案。
   */
  app.post("/api/sites/:id/heal", { config: { scope: "write" } }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const site = await ctx.repo.getSite(id);
    if (!site) { return sendError(reply, 404, undefined, "站点不存在"); }

    const diagnosis = diagnoseBrokenCause(site.health?.httpStatus, site.health?.error ?? undefined);

    if (site.status !== "broken") {
      await ctx.repo.expireHealingProposalsForSite(site.id);
      const report = {
        siteId: site.id,
        diagnosis,
        diagnosedAt: Date.now(),
        waybackFallbackUrl: "",
        suggestedReplacements: [],
        recommendedAction: "none" as const,
        autoResolvable: false,
        recovered: true,
      };
      await ctx.repo.audit({
        ip: req.ip,
        actor: req.auth.actor,
        actorKind: req.auth.kind,
        action: "site.heal",
        target: site.id,
        diff: { diagnosis, recommendedAction: "none", recovered: true },
      });
      return { ok: true, report, proposal: null };
    }

    const { generateHealingProposal } = await import("../healing-proposals.ts");
    const proposal = await generateHealingProposal(ctx, site);
    const evidence = (proposal?.evidence ?? {}) as {
      alternatives?: Array<{ id: string; title: string; url: string; reason: string; matchScore: number; grade: string }>;
      saveUrl?: string;
    };
    const report = {
      siteId: site.id,
      diagnosis,
      diagnosedAt: proposal?.updatedAt ?? Date.now(),
      // 只给真快照 URL；旧实现无快照时拼通配链接充当「可恢复」是假自愈
      waybackFallbackUrl: proposal?.kind === "wayback" ? (proposal.targetUrl ?? "") : "",
      suggestedReplacements: (evidence.alternatives ?? []).map((alt) => ({
        id: alt.id,
        title: alt.title,
        url: alt.url,
        reason: alt.grade === "verified" ? alt.reason : `${alt.reason}（实测档位 ${alt.grade}，未验证）`,
        matchScore: alt.matchScore,
      })),
      recommendedAction:
        proposal?.kind === "wayback"
          ? ("wayback_fallback" as const)
          : proposal?.kind === "replacement"
            ? ("redirect_to_alternative" as const)
            : ("archive_and_notify" as const),
      autoResolvable: proposal != null && proposal.kind !== "archive",
      ...(evidence.saveUrl ? { saveUrl: evidence.saveUrl } : {}),
    };

    await ctx.repo.audit({
      ip: req.ip,
      actor: req.auth.actor,
      actorKind: req.auth.kind,
      action: "site.heal",
      target: site.id,
      diff: {
        diagnosis,
        recommendedAction: report.recommendedAction,
        proposalId: proposal?.id ?? null,
        proposalKind: proposal?.kind ?? null,
        topReplacement: report.suggestedReplacements[0]?.url,
      },
    });

    return { ok: true, report, proposal };
  });

  /**
   * Wayback 时间机器自愈端点：查询指定站点的历史镜像快照与瞬时访问入口
   */
  app.get("/api/sites/:id/wayback", { config: { scope: "public", cache: { maxAge: 300, vary: IDENTITY_VARY }, rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const site = await ctx.repo.getSite(id);
    if (!site || !siteVisibleToCaller(ctx, req as never, site)) {
      return sendError(reply, 404, undefined, "站点不存在");
    }
    const cleanUrl = normalizeTargetUrl(site.url);
    let snapshot: WaybackSnapshotInfo = { available: false };
    try {
      const apiUrl = `https://archive.org/wayback/available?url=${encodeURIComponent(cleanUrl)}`;
      const res = await guardedFetch(apiUrl, { timeoutMs: 3000 });
      if (res.status === 200) {
        const data = JSON.parse(res.body);
        snapshot = parseWaybackAvailabilityResponse(data);
      }
    } catch {
      // 网络离线或超时降级
    }

    return {
      ok: true,
      siteId: site.id,
      url: cleanUrl,
      snapshot,
      recoveryUrl: buildWaybackSnapshotUrl(cleanUrl, snapshot.timestamp),
      saveUrl: buildWaybackSaveUrl(cleanUrl),
    };
  });

  /**
   * Wayback 时间机器一键自愈端点：若站点失活/死链，尝试调取 Wayback Machine 历史快照并自愈
   */
  app.post("/api/sites/:id/wayback/heal", { config: { scope: "write" } }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const site = await ctx.repo.getSite(id);
    if (!site) {
      return sendError(reply, 404, undefined, "站点不存在");
    }
    const body = z.object({
      replaceUrl: z.boolean().default(true),
      markActive: z.boolean().default(true),
    }).safeParse(req.body ?? {});

    const cleanUrl = normalizeTargetUrl(site.url);

    /**
     * 幂等：站点 URL 已经是 Wayback 快照地址时，重复 heal 不得再查
     * 「快照页的快照」并套一层归档。视为已自愈：仅在状态非 active
     * 时补置 active（带审计），URL 原样不动。
     */
    let alreadyWayback = false;
    try {
      alreadyWayback = new URL(site.url).hostname === "web.archive.org";
    } catch {
      alreadyWayback = false;
    }
    if (alreadyWayback) {
      const markActive = body.success ? body.data.markActive : true;
      let current = site;
      if (markActive && site.status !== "active") {
        const updated = await ctx.repo.updateSite(site.id, { status: "active" });
        if (updated) {
          current = updated;
          await ctx.repo.audit({
            ip: req.ip,
            actor: req.auth.actor,
            actorKind: req.auth.kind,
            action: "site.wayback_heal",
            target: site.id,
            diff: { before: { url: site.url, status: site.status }, after: { url: site.url, status: "active" }, alreadyHealed: true },
          });
        }
      }
      return {
        ok: true,
        healed: true,
        alreadyHealed: true,
        site: current,
        recoveryUrl: site.url,
        saveUrl: buildWaybackSaveUrl(cleanUrl),
        snapshot: { available: true, url: site.url },
        message: "站点地址已是 Wayback 历史快照，无需重复自愈",
      };
    }

    let snapshot: WaybackSnapshotInfo = { available: false };
    try {
      const apiUrl = `https://archive.org/wayback/available?url=${encodeURIComponent(cleanUrl)}`;
      const res = await guardedFetch(apiUrl, { timeoutMs: 3000 });
      if (res.status === 200) {
        const data = JSON.parse(res.body);
        snapshot = parseWaybackAvailabilityResponse(data);
      }
    } catch {
      // 降级
    }

    const saveUrl = buildWaybackSaveUrl(cleanUrl);

    // P0-4：只有确有快照（available 且带 url/timestamp）才允许覆写。
    // 无快照时通配快照 URL 不是证据——覆写等于把现网站点地址改坏。
    const healTarget = resolveWaybackHealTarget(snapshot, cleanUrl);
    if (!healTarget.healed) {
      return {
        ok: true,
        healed: false,
        reason: healTarget.reason ?? "no_snapshot",
        site,
        recoveryUrl: "",
        saveUrl,
        snapshot,
        message: "未检索到远程历史快照，建议点击即时归档保存当前页面",
      };
    }

    const recoveryUrl = healTarget.recoveryUrl;
    const replaceUrl = body.success ? body.data.replaceUrl : true;
    const markActive = body.success ? body.data.markActive : true;

    const updates: { url?: string; status?: "active" } = {};
    if (replaceUrl && recoveryUrl) {
      updates.url = recoveryUrl;
    }
    if (markActive) {
      updates.status = "active";
    }

    const updated = Object.keys(updates).length > 0 ? await ctx.repo.updateSite(site.id, updates) : site;
    if (updated) {
      await indexSite(ctx, updated.id, updated.title, updated.description ?? null, updated.url);
      await ctx.repo.audit({
        ip: req.ip,
        actor: req.auth.actor,
        actorKind: req.auth.kind,
        action: "site.wayback_heal",
        target: site.id,
        diff: { before: { url: site.url, status: site.status }, after: updates },
      });
    }

    return {
      ok: true,
      healed: true,
      site: updated ?? site,
      recoveryUrl,
      saveUrl,
      snapshot,
      message: "已成功将死链地址无缝自愈替换为 Wayback Machine 历史快照镜像",
    };
  });

  /**
   * Next-Gen 5.0 语义聚类与自适应类目生成端点
   * 对未分类、批量导入或指定分类下的站点进行 K-Means++ 语义聚类与命名生成
   */
  app.post(
    "/api/sites/cluster",
    {
      config: {
        scope: "public",
        rateLimit: { max: process.env.NODE_ENV === "test" ? 10_000 : 30, timeWindow: "1 minute" },
      },
    },
    async (req, reply) => {
    const body = z.object({
      siteIds: z.array(z.string()).max(100).optional(),
      categoryId: z.string().optional(),
      targetK: z.number().int().min(1).max(20).optional().default(4),
    }).safeParse(req.body ?? {});

    if (!body.success) {
      return sendError(reply, 400, undefined, "参数无效", body.error.issues);
    }

    let sitesToCluster: Array<{ id: string; title: string; url: string; tags: string[] }> = [];

    if (body.data.siteIds && body.data.siteIds.length > 0) {
      const ids = [...new Set(body.data.siteIds.filter(Boolean))];
      const siteMap = await ctx.repo.getSitesByIds(ids);
      sitesToCluster = ids
        .map((id) => siteMap.get(id))
        .filter((s): s is NonNullable<typeof s> => Boolean(s) && siteVisibleToCaller(ctx, req as never, s))
        .map((s) => ({
          id: s.id,
          title: s.title,
          url: s.url,
          tags: s.tags || [],
        }));
    } else {
      const list = await ctx.repo.listSites({
        categoryId: body.data.categoryId,
        limit: 100,
        status: "active",
      });
      sitesToCluster = list.map((s) => ({
        id: s.id,
        title: s.title,
        url: s.url,
        tags: s.tags || [],
      }));
    }

    if (sitesToCluster.length === 0) {
      // 与成功分支同信封；空集凝聚度记 null，不报满分
      return { ok: true, result: { totalItems: 0, clusterCount: 0, clusters: [], averageCohesion: null } };
    }

    const result = autoClusterSites(sitesToCluster, body.data.targetK);
    return { ok: true, result };
  });

  /**
   * 痛点解决：配方实战脚手架与保姆级实操清单生成 (Playbook & Scaffold Generator)
   * 解决痛点：用户获取架构配方后，仍需花费大量时间拼凑 .env、编写跨工具粘合代码与理清执行顺序的痛点。
   */
  app.post(
    "/api/recipes/scaffold",
    {
      config: {
        scope: "public",
        rateLimit: { max: process.env.NODE_ENV === "test" ? 10_000 : 20, timeWindow: "1 minute" },
      },
    },
    async (req, reply) => {
      const body = z.object({
        recipeTitle: z.string().min(1).max(200),
        targetGoal: z.string().min(1).max(1000),
        layers: z.array(z.object({
          layerName: z.string(),
          category: z.string().optional(),
          recommended: z.object({
            title: z.string(),
            url: z.string().optional(),
            description: z.string().optional(),
          }),
          alternatives: z.array(z.object({
            title: z.string(),
            url: z.string().optional(),
          })).optional(),
        })).min(1).max(8),
      }).safeParse(req.body ?? {});

      if (!body.success) {
        return sendError(reply, 400, undefined, "参数无效", body.error.issues);
      }

      const { recipeTitle, targetGoal, layers } = body.data;
      // PR-B 分区要求身份解析+resolveLlm 在查缓存之前（旧序先查缓存，
      // 自带配置用户的产物会被任何人命中）。缓存命中仍先于就绪检查返回，
      // LLM 暂时不可用时同分区旧产物照常供。
      const identity = identityTrusted(ctx, req as never) ? requestIdentityOf(req as never) : null;
      const llm = await resolveLlm(ctx, identity);
      // key 必须覆盖整段提示词的输入：旧 key 只含配方标题与工具名，
      // 同一个标题换个目标场景（或工具描述被改）就会命中别人那一份脚手架，
      // 而且返回的是与本次提问无关的 envTemplate/SOP——这是答非所问，不是「缓存加速」。
      const cacheKey = `scaffold:${createHash("sha256")
        .update(JSON.stringify([recipeTitle, targetGoal, layers]))
        .digest("hex")
        .slice(0, 32)}::${cachePartition(identity, llm)}`;
      const cacheVersion = await navVersion();
      const cached = dynamicScaffoldCache.get(cacheKey, cacheVersion);
      if (cached) {
        return { ok: true, cached: true, ...cached };
      }

      if (!llmProviderReadyAny(llm)) {
        return sendError(reply, 503, undefined, "AI 服务尚未就绪");
      }

      const toolSummary = layers
        .map(
          (l, i) =>
            `${i + 1}. [${l.layerName}] 工具名: ${l.recommended.title} (说明: ${l.recommended.description || "无"}, 官网: ${l.recommended.url || "无"})`
        )
        .join("\n");

      const prompt = `你是精通现代前后端架构与生产力工具整合的资深全栈系统架构师。
针对以下业务落地配方，生成开箱即用的工程实战脚手架、环境变量整合清单与保姆级执行SOP：

【配方标题】: ${recipeTitle}
【目标场景】: ${targetGoal}
【工具链条】:
${toolSummary}

请严格按以下 JSON 结构输出（严禁输出任何客套寒暄）：
{
  "recipeType": "coding_tech" 或 "creator_business",
  "envTemplate": "# 跨工具整合所需环境变量\\n# 注释必须说明从哪个工具后台哪个具体菜单复制获取\\nNEXT_PUBLIC_EXAMPLE_KEY=xxx",
  "glueCodeSnippet": {
    "filename": "例如 lib/integration.ts 或 scripts/bootstrap.sh",
    "language": "typescript" 或 "bash" 或 "python",
    "content": "核心跨工具粘合代码（20-30行左右，真实可用，含关键错误处理）",
    "explanation": "一句话说明此粘合代码实现了哪两个工具之间的数据流连通"
  },
  "cliQuickStart": "极简一键依赖安装或初始化命令（如 pnpm add @supabase/supabase-js stripe resend）",
  "sopChecklist": [
    {
      "step": 1,
      "title": "阶段简短标题",
      "toolName": "工具名称",
      "action": "精准实操动作（不超过30字）",
      "pitfallWarning": "该步骤最容易踩的暗坑与避坑指引（不超过35字）"
    }
  ]
}`;

      const quota = await reserveLlmQuota(ctx, identity, { source: llm.source, estimatedTokens: 2048 });

      try {
        // 额度到顶时以 cacheOnly 试一次：命中零花费照常出脚手架，未命中抛 quota 走 429
        const res = await callLlm(ctx, llm, {
          scenario: "recipe_scaffold",
          identity,
          cacheOnly: !quota.ok,
          messages: [{ role: "user", content: prompt }],
          json: true,
          thinking: false,
          temperature: 0.2,
          maxTokens: 2048,
        });

        let parsed: any = null;
        try {
          const raw = (res.content || "").replace(/```json/gi, "").replace(/```/g, "").trim();
          parsed = JSON.parse(raw);
        } catch {
          const m = (res.content || "").match(/\{[\s\S]*\}/);
          if (m) {
            // 解析失败即按「无解析结果」继续（外层还有 !parsed 分支兜底）；不再静默吞异常
            parsed = safeJsonParse(m[0], parsed);
          }
        }

        if (!parsed || typeof parsed !== "object") {
          return sendError(reply, 502, undefined, "AI 输出格式异常");
        }

        const result = {
          recipeType: parsed.recipeType || "coding_tech",
          envTemplate: parsed.envTemplate || "",
          glueCodeSnippet: parsed.glueCodeSnippet || null,
          cliQuickStart: parsed.cliQuickStart || "",
          sopChecklist: Array.isArray(parsed.sopChecklist) ? parsed.sopChecklist : [],
          model: res.model,
        };

        dynamicScaffoldCache.set(cacheKey, cacheVersion, result);
        return { ok: true, cached: false, ...result };
      } catch (err: any) {
        if (!quota.ok && err instanceof LlmError && err.code === "quota") {
          return replyQuotaBlocked(reply, quota.error);
        }
        // 公开路由不回传内部错误细节（上游/LLM 错误串可能带内部信息）：
        // err 只进日志，对外固定文案 + sendError 包络自带的 requestId 供报障对号。
        req.log.error({ err }, "生成实战脚手架失败");
        return sendError(reply, 500, undefined, "生成实战脚手架失败，请稍后重试");
      } finally {
        await settleLlmQuota(ctx, quota.ok ? quota.hold : null);
      }
    }
  );

  /**
   * 痛点解决：全局自然语言意图动作派调度器 (Intent Action Dispatcher)
   * 解决痛点：用户输入自然语言长句或实操提问时（“怎么把录音转文字并区分说话人”），
   * 传统关键词分词检索 0 结果，而 AI 能直接给出：最佳单一工具直达 + 3步极简法 + 避坑指南。
   */
  app.get(
    "/api/intent/action",
    {
      config: {
        scope: "public",
        rateLimit: { max: process.env.NODE_ENV === "test" ? 10_000 : 30, timeWindow: "1 minute" },
      },
    },
    async (req, reply) => {
      const queryObj = (req.query ?? {}) as Record<string, string>;
      const q = String(queryObj.q ?? queryObj.query ?? "").trim();
      if (!q || q.length < 3) {
        return { ok: false, isActionable: false, reason: "查询词过短" };
      }

      // 召回站内候选站点
      const searchRes = await ctx.search.search({
        q,
        limit: 8,
        statuses: ["active"],
      });
      const hitIds = [...new Set((searchRes.hits || []).map((h) => h.siteId))];
      if (hitIds.length === 0) {
        return { ok: false, isActionable: false, reason: "站内未检索到相关工具" };
      }

      const siteMap = await ctx.repo.getSitesByIds(hitIds);
      const candidateSites = hitIds
        .map((id) => siteMap.get(id))
        .filter((s): s is NonNullable<typeof s> => Boolean(s));

      if (candidateSites.length === 0) {
        return { ok: false, isActionable: false, reason: "候选站点无效" };
      }

      const candidateContext = candidateSites
        .map((s) => `- ${s.title} (${s.url}): ${(s.description || "").slice(0, 70)}`)
        .join("\n");

      const isEnglishQuery = /^[a-zA-Z0-9\s\-_.,?!'"$#@]+$/.test(q);
      const langRule = isEnglishQuery
        ? "The user's query is in English. You MUST output all fields (actionSummary, whyBest, steps, proTip) in fluent English."
        : "用户提问是中文，请用精炼纯正的中文输出 actionSummary、whyBest、steps 与 proTip。";

      const prompt = `你是全球顶级数字生产力调度与效率专家。针对用户的自然语言实操提问，从候选工具中选出最契合的 1 个王牌工具，并输出 3 步极简操作法。
语言约束：${langRule}

【用户提问】: "${q}"

【站内候选工具】:
${candidateContext}

请严格按以下 JSON 结构返回：
{
  "isActionable": true,
  "actionSummary": "3步完成：[动作提炼，15字内]",
  "primaryTool": {
    "title": "必须精准对应候选工具中的某个标题",
    "whyBest": "入选核心理由（如：免登录每日赠送额度、支持声纹切分，30字内）"
  },
  "steps": [
    "实操第一步描述（不要带数字序号，18字内）",
    "实操第二步描述（不要带数字序号，18字内）",
    "实操第三步描述（不要带数字序号，18字内）"
  ],
  "proTip": "关键防坑或提效小贴士（30字内）",
  "alternativeTool": {
    "title": "候选工具中的另一个工具标题（选填）",
    "reason": "备选理由（如：完全开源支持本地离线运行）"
  }
}`;

      // 命中判据取整段提示词：结论同时取决于用户提问与这次召回到的候选工具，
      // 只按 q 缓存会让站内新增/改名/下架工具之后继续供着针对旧候选集的推荐，
      // 而 primaryTool/alternativeTool 的标题必须能在当前候选里落地，否则点进去就是死链。
      // PR-B 分区：身份解析+resolveLlm 提前到查缓存之前（同 scaffold）。
      const identity = identityTrusted(ctx, req as never) ? requestIdentityOf(req as never) : null;
      const llm = await resolveLlm(ctx, identity);
      const cacheKey = `intent:${createHash("sha256").update(prompt).digest("hex").slice(0, 32)}::${cachePartition(identity, llm)}`;
      const cacheVersion = await navVersion();
      const cached = actionIntentCache.get(cacheKey, cacheVersion);
      if (cached) {
        return { ok: true, cached: true, ...cached };
      }

      if (!llmProviderReadyAny(llm)) {
        return sendError(reply, 503, undefined, "AI 服务尚未就绪");
      }

      const quota = await reserveLlmQuota(ctx, identity, { source: llm.source });
      if (!quota.ok) return replyQuotaBlocked(reply, quota.error);

      try {
        const res = await callLlm(ctx, llm, {
          scenario: "intent_action",
          identity,
          messages: [{ role: "user", content: prompt }],
          json: true,
          thinking: false,
          temperature: 0.2,
          maxTokens: 1024,
        });

        let parsed: any = null;
        try {
          const raw = (res.content || "").replace(/```json/gi, "").replace(/```/g, "").trim();
          parsed = JSON.parse(raw);
        } catch {
          const m = (res.content || "").match(/\{[\s\S]*\}/);
          if (m) {
            // 解析失败即按「无解析结果」继续（外层还有 !parsed 分支兜底）；不再静默吞异常
            parsed = safeJsonParse(m[0], parsed);
          }
        }

        if (!parsed || !parsed.isActionable || !parsed.primaryTool?.title) {
          return { ok: false, isActionable: false };
        }

        // 校验 primaryTool 真实性并补全链接：模型的标题必须真能对回某个候选。
        // 旧实现对不上时静默拿候选第一名顶替、却仍挂着模型给原工具写的 whyBest
        // 下发——理由与工具对不上，是另一种编造。现在对不上就如实回不可执行。
        const primaryMatch = candidateSites.find(
          (s) =>
            s.title.toLowerCase().includes(parsed.primaryTool.title.toLowerCase()) ||
            parsed.primaryTool.title.toLowerCase().includes(s.title.toLowerCase())
        );

        if (!primaryMatch) {
          return { ok: true, cached: false, isActionable: false, actionSummary: "模型推荐与站内收录对不上，这次先不给方案", primaryTool: null, steps: [], proTip: "", alternativeTool: undefined, model: res.model };
        }

        let altMatch = undefined;
        if (parsed.alternativeTool?.title) {
          const found = candidateSites.find(
            (s) =>
              s.id !== primaryMatch.id &&
              (s.title.toLowerCase().includes(parsed.alternativeTool.title.toLowerCase()) ||
                parsed.alternativeTool.title.toLowerCase().includes(s.title.toLowerCase()))
          );
          if (found) {
            altMatch = {
              id: found.id,
              slug: found.slug ?? null,
              title: found.title,
              url: found.url,
              reason: parsed.alternativeTool.reason || "备选平替方案",
            };
          }
        }

        const result = {
          isActionable: true,
          actionSummary: parsed.actionSummary || `针对「${q}」的极速实操方案`,
          primaryTool: {
            id: primaryMatch.id,
            slug: primaryMatch.slug ?? null,
            title: primaryMatch.title,
            url: primaryMatch.url,
            whyBest: parsed.primaryTool.whyBest || (primaryMatch.description || "").slice(0, 50),
          },
          steps:
            Array.isArray(parsed.steps) && parsed.steps.length > 0
              ? parsed.steps.slice(0, 3).map((s: any) => String(s).replace(/^(\d+[\.、\s]+|[一二三四五]+[、\.\s]+)/, "").trim())
              : ["进入工具主页", "按需选择功能与配置", "导出或应用成果"],
          proTip: parsed.proTip || "优先使用最新版本以获得最佳稳定性与免费额度。",
          alternativeTool: altMatch,
          model: res.model,
        };

        actionIntentCache.set(cacheKey, cacheVersion, result);
        return { ok: true, cached: false, ...result };
      } catch (err: any) {
        // 同上：内部错误只进日志，对外固定文案 + requestId（sendError 包络）。
        req.log.error({ err }, "意图解析失败");
        return sendError(reply, 500, undefined, "意图解析失败，请稍后重试");
      } finally {
        await settleLlmQuota(ctx, quota.hold);
      }
    }
  );

};
