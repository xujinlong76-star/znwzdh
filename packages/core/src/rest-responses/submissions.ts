import { z } from "zod";

/* ------------------------------------------------------------------ *
 * 投稿与短链
 * ------------------------------------------------------------------ */

export const SubmissionCreateResponse = z.object({
  ok: z.literal(true),
  message: z.string(),
  siteId: z.string(),
  /** 投稿回执：编号展示，siteId 凭回执查状态 */
  receipt: z.object({
    number: z.number().int().positive(),
    siteId: z.string(),
    status: z.literal("pending"),
    submittedAt: z.number(),
  }),
});

/** GET /api/submissions/receipt/{siteId}：凭回执查投稿状态 */
export const SubmissionReceiptResponse = z.object({
  ok: z.literal(true),
  receipt: z.object({
    number: z.number().int().positive(),
    siteId: z.string(),
    title: z.string(),
    url: z.string(),
    status: z.enum(["pending", "approved", "rejected"]),
    reason: z.string(),
    submittedAt: z.number(),
    reviewedAt: z.number().nullable(),
  }),
});

export const ShortlinkCreateResponse = z.object({
  ok: z.literal(true),
  code: z.string(),
  path: z.string(),
  target: z.string(),
});

/* ------------------------------------------------------------------ *
 * 站点纠错上报与复核（升级第 10 条，apps/api/src/routes/site-reports.ts）
 * ------------------------------------------------------------------ */

/** 上报问题类型（与路由 SITE_REPORT_KINDS 同值；toReport 解析后只剩合法值） */
export const SiteReportKind = z.enum([
  "wrong-description",
  "dead-link",
  "wrong-category",
  "wrong-pricing",
  "other",
]);

export const SiteReportSource = z.enum(["site-detail", "search", "peek"]);

export const SiteReportStatus = z.enum(["open", "in_progress", "resolved", "rejected"]);

/** POST /api/sites/{id}/reports：成功只返回 { ok, id }（路由注释冻结契约，201） */
export const SiteReportCreateResponse = z.object({
  ok: z.literal(true),
  id: z.string(),
});

/** 复核列表单条（路由 toReport 的原样形状；站点已清理时标题/链接为 null） */
export const SiteReportItemResponse = z.object({
  id: z.string(),
  siteId: z.string(),
  siteTitle: z.string().nullable(),
  siteUrl: z.string().nullable(),
  kinds: z.array(SiteReportKind),
  kindLabels: z.array(z.string()),
  detail: z.string(),
  contact: z.string().nullable(),
  source: SiteReportSource,
  status: SiteReportStatus,
  createdAt: z.number(),
});

/** GET /api/admin/site-reports：复核列表（ok 信封） */
export const SiteReportsListResponse = z.object({
  ok: z.literal(true),
  items: z.array(SiteReportItemResponse),
  total: z.number().int(),
  limit: z.number().int(),
  offset: z.number().int(),
});

/** PATCH /api/admin/site-reports/{id}：流转回执（只改状态） */
export const SiteReportReviewResponse = z.object({
  ok: z.literal(true),
  id: z.string(),
  status: SiteReportStatus,
});
