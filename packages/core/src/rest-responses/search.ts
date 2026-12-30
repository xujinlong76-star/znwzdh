import { z } from "zod";
import type { SearchHit } from "../types.ts";
import { SitePayload } from "./site.ts";

/* ------------------------------------------------------------------ *
 * GET/POST /api/search
 * ------------------------------------------------------------------ */

/** 命中记录的核心字段（与 SearchHit 做编译期对齐） */
export const SEARCH_HIT_CORE_FIELDS = ["siteId", "score", "contributions"] as const satisfies readonly (keyof SearchHit)[];

type SearchHitCoreField = (typeof SEARCH_HIT_CORE_FIELDS)[number];

const searchHitCoreShape = {
  siteId: z.string(),
  score: z.number(),
  contributions: z.record(z.string(), z.object({ rank: z.number().int(), value: z.number() })),
} satisfies Record<SearchHitCoreField, z.ZodTypeAny>;

/** 路由在命中上补挂了站点详情（site 查不到时为 null） */
const SearchHitPayload = z.object({
  ...searchHitCoreShape,
  site: SitePayload.nullable(),
});

const MatchedSiteRelationPayload = z.looseObject({
  targetTitle: z.string(),
  targetUrl: z.string(),
  relationType: z.string(),
  sourceSite: SitePayload.nullable(),
});

export const SearchResponse = z.looseObject({
  // 命中数组只下发一份（hits）。此前另带逐字节相同的 items 兼容别名，
  // 响应约半数体积是重复数据；2026-12-18 实查 web/extension/MCP 全部
  // 读 hits、无真实消费者读 items，故删除别名（守卫见 api 侧
  // search-payload-slim.test.ts）。
  hits: z.array(SearchHitPayload),
  channelsUsed: z.array(z.string()),
  semanticAvailable: z.boolean(),
  tookMs: z.number(),
  offset: z.number().int().optional(),
  hasMore: z.boolean().optional(),
  fallback: z.enum(["filter", "fuzzy"]).optional(),
  planner: z.literal("early-exit").optional(),
  channelTimings: z
    .object({
      exactMs: z.number(),
      ftsMs: z.number(),
      pinyinMs: z.number(),
      semanticMs: z.number(),
      skippedSemantic: z.boolean(),
      semanticFiltered: z.number().int(),
    })
    .optional(),
  inferredFacets: z.record(z.string(), z.array(z.string())).optional(),
  inferredTag: z.string().optional(),
  inferredCategory: z.string().optional(),
  excludedTerms: z.array(z.string()).optional(),
  didYouMean: z.string().optional(),
  correction: z
    .object({
      original: z.string(),
      corrected: z.string(),
      reason: z.enum(["alias", "pinyin-typo", "spelling", "chinese-typo"]),
    })
    .optional(),
  queryExpansion: z.array(z.string()).optional(),
  // 零结果时才会出现的附加信息
  suggestions: z.array(z.string()).optional(),
  popular: z.array(z.string()).optional(),
  suggestionsDegraded: z.literal(true).optional(),
  relationHits: z.array(MatchedSiteRelationPayload).optional(),
});

/* ------------------------------------------------------------------ *
 * 搜索框热词
 * ------------------------------------------------------------------ */

/**
 * GET /api/search/hotwords：/search 空态「大家都在搜」chips 的数据源。
 *
 * 与零结果页 popular 同口径：suggestableTopQueries（180 天、≥2 身份 /
 * ≥2 行、形状闸）再排除零结果词，取前 8。读失败降级为空数组 +
 * suggestionsDegraded 标记，不 5xx（与 SearchResponse 同口径的
 * literal(true)，正常返回时字段不存在）。
 */
export const SearchHotwordsResponse = z.looseObject({
  /** 最多 8 条热词（路由 slice(0, 8) 截断） */
  hotwords: z.array(z.string()),
  suggestionsDegraded: z.literal(true).optional(),
});

/* ------------------------------------------------------------------ *
 * 轻量搜索量测聚合（管理只读）
 * ------------------------------------------------------------------ */

const SearchMeasurementQueryItem = z.looseObject({
  query: z.string(),
  count: z.number().int(),
  lastAt: z.number(),
});

const SearchMeasurementDayBucket = z.looseObject({
  day: z.string(),
  searchCount: z.number().int(),
  exactZeroResultCount: z.number().int(),
  keywordZeroResultCount: z.number().int(),
  zeroResultRate: z.number().nullable(),
  uvCount: z.number().int(),
  uvCapped: z.boolean(),
  queriesCapped: z.boolean(),
});

/**
 * GET /api/admin/search/measurement：进程内存滚动 7 日 UTC 搜索量测聚合读数。
 * 隐私边界：不存储或返回明文 IP / UV 哈希值；空态 zeroResultRate 为 null。
 */
export const SearchMeasurementResponse = z.looseObject({
  ok: z.literal(true),
  storage: z.literal("memory-rolling-utc"),
  days: z.number().int(),
  retentionDays: z.number().int(),
  privacy: z.looseObject({
    storesRawIp: z.literal(false),
    uvMethod: z.literal("daily-salted-hmac-sha256-16hex"),
  }),
  totals: z.looseObject({
    searchCount: z.number().int(),
    exactZeroResultCount: z.number().int(),
    keywordZeroResultCount: z.number().int(),
    zeroResultRate: z.number().nullable(),
    keywordZeroResultRate: z.number().nullable(),
    uvSumByDay: z.number().int(),
  }),
  daily: z.array(SearchMeasurementDayBucket),
  topQueries: z.array(SearchMeasurementQueryItem),
  zeroResultQueries: z.array(SearchMeasurementQueryItem),
});
