import type { FastifyPluginAsync } from "fastify";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { assessModerationAutoApprovalReadiness, evaluateSiteModerationGoldSet, moderateSiteWithAi, type ChatMessage, type LlmProvider } from "@navhub/ai";
import {
  countSiteDiscoveryCandidates, getSiteDiscoveryCandidateForUpdate,
  recordCrawlAiModerationDecision, listCrawlAiModerationDecisions,
  createCrawlModerationGoldCase, listCrawlModerationGoldCases, listAllCrawlModerationGoldCases, getCrawlModerationGoldCase,
  annotateCrawlModerationGoldCase, adjudicateCrawlModerationGoldCase, listCrawlModerationGoldAnnotations,
  claimCrawlModerationGoldCase,
  listSiteDiscoveryCandidates, reviewSiteDiscoveryCandidate,
} from "@navhub/store";
import { canonicalizeUrl, httpUrl } from "@navhub/core";
import { indexSite } from "../index-site.ts";
import { buildModerationGoldDatasetVersion, loadModerationGoldDatasetSnapshots, runModerationEvaluation } from "../crawl-moderation-run.ts";
import type { AppContext } from "../context.ts";
import { probeCrawlUrl } from "../crawl-engine.ts";
import { recordNewSiteNews } from "../news.ts";
import { invalidateSnapshotCache } from "../storage.ts";
import { HOTLIST_SOURCES } from "../hotlist/sources.ts";
import { loadDramaCalendarSnapshot } from "../jobs/tasks/drama-calendar.task.ts";
import { loadDramaRankingsSnapshot } from "../jobs/tasks/drama-rankings.task.ts";
import { resolveLlm, llmProviderReady, type LlmSource } from "../llm-config.ts";
import { LlmQuotaError, reserveLlmQuota, settleLlmQuota, replyQuotaBlocked } from "../llm-quota.ts";
import { callLlm } from "../llm-usage.ts";
import {
  loadCrawlAiModerationPolicy,
  saveCrawlAiModerationPolicy,
  CrawlModerationPolicyInputSchema,
} from "../crawl-moderation-policy.ts";
import { sendError } from "../error-envelope.ts";

/** 对正式金标集做稳定抽样：相同数据集重复运行时选中相同样本。 */
export function selectGoldEvaluationSample<T extends Record<string, unknown>>(rows: readonly T[], limit = 20): T[] {
  const bounded = Math.max(1, Math.min(20, Math.floor(limit)));
  const keyed = rows.map(row => ({ row, hash:createHash("sha256").update(String(row.id)).digest("hex"),
    risk:row.final_risk === true || row.final_risk === 1 ? "positive" : row.final_risk === false || row.final_risk === 0 ? "negative" : "unknown",
    category:String(row.category ?? "unknown").trim().slice(0,80) || "unknown" }));
  const selected:T[] = [];
  const selectedIds = new Set<string>();
  const take = (item:typeof keyed[number] | undefined) => {
    if (!item || selected.length >= bounded || selectedIds.has(String(item.row.id))) return;
    selected.push(item.row); selectedIds.add(String(item.row.id));
  };
  // 小样本也必须优先覆盖风险正样本；有空间时同时保留无风险对照。
  const positive = keyed.filter(item=>item.risk === "positive").sort((a,b)=>a.hash.localeCompare(b.hash));
  const negative = keyed.filter(item=>item.risk === "negative").sort((a,b)=>a.hash.localeCompare(b.hash));
  take(positive[0]);
  if (bounded > 1) take(negative[0]);
  const buckets = new Map<string,typeof keyed>();
  for (const item of keyed) {
    const key = item.risk + "|" + item.category;
    const bucket = buckets.get(key) ?? []; bucket.push(item); buckets.set(key,bucket);
  }
  for (const bucket of buckets.values()) bucket.sort((a,b)=>a.hash.localeCompare(b.hash));
  const keys = [...buckets.keys()].sort((a,b)=>
    (buckets.get(b)?.length ?? 0) - (buckets.get(a)?.length ?? 0) ||
    (a.startsWith("positive|") ? -1 : b.startsWith("positive|") ? 1 : 0) || a.localeCompare(b));
  while (selected.length < bounded) {
    let progressed = false;
    for (const key of keys) {
      const bucket = buckets.get(key);
      const next = bucket?.find(item=>!selectedIds.has(String(item.row.id)));
      if (!next) continue;
      take(next); progressed = true;
      if (selected.length >= bounded) break;
    }
    if (!progressed) break;
  }
  return selected;
}

/** 把审核引擎输出映射为离线评测标签；风险字段只来自模型风险类别。 */
export function moderationVerdictToPrediction(result: { verdict: "auto_approve" | "reject" | "manual_review"; risks: readonly string[] }):
  { actual: "approve" | "reject" | "review"; actualRisk: boolean } {
  return {
    actual: result.verdict === "auto_approve" ? "approve" : result.verdict === "reject" ? "reject" : "review",
    actualRisk: result.risks.some(risk => risk !== "none"),
  };
}
/** 成本未知时保留 null，绝不把未配置单价伪装成免费。 */
export function summarizeModerationEvaluationUsage(row: Record<string, unknown>) {
  const numberOrZero = (value: unknown) => { const parsed = Number(value); return Number.isFinite(parsed) ? Math.max(0,parsed) : 0; };
  const calls = numberOrZero(row.calls), promptTokens = numberOrZero(row.prompt_tokens), completionTokens = numberOrZero(row.completion_tokens);
  const pricedCalls = Math.min(calls,numberOrZero(row.priced_calls));
  const parsedCost = row.cost_rmb == null ? null : Number(row.cost_rmb);
  return { calls, promptTokens, completionTokens, totalTokens:promptTokens+completionTokens,
    costRmb:parsedCost !== null && Number.isFinite(parsedCost) ? parsedCost : null,
    pricedCalls, unpricedCalls:Math.max(0,calls-pricedCalls), failedCalls:Math.min(calls,numberOrZero(row.failed_calls)) };
}
/** 输出不含网页正文/URL 的错分摘要，便于审核员定位模型错误样本。 */
export function buildModerationErrorAnalysis(cases: Array<{id:string;expected:"approve"|"reject"|"review";actual:"approve"|"reject"|"review";expectedRisk?:boolean;actualRisk?:boolean}>) {
  const groups = new Map<string,{expected:string;actual:string;count:number;sampleIds:string[]}>();
  const riskFalseNegativeIds:string[] = [];
  const riskFalsePositiveIds:string[] = [];
  let labelMismatchCount = 0, riskMismatchCount = 0;
  for (const item of cases) {
    if (item.expected !== item.actual) {
      labelMismatchCount++;
      const key = item.expected + "->" + item.actual;
      const group = groups.get(key) ?? {expected:item.expected,actual:item.actual,count:0,sampleIds:[]};
      group.count++; if (group.sampleIds.length < 20) group.sampleIds.push(item.id);
      groups.set(key,group);
    }
    if (item.expectedRisk !== undefined && item.actualRisk !== undefined && item.expectedRisk !== item.actualRisk) {
      riskMismatchCount++;
      if (item.expectedRisk && !item.actualRisk && riskFalseNegativeIds.length < 50) riskFalseNegativeIds.push(item.id);
      if (!item.expectedRisk && item.actualRisk && riskFalsePositiveIds.length < 50) riskFalsePositiveIds.push(item.id);
    }
  }
  return { labelMismatchCount, riskMismatchCount, confusionGroups:[...groups.values()].sort((a,b)=>b.count-a.count||a.expected.localeCompare(b.expected)||a.actual.localeCompare(b.actual)),
    riskFalseNegativeIds, riskFalsePositiveIds, samplesTruncated: labelMismatchCount > 20 || riskMismatchCount > 100 };
}
/** 透明、可解释的初筛分数；只用于排序辅助，不自动批准或拒绝。 */
export function scoreCrawlCandidate(input: {
  url: string; title?: string | null; description?: string | null;
  evidence?: Record<string, unknown>;
}): { score: number; reasons: string[] } {
  let score = 35;
  const reasons: string[] = [];
  const evidence = input.evidence ?? {};
  const tokenCount = Number(evidence.tokenCount ?? 0);
  if (input.title?.trim()) { score += 15; reasons.push("存在页面标题"); }
  else { score -= 12; reasons.push("缺少页面标题"); }
  if (input.description?.trim()) { score += 10; reasons.push("存在页面描述"); }
  else { score -= 5; reasons.push("缺少页面描述"); }
  if (tokenCount >= 300) { score += 20; reasons.push("正文信息量较充分"); }
  else if (tokenCount >= 80) { score += 10; reasons.push("正文达到最低信息量"); }
  else { score -= 15; reasons.push("正文信息量偏低"); }
  if (evidence.exactDuplicateOf) { score -= 30; reasons.push("存在完全重复页面证据"); }
  const near = Array.isArray(evidence.nearDuplicateCandidates) ? evidence.nearDuplicateCandidates.length : 0;
  if (near > 0) { score -= Math.min(15, near * 3); reasons.push("存在近重复页面候选"); }
  try {
    if (new URL(input.url).protocol === "https:") { score += 5; reasons.push("使用 HTTPS"); }
  } catch { score -= 20; reasons.push("URL 格式异常"); }
  return { score: Math.max(0, Math.min(100, score)), reasons };
}

/** 按类别、风险线索、来源和质量区间做轮转抽样，避免单一分层占满整批。 */
export function selectStratifiedCrawlCandidates<T extends { category: string; source: string; riskBand: string; qualityBand: string; score: number }>(
  items: T[], limit: number,
): T[] {
  const buckets = new Map<string, T[]>();
  for (const item of items) {
    const key = [item.category,item.riskBand,item.source,item.qualityBand].join("|");
    const bucket = buckets.get(key) ?? []; bucket.push(item); buckets.set(key,bucket);
  }
  for (const bucket of buckets.values()) bucket.sort((a,b) => b.score-a.score);
  const keys = [...buckets.keys()].sort((a,b) => (buckets.get(a)?.length ?? 0) - (buckets.get(b)?.length ?? 0) || a.localeCompare(b));
  const selected: T[] = [];
  while (selected.length < Math.max(0,Math.min(100,Math.floor(limit)))) {
    let progressed = false;
    for (const key of keys) {
      const item = buckets.get(key)?.shift();
      if (!item) continue;
      selected.push(item); progressed = true;
      if (selected.length >= Math.max(0,Math.min(100,Math.floor(limit)))) break;
    }
    if (!progressed) break;
  }
  return selected;
}

function moderationEvidenceOf(evidence: Record<string, unknown>): Record<string, unknown> | null {
  const raw = evidence.aiModeration;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const status = ["completed", "error", "quota_blocked"].includes(String(value.status)) ? String(value.status) : "unknown";
  const verdict = ["auto_approve", "reject", "manual_review"].includes(String(value.verdict)) ? String(value.verdict) : null;
  const confidence = Number(value.confidence);
  const qualityScore = Number(value.qualityScore);
  return {
    mode: value.mode === "shadow" ? "shadow" : "unknown",
    status,
    verdict,
    confidence: Number.isFinite(confidence) && confidence >= 0 && confidence <= 1 ? confidence : null,
    qualityScore: Number.isFinite(qualityScore) && qualityScore >= 0 && qualityScore <= 100 ? qualityScore : null,
    risks: Array.isArray(value.risks) ? value.risks.filter((x): x is string => typeof x === "string").slice(0, 12) : [],
    reasons: Array.isArray(value.reasons) ? value.reasons.filter((x): x is string => typeof x === "string").map(x => x.slice(0, 240)).slice(0, 8) : [],
    model: typeof value.model === "string" ? value.model.slice(0, 120) : null,
    policyVersion: typeof value.policyVersion === "string" ? value.policyVersion.slice(0, 80) : null,
    reviewedAt: Number.isFinite(Number(value.reviewedAt)) ? Number(value.reviewedAt) : null,
  };
}

export const crawlOperationsRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;
  app.get("/api/admin/crawl/overview", { config: { scope: "admin", cache: { maxAge: 0 } } }, async () => {
    const [tasks, sources, candidates, hosts, recent, moderationRows, ledgerCounts, overturnedRows] = await Promise.all([
      ctx.repo.raw("SELECT status, COUNT(*) AS total FROM crawl_tasks GROUP BY status"),
      ctx.repo.raw("SELECT enabled, COUNT(*) AS total FROM crawl_sources GROUP BY enabled"),
      ctx.repo.raw("SELECT status, COUNT(*) AS total FROM site_discovery_candidates GROUP BY status"),
      ctx.repo.raw("SELECT host, COUNT(*) AS total FROM crawl_tasks GROUP BY host ORDER BY total DESC LIMIT 20"),
      ctx.repo.raw("SELECT status, COUNT(*) AS total FROM crawl_tasks WHERE updated_at >= ? GROUP BY status", [Date.now()-24*60*60_000]),
      ctx.repo.raw("SELECT evidence_json FROM site_discovery_candidates WHERE updated_at >= ? ORDER BY updated_at DESC LIMIT 1000", [Date.now()-24*60*60_000]),
      ctx.repo.raw("SELECT decision_source, COUNT(*) AS total FROM crawl_ai_moderation_decisions WHERE created_at >= ? GROUP BY decision_source", [Date.now()-24*60*60_000]),
      ctx.repo.raw("SELECT COUNT(DISTINCT ai.candidate_id) AS total FROM crawl_ai_moderation_decisions ai JOIN crawl_ai_moderation_decisions human ON human.candidate_id = ai.candidate_id AND human.decision_source = 'human' AND human.created_at > ai.created_at WHERE ai.decision_source = 'ai' AND ai.verdict IS NOT NULL AND ((ai.verdict = 'auto_approve' AND human.verdict <> 'approve') OR (ai.verdict = 'reject' AND human.verdict <> 'reject')) AND ai.created_at >= ?", [Date.now()-30*24*60*60_000]),
    ]);
    const countMap = (rows: Array<Record<string, unknown>>, key: string) =>
      Object.fromEntries(rows.map(row => [String(row[key]), Number(row.total ?? 0)]));
    const taskCounts = countMap(tasks, "status");
    const sourceCounts = countMap(sources, "enabled");
    const candidateCounts = countMap(candidates, "status");
    const recentCounts = countMap(recent, "status");
    const aiModeration = { windowHours: 24, sampleSize: moderationRows.length, completed: 0, errors: 0, quotaBlocked: 0,
      verdicts: { auto_approve: 0, reject: 0, manual_review: 0 } };
    for (const row of moderationRows) {
      try {
        const evidence = JSON.parse(String(row.evidence_json ?? "{}")) as Record<string, unknown>;
        const ai = evidence.aiModeration && typeof evidence.aiModeration === "object"
          ? evidence.aiModeration as Record<string, unknown> : null;
        if (!ai) continue;
        if (ai.status === "completed") {
          aiModeration.completed++;
          if (ai.verdict === "auto_approve" || ai.verdict === "reject" || ai.verdict === "manual_review") {
            aiModeration.verdicts[ai.verdict]++;
          }
        } else if (ai.status === "error") aiModeration.errors++;
        else if (ai.status === "quota_blocked") aiModeration.quotaBlocked++;
      } catch { /* 坏证据不影响运营总览 */ }
    }
    const ledger = Object.fromEntries(ledgerCounts.map(row => [String(row.decision_source), Number(row.total ?? 0)]));
    const totalTasks = Object.values(taskCounts).reduce((a,b)=>a+b,0);
    const finished = (taskCounts.done ?? 0) + (taskCounts.dead_letter ?? 0) + (taskCounts.hold_for_review ?? 0);
    return {
      ok: true, generatedAt: Date.now(),
      tasks: { ...taskCounts, total: totalTasks, successRate: finished ? Math.round((taskCounts.done ?? 0)/finished*1000)/10 : null },

      // enabled 在 SQLite 是整数 1/0、PG 是布尔 true/false，键形态不同，两边都认。
      sources: { enabled: sourceCounts.true ?? sourceCounts["1"] ?? 0, disabled: sourceCounts.false ?? sourceCounts["0"] ?? 0 },

      candidates: candidateCounts,
      last24Hours: recentCounts,
      aiModeration: { ...aiModeration, ledger24h: ledger, humanOverturns30d: Number(overturnedRows[0]?.total ?? 0) },
      busiestHosts: hosts.map(row => ({ host: String(row.host), tasks: Number(row.total) })),
    };
  });

  app.get("/api/admin/crawl/moderation-analytics", { config: { scope: "admin", cache: { maxAge: 0 } } }, async (req, reply) => {
    const parsed = z.object({
      days: z.coerce.number().int().min(1).max(90).default(30),
    }).safeParse(req.query ?? {});
    if (!parsed.success) { return sendError(reply, 400, undefined, "审核分析时间范围无效"); }
    const since = Date.now() - parsed.data.days * 24 * 60 * 60_000;
    const rows = await ctx.repo.raw(
      `SELECT COALESCE(model, '(未标记模型)') AS model,
        COUNT(*) AS total,
        SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed,
        SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) AS errors,
        SUM(CASE WHEN status = 'quota_blocked' THEN 1 ELSE 0 END) AS quota_blocked,
        AVG(CASE WHEN status = 'completed' THEN confidence ELSE NULL END) AS avg_confidence,
        SUM(CASE WHEN verdict = 'auto_approve' THEN 1 ELSE 0 END) AS auto_approve,
        SUM(CASE WHEN verdict = 'reject' THEN 1 ELSE 0 END) AS reject,
        SUM(CASE WHEN verdict = 'manual_review' THEN 1 ELSE 0 END) AS manual_review
       FROM crawl_ai_moderation_decisions
       WHERE decision_source = 'ai' AND created_at >= ?
       GROUP BY COALESCE(model, '(未标记模型)')
       ORDER BY completed DESC, total DESC
       LIMIT 50`,
      [since],
    );
    return {
      ok: true, days: parsed.data.days, generatedAt: Date.now(),
      models: rows.map(row => {
        const total = Number(row.total ?? 0);
        const completed = Number(row.completed ?? 0);
        return {
          model: String(row.model), total, completed,
          errors: Number(row.errors ?? 0), quotaBlocked: Number(row.quota_blocked ?? 0),
          successRate: total ? Math.round(completed / total * 1000) / 10 : null,
          averageConfidence: row.avg_confidence == null ? null : Number(row.avg_confidence),
          verdicts: {
            autoApprove: Number(row.auto_approve ?? 0),
            reject: Number(row.reject ?? 0),
            manualReview: Number(row.manual_review ?? 0),
          },
        };
      }),
    };
  });

  app.get("/api/admin/crawl/candidates", { config: { scope: "admin", cache: { maxAge: 0 } } }, async (req, reply) => {
    const parsed = z.object({
      status: z.enum(["pending","approved","rejected"]).default("pending"),
      limit: z.coerce.number().int().min(1).max(100).default(50),
      offset: z.coerce.number().int().min(0).max(100_000).default(0),
    }).safeParse(req.query ?? {});
    if (!parsed.success) { return sendError(reply, 400, undefined, "审核队列筛选参数无效"); }
    const items = await listSiteDiscoveryCandidates(ctx.repo, parsed.data);
    const total = await countSiteDiscoveryCandidates(ctx.repo, parsed.data.status);
    return { ok: true, items: items.map(item => {
      const quality = scoreCrawlCandidate({ url: item.url, title: item.title, description: item.description, evidence: item.evidence });
      return { id:item.id,url:item.url,title:item.title,description:item.description,source:item.source,
        status:item.status,discoveredAt:item.discoveredAt,lastSeenAt:item.lastSeenAt,
        duplicateEvidence:{ exact: Boolean(item.evidence.exactDuplicateOf), near: Array.isArray(item.evidence.nearDuplicateCandidates) ? item.evidence.nearDuplicateCandidates.length : 0 },
        quality, aiModeration: moderationEvidenceOf(item.evidence) };
    }), total, limit: parsed.data.limit, offset: parsed.data.offset };
  });


  app.get("/api/admin/crawl/moderation-decisions", { config: { scope: "admin", cache: { maxAge: 0 } } }, async (req, reply) => {
    const parsed = z.object({
      candidateId: z.string().min(1).max(64).optional(),
      limit: z.coerce.number().int().min(1).max(100).default(50),
      offset: z.coerce.number().int().min(0).max(100_000).default(0),
    }).safeParse(req.query ?? {});
    if (!parsed.success) { return sendError(reply, 400, undefined, "审核历史筛选参数无效"); }
    const items = await listCrawlAiModerationDecisions(ctx.repo, parsed.data);
    return { ok: true, items: items.map(row => ({
      id: String(row.id), candidateId: String(row.candidate_id),
      decisionSource: String(row.decision_source), mode: String(row.mode),
      status: String(row.status), verdict: row.verdict == null ? null : String(row.verdict),
      confidence: row.confidence == null ? null : Number(row.confidence),
      qualityScore: row.quality_score == null ? null : Number(row.quality_score),
      risks: JSON.parse(String(row.risks_json ?? "[]")),
      reasons: JSON.parse(String(row.reasons_json ?? "[]")),
      model: row.model == null ? null : String(row.model),
      policyVersion: row.policy_version == null ? null : String(row.policy_version),
      actor: row.actor == null ? null : String(row.actor), createdAt: Number(row.created_at),
    })) };
  });

  app.post("/api/admin/crawl/candidates/:id/review", { config: { scope: "admin", rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    const params = z.object({ id: z.string().min(1).max(64) }).safeParse(req.params ?? {});
    const body = z.object({
      decision: z.enum(["approve", "reject"]),
      reason: z.string().trim().max(1000).optional(),
      /** 审核通过时是否同步上架正式 sites 目录（自动建索引 + 派发新收录快讯） */
      publishToSites: z.boolean().optional(),
      categoryId: z.string().trim().min(1).max(128).optional(),
      title: z.string().trim().min(1).max(200).optional(),
      description: z.string().trim().max(1000).optional(),
      tags: z.array(z.string().trim().min(1).max(32)).max(20).optional(),
    })
      .refine((v) => v.decision !== "reject" || Boolean(v.reason?.trim()), "驳回时必须填写原因")
      .safeParse(req.body ?? {});
    if (!params.success || !body.success) { return sendError(reply, 400, undefined, "审核参数无效", !params.success ? params.error.issues : (body.error?.issues ?? [])); }

    const wantsPublish = body.data.decision === "approve" && body.data.publishToSites === true;
    const reviewer = String(req.auth.actor ?? "admin");
    let resolvedCategoryId = body.data.categoryId;
    if (wantsPublish) {
      if (!resolvedCategoryId) {
        return sendError(reply, 400, "CATEGORY_REQUIRED", "发布到正式站点目录必须选择目标分类");
      }
      const cat = await ctx.repo.getCategory(resolvedCategoryId);
      if (!cat) {
        return sendError(reply, 400, "CATEGORY_NOT_FOUND", "所选目标分类不存在");
      }
      resolvedCategoryId = cat.id;
    }

    const result = await ctx.repo.withTransaction(async () => {
      const current = await getSiteDiscoveryCandidateForUpdate(ctx.repo, params.data.id);
      if (!current) return { kind: "missing" as const };
      if (current.status !== "pending") return { kind: "conflict" as const, status: current.status };
      let siteId: string | null = null;
      let siteCreated = false;
      let siteStatus: string | null = null;
      let createdSite: { id: string; title: string; description: string | null; url: string; categoryId: string } | null = null;
      if (body.data.decision === "approve") {
        // 入站与审核同事务：建站/关联/回写 siteId/决策账本任一步失败整单回滚，
        // 候选保持 pending，不出现「已批准无站」中间态（P1-2 线C）。
        const urlCheck = httpUrl().safeParse(current.url);
        if (!urlCheck.success) return { kind: "invalid_url" as const };
        const canonicalUrl = canonicalizeUrl(urlCheck.data);
        const existing = await ctx.repo.findSiteByUrl(canonicalUrl);
        if (existing) {
          siteId = existing.id; siteStatus = existing.status;
        } else {
          // publishToSites 时用审核人选定的目标分类（已在事务外校验存在）；
          // 否则沿用候选自带分类，无分类落 pending 待运营补分类（公开投影排除 pending）。
          const category = wantsPublish && resolvedCategoryId
            ? await ctx.repo.getCategory(resolvedCategoryId)
            : current.categoryId ? await ctx.repo.getCategory(current.categoryId) : null;
          const categoryId = category ? category.id : await ctx.repo.ensureUncategorized();
          const status = category ? "active" as const : "pending" as const;
          const siteTitle = (body.data.title ?? current.title ?? new URL(canonicalUrl).hostname).trim().slice(0, 200) || canonicalUrl;
          const siteDesc = (body.data.description ?? current.description ?? "").trim().slice(0, 1000) || undefined;
          const iconFromEvidence = typeof current.evidence.icon === "string" && current.evidence.icon.trim()
            ? current.evidence.icon.trim()
            : undefined;
          try {
            const created = await ctx.repo.createSiteWithId({
              id: randomUUID(), url: canonicalUrl,
              title: siteTitle,
              description: siteDesc ?? null, categoryId,
              iconKey: iconFromEvidence,
              tags: body.data.tags ?? current.tags, status, source: "crawl",
            });
            siteId = created.id; siteCreated = true; siteStatus = created.status;
            createdSite = { id: created.id, title: created.title, description: created.description ?? null, url: created.url, categoryId };
          } catch (err) {
            // 去重守卫竞态（并发入站同 URL）：关联既有站，不重复建站、不整单失败
            const conflictId = (err as { existingSiteId?: unknown })?.existingSiteId;
            if (typeof conflictId !== "string" || !conflictId) throw err;
            const occupant = await ctx.repo.getSite(conflictId);
            if (!occupant) throw err;
            siteId = occupant.id; siteStatus = occupant.status;
          }
        }
      }
      const updated = await reviewSiteDiscoveryCandidate(ctx.repo, {
        id: current.id, status: body.data.decision === "approve" ? "approved" : "rejected",
        reviewer, siteId, rejectionReason: body.data.decision === "reject" ? body.data.reason : null,
      });
      if (!updated) return { kind: "conflict" as const, status: "changed" };
      // 审核状态与追加式决策账本必须原子提交，避免出现已审核但历史缺失。
      await recordCrawlAiModerationDecision(ctx.repo, {
        id: randomUUID(),
        candidateId: updated.id,
        decisionSource: "human",
        mode: "manual",
        status: "reviewed",
        verdict: body.data.decision,
        actor: reviewer,
        reasons: body.data.reason ? [body.data.reason] : createdSite ? [`已发布至站点目录 (${createdSite.id})`] : [],
      });
      return { kind: "ok" as const, candidate: updated, siteId, siteCreated, siteStatus, createdSite, publishedSite: createdSite };
    });

    if (result.kind === "missing") { return sendError(reply, 404, undefined, "候选不存在"); }
    if (result.kind === "conflict") { return { ...sendError(reply, 409, undefined, "候选已被其他审核操作处理"), status: result.status }; }
    if (result.kind === "invalid_url") { return sendError(reply, 422, undefined, "候选 URL 不是 http(s) 绝对地址，无法入站，候选保持待审核"); }
    // 向量索引在事务外（与投稿入站同口径）：索引失败不回滚已入库的站点
    if (result.createdSite) {
      invalidateSnapshotCache();
      await indexSite(ctx, result.createdSite.id, result.createdSite.title, result.createdSite.description, result.createdSite.url).catch(() => {
        // 索引失败不回滚已入库站点，后续 reindex 任务可自愈
      });
      await recordNewSiteNews(ctx, {
        id: result.createdSite.id,
        title: result.createdSite.title,
        url: result.createdSite.url,
        summary: result.createdSite.description ?? undefined,
      });
    }
    await ctx.repo.audit({
      ip: req.ip,
      actor: reviewer,
      actorKind: req.auth.kind,
      action: result.siteCreated ? "crawl.candidate_approve_and_publish" : "crawl.candidate_review",
      target: result.candidate.id,
      diff: {
        decision: body.data.decision,
        reason: body.data.reason ?? null,
        previousStatus: "pending",
        siteId: result.siteId,
        siteCreated: result.siteCreated,
        siteStatus: result.siteStatus,
        publishedSiteId: result.createdSite?.id ?? null,
      },
    });
    return {
      ok: true,
      candidate: {
        id: result.candidate.id,
        status: result.candidate.status,
        siteId: result.candidate.siteId,
        reviewedAt: result.candidate.reviewedAt,
      },
      siteId: result.siteId,
      siteCreated: result.siteCreated,
      siteStatus: result.siteStatus,
      ...(result.createdSite
        ? {
            publishedSiteId: result.createdSite.id,
            publishedSite: {
              id: result.createdSite.id,
              title: result.createdSite.title,
              url: result.createdSite.url,
              categoryId: result.createdSite.categoryId,
            },
          }
        : {}),
    };
  });
  const safeGoldText = (value: string | undefined, max: number) => {
    if (value === undefined) return undefined;
    const text = value.trim();
    if (/(https?:\/\/|www\.)/i.test(text) || /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(text) || /\b(?:\+?\d[\d -]{8,}\d)\b/.test(text)) {
      throw new Error("金标文本疑似包含 URL、邮箱或电话号码，请先脱敏");
    }
    return text.slice(0,max);
  };

  const redactGoldText = (value: string | undefined, max: number) => {
    if (!value) return undefined;
    return value
      .replace(/https?:\/\/[^\s<>"']+/gi, "[URL已脱敏]")
      .replace(/\bwww\.[^\s<>"']+/gi, "[URL已脱敏]")
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[邮箱已脱敏]")
      .replace(/\b(?:\+?\d[\d .()-]{7,}\d)\b/g, "[电话已脱敏]")
      .replace(/\s+/g, " ").trim().slice(0, max);
  };

  app.post("/api/admin/crawl/moderation-gold-cases/sample-from-candidates",
    { config: { scope: "admin", rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const body = z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) }).safeParse(req.body ?? {});
      if (!body.success) { return sendError(reply, 400, undefined, "抽样数量必须为 1–100"); }
      const rows = await ctx.repo.raw(
        "SELECT id,url,title,description,category_id,source,evidence_json,discovered_at FROM site_discovery_candidates WHERE status = 'pending' ORDER BY discovered_at DESC,id ASC LIMIT 5000",
      );
      const importedRows = await ctx.repo.raw("SELECT source_fingerprint FROM crawl_moderation_gold_cases WHERE source_fingerprint LIKE 'candidate:%'");
      const imported = new Set(importedRows.map(row => String(row.source_fingerprint)));
      const eligibleCandidates: Array<{ row: Record<string, unknown>; evidence: Record<string, unknown>; score: number; category: string; source: string; riskBand: string; qualityBand: string }> = [];
      let malformed = 0;
      for (const row of rows) {
        let evidence: Record<string, unknown>;
        try {
          const parsedEvidence = JSON.parse(String(row.evidence_json ?? "{}")) as unknown;
          if (!parsedEvidence || typeof parsedEvidence !== "object" || Array.isArray(parsedEvidence)) { malformed++; continue; }
          evidence = parsedEvidence as Record<string, unknown>;
        } catch { malformed++; continue; }
        const fingerprint = "candidate:" + createHash("sha256").update(String(row.id)).digest("hex");
        if (imported.has(fingerprint)) continue;
        const category = String(row.category_id ?? "").trim() || "未分类";
        const source = String(row.source ?? "").trim() || "未知来源";
        const ai = evidence.aiModeration && typeof evidence.aiModeration === "object" && !Array.isArray(evidence.aiModeration)
          ? evidence.aiModeration as Record<string, unknown> : null;
        const risks = ai && Array.isArray(ai.risks) ? ai.risks.filter(value => typeof value === "string" && value.trim()) : [];
        // AI 风险线索只决定抽样分层，不会被写入人工金标标签。
        const riskBand = risks.length ? "risk_hint" : ai?.status === "completed" ? "no_risk_hint" : "unknown";
        const quality = scoreCrawlCandidate({ url: String(row.url ?? ""), title: row.title == null ? null : String(row.title),
          description: row.description == null ? null : String(row.description), evidence });
        const qualityBand = quality.score < 40 ? "low" : quality.score < 70 ? "medium" : "high";
        eligibleCandidates.push({ row, evidence, score: quality.score, category, source, riskBand, qualityBand });
      }
      const selected = selectStratifiedCrawlCandidates(eligibleCandidates, body.data.limit);
      const actor = String(req.auth.actor ?? "admin");
      let created = 0, existing = 0, failed = 0;
      const createdIds: string[] = [];
      for (const item of selected) {
        const candidateId = String(item.row.id);
        const fingerprint = "candidate:" + createHash("sha256").update(candidateId).digest("hex");
        const excerptValue = [item.evidence.sanitizedExcerpt,item.evidence.excerpt,item.evidence.bodyExcerpt,item.evidence.contentExcerpt]
          .find(value => typeof value === "string" && value.trim()) as string | undefined;
        const title = redactGoldText(item.row.title == null ? undefined : String(item.row.title), 200);
        const description = redactGoldText(item.row.description == null ? undefined : String(item.row.description), 1000);
        const sanitizedExcerpt = redactGoldText(excerptValue, 3000);
        if (!title && !description && !sanitizedExcerpt) { failed++; continue; }
        try {
          const result = await ctx.repo.withTransaction(async () => {
            const found = await ctx.repo.raw("SELECT id FROM crawl_moderation_gold_cases WHERE source_fingerprint = ? LIMIT 1", [fingerprint]);
            if (found[0]) return false;
            await createCrawlModerationGoldCase(ctx.repo, { id: randomUUID(), sourceFingerprint: fingerprint, sourceCandidateId: candidateId, title, description,
              category: item.category, sanitizedExcerpt, createdBy: actor });
            return true;
          });
          if (result) { created++; createdIds.push(candidateId); imported.add(fingerprint); } else existing++;
        } catch {
          const found = await ctx.repo.raw("SELECT id FROM crawl_moderation_gold_cases WHERE source_fingerprint = ? LIMIT 1", [fingerprint]);
          if (found[0]) existing++; else failed++;
        }
      }
      const countBy = (key: "category" | "riskBand" | "source" | "qualityBand") => Object.fromEntries(
        [...selected.reduce((map,item) => map.set(item[key], (map.get(item[key]) ?? 0) + 1), new Map<string,number>())].sort((a,b) => b[1]-a[1]),
      );
      if (createdIds.length) await ctx.repo.audit({ ip: req.ip, actor, actorKind: req.auth.kind,
        action: "crawl.moderation_gold_stratified_import", target: "batch",
        diff: { created: createdIds.length, candidateIds: createdIds.slice(0,100), requested: body.data.limit } });
      return { ok: true, requested: body.data.limit, scanned: rows.length, eligible: eligibleCandidates.length,
        selected: selected.length, created, existing, failed, malformed, distribution: { categories: countBy("category"),
          riskHints: countBy("riskBand"), sources: countBy("source"), qualityBands: countBy("qualityBand") } };
    },
  );
  app.post("/api/admin/crawl/moderation-gold-cases/from-candidate/:id",
    { config: { scope: "admin", rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const params = z.object({ id: z.string().min(1).max(64) }).safeParse(req.params ?? {});
      if (!params.success) { return sendError(reply, 400, undefined, "候选 ID 无效"); }
      const candidate = await getSiteDiscoveryCandidateForUpdate(ctx.repo, params.data.id);
      if (!candidate) { return sendError(reply, 404, undefined, "采集候选不存在"); }
      const evidence = candidate.evidence ?? {};
      const excerptValue = [evidence.sanitizedExcerpt, evidence.excerpt, evidence.bodyExcerpt, evidence.contentExcerpt]
        .find(value => typeof value === "string" && value.trim()) as string | undefined;
      const title = redactGoldText(candidate.title ?? undefined, 200);
      const description = redactGoldText(candidate.description ?? undefined, 1000);
      const sanitizedExcerpt = redactGoldText(excerptValue, 3000);
      if (!title && !description && !sanitizedExcerpt) {
        return sendError(reply, 422, undefined, "候选缺少可用于人工判断的标题、描述或摘要");
      }
      const sourceFingerprint = "candidate:" + createHash("sha256").update(candidate.id).digest("hex");
      const actor = String(req.auth.actor ?? "admin");
      let result: { id: string; created: boolean };
      try {
        result = await ctx.repo.withTransaction(async () => {
          const existing = await ctx.repo.raw(
            "SELECT id FROM crawl_moderation_gold_cases WHERE source_fingerprint = ? LIMIT 1",
            [sourceFingerprint],
          );
          if (existing[0]) return { id: String(existing[0].id), created: false };
          const id = randomUUID();
          await createCrawlModerationGoldCase(ctx.repo, {
            id, sourceFingerprint, sourceCandidateId: candidate.id, title, description,
            category: candidate.categoryId ?? undefined, sanitizedExcerpt,
            createdBy: actor,
          });
          return { id, created: true };
        });
      } catch (error) {
        // 唯一索引兜底并发竞争：若另一请求已完成相同候选导入，则返回既有记录。
        const existing = await ctx.repo.raw(
          "SELECT id FROM crawl_moderation_gold_cases WHERE source_fingerprint = ? LIMIT 1",
          [sourceFingerprint],
        );
        if (!existing[0]) throw error;
        result = { id: String(existing[0].id), created: false };
      }
      if (result.created) {
        await ctx.repo.audit({
          ip: req.ip, actor, actorKind: req.auth.kind,
          action: "crawl.moderation_gold_import_candidate", target: result.id,
          diff: { candidateId: candidate.id, sourceFingerprint },
        });
      }
      reply.code(result.created ? 201 : 200);
      return { ok: true, id: result.id, status: result.created ? "pending" : "already_exists", created: result.created };
    },
  );

  app.get("/api/admin/crawl/moderation-gold-cases", { config: { scope: "admin", cache: { maxAge: 0 } } }, async (req, reply) => {
    const parsed = z.object({status:z.enum(["pending","annotating","needs_adjudication","gold_ready"]).optional(),
      limit:z.coerce.number().int().min(1).max(100).default(50),offset:z.coerce.number().int().min(0).max(100_000).default(0)}).safeParse(req.query ?? {});
    if(!parsed.success){return sendError(reply, 400, undefined, "金标队列筛选参数无效");}
    const items=await listCrawlModerationGoldCases(ctx.repo,parsed.data);
    return {ok:true,items:items.map(row=>({id:String(row.id),sourceFingerprint:String(row.source_fingerprint),
      title:row.title==null?null:String(row.title),description:row.description==null?null:String(row.description),
      category:row.category==null?null:String(row.category),sanitizedExcerpt:row.sanitized_excerpt==null?null:String(row.sanitized_excerpt),
      status:String(row.status),annotationCount:Number(row.annotation_count??0),finalLabel:row.final_label==null?null:String(row.final_label),
      finalRisk:row.final_risk==null?null:Boolean(row.final_risk),createdAt:Number(row.created_at),updatedAt:Number(row.updated_at)}))};
  });

  app.post("/api/admin/crawl/moderation-gold-cases", {config:{scope:"admin",rateLimit:{max:30,timeWindow:"1 minute"}}}, async(req,reply)=>{
    const parsed=z.object({sourceFingerprint:z.string().regex(/^[a-f0-9]{32,128}$/i),title:z.string().max(200).optional(),
      description:z.string().max(1000).optional(),category:z.string().max(80).optional(),sanitizedExcerpt:z.string().max(3000).optional()}).safeParse(req.body??{});
    if(!parsed.success){return sendError(reply, 400, undefined, "金标样本参数无效", parsed.error.issues);}
    let safe:{title?:string|undefined;description?:string|undefined;category?:string|undefined;sanitizedExcerpt?:string|undefined};
    try{safe={title:safeGoldText(parsed.data.title,200),description:safeGoldText(parsed.data.description,1000),
      category:safeGoldText(parsed.data.category,80),sanitizedExcerpt:safeGoldText(parsed.data.sanitizedExcerpt,3000)};}
    catch(error){return sendError(reply, 400, undefined, error instanceof Error ? error.message : "脱敏校验失败");}
    const actor=String(req.auth.actor??"admin"),id=randomUUID(),now=Date.now();
    await createCrawlModerationGoldCase(ctx.repo,{id,sourceFingerprint:parsed.data.sourceFingerprint,...safe,createdBy:actor,createdAt:now});
    await ctx.repo.audit({ip:req.ip,actor,actorKind:req.auth.kind,action:"crawl.moderation_gold_case_create",target:id,diff:{sourceFingerprint:parsed.data.sourceFingerprint}});
    reply.code(201);return {ok:true,id,status:"pending"};
  });

  app.get("/api/admin/crawl/moderation-gold-assignments/metrics", {config:{scope:"admin",cache:{maxAge:0}}}, async(req) => {
    const actor=String(req.auth.actor??"admin");
    await ctx.repo.run("UPDATE crawl_moderation_gold_assignments SET status='expired' WHERE status='claimed' AND lease_expires_at<=?",[Date.now()]);
    const rows=await ctx.repo.raw("SELECT status,COUNT(*) AS total FROM crawl_moderation_gold_assignments GROUP BY status");
    const mine=await ctx.repo.raw("SELECT COUNT(*) AS total FROM crawl_moderation_gold_assignments WHERE annotator_id=? AND status='claimed' AND lease_expires_at>?",[actor,Date.now()]);
    const counts=Object.fromEntries(rows.map(row=>[String(row.status),Number(row.total??0)]));
    return {ok:true,claimed:counts.claimed??0,completed:counts.completed??0,expired:counts.expired??0,myActive:Number(mine[0]?.total??0)};
  });

  app.post("/api/admin/crawl/moderation-gold-cases/claim", {config:{scope:"admin",rateLimit:{max:30,timeWindow:"1 minute"}}}, async(req,reply)=>{
    const body=z.object({caseId:z.string().uuid().optional(),leaseMinutes:z.coerce.number().int().min(15).max(240).default(120)}).safeParse(req.body??{});
    if(!body.success){return sendError(reply, 400, undefined, "领取参数无效");}
    const actor=String(req.auth.actor??"admin");
    const now=Date.now(),expiresAt=now+body.data.leaseMinutes*60_000;
    const result=await ctx.repo.withTransaction(async()=>{
      await ctx.repo.run("UPDATE crawl_moderation_gold_assignments SET status='expired' WHERE status='claimed' AND lease_expires_at<=?",[now]);
      const params:unknown[]=[actor];
      let caseFilter="";
      if(body.data.caseId){caseFilter=" AND c.id=?";params.push(body.data.caseId);}
      else {caseFilter=" AND NOT EXISTS(SELECT 1 FROM crawl_moderation_gold_assignments own WHERE own.case_id=c.id AND own.annotator_id=? AND own.status='claimed' AND own.lease_expires_at>?)";params.push(actor,now);}
      const candidates=await ctx.repo.raw(
        "SELECT c.id,c.title,c.description,c.category,c.sanitized_excerpt,c.status FROM crawl_moderation_gold_cases c WHERE c.status IN ('pending','annotating') AND (SELECT COUNT(*) FROM crawl_moderation_gold_annotations a WHERE a.case_id=c.id)<2 AND NOT EXISTS(SELECT 1 FROM crawl_moderation_gold_annotations mine WHERE mine.case_id=c.id AND mine.annotator_id=?)"+caseFilter+" ORDER BY c.created_at ASC,c.id ASC LIMIT 50",
        params,
      );
      for(const candidate of candidates){
        const mine=await ctx.repo.raw("SELECT id,slot,lease_expires_at FROM crawl_moderation_gold_assignments WHERE case_id=? AND annotator_id=? AND status='claimed' AND lease_expires_at>? LIMIT 1",[String(candidate.id),actor,now]);
        if(mine[0])return {kind:"ok" as const,id:String(mine[0].id),caseId:String(candidate.id),slot:Number(mine[0].slot),expiresAt:Number(mine[0].lease_expires_at),title:candidate.title==null?null:String(candidate.title),description:candidate.description==null?null:String(candidate.description),category:candidate.category==null?null:String(candidate.category),sanitizedExcerpt:candidate.sanitized_excerpt==null?null:String(candidate.sanitized_excerpt)};
        const occupied=await ctx.repo.raw("SELECT slot FROM crawl_moderation_gold_assignments WHERE case_id=? AND status='claimed' AND lease_expires_at>? ORDER BY slot",[String(candidate.id),now]);
        const used=new Set(occupied.map(row=>Number(row.slot)));
        const slot=[1,2].find(value=>!used.has(value));
        if(!slot)continue;
        const id=randomUUID();
        await ctx.repo.run("INSERT INTO crawl_moderation_gold_assignments (id,case_id,annotator_id,slot,status,lease_expires_at,created_at,claimed_at) VALUES (?,?,?,?,'claimed',?,?,?) ON CONFLICT DO NOTHING",[id,String(candidate.id),actor,slot,expiresAt,now,now]);
        const active=await ctx.repo.raw("SELECT id,slot,lease_expires_at FROM crawl_moderation_gold_assignments WHERE case_id=? AND annotator_id=? AND status='claimed' AND lease_expires_at>? LIMIT 1",[String(candidate.id),actor,now]);
        if(active[0])return {kind:"ok" as const,id:String(active[0].id),caseId:String(candidate.id),slot:Number(active[0].slot),expiresAt:Number(active[0].lease_expires_at),title:candidate.title==null?null:String(candidate.title),description:candidate.description==null?null:String(candidate.description),category:candidate.category==null?null:String(candidate.category),sanitizedExcerpt:candidate.sanitized_excerpt==null?null:String(candidate.sanitized_excerpt)};
      }
      return {kind:"empty" as const};
    });
    if(result.kind==="empty"){return sendError(reply, 404, undefined, "当前没有可领取的标注任务");}
    await ctx.repo.audit({ip:req.ip,actor,actorKind:req.auth.kind,action:"crawl.moderation_gold_task_claim",target:result.caseId,diff:{assignmentId:result.id,slot:result.slot,expiresAt:result.expiresAt}});
    return {ok:true,assignmentId:result.id,case:{id:result.caseId,title:result.title,description:result.description,category:result.category,sanitizedExcerpt:result.sanitizedExcerpt},slot:result.slot,expiresAt:result.expiresAt};
  });

  app.get("/api/admin/crawl/moderation-gold-cases/:id/annotations", {config:{scope:"admin",cache:{maxAge:0}}}, async(req,reply)=>{
    const parsed=z.object({id:z.string().uuid()}).safeParse(req.params??{});
    if(!parsed.success){return sendError(reply, 400, undefined, "样本 ID 无效");}
    const current=await getCrawlModerationGoldCase(ctx.repo,parsed.data.id);
    if(!current){return sendError(reply, 404, undefined, "金标样本不存在");}
    // 盲标保护：第一位提交后，在第二位提交前不暴露标签或证据。
    if(current.status==="pending"||current.status==="annotating")return {ok:true,items:[],withheld:true};
    const items=await listCrawlModerationGoldAnnotations(ctx.repo,parsed.data.id);
    return {ok:true,items:items.map(row=>({id:String(row.id),annotatorId:String(row.annotator_id),label:String(row.label),
      risk:Boolean(row.risk),evidence:String(row.evidence),createdAt:Number(row.created_at)}))};
  });

  app.post("/api/admin/crawl/moderation-gold-cases/:id/claim", {config:{scope:"admin",rateLimit:{max:60,timeWindow:"1 minute"}}}, async(req,reply)=>{
    const params=z.object({id:z.string().uuid()}).safeParse(req.params??{});
    if(!params.success){reply.code(400);return {ok:false,error:"样本 ID 无效"};}
    const actor=String(req.auth.actor??"admin");
    const result=await claimCrawlModerationGoldCase(ctx.repo,{id:randomUUID(),caseId:params.data.id,annotatorId:actor});
    if(result.kind==="missing"){reply.code(404);return {ok:false,error:"金标样本不存在"};}
    if(result.kind==="closed"){reply.code(409);return {ok:false,error:"该样本已完成双标或等待仲裁",status:result.status};}
    if(result.kind==="duplicate"){reply.code(409);return {ok:false,error:"同一管理员不能对同一样本重复标注"};}
    if(result.kind==="full"){reply.code(409);return {ok:false,error:"该样本两个标注槽位均已被领取"};}
    const current=await getCrawlModerationGoldCase(ctx.repo,params.data.id);
    await ctx.repo.audit({ip:req.ip,actor,actorKind:req.auth.kind,action:"crawl.moderation_gold_claim",target:params.data.id,
      diff:{slot:result.assignment.slot,leaseExpiresAt:result.assignment.leaseExpiresAt,reused:result.kind==="already_claimed"}});
    return {ok:true,assignment:{id:result.assignment.id,slot:result.assignment.slot,leaseExpiresAt:result.assignment.leaseExpiresAt},
      case: current ? {id:String(current.id),title:current.title==null?null:String(current.title),
        description:current.description==null?null:String(current.description),
        category:current.category==null?null:String(current.category),
        sanitizedExcerpt:current.sanitized_excerpt==null?null:String(current.sanitized_excerpt),
        status:String(current.status)} : null};
  });

  app.post("/api/admin/crawl/moderation-gold-cases/:id/annotations", {config:{scope:"admin",rateLimit:{max:60,timeWindow:"1 minute"}}}, async(req,reply)=>{
    const params=z.object({id:z.string().uuid()}).safeParse(req.params??{});
    const body=z.object({label:z.enum(["approve","reject","review"]),risk:z.boolean(),evidence:z.string().trim().min(10).max(2000)}).safeParse(req.body??{});
    if(!params.success||!body.success){return sendError(reply, 400, undefined, "标注参数无效");}
    const actor=String(req.auth.actor??"admin");
    const result=await ctx.repo.withTransaction(async()=>{
      const assignment=await ctx.repo.raw("SELECT id FROM crawl_moderation_gold_assignments WHERE case_id=? AND annotator_id=? AND status='claimed' AND lease_expires_at>? LIMIT 1",[params.data.id,actor,Date.now()]);
      if(!assignment[0])return {kind:"not_claimed" as const};
      const current=await getCrawlModerationGoldCase(ctx.repo,params.data.id);
      if(!current)return {kind:"missing" as const};
      if(current.status==="gold_ready"||current.status==="needs_adjudication")return {kind:"closed" as const};
      const previous=await listCrawlModerationGoldAnnotations(ctx.repo,params.data.id);
      if(previous.some(row=>String(row.annotator_id)===actor))return {kind:"duplicate" as const};
      if(previous.length>=2)return {kind:"closed" as const};
      const status=await annotateCrawlModerationGoldCase(ctx.repo,{id:randomUUID(),caseId:params.data.id,annotatorId:actor,
        label:body.data.label,risk:body.data.risk,evidence:body.data.evidence});
      await ctx.repo.run("UPDATE crawl_moderation_gold_assignments SET status='completed',completed_at=? WHERE id=? AND status='claimed'",[Date.now(),String(assignment[0].id)]);
      return {kind:"ok" as const,status};
    });
    if(result.kind==="not_claimed"){return sendError(reply, 409, undefined, "请先领取该样本的有效标注任务，任务过期后需要重新领取");}
    if(result.kind==="missing"){return sendError(reply, 404, undefined, "金标样本不存在");}
    if(result.kind==="duplicate"){return sendError(reply, 409, undefined, "同一管理员不能对同一样本重复标注");}
    if(result.kind==="closed"){return sendError(reply, 409, undefined, "该样本已完成双标或等待仲裁");}
    await ctx.repo.audit({ip:req.ip,actor,actorKind:req.auth.kind,action:"crawl.moderation_gold_annotate",target:params.data.id,
      diff:{label:body.data.label,risk:body.data.risk,status:result.status}});
    return {ok:true,status:result.status};
  });

  app.post("/api/admin/crawl/moderation-gold-cases/:id/adjudicate", {config:{scope:"admin",rateLimit:{max:30,timeWindow:"1 minute"}}}, async(req,reply)=>{
    const params=z.object({id:z.string().uuid()}).safeParse(req.params??{});
    const body=z.object({label:z.enum(["approve","reject","review"]),risk:z.boolean(),reason:z.string().trim().min(10).max(2000)}).safeParse(req.body??{});
    if(!params.success||!body.success){return sendError(reply, 400, undefined, "仲裁参数无效");}
    const actor=String(req.auth.actor??"admin");
    const annotations=await listCrawlModerationGoldAnnotations(ctx.repo,params.data.id);
    if(annotations.some(row=>String(row.annotator_id)===actor)){
      return sendError(reply, 403, undefined, "仲裁人必须独立于该样本的两位标注员");
    }
    const adjudicated=await ctx.repo.withTransaction(()=>adjudicateCrawlModerationGoldCase(ctx.repo,{
      caseId:params.data.id,adjudicatorId:actor,label:body.data.label,risk:body.data.risk,reason:body.data.reason}));
    if(!adjudicated){return sendError(reply, 409, undefined, "样本不存在或当前状态不允许仲裁");}
    await ctx.repo.audit({ip:req.ip,actor,actorKind:req.auth.kind,action:"crawl.moderation_gold_adjudicate",target:params.data.id,
      diff:{label:body.data.label,risk:body.data.risk,reason:body.data.reason}});
    return {ok:true,status:"gold_ready"};
  });

  app.get("/api/admin/crawl/moderation-gold-export", { config: { scope: "admin", cache: { maxAge: 0 } } }, async (req, reply) => {
    const parsed = z.object({
      limit: z.coerce.number().int().min(1).max(4999).default(1000),
    }).safeParse(req.query ?? {});
    if (!parsed.success) { return sendError(reply, 400, undefined, "金标导出参数无效"); }
    const rows = await listCrawlModerationGoldCases(ctx.repo, {
      status: "gold_ready", limit: parsed.data.limit + 1, offset: 0,
    });
    const truncated = rows.length > parsed.data.limit;
    const items = rows.slice(0, parsed.data.limit).filter(row =>
      ["approve", "reject", "review"].includes(String(row.final_label)) &&
      (row.final_risk === true || row.final_risk === false || row.final_risk === 0 || row.final_risk === 1)
    ).map(row => ({
      id: String(row.id),
      sourceFingerprint: String(row.source_fingerprint),
      title: row.title == null ? null : String(row.title),
      description: row.description == null ? null : String(row.description),
      category: row.category == null ? null : String(row.category),
      sanitizedExcerpt: row.sanitized_excerpt == null ? null : String(row.sanitized_excerpt),
      expected: String(row.final_label),
      expectedRisk: Boolean(row.final_risk),
      adjudicatedAt: row.adjudicated_at == null ? null : Number(row.adjudicated_at),
    }));
    const exportSchemaVersion = "moderation-gold-v1";
    const datasetVersion = "moderation-gold-export-sha256:" + createHash("sha256")
      .update(JSON.stringify({ schemaVersion: exportSchemaVersion, limit: parsed.data.limit, truncated, items }))
      .digest("hex");
    return { ok: true, schemaVersion: exportSchemaVersion, datasetVersion, generatedAt: Date.now(),
      count: items.length, limit: parsed.data.limit, truncated, items };
  });


  app.get("/api/admin/crawl/moderation-gold-progress", {config:{scope:"admin",cache:{maxAge:0}}}, async()=>{
    const [totals,labels]=await Promise.all([
      ctx.repo.raw("SELECT status,COUNT(*) AS total FROM crawl_moderation_gold_cases GROUP BY status"),
      ctx.repo.raw("SELECT final_label,final_risk,COUNT(*) AS total FROM crawl_moderation_gold_cases WHERE status='gold_ready' GROUP BY final_label,final_risk"),
    ]);
    const counts=Object.fromEntries(totals.map(row=>[String(row.status),Number(row.total??0)]));
    const goldReady=counts.gold_ready??0;
    const distribution=labels.map(row=>({label:String(row.final_label??"unknown"),risk:Boolean(row.final_risk),count:Number(row.total??0)}));
    return {ok:true,target:500,total:totals.reduce((sum,row)=>sum+Number(row.total??0),0),
      pending:counts.pending??0,annotating:counts.annotating??0,needsAdjudication:counts.needs_adjudication??0,
      goldReady,remaining:Math.max(0,500-goldReady),progress:Math.min(100,Math.round(goldReady/500*100)),
      distribution,generatedAt:Date.now()};
  });

  app.get("/api/admin/crawl/moderation-model-evaluations", {config:{scope:"admin",cache:{maxAge:0}}}, async()=>{
    const rows=await ctx.repo.raw("SELECT id,model,dataset_version,sample_size,metrics_json,created_by,created_at FROM crawl_moderation_model_evaluations ORDER BY created_at DESC,id DESC LIMIT 50");
    return {ok:true,items:rows.map(row=>({id:String(row.id),model:String(row.model),datasetVersion:String(row.dataset_version),
      sampleSize:Number(row.sample_size),metrics:JSON.parse(String(row.metrics_json)),createdBy:String(row.created_by),createdAt:Number(row.created_at)}))};
  });

  app.get("/api/admin/crawl/moderation-model-evaluations/providers", { config: { scope: "admin", cache: { maxAge: 0 } } }, async () => {
    const resolved = await resolveLlm(ctx);
    const configured = [{ provider: resolved.provider, source: resolved.source }, ...resolved.fallbacks.map(provider => ({ provider, source: "fallback" }))];
    const items = configured.filter(item => llmProviderReady(item.provider)).map((item,index) => ({
      index, name: item.provider.name || item.provider.model, model: item.provider.model, source: item.source,
    }));
    return { ok: true, items };
  });
  app.post("/api/admin/crawl/moderation-model-evaluations/auto",
    { config: { scope: "admin", rateLimit: { max: 2, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const body = z.object({ limit: z.coerce.number().int().min(1).max(20).default(20), providerIndex: z.coerce.number().int().min(0).max(5).default(0) }).safeParse(req.body ?? {});
      if (!body.success) { return sendError(reply, 400, undefined, "自动评测样本数必须为 1–20"); }
      const countRows = await ctx.repo.raw("SELECT COUNT(*) AS total FROM crawl_moderation_gold_cases WHERE status='gold_ready'");
      const total = Number(countRows[0]?.total ?? 0);
      if (!total) { return sendError(reply, 409, undefined, "尚无正式金标样本，暂不能自动评测"); }
      const goldRows = await listAllCrawlModerationGoldCases(ctx.repo, { status: "gold_ready" });
      const datasetSnapshots = await loadModerationGoldDatasetSnapshots(ctx, goldRows);
      const datasetVersion = buildModerationGoldDatasetVersion(datasetSnapshots);
      const gold = goldRows.filter(row => ["approve","reject","review"].includes(String(row.final_label)) &&
        (row.final_risk === true || row.final_risk === false || row.final_risk === 0 || row.final_risk === 1) &&
        (row.title != null || row.description != null || row.sanitized_excerpt != null));
      if (!gold.length) { return sendError(reply, 409, undefined, "正式金标样本缺少可供模型判断的脱敏文本"); }
      const selected = selectGoldEvaluationSample(gold, body.data.limit);
      const evaluationId = randomUUID();
      const resolved = await resolveLlm(ctx);
      const configured = [{ provider: resolved.provider, source: resolved.source }, ...resolved.fallbacks.map(provider => ({ provider, source: "fallback" }))].filter(item => llmProviderReady(item.provider));
      const selectedProvider = configured[body.data.providerIndex];
      if (!selectedProvider) { return sendError(reply, 409, undefined, "所选模型不可用或配置已变更，请刷新模型列表"); }
      const provider = selectedProvider.provider;
      // 固定本轮实际模型和来源，避免同一评测集混入不同模型或错误计入备用池用量。
      const evaluationResolved = { ...resolved, provider, source: selectedProvider.source as LlmSource, fallbacks: [] };
      const policy = await loadCrawlAiModerationPolicy(ctx);
      const predictions: Array<{ id: string; actual: "approve" | "reject" | "review"; actualRisk: boolean }> = [];
      const actualModels = new Set<string>();
      let failed = 0;
      let quotaBlockedBody: ReturnType<typeof replyQuotaBlocked> | null = null;
      for (const row of selected) {
        const quota = await reserveLlmQuota(ctx, null, { source: selectedProvider.source, estimatedTokens: 1800 });
        if (!quota.ok) { quotaBlockedBody = replyQuotaBlocked(reply, quota.error); break; }
        try {
          const decision = await moderateSiteWithAi(provider, {
            // 金标表不保存原始 URL；评测时使用固定脱敏占位 URL，不反查候选原始地址。
            url: "https://redacted.invalid/",
            title: row.title == null ? null : String(row.title),
            description: row.description == null ? null : String(row.description),
            contentExcerpt: row.sanitized_excerpt == null ? null : String(row.sanitized_excerpt),
            declaredCategory: row.category == null ? null : String(row.category),
            knownCategories: row.category == null ? [] : [String(row.category)],
            evidence: { provenance: "moderation_gold_evaluation", warnings: [] },
          }, {
            autoApproveConfidence: policy.autoApproveConfidence, rejectConfidence: policy.rejectConfidence,
            minQualityScore: policy.minQualityScore, maxExcerptChars: policy.maxExcerptChars, requireHttps: policy.requireHttps,
          }, {
            deadlineAt: Date.now() + 45_000,
            complete: async (_provider: LlmProvider, request: {
              messages: ChatMessage[]; temperature: number; maxTokens: number; json: true;
              signal?: AbortSignal; deadlineAt?: number; fetchImpl?: typeof fetch;
            }) => {
              const result = await callLlm(ctx, evaluationResolved, {
                scenario: "crawl_moderation_gold_eval", identity: evaluationId, messages: request.messages,
                temperature: request.temperature, maxTokens: request.maxTokens, json: request.json,
                thinking: false, signal: request.signal, deadlineAt: request.deadlineAt, fetchImpl: request.fetchImpl,
              });
              return { content: result.content, model: result.model };
            },
          });
          actualModels.add(decision.model);
          const prediction = moderationVerdictToPrediction(decision);
          predictions.push({ id: String(row.id), ...prediction });
        } catch { failed++; }
        finally { await settleLlmQuota(ctx, quota.hold); }
      }
      // 用 evaluationId 作为 llm_usage.identity 关联键，精确隔离并发评测的真实成本。
      const usageRows = await ctx.repo.raw(
        "SELECT COUNT(*) AS calls, SUM(prompt_tokens) AS prompt_tokens, SUM(completion_tokens) AS completion_tokens, SUM(cost_rmb) AS cost_rmb, SUM(CASE WHEN cost_rmb IS NOT NULL THEN 1 ELSE 0 END) AS priced_calls, SUM(CASE WHEN ok THEN 0 ELSE 1 END) AS failed_calls FROM llm_usage WHERE scenario=? AND identity=?",
        ["crawl_moderation_gold_eval", evaluationId],
      );
      const usage = summarizeModerationEvaluationUsage(usageRows[0] ?? {});
      if (quotaBlockedBody) return { ...quotaBlockedBody, id: evaluationId, usage };
      if (failed || predictions.length !== selected.length) {
        return { ...sendError(reply, 502, undefined, "自动评测未完整完成，未保存不完整指标", undefined), id: evaluationId, selected: selected.length, completed: predictions.length, failed: failed, usage: usage };
      }
      if (actualModels.size !== 1) { return { ...sendError(reply, 409, undefined, "本轮模型标识不一致，已阻止混合模型评测", undefined), id: evaluationId, models: [...actualModels], usage: usage }; }
      const predictionMap = new Map(predictions.map(item => [item.id,item]));
      const cases = selected.map(row => {
        const prediction = predictionMap.get(String(row.id));
        if (!prediction) throw new Error("自动评测预测样本缺失");
        return { id: String(row.id), expected: String(row.final_label) as "approve"|"reject"|"review",
          actual: prediction.actual, expectedRisk: Boolean(row.final_risk), actualRisk: prediction.actualRisk };
      });
      const metrics = evaluateSiteModerationGoldSet(cases);
      // 比较版本必须覆盖完整 gold_ready 数据集，而非仅覆盖本次抽样的 1–20 条。
      const model = [...actualModels][0] ?? provider.model;
      const previousRows = await ctx.repo.raw("SELECT metrics_json FROM crawl_moderation_model_evaluations WHERE model=? AND dataset_version=? ORDER BY created_at DESC,id DESC LIMIT 1",[model,datasetVersion]);
      const previous = previousRows[0]?.metrics_json ? JSON.parse(String(previousRows[0].metrics_json)) as {exactMatchRate?:number|null;riskDetection?:{recall?:number|null}} : null;
      const alerts: Array<{severity:"warning"|"critical";code:string;message:string}> = [];
      if (metrics.exactMatchRate !== null && metrics.exactMatchRate < 0.9) alerts.push({severity:"warning",code:"low_exact_match",message:"标签精确匹配率低于 90%，建议保持 Shadow 并检查错分样本"});
      if (metrics.riskDetection.positiveSupport === 0) alerts.push({severity:"warning",code:"risk_support_missing",message:"当前评测样本没有风险正样本，风险召回率无法评估"});
      else if (metrics.riskDetection.recall !== null && metrics.riskDetection.recall < 0.995) alerts.push({severity:"critical",code:"low_risk_recall",message:"风险召回率低于 99.5%，存在漏检风险，不应申请自动审批"});
      if (metrics.riskDetection.falseNegatives > 0) alerts.push({severity:"critical",code:"risk_false_negative",message:"本轮出现 "+metrics.riskDetection.falseNegatives+" 条风险漏报，必须复核对应样本"});
      if (previous?.exactMatchRate != null && metrics.exactMatchRate !== null && previous.exactMatchRate-metrics.exactMatchRate > 0.05) alerts.push({severity:"warning",code:"exact_match_regression",message:"相较该模型上一次同快照评测，标签精确匹配率下降超过 5 个百分点"});
      if (previous?.riskDetection?.recall != null && metrics.riskDetection.recall !== null && previous.riskDetection.recall-metrics.riskDetection.recall > 0.05) alerts.push({severity:"critical",code:"risk_recall_regression",message:"相较该模型上一次同快照评测，风险召回率下降超过 5 个百分点"});
      const errorAnalysis = buildModerationErrorAnalysis(cases);
      const evaluation = { ...metrics, alerts, errorAnalysis, execution: { mode: "automatic", requested: body.data.limit, selected: selected.length, source: selectedProvider.source, providerIndex: body.data.providerIndex, usage } };
      const id = evaluationId, actor = String(req.auth.actor ?? "admin"), createdAt = Date.now();
      await ctx.repo.run("INSERT INTO crawl_moderation_model_evaluations (id,model,dataset_version,sample_size,metrics_json,created_by,created_at) VALUES (?,?,?,?,?,?,?)",
        [id,model,datasetVersion,metrics.sampleSize,JSON.stringify(evaluation),actor,createdAt]);
      await ctx.repo.audit({ ip:req.ip,actor,actorKind:req.auth.kind,action:"crawl.moderation_model_auto_evaluation",target:id,
        diff:{ model,datasetVersion,sampleSize:metrics.sampleSize,exactMatchRate:metrics.exactMatchRate,alertCount:alerts.length,source:selectedProvider.source,providerIndex:body.data.providerIndex,usage } });
      return { ok:true,id,model,datasetVersion,sampleSize:metrics.sampleSize,metrics:evaluation,alerts,createdAt,source:selectedProvider.source,providerIndex:body.data.providerIndex };
    },
  );
  app.post("/api/admin/crawl/moderation-model-evaluations", {config:{scope:"admin",rateLimit:{max:20,timeWindow:"1 minute"}}}, async(req,reply)=>{
    const body=z.object({
      model:z.string().trim().min(1).max(120),
      predictions:z.array(z.object({
        id:z.string().uuid(),actual:z.enum(["approve","reject","review"]),actualRisk:z.boolean(),
      })).min(1).max(4999),
    }).safeParse(req.body??{});
    if(!body.success){return sendError(reply, 400, undefined, "模型评测数据格式无效", body.error.issues);}
    const countRows=await ctx.repo.raw("SELECT COUNT(*) AS total FROM crawl_moderation_gold_cases WHERE status='gold_ready'");
    const total=Number(countRows[0]?.total??0);
    if(total===0){return sendError(reply, 409, undefined, "尚无正式金标样本，暂不能进行模型评测");}
    if(total>4999){return sendError(reply, 409, undefined, "正式金标样本超过单次评测上限，请先建立分批评测集");}
    const goldRows=await listAllCrawlModerationGoldCases(ctx.repo,{status:"gold_ready"});
    const gold=goldRows.filter(row=>
      ["approve","reject","review"].includes(String(row.final_label)) &&
      (row.final_risk===true||row.final_risk===false||row.final_risk===0||row.final_risk===1)
    );
    if(gold.length!==total){return sendError(reply, 409, undefined, "部分正式金标缺少有效标签或风险标记，请先修复数据");}
    const ids=new Set(body.data.predictions.map(item=>item.id));
    if(ids.size!==body.data.predictions.length){return sendError(reply, 400, undefined, "模型预测包含重复样本 ID");}
    const goldIds=new Set(gold.map(row=>String(row.id)));
    if(ids.size!==goldIds.size||[...goldIds].some(id=>!ids.has(id))){
      return sendError(reply, 400, undefined, "模型预测必须覆盖当前全部正式金标样本，确保模型间使用相同评测集");
    }
    const predictionMap=new Map(body.data.predictions.map(item=>[item.id,item]));
    const cases=gold.map(row=>{
      const prediction=predictionMap.get(String(row.id));
      if(!prediction)throw new Error("预测样本缺失");
      return {id:String(row.id),expected:String(row.final_label) as "approve"|"reject"|"review",
        actual:prediction.actual,expectedRisk:Boolean(row.final_risk),actualRisk:prediction.actualRisk};
    });
    const metrics=evaluateSiteModerationGoldSet(cases);
    // 逐条核验双标是否来自不同标注员、证据是否齐全，仲裁是否独立且有理由。
    const annotationEvidence = await loadModerationGoldDatasetSnapshots(ctx, gold);
    const hasTwoIndependentEvidence = (
      annotations: Array<Record<string, unknown>>,
      assignments: Array<Record<string, unknown>>,
    ) => {
      const annotators = annotations.map(item => String(item.annotator_id ?? "").trim());
      const completedAssignments = assignments.filter(item => String(item.status ?? "") === "completed");
      const assignmentAnnotators = completedAssignments.map(item => String(item.annotator_id ?? "").trim());
      return annotations.length === 2 &&
        new Set(annotators).size === 2 &&
        annotations.every(item => String(item.evidence ?? "").trim().length >= 10) &&
        completedAssignments.length === 2 &&
        completedAssignments.every(item => Number(item.completed_at ?? 0) > 0) &&
        new Set(completedAssignments.map(item => Number(item.slot))).size === 2 &&
        new Set(assignmentAnnotators).size === 2 &&
        annotators.every(id => assignmentAnnotators.includes(id));
    };
    const doubleAnnotatedCases = annotationEvidence.filter(({row,annotations,assignments}) =>
      row.adjudicator_id == null && hasTwoIndependentEvidence(annotations,assignments) &&
      annotations.every(item => String(item.label) === String(row.final_label) &&
        Boolean(item.risk) === Boolean(row.final_risk))
    ).length;
    const adjudicatedCases = annotationEvidence.filter(({row,annotations,assignments}) => {
      const adjudicator = String(row.adjudicator_id ?? "").trim();
      const reason = String(row.adjudication_reason ?? "").trim();
      return adjudicator.length > 0 && reason.length >= 10 &&
        hasTwoIndependentEvidence(annotations,assignments) &&
        annotations.every(item => String(item.annotator_id) !== adjudicator);
    }).length;
    const hasVerifiableSource = ({row,sourceCandidate}: typeof annotationEvidence[number]) => {
      if (!sourceCandidate) return false;
      const candidateId = String(sourceCandidate.id ?? "").trim();
      const fingerprint = String(row.source_fingerprint ?? "");
      const url = String(sourceCandidate.url ?? "");
      const canonicalUrl = String(sourceCandidate.canonical_url ?? "");
      const source = String(sourceCandidate.source ?? "").trim();
      let validCandidateUrl = false, validSourceEvidence = false;
      try {
        const parsed = new URL(url);
        validCandidateUrl = (parsed.protocol === "http:" || parsed.protocol === "https:") &&
          !parsed.username && !parsed.password;
      } catch { /* malformed candidate URL is not source evidence */ }
      try {
        const evidence = JSON.parse(String(sourceCandidate.evidence_json ?? "{}")) as Record<string, unknown>;
        const sourceId = String(evidence.sourceId ?? "").trim();
        const sourceKind = String(evidence.sourceKind ?? "").trim();
        const sourceUrl = String(evidence.sourceUrl ?? "");
        const discoveryFingerprint = String(evidence.discoveryFingerprint ?? "");
        const fetchedAt = Number(evidence.fetchedAt ?? 0);
        let validSourceUrl = false;
        try {
          const parsedSource = new URL(sourceUrl);
          validSourceUrl = (parsedSource.protocol === "http:" || parsedSource.protocol === "https:") &&
            !parsedSource.username && !parsedSource.password;
        } catch { /* malformed source URL is not provenance */ }
        const expectedDiscoveryFingerprint = createHash("sha256")
          .update(canonicalUrl + "\n" + String(sourceCandidate.title ?? "") + "\n" + String(sourceCandidate.description ?? ""))
          .digest("hex");
        validSourceEvidence = sourceId.length > 0 &&
          ["sitemap", "rss", "page"].includes(sourceKind) &&
          source === "crawl:" + sourceId &&
          validSourceUrl &&
          /^[a-f0-9]{64}$/i.test(discoveryFingerprint) &&
          discoveryFingerprint === expectedDiscoveryFingerprint &&
          Number.isFinite(fetchedAt) && fetchedAt > 0;
      } catch { /* malformed or incomplete evidence JSON is not provenance */ }
      return candidateId.length > 0 &&
        fingerprint === "candidate:" + createHash("sha256").update(candidateId).digest("hex") &&
        validCandidateUrl && validSourceEvidence;
    };
    const realSourceCases = annotationEvidence.filter(hasVerifiableSource).length;
    const readiness = assessModerationAutoApprovalReadiness(metrics, {
      datasetSize: gold.length, doubleAnnotatedCases, adjudicatedCases, realSourceCases,
    });
    const datasetVersion=createHash("sha256").update(annotationEvidence.map(({row,annotations,assignments,sourceCandidate})=>JSON.stringify({
      id:String(row.id),sourceFingerprint:String(row.source_fingerprint??""),sourceCandidateId:row.source_candidate_id==null?null:String(row.source_candidate_id),
      sourceCandidate:sourceCandidate?{id:String(sourceCandidate.id),url:String(sourceCandidate.url??""),title:sourceCandidate.title==null?null:String(sourceCandidate.title),
        description:sourceCandidate.description==null?null:String(sourceCandidate.description),categoryId:sourceCandidate.category_id==null?null:String(sourceCandidate.category_id),
        canonicalUrl:String(sourceCandidate.canonical_url??""),source:String(sourceCandidate.source??""),evidenceJson:String(sourceCandidate.evidence_json??"")}:null,
      title:row.title==null?null:String(row.title),description:row.description==null?null:String(row.description),category:row.category==null?null:String(row.category),
      sanitizedExcerpt:row.sanitized_excerpt==null?null:String(row.sanitized_excerpt),finalLabel:String(row.final_label),finalRisk:Boolean(row.final_risk),
      adjudicatorId:row.adjudicator_id==null?null:String(row.adjudicator_id),adjudicationReason:row.adjudication_reason==null?null:String(row.adjudication_reason),
      annotations:annotations.map(item=>({id:String(item.id),annotatorId:String(item.annotator_id),label:String(item.label),risk:Boolean(item.risk),evidence:String(item.evidence??""),createdAt:Number(item.created_at??0)})),
      assignments:assignments.map(item=>({annotatorId:String(item.annotator_id??""),slot:Number(item.slot??0),status:String(item.status??""),createdAt:Number(item.created_at??0),claimedAt:Number(item.claimed_at??0),completedAt:Number(item.completed_at??0),leaseExpiresAt:Number(item.lease_expires_at??0)}))
    })).join("\n")).digest("hex");
    const previousRows=await ctx.repo.raw("SELECT metrics_json FROM crawl_moderation_model_evaluations WHERE model=? AND dataset_version=? ORDER BY created_at DESC,id DESC LIMIT 1",[body.data.model,datasetVersion]);
    const previous=previousRows[0]?.metrics_json?JSON.parse(String(previousRows[0].metrics_json)) as {exactMatchRate?:number|null;riskDetection?:{recall?:number|null}}:null;
    const alerts:Array<{severity:"warning"|"critical";code:string;message:string}>=[];
    if(metrics.exactMatchRate!==null&&metrics.exactMatchRate<0.9)alerts.push({severity:"warning",code:"low_exact_match",message:"标签精确匹配率低于 90%，建议保持 Shadow 并检查错分样本"});
    if(metrics.riskDetection.positiveSupport===0)alerts.push({severity:"warning",code:"risk_support_missing",message:"当前金标集没有正向风险样本，风险召回率无法评估"});
    else if(metrics.riskDetection.recall!==null&&metrics.riskDetection.recall<0.995)alerts.push({severity:"critical",code:"low_risk_recall",message:"风险召回率低于 99.5%，存在漏检风险，不应申请自动审批"});
    if(metrics.riskDetection.falseNegatives>0)alerts.push({severity:"critical",code:"risk_false_negative",message:"本轮出现 "+metrics.riskDetection.falseNegatives+" 条风险漏报，必须复核对应样本"});
    if(previous?.exactMatchRate!=null&&metrics.exactMatchRate!==null&&previous.exactMatchRate-metrics.exactMatchRate>0.05)alerts.push({severity:"warning",code:"exact_match_regression",message:"相较该模型上一次评测，标签精确匹配率下降超过 5 个百分点"});
    if(previous?.riskDetection?.recall!=null&&metrics.riskDetection.recall!==null&&previous.riskDetection.recall-metrics.riskDetection.recall>0.05)alerts.push({severity:"critical",code:"risk_recall_regression",message:"相较该模型上一次评测，风险召回率下降超过 5 个百分点"});
    const errorAnalysis=buildModerationErrorAnalysis(cases);
    const evaluation={...metrics,alerts,errorAnalysis,readiness};
    const id=randomUUID(),actor=String(req.auth.actor??"admin"),createdAt=Date.now();
    await ctx.repo.run("INSERT INTO crawl_moderation_model_evaluations (id,model,dataset_version,sample_size,metrics_json,created_by,created_at) VALUES (?,?,?,?,?,?,?)",
      [id,body.data.model,datasetVersion,metrics.sampleSize,JSON.stringify(evaluation),actor,createdAt]);
    await ctx.repo.audit({ip:req.ip,actor,actorKind:req.auth.kind,action:"crawl.moderation_model_evaluation",target:id,
      diff:{model:body.data.model,datasetVersion,sampleSize:metrics.sampleSize,exactMatchRate:metrics.exactMatchRate,alertCount:alerts.length,readinessEligible:readiness.eligible,readinessBlockers:readiness.blockers.length}});
    return {ok:true,id,model:body.data.model,datasetVersion,sampleSize:metrics.sampleSize,metrics:evaluation,alerts,readiness,createdAt};
  });


  app.post("/api/admin/crawl/moderation-evaluate", {config:{scope:"admin",rateLimit:{max:10,timeWindow:"1 minute"}}}, async(req,reply)=>{
    const body=z.object({limit:z.number().int().min(1).max(20).optional()}).safeParse(req.body??{});
    if(!body.success){return sendError(reply, 400, undefined, "评测参数无效");}
    const actor=String(req.auth.actor??"admin");
    let result;
    try {
      result=await runModerationEvaluation(ctx,{actor,limit:body.data.limit});
    } catch (err) {
      if (err instanceof LlmQuotaError) return replyQuotaBlocked(reply, err);
      throw err;
    }
    if(!result){return sendError(reply, 409, undefined, "暂无 gold_ready 金标样本或模型不可用，评测未执行");}
    await ctx.repo.audit({ip:req.ip,actor,actorKind:req.auth.kind,action:"crawl.moderation_evaluate",target:result.evaluationId,
      diff:{model:result.model,sampleSize:result.sampleSize}});
    const evaluation=(result.metrics.evaluation??{}) as Record<string,unknown>;
    return {ok:true,evaluationId:result.evaluationId,model:result.model,sampleSize:result.sampleSize,
      exactMatchRate:evaluation.exactMatchRate??null,coverage:evaluation.coverage??null,
      riskDetection:evaluation.riskDetection??null};
  });

  app.post("/api/admin/crawl/moderation-run", {config:{scope:"admin",rateLimit:{max:10,timeWindow:"1 minute"}}}, async(req,reply)=>{
    const actor=String(req.auth.actor??"admin");
    const jobId=await ctx.repo.enqueueJobIfAbsent("crawl_moderate",{trigger:"manual",actor});
    await ctx.repo.audit({ip:req.ip,actor,actorKind:req.auth.kind,action:"crawl.moderation_run_enqueue",target:jobId??"already-queued",diff:{}});
    reply.code(202);
    return {ok:true,jobId,queued:jobId!==null};
  });

  /* ------------------------- AI 审核策略（管理端） ------------------------- */
  // 前端 /admin/crawl-ops 通过 hub 网关 GET/PUT 本路径；持久化走 system_states KV。
  app.get("/api/admin/crawl-moderation/policy", { config: { scope: "admin", cache: { maxAge: 0 } } }, async () => {
    const policy = await loadCrawlAiModerationPolicy(ctx);
    return { ok: true, policy };
  });

  app.put("/api/admin/crawl-moderation/policy", { config: { scope: "admin", cache: { maxAge: 0 } } }, async (req, reply) => {
    const parsed = CrawlModerationPolicyInputSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return sendError(reply, 400, undefined, "策略参数无效", parsed.error.issues);
    }
    const policy = await saveCrawlAiModerationPolicy(ctx, parsed.data, String(req.auth.actor ?? "admin"), req.ip);
    return { ok: true, policy };
  });

  /* --------------------- 一键试采诊断与全站采集健康总览 --------------------- */

  app.post("/api/admin/crawl/probe-preview", { config: { scope: "admin", rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const parsed = z.object({
      url: httpUrl(),
      skipRobots: z.boolean().optional(),
    }).safeParse(req.body ?? {});
    if (!parsed.success) {
      return sendError(reply, 400, undefined, "诊断 URL 格式无效（只允许 http/https）", parsed.error.issues);
    }
    const result = await probeCrawlUrl(ctx, parsed.data.url, { skipRobots: parsed.data.skipRobots });
    return { ok: true, probe: result };
  });

  app.get("/api/admin/crawl/health-summary", { config: { scope: "admin", cache: { maxAge: 0 } } }, async () => {
    const [sourceRows, hotlistSources, calendarSnap, rankingsSnap, recentJobs] = await Promise.all([
      ctx.repo.listCrawlSources(200),
      ctx.repo.raw("SELECT source, status, last_ok_at, last_attempt_at, last_error, item_count FROM hotlist_sources"),
      loadDramaCalendarSnapshot(ctx),
      loadDramaRankingsSnapshot(ctx),
      ctx.repo.raw(
        `SELECT kind, status, error, updated_at FROM jobs
          WHERE kind IN ('crawl_sources','hotlist_refresh','drama_calendar_refresh','drama_rankings_refresh','drama_update_check','refetch_metadata')
          ORDER BY updated_at DESC LIMIT 30`,
      ),
    ]);

    const hotlistById = new Map(hotlistSources.map((r) => [String(r.source), r]));
    const hotlistSummary = HOTLIST_SOURCES.map((def) => {
      const row = hotlistById.get(def.id);
      const err = row?.last_error == null ? null : String(row.last_error);
      const isUnconfigured = Boolean(err && (err.includes("未配置") || err.includes("缺失")));
      return {
        id: def.id,
        name: def.name,
        covered: def.covered,
        status: !def.covered
          ? "uncovered"
          : isUnconfigured
            ? "unconfigured"
            : row?.status
              ? String(row.status)
              : "never_run",
        itemCount: Number(row?.item_count ?? 0),
        fetchedAt: row?.last_ok_at == null ? (row?.last_attempt_at == null ? null : Number(row.last_attempt_at)) : Number(row.last_ok_at),
        lastError: err,
      };
    });

    const latestJobByKind: Record<string, { status: string; error: string | null; updatedAt: number }> = {};
    for (const j of recentJobs) {
      const k = String(j.kind);
      if (!latestJobByKind[k]) {
        latestJobByKind[k] = {
          status: String(j.status),
          error: j.error == null ? null : String(j.error),
          updatedAt: Number(j.updated_at ?? 0),
        };
      }
    }

    return {
      ok: true,
      generatedAt: Date.now(),
      siteCrawl: {
        totalSources: sourceRows.length,
        enabledSources: sourceRows.filter((s) => s.enabled).length,
        failedSources: sourceRows.filter((s) => s.lastStatus === "failed").length,
        lastRunAt: sourceRows.reduce<number | null>((max, s) => (s.lastRunAt && (!max || s.lastRunAt > max) ? s.lastRunAt : max), null),
      },
      hotlist: {
        coveredCount: HOTLIST_SOURCES.filter((s) => s.covered).length,
        okCount: hotlistSummary.filter((s) => s.status === "ok").length,
        unconfiguredCount: hotlistSummary.filter((s) => s.status === "unconfigured").length,
        failedCount: hotlistSummary.filter((s) => s.status === "failed").length,
        sources: hotlistSummary,
      },
      drama: {
        calendarEntries: calendarSnap?.entries?.length ?? 0,
        calendarFetchedAt: calendarSnap?.fetchedAt ?? null,
        rankingsFetchedAt: rankingsSnap?.fetchedAt ?? null,
        rankingsLists: rankingsSnap
          ? Object.fromEntries(
              Object.entries(rankingsSnap.lists ?? {}).map(([k, v]) => [k, (v as { entries?: unknown[] })?.entries?.length ?? 0]),
            )
          : {},
      },
      latestJobs: latestJobByKind,
    };
  });

};
