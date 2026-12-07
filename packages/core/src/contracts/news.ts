/**
 * 快讯栏目 REST 响应契约（由 rest-responses.ts 按域拆出，P1-3）。
 */
import { z } from "zod";

/** 快讯单条结构（W355） */
export const NewsItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  summary: z.string(),
  sourceUrl: z.string().nullable(),
  publishedAt: z.number(),
  tags: z.array(z.string()),
  status: z.enum(["pending", "approved", "rejected"]),
  derivedFrom: z.string().nullable(),
  siteIds: z.array(z.string()),
});

export const NewsListResponse = z.object({
  ok: z.literal(true),
  degraded: z.string().nullable(),
  total: z.number().int().nonnegative(),
  items: z.array(NewsItemSchema),
});

export const NewsDetailResponse = z.object({
  ok: z.literal(true),
  item: NewsItemSchema,
});

export const NewsCreateResponse = z.object({
  ok: z.literal(true),
  item: NewsItemSchema,
});

export const NewsReviewResponse = z.object({
  ok: z.literal(true),
  item: NewsItemSchema.nullable(),
  note: z.string().optional(),
});
