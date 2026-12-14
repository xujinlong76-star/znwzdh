/**
 * 采集候选 AI 审核（shadow）与金标离线评测的执行服务（P1-2 线B）。
 *
 * 门禁边界（不降 P0-1 口径）：模型只用平台系统模型（resolveLlm(ctx, null)，
 * 候选无作者 BYOK 面）；policy mode 恒 shadow——AI 结论只排序、标注、进
 * 统计，永不单独放行或拒绝入站（候选 status 不被本服务触碰）。enforce
 * （auto_approve 真自动入站）须金标评测达标 + 产品批准，本批不开。
 */
import { createHash, randomUUID } from "node:crypto";
import {
  LlmError,
  evaluateSiteModerationGoldSet,
  moderateSiteWithAi,
  type ChatMessage,
  type LlmProvider,
} from "@navhub/ai";
import {
  listAllCrawlModerationGoldCases,
  listSiteDiscoveryCandidates,
  recordCrawlAiModerationDecision,
  recordCrawlModerationModelEvaluation,
  setSiteDiscoveryCandidateAiModeration,
  type SiteDiscoveryCandidate,
} from "@navhub/store";
import type { AppContext } from "./context.ts";
import { loadCrawlAiModerationPolicy } from "./crawl-moderation-policy.ts";
import { llmProviderReadyAny, resolveLlm } from "./llm-config.ts";
import { LlmQuotaError, reserveLlmQuota, settleLlmQuota } from "./llm-quota.ts";
import { callLlm } from "./llm-usage.ts";
import {
  buildModerationErrorAnalysis,
  moderationVerdictToPrediction,
  scoreCrawlCandidate,
  selectGoldEvaluationSample,
  selectStratifiedCrawlCandidates,
  summarizeModerationEvaluationUsage,
} from "./routes/crawl-operations.ts";

/** 模型完成接缝：生产走 callLlm 治理层（用量记账+备用池），测试可注入桩。 */
export type ModerationComplete = (provider: LlmProvider, request: {
  messages: ChatMessage[];
  temperature: number;
  maxTokens: number;
  json: true;
  signal?: AbortSignal;
  deadlineAt?: number;
  fetchImpl?: typeof fetch;
}) => Promise<{ content: string; model: string }>;

// 生产完成函数：经 callLlm 治理层调用系统模型，返回内容与实际应答模型。
// 系统 key 消耗先过额度闸门（P0-3 口径，与 moderation-model-evaluations/auto 同款）：
// 预留失败抛 LlmQuotaError，由调用方记 quota_blocked / 429，绝不绕闸直调。
function governedComplete(ctx: AppContext, scenario: string): ModerationComplete {
  return async (_provider, request) => {
    const resolved = await resolveLlm(ctx, null);
    const quota = await reserveLlmQuota(ctx, null, { source: resolved.source, estimatedTokens: 1800 });
    if (!quota.ok) throw quota.error;
    try {
      const res = await callLlm(ctx, resolved, {
        scenario,
        messages: request.messages,
        temperature: request.temperature,
        maxTokens: request.maxTokens,
        json: true,
        signal: request.signal,
        deadlineAt: request.deadlineAt,
        fetchImpl: request.fetchImpl,
      });
      return { content: res.content, model: res.model };
    } finally {
      await settleLlmQuota(ctx, quota.hold);
    }
  };
}

// 候选是否已有完成的 AI 审核证据（已审过的不重复花模型调用）
function hasCompletedAiModeration(candidate: SiteDiscoveryCandidate): boolean {
  const ai = candidate.evidence.aiModeration;
  return Boolean(ai && typeof ai === "object" && (ai as Record<string, unknown>).status === "completed");
}

// 分层抽样键：质量分带与风险线索带（重复证据优先进样本，错误最有信息量）
function strataOf(candidate: SiteDiscoveryCandidate) {
  const { score } = scoreCrawlCandidate({
    url: candidate.url, title: candidate.title,
    description: candidate.description, evidence: candidate.evidence,
  });
  const qualityBand = score >= 70 ? "high" : score >= 45 ? "medium" : "low";
  const riskBand = candidate.evidence.exactDuplicateOf ? "duplicate" : qualityBand === "low" ? "high" : "low";
  return {
    candidate, score,
    category: candidate.categoryId ?? "unknown",
    source: candidate.source, riskBand, qualityBand,
  };
}

export interface CrawlModerationRunSummary {
  reviewed: number;
  completed: number;
  errors: number;
  quotaBlocked: number;
  skipped: "disabled" | "llm_unavailable" | null;
}

/**
 * 跑一轮 shadow AI 审核：抽样未审 pending 候选 → 系统模型审核 →
 * 决策账本 + evidence.aiModeration 双写。单条失败只记 error 行不中断整轮；
 * 停机信号（signal）到达后在条目边界停手，已写行保持。
 */
export async function runCrawlModeration(
  ctx: AppContext,
  options: { signal?: AbortSignal; complete?: ModerationComplete; limit?: number } = {},
): Promise<CrawlModerationRunSummary> {
  const summary: CrawlModerationRunSummary = { reviewed: 0, completed: 0, errors: 0, quotaBlocked: 0, skipped: null };
  const policy = await loadCrawlAiModerationPolicy(ctx);
  if (!policy.enabled) return { ...summary, skipped: "disabled" };
  const resolved = await resolveLlm(ctx, null);
  if (!llmProviderReadyAny(resolved)) return { ...summary, skipped: "llm_unavailable" };

  const pending = await listSiteDiscoveryCandidates(ctx.repo, { status: "pending", limit: 100 });
  const unreviewed = pending.filter((c) => !hasCompletedAiModeration(c));
  const batch = selectStratifiedCrawlCandidates(
    unreviewed.map(strataOf),
    Math.min(options.limit ?? policy.maxAiReviewsPerRun, policy.maxAiReviewsPerRun),
  );
  const categories = await ctx.repo.listCategories();
  const knownCategories = categories.map((c) => c.title);
  const complete = options.complete ?? governedComplete(ctx, "crawl_moderation");

  for (const item of batch) {
    if (options.signal?.aborted) break;
    const candidate = item.candidate;
    summary.reviewed++;
    const reviewedAt = Date.now();
    try {
      const result = await moderateSiteWithAi(resolved.provider, {
        url: candidate.url,
        title: candidate.title,
        description: candidate.description,
        contentExcerpt: typeof candidate.evidence.excerpt === "string" ? candidate.evidence.excerpt : null,
        declaredCategory: candidate.categoryId,
        knownCategories,
        evidence: {
          provenance: candidate.source,
          warnings: Array.isArray(candidate.evidence.warnings)
            ? candidate.evidence.warnings.map((w) => String(w)) : [],
        },
      }, {
        autoApproveConfidence: policy.autoApproveConfidence,
        rejectConfidence: policy.rejectConfidence,
        minQualityScore: policy.minQualityScore,
        maxExcerptChars: policy.maxExcerptChars,
        requireHttps: policy.requireHttps,
      }, { signal: options.signal, complete });
      await recordCrawlAiModerationDecision(ctx.repo, {
        id: randomUUID(), candidateId: candidate.id, decisionSource: "ai", mode: "shadow",
        status: "completed", verdict: result.verdict, confidence: result.confidence,
        qualityScore: result.qualityScore, risks: result.risks, reasons: result.reasons,
        model: result.model, policyVersion: result.policyVersion, createdAt: reviewedAt,
      });
      await setSiteDiscoveryCandidateAiModeration(ctx.repo, candidate.id, {
        mode: "shadow", status: "completed", verdict: result.verdict,
        confidence: result.confidence, qualityScore: result.qualityScore,
        risks: result.risks, reasons: result.reasons, model: result.model,
        policyVersion: result.policyVersion, reviewedAt,
      }, reviewedAt);
      summary.completed++;
    } catch (err) {
      if (options.signal?.aborted) break;
      const quota = err instanceof LlmQuotaError || (err instanceof LlmError && err.code === "rate_limit");
      const status = quota ? "quota_blocked" : "error";
      await recordCrawlAiModerationDecision(ctx.repo, {
        id: randomUUID(), candidateId: candidate.id, decisionSource: "ai", mode: "shadow",
        status, model: resolved.provider.model, createdAt: reviewedAt,
      });
      await setSiteDiscoveryCandidateAiModeration(ctx.repo, candidate.id, {
        mode: "shadow", status, verdict: null, confidence: null, qualityScore: null,
        risks: [], reasons: [], model: resolved.provider.model, policyVersion: null, reviewedAt,
      }, reviewedAt);
      if (quota) summary.quotaBlocked++; else summary.errors++;
    }
  }
  return summary;
}

export interface ModerationEvaluationResult {
  evaluationId: string;
  model: string;
  sampleSize: number;
  metrics: Record<string, unknown>;
}

export interface ModerationGoldDatasetSnapshot {
  row: Record<string, unknown>;
  annotations: Array<Record<string, unknown>>;
  assignments: Array<Record<string, unknown>>;
  sourceCandidate: Record<string, unknown> | null;
}

/** 分块装载完整金标数据集的标注、任务与采集来源快照。 */
export async function loadModerationGoldDatasetSnapshots(
  ctx: AppContext,
  rows: Array<Record<string, unknown>>,
): Promise<ModerationGoldDatasetSnapshot[]> {
  const snapshots: ModerationGoldDatasetSnapshot[] = [];
  for (let offset = 0; offset < rows.length; offset += 50) {
    const chunk = rows.slice(offset, offset + 50);
    const caseIds = chunk.map(row => String(row.id));
    const placeholders = caseIds.map(() => "?").join(",");
    const candidateIds = [...new Set(chunk.map(row => row.source_candidate_id == null ? "" : String(row.source_candidate_id)).filter(Boolean))];
    const [annotationRows, assignmentRows, candidateRows] = await Promise.all([
      ctx.repo.raw(
        `SELECT * FROM crawl_moderation_gold_annotations WHERE case_id IN (${placeholders}) ORDER BY case_id ASC,created_at ASC,id ASC`,
        caseIds,
      ),
      ctx.repo.raw(
        `SELECT case_id,annotator_id,slot,status,created_at,claimed_at,completed_at,lease_expires_at FROM crawl_moderation_gold_assignments WHERE case_id IN (${placeholders}) ORDER BY case_id ASC,slot ASC,created_at ASC`,
        caseIds,
      ),
      candidateIds.length
        ? ctx.repo.raw(
            `SELECT id,url,canonical_url,title,description,category_id,source,evidence_json FROM site_discovery_candidates WHERE id IN (${candidateIds.map(() => "?").join(",")})`,
            candidateIds,
          )
        : Promise.resolve([]),
    ]);
    const annotationsByCase = new Map<string, Array<Record<string, unknown>>>();
    for (const item of annotationRows) {
      const key = String(item.case_id);
      const list = annotationsByCase.get(key) ?? [];
      list.push(item);
      annotationsByCase.set(key, list);
    }
    const assignmentsByCase = new Map<string, Array<Record<string, unknown>>>();
    for (const item of assignmentRows) {
      const key = String(item.case_id);
      const list = assignmentsByCase.get(key) ?? [];
      list.push(item);
      assignmentsByCase.set(key, list);
    }
    const candidatesById = new Map(candidateRows.map(item => [String(item.id), item]));
    snapshots.push(...chunk.map(row => {
      const candidateId = row.source_candidate_id == null ? "" : String(row.source_candidate_id);
      return {
        row,
        annotations: annotationsByCase.get(String(row.id)) ?? [],
        assignments: assignmentsByCase.get(String(row.id)) ?? [],
        sourceCandidate: candidateId ? candidatesById.get(candidateId) ?? null : null,
      };
    }));
  }
  return snapshots;
}

/** 对本轮可评测的完整 gold_ready 数据集做内容寻址；不能用固定版本号掩盖样本变更。 */
export function buildModerationGoldDatasetVersion(snapshots: ModerationGoldDatasetSnapshot[]): string {
  const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
  const canonical = [...snapshots]
    .sort((a, b) => compare(String(a.row.id), String(b.row.id)))
    .map(({ row, annotations, assignments, sourceCandidate }) => ({
      id: String(row.id),
      sourceFingerprint: String(row.source_fingerprint ?? ""),
      sourceCandidateId: row.source_candidate_id == null ? null : String(row.source_candidate_id),
      sourceCandidate: sourceCandidate ? {
        id: String(sourceCandidate.id ?? ""),
        url: String(sourceCandidate.url ?? ""),
        canonicalUrl: String(sourceCandidate.canonical_url ?? ""),
        title: sourceCandidate.title == null ? null : String(sourceCandidate.title),
        description: sourceCandidate.description == null ? null : String(sourceCandidate.description),
        categoryId: sourceCandidate.category_id == null ? null : String(sourceCandidate.category_id),
        source: String(sourceCandidate.source ?? ""),
        evidenceJson: String(sourceCandidate.evidence_json ?? ""),
      } : null,
      title: row.title == null ? null : String(row.title),
      description: row.description == null ? null : String(row.description),
      category: row.category == null ? null : String(row.category),
      sanitizedExcerpt: row.sanitized_excerpt == null ? null : String(row.sanitized_excerpt),
      finalLabel: String(row.final_label),
      finalRisk: Boolean(row.final_risk),
      adjudicatorId: row.adjudicator_id == null ? null : String(row.adjudicator_id),
      adjudicationReason: row.adjudication_reason == null ? null : String(row.adjudication_reason),
      annotations: [...annotations]
        .sort((a, b) => compare(String(a.annotator_id), String(b.annotator_id)) || compare(String(a.id), String(b.id)))
        .map(item => ({
          id: String(item.id),
          annotatorId: String(item.annotator_id),
          label: String(item.label),
          risk: Boolean(item.risk),
          evidence: String(item.evidence ?? ""),
          createdAt: Number(item.created_at ?? 0),
        })),
      assignments: [...assignments]
        .sort((a, b) => Number(a.slot ?? 0) - Number(b.slot ?? 0) || Number(a.created_at ?? 0) - Number(b.created_at ?? 0) || compare(String(a.annotator_id), String(b.annotator_id)))
        .map(item => ({
          annotatorId: String(item.annotator_id ?? ""),
          slot: Number(item.slot ?? 0),
          status: String(item.status ?? ""),
          createdAt: Number(item.created_at ?? 0),
          claimedAt: Number(item.claimed_at ?? 0),
          completedAt: Number(item.completed_at ?? 0),
          leaseExpiresAt: Number(item.lease_expires_at ?? 0),
        })),
    }));
  return "moderation-gold-sha256:" + createHash("sha256")
    .update(canonical.map(item => JSON.stringify(item)).join("\n"))
    .digest("hex");
}

/**
 * 金标离线评测：gold_ready 集稳定抽样 → 逐条跑审核引擎 → 指标+错分分析
 * 落 model_evaluations。金标样本无原始 URL（脱敏设计），审核输入用占位
 * URL（仅影响 requireHttps 判定，指标中注明）。无金标样本返回 null。
 */
export async function runModerationEvaluation(
  ctx: AppContext,
  options: { actor: string; complete?: ModerationComplete; limit?: number; signal?: AbortSignal },
): Promise<ModerationEvaluationResult | null> {
  const goldRows = await listAllCrawlModerationGoldCases(ctx.repo, { status: "gold_ready" });
  const usable = goldRows.filter((row) =>
    ["approve", "reject", "review"].includes(String(row.final_label)) &&
    (row.final_risk === true || row.final_risk === false || row.final_risk === 0 || row.final_risk === 1));
  if (usable.length === 0) return null;
  // 版本覆盖完整 gold_ready 集，而不是只覆盖随机抽中的子集。
  const snapshots = await loadModerationGoldDatasetSnapshots(ctx, goldRows);
  const datasetVersion = buildModerationGoldDatasetVersion(snapshots);
  const policy = await loadCrawlAiModerationPolicy(ctx);
  const resolved = await resolveLlm(ctx, null);
  if (!llmProviderReadyAny(resolved) && !options.complete) return null;
  const sample = selectGoldEvaluationSample(usable, options.limit ?? 20);
  const categories = await ctx.repo.listCategories();
  const complete = options.complete ?? governedComplete(ctx, "crawl_moderation_eval");

  const cases: Array<{ id: string; expected: "approve" | "reject" | "review"; actual: "approve" | "reject" | "review"; expectedRisk: boolean; actualRisk: boolean }> = [];
  let calls = 0;
  let failedCalls = 0;
  let quotaError: LlmQuotaError | null = null;
  let model = resolved.provider.model;
  for (const row of sample) {
    if (options.signal?.aborted) break;
    const id = String(row.id);
    try {
      const result = await moderateSiteWithAi(resolved.provider, {
        url: `https://gold-case.invalid/${id}`,
        title: row.title == null ? null : String(row.title),
        description: row.description == null ? null : String(row.description),
        contentExcerpt: row.sanitized_excerpt == null ? null : String(row.sanitized_excerpt),
        declaredCategory: row.category == null ? null : String(row.category),
        knownCategories: categories.map((c) => c.title),
      }, {
        autoApproveConfidence: policy.autoApproveConfidence,
        rejectConfidence: policy.rejectConfidence,
        minQualityScore: policy.minQualityScore,
        maxExcerptChars: policy.maxExcerptChars,
        requireHttps: policy.requireHttps,
      }, { signal: options.signal, complete });
      calls++;
      model = result.model;
      const prediction = moderationVerdictToPrediction(result);
      cases.push({
        id,
        expected: String(row.final_label) as "approve" | "reject" | "review",
        actual: prediction.actual,
        expectedRisk: Boolean(row.final_risk),
        actualRisk: prediction.actualRisk,
      });
    } catch (err) {
      calls++;
      failedCalls++;
      // 额度耗尽后继续逐条重试只会重复撞闸：停手，已完成样本照常出指标；
      // 一条都没完成时把额度错误上抛，路由层据此回 429 而不是误报「模型不可用」。
      if (err instanceof LlmQuotaError) { quotaError = err; break; }
    }
  }
  if (cases.length === 0) {
    if (quotaError) throw quotaError;
    return null;
  }
  const evaluation = evaluateSiteModerationGoldSet(cases);
  const metrics: Record<string, unknown> = {
    sampleSize: cases.length,
    goldReadyTotal: usable.length,
    urlPlaceholder: "gold-case.invalid（金标脱敏无原始 URL，https 判定按占位）",
    evaluation,
    errorAnalysis: buildModerationErrorAnalysis(cases),
    usage: summarizeModerationEvaluationUsage({ calls, failed_calls: failedCalls }),
  };
  const evaluationId = randomUUID();
  await recordCrawlModerationModelEvaluation(ctx.repo, {
    id: evaluationId, model, datasetVersion,
    sampleSize: cases.length, metrics, createdBy: options.actor,
  });
  return { evaluationId, model, sampleSize: cases.length, metrics };
}
