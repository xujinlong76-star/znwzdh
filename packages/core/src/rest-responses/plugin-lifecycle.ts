import { z } from "zod";
import { PluginKindSchema } from "./plugin-market.ts";

/* ------------------------------------------------------------------ *
 * 插件安装生命周期（写侧）
 * ------------------------------------------------------------------ */

/**
 * 安装/卸载响应里的插件卡片。
 * 写路由直接回传仓储记录（当前未走 publicPlugin() 剔敏），因此 ownerIdentity /
 * pendingChangelog 这类内部字段**可能出现**；looseObject 放行多余字段，
 * 但契约只承诺下面这些公开字段，调用方不该依赖内部字段。
 */
// 由 public-read.ts 的 PluginDetailResponse 共用，故导出。
export const PluginMutationPayload = z.looseObject({
  id: z.string(),
  slug: z.string(),
  kind: PluginKindSchema,
  name: z.string(),
  description: z.string(),
  icon: z.string().nullable(),
  tags: z.array(z.string()),
  author: z.string().nullable(),
  authorKind: z.string().nullable(),
  version: z.string(),
  status: z.string(),
  source: z.string(),
  installCount: z.number().int(),
  starCount: z.number().int(),
  ratingAvg: z.number(),
  reviewCount: z.number().int(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

/**
 * 安装落库的增量结果。
 * bundle 的逐成员明细只在装 bundle 时出现；site-pack 的类目缺口/父级不一致
 * 也只是告警字段——都不写成 required，免得为空时契约假红。
 */
const PluginInstallAppliedPayload = z.looseObject({
  sitesAdded: z.number().int(),
  sitesSkipped: z.number().int(),
  categoriesCreated: z.number().int(),
  createdSiteIds: z.array(z.string()),
  enginesAdded: z.number().int().optional(),
  categoryGaps: z.array(z.string()).optional(),
  categoryParentMismatches: z.array(z.string()).optional(),
  bundleItems: z
    .array(
      z.looseObject({
        slug: z.string(),
        kind: PluginKindSchema,
        name: z.string(),
        alreadyInstalled: z.boolean(),
        sitesAdded: z.number().int(),
        sitesSkipped: z.number().int(),
        enginesAdded: z.number().int(),
      }),
    )
    .optional(),
});

export const PluginInstallResponse = z.looseObject({
  ok: z.literal(true),
  plugin: PluginMutationPayload,
  // install 记录含调用方身份：存在性与版本是客户端「已装版本」提示的依据
  install: z.looseObject({
    pluginId: z.string(),
    version: z.string(),
    installedAt: z.number(),
    removedAt: z.number().nullable(),
  }),
  // true = 重复安装（幂等），计数未变
  alreadyInstalled: z.boolean(),
  applied: PluginInstallAppliedPayload,
});

/**
 * 卸载回执。
 * removed=false 是幂等语义（本来就没装），不是错误；sitesRemoved 与 categoriesRemoved
 * 是 result.removedSites/removedCategories 的对外别名，两套键同时存在是历史形状。
 */
export const PluginUninstallResponse = z.looseObject({
  ok: z.literal(true),
  plugin: PluginMutationPayload,
  removed: z.boolean(),
  removedSites: z.number().int(),
  removedCategories: z.number().int(),
  sitesRemoved: z.number().int(),
  categoriesRemoved: z.number().int(),
});

export const PluginStarResponse = z.looseObject({
  ok: z.literal(true),
  starred: z.boolean(),
  starCount: z.number().int(),
});

/**
 * 禁用/启用已安装插件回执（D 批）：扁平契约，disabled 由安装记录的
 * disabledAt 派生；changed=false 是幂等语义（已经是目标状态，不是错误）。
 * disable 与 enable 共用同一形状。
 */
export const PluginDisableResponse = z.looseObject({
  ok: z.literal(true),
  slug: z.string(),
  version: z.string(),
  disabled: z.boolean(),
  disabledAt: z.number().nullable(),
  changed: z.boolean(),
});

/** 作者档案（D 批）：与 store 的 PluginAuthorProfile 同形 */
export const PluginAuthorProfilePayload = z.looseObject({
  ownerKey: z.string(),
  displayName: z.string().nullable(),
  bio: z.string().nullable(),
  avatar: z.string().nullable(),
  links: z.looseObject({
    homepage: z.string().optional(),
    github: z.string().optional(),
    x: z.string().optional(),
  }),
  donateUrl: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export const PluginAuthorProfileResponse = z.looseObject({
  ok: z.literal(true),
  profile: PluginAuthorProfilePayload,
});

/**
 * 真实回滚回执（B-1）：安装回执 + 回滚三元组（从哪个版本回滚到哪个版本、
 * 移除了多少新版独有站点）。路由返回 { ok: true, ...store 回滚结果 }。
 */
export const PluginRollbackResponse = PluginInstallResponse.extend({
  rolledBackFrom: z.string(),
  rolledBackTo: z.string(),
  sitesRemoved: z.number().int(),
});

/** 评价记录（B-3 删除回执里的快照）：与 store 的 PluginReviewRecord 同形 */
export const PluginReviewPayload = z.looseObject({
  id: z.string(),
  pluginId: z.string(),
  identity: z.string(),
  rating: z.number(),
  title: z.string().nullable(),
  content: z.string().nullable(),
  installedVersion: z.string(),
  status: z.string(),
  reportCount: z.number().int(),
  moderationNote: z.string().nullable(),
  moderatedAt: z.number().nullable(),
  moderatedBy: z.string().nullable(),
  authorReply: z.string().nullable().optional(),
  authorRepliedAt: z.number().nullable().optional(),
  helpfulCount: z.number().int(),
  helpfulByMe: z.boolean().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

/** 单插件安装趋势（D 批）：GET /api/plugins/{slug}/trend?days=30 */
export const PluginInstallTrendResponse = z.looseObject({
  ok: z.literal(true),
  pluginId: z.string(),
  slug: z.string(),
  days: z.number().int(),
  total: z.number().int(),
  series: z.array(
    z.looseObject({
      date: z.string(),
      installs: z.number().int(),
    }),
  ),
});

/** 评价删除回执（B-3）：硬删除，review 是删除前的快照 */
export const PluginReviewDeleteResponse = z.looseObject({
  ok: z.literal(true),
  deleted: z.literal(true),
  review: PluginReviewPayload,
});

/** 评价「有用」投票切换回执（P2-3）：helpful=true 为投上，false 为撤回 */
export const PluginReviewHelpfulResponse = z.looseObject({
  ok: z.literal(true),
  helpful: z.boolean(),
  helpfulCount: z.number().int(),
  review: PluginReviewPayload,
});

/** PATCH /api/plugins/{slug}/featured：精选位变更后回传公开插件卡片 */
export const PluginFeaturedResponse = z.looseObject({
  ok: z.literal(true),
  plugin: PluginMutationPayload,
});

/** 无载荷写回执（DELETE 收藏夹等「只表示成功」的端点） */
export const OkResponse = z.looseObject({ ok: z.literal(true) });

/** 带消息文案的成功回执（邮箱验证 / 密码重置等） */
export const OkMessageResponse = z.looseObject({
  ok: z.literal(true),
  message: z.string(),
});

/** POST /api/account/register：注册成功回执 */
export const AccountRegisterResponse = z.looseObject({
  ok: z.literal(true),
  user: z.looseObject({
    id: z.string(),
    username: z.string(),
    email: z.string(),
  }),
  message: z.string(),
});
