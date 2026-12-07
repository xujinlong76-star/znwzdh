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
