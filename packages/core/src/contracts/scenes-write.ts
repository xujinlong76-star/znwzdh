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
  identity: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  steps: z.array(z.string()),
  sceneId: z.string().nullable(),
  status: z.string(),
  xpAwarded: z.number(),
  createdAt: z.number(),
});

export const SceneSubmissionCreateResponse = z.looseObject({
  ok: z.literal(true),
  submission: SceneSubmissionItemSchema,
  xp: z.looseObject({
    awarded: z.number(),
    total: z.number(),
  }),
});

export const SceneSubmissionReviewResponse = z.object({
  ok: z.literal(true),
  submission: SceneSubmissionItemSchema,
});
