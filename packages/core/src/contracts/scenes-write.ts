/**
 * 场景域写接口 REST 响应契约（Wave 2 P1-4，清偿 scenes 写路由 allowlist）。
 */
import { z } from "zod";

export const SceneFavoritesMutationResponse = z.object({
  ok: z.literal(true),
  items: z.array(z.string()),
});

export const SceneSubmissionItemSchema = z.looseObject({
  id: z.string(),
  title: z.string(),
  status: z.enum(["pending", "approved", "rejected"]).optional(),
});

export const SceneSubmissionCreateResponse = z.looseObject({
  ok: z.literal(true),
  submission: SceneSubmissionItemSchema.optional(),
  awarded: z.number().optional(),
  total: z.number().optional(),
});

export const SceneSubmissionReviewResponse = z.object({
  ok: z.literal(true),
  submission: SceneSubmissionItemSchema,
});
