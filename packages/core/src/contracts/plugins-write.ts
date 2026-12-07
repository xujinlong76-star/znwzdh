/**
 * 插件生态写操作 REST 响应契约（Round 3 P1-4）。
 */
import { z } from "zod";

export const PluginSeedSyncResponse = z.looseObject({
  ok: z.literal(true),
  summary: z.object({
    total: z.number().int(),
    added: z.number().int(),
    updated: z.number().int(),
    upToDate: z.number().int(),
    failed: z.number().int(),
  }),
  details: z.array(
    z.looseObject({
      slug: z.string(),
      action: z.enum(["added", "updated", "up_to_date", "failed"]),
      version: z.string(),
      error: z.string().optional(),
    }),
  ),
  syncedAt: z.number(),
});

export const AdminPluginReviewModerateResponse = z.looseObject({
  ok: z.literal(true),
  review: z.looseObject({ id: z.string() }),
});

export const PluginReviewUpsertResponse = z.looseObject({
  success: z.literal(true),
  review: z.looseObject({ id: z.string() }),
  stats: z.looseObject({}),
});

export const PluginReviewReplyResponse = z.looseObject({
  success: z.literal(true),
  review: z.looseObject({ id: z.string() }),
});

export const PluginReviewReportResponse = z.looseObject({
  ok: z.literal(true),
  reportCount: z.number().int(),
  deduplicated: z.boolean(),
});

export const PluginReportResponse = z.looseObject({
  success: z.literal(true),
  message: z.string(),
  deduplicated: z.boolean().optional(),
  quarantined: z.boolean().optional(),
});

export const PluginTapCreateResponse = z.looseObject({
  ok: z.literal(true),
  tap: z.looseObject({
    id: z.string(),
    name: z.string(),
    url: z.string(),
  }),
});

export const PluginTapSyncResponse = z.looseObject({
  ok: z.literal(true),
  fetchedCount: z.number().int(),
  processedCount: z.number().int(),
  importedCount: z.number().int(),
  updatedCount: z.number().int(),
  skippedDuplicate: z.number().int(),
  rejectedInvalid: z.number().int(),
  failedWrite: z.number().int(),
  truncated: z.boolean(),
  importCap: z.number().int(),
  tap: z.looseObject({ id: z.string() }),
});

export const PluginUrlHealthJobEnqueueResponse = z.looseObject({
  ok: z.literal(true),
  id: z.string(),
  slug: z.string(),
  state: z.string(),
  total: z.number().int(),
  deduplicated: z.boolean(),
});

export const PluginUrlHealthJobCancelResponse = z.looseObject({
  ok: z.literal(true),
  id: z.string(),
  state: z.string(),
});

export const PluginUrlHealthJobRetryResponse = z.looseObject({
  ok: z.literal(true),
  id: z.string(),
  state: z.string(),
  cursor: z.number().int(),
});
