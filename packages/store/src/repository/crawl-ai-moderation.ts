import type { Repository } from "../repository.ts";
import { auditStrict } from "./events.ts";

export interface CrawlAiModerationDecisionInput {
  id: string;
  candidateId: string;
  decisionSource: "ai" | "human";
  mode: "shadow" | "manual";
  status: "completed" | "error" | "quota_blocked" | "reviewed";
  verdict?: string | null;
  confidence?: number | null;
  qualityScore?: number | null;
  risks?: string[];
  reasons?: string[];
  model?: string | null;
  policyVersion?: string | null;
  actor?: string | null;
  createdAt?: number;
}

/** 追加式审核账本：每次 AI 判断与人工最终决定各写一行，不覆盖历史。 */
export async function recordCrawlAiModerationDecision(
  repo: Repository,
  input: CrawlAiModerationDecisionInput,
): Promise<void> {
  await repo.run(
    `INSERT INTO crawl_ai_moderation_decisions
      (id,candidate_id,decision_source,mode,status,verdict,confidence,quality_score,
       risks_json,reasons_json,model,policy_version,actor,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      input.id,input.candidateId,input.decisionSource,input.mode,input.status,
      input.verdict ?? null,input.confidence ?? null,input.qualityScore ?? null,
      JSON.stringify((input.risks ?? []).slice(0, 20)),
      JSON.stringify((input.reasons ?? []).slice(0, 20)),
      input.model ?? null,input.policyVersion ?? null,input.actor ?? null,
      input.createdAt ?? Date.now(),
    ],
  );
}

// 列 AI 审核账本（可按候选过滤）；上限 5000，默认 50
export async function listCrawlAiModerationDecisions(
  repo: Repository,
  options: { candidateId?: string | undefined; limit?: number; offset?: number } = {},
): Promise<Array<Record<string, unknown>>> {
  const limit = Math.min(5000, Math.max(1, Math.floor(options.limit ?? 50)));
  const offset = Math.max(0, Math.floor(options.offset ?? 0));
  const where = options.candidateId ? "WHERE candidate_id = ?" : "";
  return repo.raw(
    `SELECT id,candidate_id,decision_source,mode,status,verdict,confidence,quality_score,
       risks_json,reasons_json,model,policy_version,actor,created_at
     FROM crawl_ai_moderation_decisions ${where}
     ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?`,
    [...(options.candidateId ? [options.candidateId] : []),limit,offset],
  );
}


const goldRiskParam = (repo: Repository, value: boolean): boolean | number =>
  repo.db.dialect === "pg" ? value : value ? 1 : 0;

export type CrawlModerationGoldLabel = "approve" | "reject" | "review";
export interface CreateCrawlModerationGoldCaseInput {
  id: string; sourceFingerprint: string; sourceCandidateId?: string | null | undefined; title?: string | null | undefined;
  description?: string | null | undefined; category?: string | null | undefined; sanitizedExcerpt?: string | null | undefined;
  createdBy: string; createdAt?: number;
}
export interface CrawlModerationGoldAnnotationInput {
  id: string; caseId: string; annotatorId: string; label: CrawlModerationGoldLabel;
  risk: boolean; evidence: string; createdAt?: number;
}

/** 只存调用方已脱敏的字段；本表刻意没有原始 URL 或原始网页正文列。 */
export async function createCrawlModerationGoldCase(
  repo: Repository, input: CreateCrawlModerationGoldCaseInput,
): Promise<void> {
  await repo.run(
    `INSERT INTO crawl_moderation_gold_cases
      (id,source_fingerprint,source_candidate_id,title,description,category,sanitized_excerpt,status,created_by,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,'pending',?,?,?)`,
    [input.id,input.sourceFingerprint,input.sourceCandidateId ?? null,input.title ?? null,input.description ?? null,
     input.category ?? null,input.sanitizedExcerpt ?? null,input.createdBy,
     input.createdAt ?? Date.now(),input.createdAt ?? Date.now()],
  );
}

// 列金标样本（可按状态过滤），附每案标注数；创建时间升序
export async function listCrawlModerationGoldCases(
  repo: Repository, options: { status?: "pending" | "annotating" | "needs_adjudication" | "gold_ready" | undefined; limit?: number; offset?: number } = {},
): Promise<Array<Record<string, unknown>>> {
  const limit = Math.min(5000, Math.max(1, Math.floor(options.limit ?? 50)));
  const offset = Math.max(0, Math.floor(options.offset ?? 0));
  const where = options.status ? "WHERE c.status = ?" : "";
  return repo.raw(
    `SELECT c.*, (SELECT COUNT(*) FROM crawl_moderation_gold_annotations a WHERE a.case_id=c.id) AS annotation_count
     FROM crawl_moderation_gold_cases c ${where}
     ORDER BY c.created_at ASC,c.id ASC LIMIT ? OFFSET ?`,
    [...(options.status ? [options.status] : []),limit,offset],
  );
}

/** 完整读取指定状态的金标样本；底层单页仍限制 5000，调用方不再静默截断完整数据集。 */
export async function listAllCrawlModerationGoldCases(
  repo: Repository,
  options: { status?: "pending" | "annotating" | "needs_adjudication" | "gold_ready" } = {},
): Promise<Array<Record<string, unknown>>> {
  const pageSize = 5000;
  const all: Array<Record<string, unknown>> = [];
  for (let offset = 0; ; offset += pageSize) {
    const page = await listCrawlModerationGoldCases(repo, { ...options, limit: pageSize, offset });
    all.push(...page);
    if (page.length < pageSize) return all;
  }
}

// 按 id 取金标样本；找不到返回 null
export async function getCrawlModerationGoldCase(
  repo: Repository, id: string,
): Promise<Record<string, unknown> | null> {
  const rows = await repo.raw("SELECT * FROM crawl_moderation_gold_cases WHERE id = ? LIMIT 1", [id]);
  return rows[0] ?? null;
}

/** 双人标注写入与状态推进应由 API 在同一个 withTransaction 中调用。 */
export async function annotateCrawlModerationGoldCase(
  repo: Repository, input: CrawlModerationGoldAnnotationInput,
): Promise<"gold_ready" | "needs_adjudication" | "annotating"> {
  await repo.run(
    `INSERT INTO crawl_moderation_gold_annotations
      (id,case_id,annotator_id,label,risk,evidence,created_at) VALUES (?,?,?,?,?,?,?)`,
    [input.id,input.caseId,input.annotatorId,input.label,goldRiskParam(repo,input.risk),
     input.evidence.slice(0,2000),input.createdAt ?? Date.now()],
  );
  const rows = await repo.raw(
    "SELECT label,risk FROM crawl_moderation_gold_annotations WHERE case_id = ? ORDER BY created_at ASC,id ASC",
    [input.caseId],
  );
  if (rows.length < 2) {
    await repo.run("UPDATE crawl_moderation_gold_cases SET status='annotating',updated_at=? WHERE id=? AND status IN ('pending','annotating')",
      [Date.now(),input.caseId]);
    return "annotating";
  }
  if (rows.length !== 2) throw new Error("该样本标注数量异常，需管理员检查");
  const [first, second] = rows as [Record<string, unknown>, Record<string, unknown>];
  const agrees = String(first.label) === String(second.label) && Boolean(first.risk) === Boolean(second.risk);
  if (agrees) {
    await repo.run(
      "UPDATE crawl_moderation_gold_cases SET status='gold_ready',final_label=?,final_risk=?,updated_at=? WHERE id=?",
      [String(first.label),goldRiskParam(repo,Boolean(first.risk)),Date.now(),input.caseId],
    );
    return "gold_ready";
  }
  await repo.run("UPDATE crawl_moderation_gold_cases SET status='needs_adjudication',updated_at=? WHERE id=?",
    [Date.now(),input.caseId]);
  return "needs_adjudication";
}

/** 裁决金标样本：仅 needs_adjudication 状态可裁决，落 gold_ready 并记裁决人 / 理由；否则返回 false。 */
export async function adjudicateCrawlModerationGoldCase(
  repo: Repository, input: { caseId: string; adjudicatorId: string; label: CrawlModerationGoldLabel; risk: boolean; reason: string },
): Promise<boolean> {
  const changed = await repo.runCount(
    `UPDATE crawl_moderation_gold_cases
     SET status='gold_ready',final_label=?,final_risk=?,adjudicator_id=?,adjudication_reason=?,
         adjudicated_at=?,updated_at=?
     WHERE id=? AND status='needs_adjudication'`,
    [input.label,goldRiskParam(repo,input.risk),input.adjudicatorId,input.reason.slice(0,2000),
     Date.now(),Date.now(),input.caseId],
  );
  return changed === 1;
}

// 列某金标样本的全部标注（创建时间升序）
export async function listCrawlModerationGoldAnnotations(
  repo: Repository, caseId: string,
): Promise<Array<Record<string, unknown>>> {
  return repo.raw(
    "SELECT id,case_id,annotator_id,label,risk,evidence,created_at FROM crawl_moderation_gold_annotations WHERE case_id=? ORDER BY created_at ASC,id ASC",
    [caseId],
  );
}

/** 金标标注领取租约：30 分钟（标注需读证据+写 10–2000 字，平衡占用与从容）。 */
export const GOLD_CLAIM_LEASE_MS = 30 * 60_000;

export interface CrawlModerationGoldAssignment {
  id: string;
  caseId: string;
  annotatorId: string;
  slot: 1 | 2;
  status: "claimed" | "completed" | "expired";
  leaseExpiresAt: number;
  claimedAt: number;
}

export type ClaimCrawlModerationGoldCaseResult =
  | { kind: "ok"; assignment: CrawlModerationGoldAssignment }
  | { kind: "already_claimed"; assignment: CrawlModerationGoldAssignment }
  | { kind: "missing" }
  | { kind: "closed"; status: string }
  | { kind: "duplicate" }
  | { kind: "full" };

// assignment 行转结构化记录
function rowToGoldAssignment(row: Record<string, unknown>): CrawlModerationGoldAssignment {
  return {
    id: String(row.id),
    caseId: String(row.case_id),
    annotatorId: String(row.annotator_id),
    slot: Number(row.slot) === 2 ? 2 : 1,
    status: String(row.status) as CrawlModerationGoldAssignment["status"],
    leaseExpiresAt: Number(row.lease_expires_at),
    claimedAt: Number(row.claimed_at),
  };
}

/**
 * 领取金标标注任务（P1-2 线B：此前 assignments 零 INSERT，标注恒 409）。
 *
 * 事务内顺序：回收本 case 已过期租约（置 expired）→ 校验 case 状态
 * pending/annotating → 已标过者 duplicate → 本人已有有效租约幂等返回 →
 * slot 空位判定（completed 与有效 claimed 占位，expired 释放）→ 插入。
 * 并发竞态由部分唯一索引（active_slot / active_annotator）兜底：插入撞索引时
 * 回读重判（本人已有→already_claimed，否则 full），不把唯一冲突抛给调用方。
 */
export async function claimCrawlModerationGoldCase(
  repo: Repository,
  input: { id: string; caseId: string; annotatorId: string; now?: number; leaseMs?: number; audit?: { actor: string; actorKind: string; ip?: string } },
): Promise<ClaimCrawlModerationGoldCaseResult> {
  const now = input.now ?? Date.now();
  const leaseMs = input.leaseMs ?? GOLD_CLAIM_LEASE_MS;
  return repo.withTransaction(async () => {
    const caseRows = await repo.raw(
      "SELECT status FROM crawl_moderation_gold_cases WHERE id = ? LIMIT 1" +
        (repo.db.dialect === "pg" ? " FOR UPDATE" : ""),
      [input.caseId],
    );
    if (!caseRows[0]) return { kind: "missing" as const };
    const caseStatus = String(caseRows[0].status);
    if (caseStatus !== "pending" && caseStatus !== "annotating") {
      return { kind: "closed" as const, status: caseStatus };
    }
    // 顺带回收过期租约：过期槽位释放给后来者，过期行留账可查。
    await repo.run(
      "UPDATE crawl_moderation_gold_assignments SET status='expired' WHERE case_id=? AND status='claimed' AND lease_expires_at<=?",
      [input.caseId, now],
    );
    const annotations = await repo.raw(
      "SELECT annotator_id FROM crawl_moderation_gold_annotations WHERE case_id=?",
      [input.caseId],
    );
    if (annotations.some((row) => String(row.annotator_id) === input.annotatorId)) {
      return { kind: "duplicate" as const };
    }
    if (annotations.length >= 2) return { kind: "closed" as const, status: caseStatus };
    const assignments = await repo.raw(
      "SELECT * FROM crawl_moderation_gold_assignments WHERE case_id=? AND status IN ('claimed','completed') ORDER BY slot ASC",
      [input.caseId],
    );
    const mine = assignments.find(
      (row) => String(row.annotator_id) === input.annotatorId && String(row.status) === "claimed",
    );
    if (mine) {
      const assignment = rowToGoldAssignment(mine);
      if (input.audit) await auditStrict(repo, { ...input.audit, action: "crawl.moderation_gold_claim", target: input.caseId,
        diff: { slot: assignment.slot, leaseExpiresAt: assignment.leaseExpiresAt, reused: true } });
      return { kind: "already_claimed" as const, assignment };
    }
    const occupied = new Set(assignments.map((row) => Number(row.slot)));
    const slot = !occupied.has(1) ? 1 : !occupied.has(2) ? 2 : null;
    if (slot === null) return { kind: "full" as const };
    try {
      await repo.run(
        `INSERT INTO crawl_moderation_gold_assignments
          (id,case_id,annotator_id,slot,status,lease_expires_at,created_at,claimed_at)
         VALUES (?,?,?,?,'claimed',?,?,?)`,
        [input.id, input.caseId, input.annotatorId, slot, now + leaseMs, now, now],
      );
    } catch (err) {
      // 并发下部分唯一索引先行拦截：回读重判，不把竞态当 500 抛给运营。
      const raced = await repo.raw(
        "SELECT * FROM crawl_moderation_gold_assignments WHERE case_id=? AND annotator_id=? AND status='claimed' LIMIT 1",
        [input.caseId, input.annotatorId],
      );
      if (raced[0]) {
        const assignment = rowToGoldAssignment(raced[0]);
        if (input.audit) await auditStrict(repo, { ...input.audit, action: "crawl.moderation_gold_claim", target: input.caseId,
          diff: { slot: assignment.slot, leaseExpiresAt: assignment.leaseExpiresAt, reused: true } });
        return { kind: "already_claimed" as const, assignment };
      }
      if (/unique|duplicate/i.test(err instanceof Error ? err.message : String(err))) {
        return { kind: "full" as const };
      }
      throw err;
    }
    const inserted = await repo.raw(
      "SELECT * FROM crawl_moderation_gold_assignments WHERE id=? LIMIT 1",
      [input.id],
    );
    if (!inserted[0]) throw new Error("金标领取写入后无法读取");
    const assignment = rowToGoldAssignment(inserted[0]);
    if (input.audit) await auditStrict(repo, { ...input.audit, action: "crawl.moderation_gold_claim", target: input.caseId,
      diff: { slot: assignment.slot, leaseExpiresAt: assignment.leaseExpiresAt, reused: false } });
    return { kind: "ok" as const, assignment };
  });
}

/** 写入一次金标离线评测结果（model_evaluations 账本，enforce 的前置证据）。 */
export async function recordCrawlModerationModelEvaluation(
  repo: Repository,
  input: {
    id: string; model: string; datasetVersion: string; sampleSize: number;
    metrics: Record<string, unknown>; createdBy: string; createdAt?: number;
  },
): Promise<void> {
  await repo.run(
    `INSERT INTO crawl_moderation_model_evaluations
      (id,model,dataset_version,sample_size,metrics_json,created_by,created_at)
     VALUES (?,?,?,?,?,?,?)`,
    [input.id, input.model, input.datasetVersion, input.sampleSize,
     JSON.stringify(input.metrics), input.createdBy, input.createdAt ?? Date.now()],
  );
}
