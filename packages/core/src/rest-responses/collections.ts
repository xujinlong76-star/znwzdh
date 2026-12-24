import { z } from "zod";
import { SitePayload } from "./site.ts";

/* ------------------------------------------------------------------ *
 * 精选专题
 * ------------------------------------------------------------------ */

export const COLLECTION_KIND_VALUES = ["topic", "geo", "roadmap"] as const;
const CollectionKindSchema = z.enum(COLLECTION_KIND_VALUES);

export const CollectionPayload = z.looseObject({
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  description: z.string().nullable().optional(),
  kind: CollectionKindSchema,
  icon: z.string().nullable().optional(),
  sort: z.number(),
  enabled: z.boolean(),
  siteCount: z.number().int().optional(),
  // 成员站真实更新 max（毫秒）；全无真实日期 null，未聚合路径缺省（S2-C）
  memberMaxUpdatedAt: z.number().nullable().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export const CollectionListResponse = z.array(CollectionPayload);

/** 专题详情里的站点：站点全量字段 + 该专题内的条目注记与排序 */
export const CollectionSitePayload = z.looseObject({
  ...SitePayload.shape,
  collectionNote: z.string().nullable().optional(),
  collectionSort: z.number().optional(),
});

export const CollectionDetailResponse = z.looseObject({
  collection: CollectionPayload,
  sites: z.array(CollectionSitePayload),
});

/** POST /api/collections 与 PATCH /api/collections/{id} 均直接返回专题对象 */

export const CollectionDeleteResponse = z.looseObject({
  ok: z.literal(true),
  id: z.string(),
});

/** 专题条目 add/update/remove 的共用回执 */
export const CollectionItemMutationResponse = z.looseObject({
  ok: z.literal(true),
  collectionId: z.string(),
  siteId: z.string(),
});
