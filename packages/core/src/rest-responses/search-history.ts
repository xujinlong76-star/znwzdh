import { z } from "zod";

/* ------------------------------------------------------------------ *
 * 搜索历史（「最近搜索」与历史管理页）
 * ------------------------------------------------------------------ */

/**
 * 单条搜索历史。
 * resultCount 是「那次查询当时命中几条」——历史管理页靠它区分零结果记录，
 * 并支持一次清掉它们（DELETE /api/search-history?filter=zero_results）。
 */
const SearchHistoryItemPayload = z.looseObject({
  id: z.number().int(),
  query: z.string(),
  resultCount: z.number().int(),
  createdAt: z.number(),
});

/**
 * GET /api/search-history：键集分页壳。
 * hasMore 与 nextOffset 由服务端算好，前端不该自己拿 limit 推——
 * probe 式分页（多取一条判 hasMore）是仓储的实现细节，写进契约就会绑死它。
 */
export const SearchHistoryPageResponse = z.object({
  items: z.array(SearchHistoryItemPayload),
  hasMore: z.boolean(),
  nextOffset: z.number().int(),
});
