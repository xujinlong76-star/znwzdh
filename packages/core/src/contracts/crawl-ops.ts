/**
 * 采集运营写操作 REST 响应契约（Round 3 P1-4）。
 */
import { z } from "zod";

export const CrawlCandidateReviewResponse = z.looseObject({
  ok: z.literal(true),
  candidate: z.object({
    id: z.string(),
    status: z.string(),
    reviewedAt: z.number().nullable().optional(),
  }),
});

export const CrawlGoldCaseCreateResponse = z.looseObject({
  ok: z.literal(true),
  id: z.string(),
  status: z.string(),
});

export const CrawlGoldAnnotationResponse = z.looseObject({
  ok: z.literal(true),
  status: z.string(),
});

export const CrawlGoldAdjudicateResponse = z.looseObject({
  ok: z.literal(true),
  status: z.literal("gold_ready"),
});

export const CrawlModerationPolicyResponse = z.looseObject({
  ok: z.literal(true),
  policy: z.looseObject({}),
});

export const CrawlProbePreviewResponse = z.looseObject({
  ok: z.literal(true),
  probe: z.looseObject({
    ok: z.boolean(),
    url: z.string(),
    finalUrl: z.string().nullable(),
    status: z.number().nullable(),
    contentType: z.string().nullable(),
    charset: z.string().nullable(),
    durationMs: z.number(),
    ssrfBlocked: z.boolean(),
    robotsAllowed: z.boolean(),
    detectedKind: z.enum(["sitemap", "rss", "page"]),
    excerpt: z.string(),
    tokenCount: z.number(),
    discoveredCount: z.number(),
    error: z.string().nullable(),
  }),
});

export const CrawlHealthSummaryResponse = z.looseObject({
  ok: z.literal(true),
  generatedAt: z.number(),
  siteCrawl: z.object({
    totalSources: z.number(),
    enabledSources: z.number(),
    failedSources: z.number(),
    lastRunAt: z.number().nullable(),
  }),
  hotlist: z.looseObject({
    coveredCount: z.number(),
    okCount: z.number(),
    unconfiguredCount: z.number(),
    failedCount: z.number(),
    sources: z.array(z.looseObject({})),
  }),
  drama: z.looseObject({
    calendarEntries: z.number(),
    calendarFetchedAt: z.number().nullable(),
    rankingsFetchedAt: z.number().nullable(),
  }),
  latestJobs: z.record(z.string(), z.looseObject({})),
});

export const UserCrawlConfigItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  url: z.string(),
  kind: z.enum(["sitemap", "rss", "page"]),
  maxUrls: z.number(),
  intervalMinutes: z.number(),
  enabled: z.boolean(),
  tags: z.array(z.string()),
  includeKeywords: z.array(z.string()).optional(),
  excludeKeywords: z.array(z.string()).optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export const MeCrawlConfigsResponse = z.looseObject({
  ok: z.literal(true),
  items: z.array(UserCrawlConfigItemSchema),
  updatedAt: z.number(),
});

export const MeCrawlRunResponse = z.looseObject({
  ok: z.literal(true),
  persistedOnServer: z.literal(false),
  result: z.looseObject({
    sourceUrl: z.string(),
    kind: z.enum(["sitemap", "rss", "page"]),
    detectedKind: z.enum(["sitemap", "rss", "page"]),
    discoveredCount: z.number(),
    processedCount: z.number(),
    skippedExistingCount: z.number().optional(),
    filteredOutCount: z.number().optional(),
    robotsBlockedCount: z.number(),
    failedCount: z.number(),
    durationMs: z.number(),
    items: z.array(z.looseObject({})),
  }),
});
