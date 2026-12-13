import { z } from "zod";
import type { PluginKind } from "../plugin-manifest.ts";

/* ------------------------------------------------------------------ *
 * 插件市场列表
 * ------------------------------------------------------------------ */

/** 与 PLUGIN_KINDS 对齐；写成元组是因为 z.enum 只接受字面量元组 */
export const PLUGIN_KIND_VALUES = [
  "site-pack",
  "workspace-preset",
  "theme",
  "search-pack",
  "bundle",
] as const satisfies readonly PluginKind[];

// 由 plugin-lifecycle.ts 共用（安装回执里的 kind 校验与市场列表同一口径），故导出。
export const PluginKindSchema = z.enum(PLUGIN_KIND_VALUES);

/**
 * 列表卡片用的清单摘要。
 * 列表响应刻意删掉了 manifest（一页 24 条曾达 1.16MB），
 * 卡片只读 summary，所以这层必须进契约。
 */
const PluginSummaryPayload = z.looseObject({
  kind: PluginKindSchema,
  siteCount: z.number().int(),
  categoryCount: z.number().int(),
  uniqueTagCount: z.number().int(),
  hosts: z.array(z.string()),
  boardCount: z.number().int(),
  widgetCount: z.number().int(),
  widgetTypes: z.array(z.string()),
  themeTokenCount: z.number().int(),
  engineCount: z.number().int(),
  enginePrefixes: z.array(z.string()),
  bundleItemCount: z.number().int(),
  bundleKinds: z.array(z.string()),
});

export const PluginPayload = z.looseObject({
  id: z.string(),
  slug: z.string(),
  kind: PluginKindSchema,
  name: z.string(),
  description: z.string(),
  icon: z.string().nullable(),
  tags: z.array(z.string()),
  author: z.string().nullable(),
  authorKind: z.string().nullable(),
  // ownerIdentity 是内部归属串，公共响应必须剔除；ownerKey 是不可逆哈希，可公开
  ownerKey: z.string().nullable().optional(),
  license: z.string().nullable(),
  homepage: z.string().nullable(),
  version: z.string(),
  status: z.string(),
  // 内部审核备注：仅作者/管理员视图（ownerView）返回，匿名列表/详情剥离字段本身
  reviewNote: z.string().nullable().optional(),
  reviewedAt: z.number().nullable(),
  source: z.string(),
  installCount: z.number().int(),
  starCount: z.number().int(),
  reportCount: z.number().int(),
  featured: z.boolean(),
  featuredRank: z.number().int(),
  ratingAvg: z.number(),
  reviewCount: z.number().int(),
  createdAt: z.number(),
  updatedAt: z.number(),
  publishedAt: z.number().nullable(),
  // 列表始终带 summary（卡片只读它）；缺失就是契约破了，不能给 optional 放行
  summary: PluginSummaryPayload,
  // site-pack 的 manifest 默认被摘掉（单条约 34KB），?manifest=1 时才回来；
  // 其余 kind 的清单很小，保留原样。故这里只能是可选。
  manifest: z.unknown().optional(),
  aiAudit: z
    .object({ score: z.number(), level: z.string(), auditedAt: z.number() })
    .nullable()
    .optional(),
});

export const PluginListResponse = z.object({
  items: z.array(PluginPayload),
  total: z.number().int(),
  limit: z.number().int(),
  offset: z.number().int(),
});

/* ------------------------------------------------------------------ *
 * 插件订阅源（Taps）与已装清单
 * ------------------------------------------------------------------ */

/**
 * 订阅源记录（admin 面）。description 创建时可选；lastSyncedAt 只有同步过才有。
 * 其余字段创建即写死，缺一个说明系统状态被写坏了——所以不是 optional。
 */
const PluginTapPayload = z.looseObject({
  id: z.string(),
  name: z.string(),
  url: z.string(),
  description: z.string().optional(),
  enabled: z.boolean(),
  pluginCount: z.number().int(),
  lastSyncedAt: z.number().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

/** 官方精选源：内置常量（FEATURED_TAPS），不落库，字段因此恒有值 */
const FeaturedTapPayload = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  url: z.string(),
  isFeatured: z.literal(true),
  author: z.string(),
});

/** GET /api/plugins/taps（admin）：完整源清单 + 官方精选 */
export const PluginTapsResponse = z.object({
  ok: z.literal(true),
  items: z.array(PluginTapPayload),
  featuredTaps: z.array(FeaturedTapPayload),
});

/**
 * GET /api/plugins/taps/public 的条目：**刻意不含 url**。
 * 订阅源地址常带访问凭据（GitHub raw 的 ?token= 一类），admin 与公开面
 * 字段集不同，因此不能共用一份 schema——共用就等于把「不泄露 url」这件事
 * 降级成路由里的约定。
 */
const PublicPluginTapPayload = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
  pluginCount: z.number().int(),
  lastSyncedAt: z.number().nullable(),
});

export const PublicPluginTapsResponse = z.object({
  ok: z.literal(true),
  items: z.array(PublicPluginTapPayload),
  featuredTaps: z.array(FeaturedTapPayload),
});

/**
 * GET /api/plugins/installed 的条目。
 * installedVersion 与 version 可能不同（装了 1.0，市场已到 2.0），
 * 前端靠这两个字段提示「可升级」，所以都进契约。
 */
const InstalledPluginPayload = z.looseObject({
  id: z.string(),
  slug: z.string(),
  kind: PluginKindSchema,
  name: z.string(),
  description: z.string(),
  icon: z.string().nullable(),
  version: z.string(),
  installedVersion: z.string(),
  installedAt: z.number(),
  source: z.string(),
  /** 禁用开关（D 批）：true = 已禁用（运行效果已停，数据与版本不动）；disabledAt 为禁用时刻毫秒时间戳 */
  disabled: z.boolean(),
  disabledAt: z.number().nullable(),
});

export const InstalledPluginsResponse = z.object({
  items: z.array(InstalledPluginPayload),
  total: z.number().int(),
});
