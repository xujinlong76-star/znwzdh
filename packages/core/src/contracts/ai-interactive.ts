/**
 * AI 交互接口、个人配置与保留预览写操作 REST 响应契约（Round 3 P1-4）。
 */
import { z } from "zod";

export const UserAiConfigMutationResponse = z.looseObject({
  config: z.looseObject({}),
});

export const UserAiChatResponse = z.looseObject({
  reply: z.string(),
  model: z.string(),
  source: z.string(),
  latencyMs: z.number(),
  reasoningContent: z.string().nullable().optional(),
  usage: z.looseObject({}).optional(),
});

export const AiChatResponse = z.looseObject({
  ok: z.literal(true),
  mode: z.enum(["ai", "local"]),
  degraded: z.enum(["unconfigured", "quota", "error"]).nullable(),
  reply: z.string(),
  recommendations: z.array(
    z.looseObject({
      siteId: z.string(),
      title: z.string(),
      url: z.string(),
      reason: z.string(),
    }),
  ),
  categorySuggestions: z.array(z.looseObject({})),
});

export const AiFindResponse = z.looseObject({
  ok: z.literal(true),
  mode: z.enum(["ai", "local", "none"]),
  degraded: z.enum(["unconfigured", "quota", "error"]).nullable(),
  notice: z.string(),
  query: z.string(),
  recommendations: z.array(
    z.looseObject({
      siteId: z.string(),
      title: z.string(),
      url: z.string(),
      reason: z.string(),
    }),
  ),
  steps: z.array(z.looseObject({})),
  categorySuggestions: z.array(z.looseObject({})),
});

export const VideoBiliSummaryResponse = z.looseObject({
  ok: z.literal(true),
  mode: z.enum(["ai", "local"]),
  degraded: z.enum(["unconfigured", "quota", "error"]).nullable(),
  summary: z.string().nullable(),
  sources: z.array(z.string()),
  note: z.string(),
  fallback: z.object({
    description: z.string().nullable(),
    chapters: z.array(z.string()),
  }),
});

export const SceneGenerateResponse = z.looseObject({
  ok: z.literal(true),
  mode: z.enum(["ai", "local"]),
  degraded: z.enum(["unconfigured", "quota", "error"]).nullable(),
  scene: z.looseObject({
    id: z.string(),
    title: z.string(),
    description: z.string(),
    intro: z.string(),
    steps: z.array(
      z.looseObject({
        label: z.string(),
        queries: z.array(z.string()),
        sites: z.array(
          z.looseObject({
            siteId: z.string(),
            title: z.string(),
            url: z.string(),
            description: z.string().nullable(),
            categoryId: z.string(),
            reason: z.string(),
          }),
        ),
      }),
    ),
    siteCount: z.number(),
    updatedAt: z.number().nullable(),
    generated: z.literal(true),
  }),
  shareId: z.string().nullable(),
  notice: z.string(),
});

export const RetentionPreviewResponse = z.looseObject({
  mode: z.string(),
  apply: z.boolean(),
});
