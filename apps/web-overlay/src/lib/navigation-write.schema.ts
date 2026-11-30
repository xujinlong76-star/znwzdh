import { z } from 'zod'
// 同目录互引走相对路径：本文件会被 vitest / 脚本 / Next 三套解析器分别处理，
// 相对路径在三处都成立，不依赖 tsconfig paths 或 vite alias 的配置是否对齐。
// （与 `@/lib/site-settings.schema.ts` 同款分工：类型与读侧归一化留在
// `@/types/navigation`，本文件只服务写接口的服务端校验，不进客户端 bundle。）

/**
 * 导航写接口的**写侧校验口径**（zod，W4-06）。
 *
 * 背景：web 侧 52 个路由仅 2 处 zod 校验；导航写接口此前直接
 * `await request.json()` 后 `{...existingItem, ...updatedItem}` 合并写库，
 * 多余字段（例如 `harvestPolicy`、`totalCount`、拼错的键）会静默透传入库，
 * 下一次整包保存再把污染写回 `navigation.json`。
 *
 * 口径来源统一：字段名与取值范围全部取自 `@/types/navigation` 的接口定义，
 * 另以 2026-11-30 的实测站表（392 条子项）校对——全部 href 均为 http(s) 绝对
 * 地址，类目/子项键集合是本 schema 字段的子集，严格模式不会误杀现存数据。
 *
 * 全部 schema 均为 `.strict()`：未知键直接 400，而不是静默丢弃——丢弃会让
 * 管理员以为「已保存」而实际没存上；拒绝则当场可见。
 */

const idField = z.string().trim().min(1, 'id 不能为空').max(200)
const titleField = z.string().trim().min(1, '标题不能为空').max(200)
const textField = (max: number) => z.string().trim().max(max)
const hrefField = z
  .string()
  .trim()
  .min(1, '链接不能为空')
  .max(2000)
  .refine((v) => /^(https?:\/\/|\/)/.test(v), {
    message: '必须是 http(s) 绝对地址或站内相对路径',
  })

const videoPlatformEnum = z.enum([
  'bilibili',
  'youtube',
  'vimeo',
  'ted',
  'dailymotion',
  'peertube',
  'custom',
])

/** 分类采集策略（`NavigationItem.harvestPolicy` / `VideoHarvestPolicy`） */
export const videoHarvestPolicySchema = z
  .object({
    enabled: z.boolean(),
    keywords: z.array(z.string().trim().min(1).max(200)).max(100),
    platforms: z.array(videoPlatformEnum).max(7).optional(),
    maxItems: z.number().int().min(1).max(1000).optional(),
    minDurationSec: z.number().int().min(0).max(86400).optional(),
    autoReplaceOutdated: z.boolean().optional(),
  })
  .strict()

export const siteActionSchema = z
  .object({
    id: idField,
    label: titleField,
    urlTemplate: z.string().trim().min(1).max(2000),
    placeholder: textField(200).optional(),
    icon: textField(500).optional(),
  })
  .strict()

export const siteRelationSchema = z
  .object({
    targetTitle: titleField,
    targetUrl: hrefField,
    relationType: z.enum(['alternative', 'ecosystem', 'upstream', 'mirror']),
    isFreeOrOpenSource: z.boolean().optional(),
    note: textField(1000).optional(),
  })
  .strict()

const liveMetricsSchema = z
  .object({
    githubStars: z.number().int().min(0).optional(),
    latestVersion: textField(100).optional(),
    openSource: z.boolean().optional(),
    license: textField(100).optional(),
    latencyMs: z.number().min(0).optional(),
  })
  .strict()

const videoConfigSchema = z
  .object({
    type: videoPlatformEnum,
    videoId: textField(200).optional(),
    bvid: textField(100).optional(),
    aid: textField(100).optional(),
    cid: textField(100).optional(),
    p: z.number().int().min(1).max(10000).optional(),
    author: textField(200).optional(),
    authorUrl: textField(2000).optional(),
    durationSec: z.number().int().min(0).max(86400).optional(),
    publishedAt: z.union([z.string().max(100), z.number().int()]).optional(),
    harvestedAt: z.number().int().optional(),
    lastVerifiedAt: z.number().int().optional(),
    qualityScore: z.number().min(0).max(100).optional(),
    freshnessScore: z.number().min(0).max(100).optional(),
    sourceType: z.enum(['manual', 'auto_trend', 'auto_topic', 'webhook']).optional(),
    trendKeyword: textField(200).optional(),
    pinned: z.boolean().optional(),
    healthStatus: z.enum(['healthy', 'outdated', 'broken', 'unverified']).optional(),
  })
  .strict()

const subItemHealthSchema = z
  .object({
    ok: z.boolean().optional(),
    latencyMs: z.number().int().min(0).nullable().optional(),
    httpStatus: z.number().int().min(100).max(599).nullable().optional(),
    lastCheckedAt: z.number().int().nullable().optional(),
    error: textField(2000).nullable().optional(),
    redirectTo: textField(2000).nullable().optional(),
  })
  .strict()

/** 单条站点（`NavigationSubItem`）：写接口收到的最小合法形状是标题 + 链接 */
export const navigationSubItemSchema = z
  .object({
    id: idField,
    title: titleField,
    href: hrefField,
    description: textField(2000).optional(),
    icon: textField(500).optional(),
    useDefaultIcon: z.boolean().optional(),
    // 类型上 required，但现存 392 条里也有未显式写的——写侧不强制，读侧缺省当启用
    enabled: z.boolean().optional(),
    tags: z.array(z.string().trim().min(1).max(100)).max(20).optional(),
    hubId: textField(200).optional(),
    actions: z.array(siteActionSchema).max(20).optional(),
    relations: z.array(siteRelationSchema).max(20).optional(),
    liveMetrics: liveMetricsSchema.optional(),
    workspaces: z.array(z.string().trim().min(1).max(100)).max(20).optional(),
    health: subItemHealthSchema.optional(),
    mediaProxyIconUrl: textField(2000).optional(),
    videoConfig: videoConfigSchema.optional(),
    subCategoryId: textField(200).optional(),
    subCategoryTitle: textField(200).optional(),
    difficulty: z.enum(['beginner', 'intermediate', 'advanced']).optional(),
  })
  .strict()

/**
 * 新增子项（`navigation/[id]/items` POST）：id 由调用方现行流程自带，缺了也不拦
 * （旧实现原样追加，不补 id；这里只保「标题 + 链接」齐全，不改 id 口径）。
 */
export const navigationSubItemCreateSchema = navigationSubItemSchema
  .extend({ id: idField.optional() })
  .strict()

/** 子分类（`NavigationCategory`） */
export const navigationCategorySchema = z
  .object({
    id: idField,
    title: titleField,
    description: textField(2000).optional(),
    icon: textField(500).optional(),
    parentId: idField.optional(),
    items: z.array(navigationSubItemSchema).max(5000).optional(),
    enabled: z.boolean().optional(),
    harvestPolicy: videoHarvestPolicySchema.optional(),
    totalCount: z.number().int().min(0).optional(),
  })
  .strict()

/** 顶层类目（`NavigationItem`）：子分类之上再挂一层 `subCategories` */
export const navigationItemSchema = navigationCategorySchema
  .extend({
    subCategories: z.array(navigationCategorySchema).max(500).optional(),
  })
  .strict()

/**
 * `[id]` PUT / `extension/[id]` PUT 的补丁体：全部字段可选、出现就必须合法。
 * `id` 也收下——管理端编辑表单发的是整包 `{...item, ...}`（id 与路由参数一致），
 * 但合并时路由参数强制覆盖（`id: id`），body 里的 id 永远改不了目标类目。
 */
export const navigationItemPatchSchema = navigationItemSchema.partial()

/** 整包保存（`navigation/route.ts` POST/PUT）：一次写回整份 `navigation.json` */
const replacementRecordSchema = z
  .object({
    id: idField,
    timestamp: z.number().int(),
    categoryId: idField,
    categoryTitle: titleField,
    subCategoryId: idField.optional(),
    subCategoryTitle: titleField.optional(),
    oldItem: navigationSubItemSchema,
    newItem: navigationSubItemSchema,
    reason: z.enum([
      'broken',
      'year_outdated',
      'freshness_decay',
      'hot_superseded',
      'manual_replace',
    ]),
    scoreDiff: z.number(),
    trendKeyword: textField(200).optional(),
    rolledBack: z.boolean().optional(),
  })
  .strict()

export const navigationDataSchema = z
  .object({
    navigationItems: z.array(navigationItemSchema).max(200),
    replacementHistory: z.array(replacementRecordSchema).max(1000).optional(),
  })
  .strict()

/**
 * 排序（`navigation/reorder` POST）：`itemId` 是管理端拖拽回调自带的冗余字段，
 * 服务端只按下标排序——收下但忽略，不让「多一个无用键」把合法调用打成 400。
 */
export const navigationReorderSchema = z
  .object({
    sourceIndex: z.number().int().min(0),
    destinationIndex: z.number().int().min(0),
    itemId: textField(200).optional(),
  })
  .strict()

/** 子项定位（`navigation/[id]/items` PUT/DELETE 的 `{ index }`） */
export const navigationItemIndexSchema = z
  .object({
    index: z.number().int().min(0),
  })
  .strict()

/** 子项全量替换（`navigation/[id]/items` PUT 的 `{ index, item }`） */
export const navigationItemUpdateSchema = z
  .object({
    index: z.number().int().min(0),
    item: navigationSubItemSchema,
  })
  .strict()

/** 子分类删除（`navigation/[id]/categories` DELETE 的 `{ categoryId }`） */
export const navigationCategoryIdSchema = z
  .object({
    categoryId: idField,
  })
  .strict()

/** zod issue → 一行可读的 `路径: 原因`，只进 400 响应体，不进日志正文 */
export function formatZodIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.join('.') : '(body)';
    return `${path}: ${issue.message}`;
  });
}
