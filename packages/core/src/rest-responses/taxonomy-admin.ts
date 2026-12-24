import { z } from "zod";
import { TAXONOMY_PROPOSAL_KINDS } from "../taxonomy-governance.ts";

/* ------------------------------------------------------------------ *
 * 分类/标签治理（taxonomy）
 * ------------------------------------------------------------------ */

const TaxonomyProposalPayload = z.looseObject({
  id: z.string(),
  kind: z.enum(TAXONOMY_PROPOSAL_KINDS),
  targetId: z.string(),
  targetTitle: z.string().optional(),
  currentValue: z.string().optional(),
  suggestedValue: z.string(),
  confidence: z.number(),
  reason: z.string(),
  status: z.enum(["pending", "applied", "dismissed"]),
  meta: z.record(z.string(), z.unknown()).optional(),
  createdAt: z.number(),
  appliedAt: z.number().nullable().optional(),
});

/** POST /api/taxonomy/audit：全站治理审计报告 */
export const TaxonomyAuditResponse = z.looseObject({
  ok: z.literal(true),
  dryRun: z.boolean(),
  proposalsCount: z.number().int(),
  byKind: z.record(z.string(), z.number()),
  proposals: z.array(TaxonomyProposalPayload),
});

/** 单条提案的采纳/驳回回执 */
export const TaxonomyProposalMutationResponse = z.looseObject({
  ok: z.literal(true),
  message: z.string().optional(),
  proposal: TaxonomyProposalPayload,
});

/** POST /api/taxonomy/proposals/batch：批量结果如实分成功/失败 */
export const TaxonomyBatchResponse = z.looseObject({
  ok: z.literal(true),
  action: z.enum(["apply", "dismiss"]),
  total: z.number().int(),
  successCount: z.number().int(),
  failedCount: z.number().int(),
  errors: z.array(z.string()),
});
