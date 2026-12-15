import { z } from "zod";
import { SitePayload } from "./site.ts";

/* ------------------------------------------------------------------ *
 * 写路由回执（P1-8：write/admin 路由的可生成契约）
 * ------------------------------------------------------------------ */

/** 标签增删改的通用回执：各操作按仓库返回附带 unbound/moved/alias 之一 */
export const TagMutationResponse = z.looseObject({
  ok: z.literal(true),
  unbound: z.number().int().optional(),
  moved: z.number().int().optional(),
  alias: z.string().optional(),
});

export const CategoryMergeResponse = z.looseObject({
  ok: z.literal(true),
  movedSites: z.number().int(),
  removedCategories: z.number().int(),
});

const SiteBulkPlanItem = z.object({
  id: z.string(),
  action: z.enum(["apply", "skip"]),
  reason: z.string().optional(),
});

/** POST /api/sites/bulk：dryRun 与执行态共用一份形状（字段按阶段出现） */
export const SiteBulkResponse = z.looseObject({
  dryRun: z.boolean(),
  op: z.enum(["delete", "setCategory", "setStatus"]),
  total: z.number().int().optional(),
  wouldApply: z.number().int().optional(),
  applied: z.number().int().optional(),
  skipped: z.number().int().optional(),
  plan: z.array(SiteBulkPlanItem),
});

/** POST /api/sites/batch：批量导入回执（201） */
export const SiteBatchResponse = z.looseObject({
  ok: z.literal(true),
  created: z.number().int(),
  duplicates: z.number().int(),
  categoryDegraded: z.number().int(),
  sites: z.array(SitePayload),
});

/** 任务记录的最小可依赖形状（GET /api/jobs/:id 与 retry 响应共用） */
export const JobSummaryPayload = z.looseObject({
  id: z.string(),
  kind: z.string(),
  status: z.string(),
  attempts: z.number().int(),
  error: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
  nextRunAt: z.number().nullable().optional(),
  progressDone: z.number().int().optional(),
  progressTotal: z.number().int().optional(),
});

export const JobEnqueuedResponse = z.object({
  id: z.string(),
  kind: z.string(),
});

export const JobCancelResponse = z.object({
  ok: z.literal(true),
  id: z.string(),
  status: z.enum(["cancelled", "cancelling"]),
  abortedLocally: z.boolean(),
});

export const JobRetryResponse = z.object({
  ok: z.literal(true),
  job: JobSummaryPayload,
});

export const JobPruneResponse = z.object({
  ok: z.literal(true),
  pruned: z.number().int(),
  olderThanDays: z.number().int(),
});

/** API 凭据的公开字段（不含明文与哈希） */
const apiTokenCoreShape = {
  id: z.string(),
  name: z.string(),
  scopes: z.array(z.string()),
  ownerIdentity: z.string().nullable(),
  expiresAt: z.number().nullable(),
  lastUsedAt: z.number().nullable(),
  createdAt: z.number(),
  revokedAt: z.number().nullable(),
  rotatedAt: z.number().nullable(),
  tokenPrefix: z.string().nullable(),
};

export const ApiTokenPayload = z.looseObject(apiTokenCoreShape);

/** GET /api/tokens：凭据列表（按创建时间倒序） */
export const ApiTokenListResponse = z.array(ApiTokenPayload);

/** POST /api/tokens 与 rotate 的唯一区别是 note 文案；明文只在此出现一次 */
export const ApiTokenIssueResponse = z.looseObject({
  ...apiTokenCoreShape,
  token: z.string(),
  note: z.string(),
});

/** POST /api/admin/notifications/read-all */
export const NotificationReadAllResponse = z.object({
  ok: z.literal(true),
  marked: z.number().int(),
});

/** PATCH /api/submissions/{number}：审核回执 */
/** 原因生成被额度挡住时的结构化信息（与 llm-quota 的响应体同口径） */
export const SubmissionReviewReasonQuota = z.object({
  scope: z.enum(["identity", "anonymous", "system"]),
  metric: z.enum(["calls", "tokens"]),
  limit: z.number().int(),
  used: z.number().int(),
  blockedBy: z.enum(["usage", "reservation", "both"]),
  retryAfterSeconds: z.number().int(),
});

export const SubmissionReviewResponse = z.object({
  ok: z.literal(true),
  message: z.string(),
  siteId: z.string(),
  /** 原因文本来源：AI 生成 / 通用模板 / 额度用完降级（不许模板冒充 AI） */
  reasonSource: z.enum(["ai", "template", "quota"]).optional(),
  reasonQuota: SubmissionReviewReasonQuota.optional(),
});

/** GET /api/submissions/feedback：收录反馈（提交后网址收录情况汇报） */
export const SubmissionFeedbackItem = z.object({
  siteId: z.string(),
  title: z.string(),
  url: z.string(),
  submittedAt: z.number(),
  status: z.enum(["pending", "approved", "rejected"]),
  reason: z.string(),
  reviewedAt: z.number().nullable(),
});

export const SubmissionFeedbackResponse = z.object({
  ok: z.literal(true),
  items: z.array(SubmissionFeedbackItem),
});

/** POST /api/admin/crawl/moderation-gold-cases/{id}/claim：金标标注任务领取回执（P1-2 线B） */
export const CrawlModerationGoldClaimResponse = z.object({
  ok: z.literal(true),
  assignment: z.object({
    id: z.string(),
    /** 双标槽位（1 / 2） */
    slot: z.number().int().min(1).max(2),
    leaseExpiresAt: z.number(),
  }),
  /** 领取后回读的样本快照；样本在领取后被并发删除等极端情况下为 null */
  case: z.object({
    id: z.string(),
    title: z.string().nullable(),
    description: z.string().nullable(),
    category: z.string().nullable(),
    sanitizedExcerpt: z.string().nullable(),
    status: z.string(),
  }).nullable(),
});

/** 金标评测的风险检测汇总（与 @navhub/ai evaluateSiteModerationGoldSet 同口径） */
export const CrawlModerationRiskDetection = z.object({
  precision: z.number().nullable(),
  recall: z.number().nullable(),
  truePositives: z.number().int(),
  falseNegatives: z.number().int(),
  falsePositives: z.number().int(),
  positiveSupport: z.number().int(),
  support: z.number().int(),
});

/** POST /api/admin/crawl/moderation-evaluate：金标离线评测回执（指标缺失时为 null，不伪造 0） */
export const CrawlModerationEvaluateResponse = z.object({
  ok: z.literal(true),
  evaluationId: z.string(),
  model: z.string(),
  sampleSize: z.number().int(),
  exactMatchRate: z.number().nullable(),
  coverage: z.number().nullable(),
  riskDetection: CrawlModerationRiskDetection.nullable(),
});

/** POST /api/admin/crawl/moderation-run：crawl_moderate 入队回执（202；已有在途任务时 jobId 为 null） */
export const CrawlModerationRunResponse = z.object({
  ok: z.literal(true),
  jobId: z.string().nullable(),
  queued: z.boolean(),
});
