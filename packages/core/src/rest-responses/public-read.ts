import { z } from "zod";
import { SiteRelationSchema } from "../mcp-schemas.ts";
import { TagPayload } from "./taxonomy.ts";
import { PluginMutationPayload } from "./plugin-lifecycle.ts";

/* ------------------------------------------------------------------ *
 * 公开读路由：Top-20 高频端点补齐
 * ------------------------------------------------------------------ */

/** GET /api/tags/resolve：别名归一化解析 */
export const ResolveTagResponse = z.looseObject({
  ok: z.literal(true),
  tag: TagPayload,
});

/** GET /api/tags/{id}/related：标签共现相邻主题（标签页不再是没有出口的死胡同） */
export const RelatedTagsResponse = z.looseObject({
  ok: z.literal(true),
  tagId: z.string(),
  tagSlug: z.string(),
  related: z.array(
    z.looseObject({
      id: z.string(),
      name: z.string(),
      slug: z.string(),
      group: z.string(),
      color: z.string().nullable(),
      sharedSites: z.number().int(),
    }),
  ),
});

const FacetDefinitionPayload = z.looseObject({
  key: z.string(),
  label: z.string(),
  labelEn: z.string().optional(),
  description: z.string().optional(),
  multiselect: z.boolean().optional(),
  options: z.array(z.looseObject({ value: z.string(), label: z.string(), labelEn: z.string().optional() })),
});

const FacetGroupSummaryPayload = z.looseObject({
  key: z.string(),
  label: z.string(),
  labelEn: z.string().optional(),
  description: z.string().optional(),
  options: z.array(
    z.looseObject({
      value: z.string(),
      label: z.string(),
      labelEn: z.string().optional(),
      count: z.number().int(),
    }),
  ),
});

/** GET /api/facets：受控分面定义 + 当前筛选下的计数 */
export const FacetsResponse = z.looseObject({
  ok: z.literal(true),
  definitions: z.array(FacetDefinitionPayload),
  facets: z.array(FacetGroupSummaryPayload),
});

/** GET /api/sites/{id}/facets：单个站点的分面值 */
export const SiteFacetsResponse = z.looseObject({
  ok: z.literal(true),
  siteId: z.string(),
  facets: z.record(z.string(), z.array(z.string())),
});

/** GET /api/plugins/{slug}：详情页需要的插件卡片 + 私有状态 */
export const PluginDetailResponse = z.looseObject({
  plugin: PluginMutationPayload.extend({
    installed: z.boolean(),
    starred: z.boolean(),
    installedVersion: z.string().nullable(),
    installedAt: z.number().nullable(),
    hasUpgrade: z.boolean(),
    upgradeDiff: z.unknown(),
    reviewStats: z.unknown(),
    myReview: z.unknown(),
    isOwner: z.boolean(),
  }),
  summary: z.unknown(),
});

/** PUT /api/sites/{id}/relations：覆盖写回执（回读的完整关系集） */
export const RelationsUpdateResponse = z.looseObject({
  ok: z.literal(true),
  siteId: z.string(),
  total: z.number().int(),
  relations: z.array(SiteRelationSchema),
});
