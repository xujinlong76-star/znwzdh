/**
 * 采集来源管理 REST 响应契约（由 rest-responses.ts 按域拆出，P1-3 / P1-4）。
 */
import { z } from "zod";

export const CrawlSourceSchema = z.object({
  id: z.string(),
  url: z.string(),
  kind: z.enum(["sitemap", "rss", "page"]),
  enabled: z.boolean(),
  priority: z.number(),
  intervalMs: z.number(),
  nextRunAt: z.number(),
  lastRunAt: z.number().nullable(),
  lastStatus: z.string().nullable(),
  lastError: z.string().nullable(),
});

export const CrawlSourceMutationResponse = z.object({
  ok: z.literal(true),
  item: CrawlSourceSchema,
});
