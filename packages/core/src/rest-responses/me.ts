import { z } from "zod";

/* ------------------------------------------------------------------ *
 * GET /api/me（用户中心总览）
 * ------------------------------------------------------------------ */

/**
 * 用户设置。
 * 与仓储的 UserSettingsRecord 同形：缺省即「开启 + 默认体验」，所以扩展偏好
 * 恒有值（不是可选）。前端据此直接渲染开关，不需要自己再兜一层默认值。
 */
const MeSettingsPayload = z.looseObject({
  identity: z.string(),
  personalizationEnabled: z.boolean(),
  favoriteSignalCutoff: z.number(),
  updatedAt: z.number(),
  defaultSearchEngine: z.enum(["internal", "google", "baidu", "bing", "sogou", "duckduckgo", "github", "perplexity"]),
  openLinksInNewTab: z.boolean(),
  cardDensity: z.enum(["comfortable", "compact", "minimal"]),
  speculativeZeroRttEnabled: z.boolean(),
  daypartSceneEnabled: z.boolean(),
  spotlightShortcut: z.enum(["mod+k", "slash", "both"]),
  searchHistoryEnabled: z.boolean(),
  telemetryEnabled: z.boolean(),
  numberDialEnabled: z.boolean(),
  historyRetentionDays: z.union([z.literal(30), z.literal(90), z.literal(180), z.literal(365)]),
});

/**
 * GET /api/me：用户中心概览与设置一次取回（首屏只发一个请求）。
 *
 * 计数值是**该用户自己的聚合**（收藏/收藏夹/搜索/已装插件…），前端据此渲染
 * 侧栏数字；`user` 为 null 表示尚未绑定登录账号——匿名身份仍是合法身份，
 * 概览照常返回，所以 null 是契约的一部分而不是异常分支。
 */
export const MeOverviewResponse = z.looseObject({
  ok: z.literal(true),
  identity: z.string(),
  user: z
    .object({
      id: z.string(),
      username: z.string(),
      email: z.string().nullable(),
      avatar: z.string().nullable(),
      source: z.string(),
      // 角色供 /me 展示「管理员」标识（2026-12-11：管理员登录后 /me 看不到
      // 自己的管理员身份）；缺省按 user 处理，老中枢不带此字段也不破契约。
      role: z.string().optional(),
    })
    .nullable(),
  counts: z.object({
    favorites: z.number().int(),
    folders: z.number().int(),
    searches: z.number().int(),
    activePluginInstalls: z.number().int(),
    pluginStars: z.number().int(),
    authoredPlugins: z.number().int(),
    recentEvents: z.number().int(),
  }),
  profile: z.object({ exists: z.boolean(), updatedAt: z.number().nullable() }),
  vault: z.object({
    exists: z.boolean(),
    version: z.number().nullable(),
    updatedAt: z.number().nullable(),
  }),
  llmConfig: z.object({ exists: z.boolean() }),
  aliases: z.array(z.string()),
  settings: MeSettingsPayload,
});

/**
 * GET/PATCH /api/me/settings：settings 与概览里的是同一份形状，
 * 所以设置页与首屏不会出现两套字段解释。
 */
export const MeSettingsResponse = z.looseObject({
  ok: z.literal(true),
  settings: MeSettingsPayload,
});

/** 用户中心里的账号资料（与概览 user 字段同形，写侧不打折） */
const MeUserPayload = z.looseObject({
  id: z.string(),
  username: z.string(),
  email: z.string().nullable(),
  avatar: z.string().nullable(),
  source: z.string(),
});

export const MeProfileUpdateResponse = z.looseObject({
  ok: z.literal(true),
  user: MeUserPayload,
});

/** 个人令牌记录：明文只在创建回执的 token 字段出现一次，record 永不回传哈希 */
const MeApiTokenPayload = z.looseObject({
  id: z.string(),
  name: z.string(),
  scopes: z.array(z.string()),
  ownerIdentity: z.string().nullable(),
  expiresAt: z.number().nullable(),
  lastUsedAt: z.number().nullable(),
  createdAt: z.number(),
  revokedAt: z.number().nullable(),
  rotatedAt: z.number().nullable(),
  tokenPrefix: z.string().nullable(),
});

export const MeTokenCreateResponse = z.looseObject({
  ok: z.literal(true),
  token: z.string(),
  record: MeApiTokenPayload,
});

/** POST /api/me/sessions/check：BFF 每次代理前核对会话是否已被踢出 */
export const MeSessionCheckResponse = z.looseObject({
  ok: z.literal(true),
  revoked: z.boolean(),
});

export const MeDiagnosticsResponse = z.looseObject({
  ok: z.literal(true),
  identity: z.string(),
  repairedCount: z.number().int(),
  checks: z.array(
    z.looseObject({
      id: z.string(),
      label: z.string(),
      // 前 3 项是“检查并修复”（ok/repaired）；第 15 项新增的 3 项只读
      // 安全检查不修复、不删数，状态用 ok/warning/critical/unknown 四态。
      status: z.enum(["ok", "repaired", "warning", "critical", "unknown"]),
      detail: z.string(),
    }),
  ),
  checkedAt: z.number(),
});

const SafetyStatus = z.enum(["ok", "warning", "critical", "unknown"]);

/**
 * GET /api/me/safety（第 15 项，Phase 1）：数据安全状态一次聚合。
 * lastExport.at 为 null = 近一年内无导出记录（audit_logs 只保留 365 天，
 * 不能断言从未导出过）；truncated 为 null = 历史导出未记录截断（是否完整未知）；
 * serverBackup 恒为 unknown/not-instrumented（全站冷备无任何数据库记录与 API），
 * 且不参与 overall 计算。
 */
export const MeSafetyResponse = z.looseObject({
  ok: z.literal(true),
  checkedAt: z.number(),
  overall: SafetyStatus,
  lastExport: z
    .object({
      at: z.number().nullable(),
      format: z.enum(["json", "netscape"]).nullable(),
      counts: z
        .object({ favorites: z.number().int(), folders: z.number().int(), searches: z.number().int() })
        .nullable(),
      truncated: z.boolean().nullable(),
      sizeBytes: z.number().nullable(),
    })
    .nullable(),
  lastImport: z
    .object({
      at: z.number().nullable(),
      imported: z.object({
        folders: z.number().int(),
        favorites: z.number().int(),
        searches: z.number().int(),
      }),
      skipped: z.number().int(),
    })
    .nullable(),
  sync: z.object({
    favorites: z.object({
      lastSuccessAt: z.number().nullable(),
      lastFailureAt: z.number().nullable(),
      lastErrorCode: z.enum(["timeout", "network", "server_5xx", "validation_4xx", "unknown"]).nullable(),
    }),
    watchlist: z.object({
      lastSuccessAt: z.number().nullable(),
      lastFailureAt: z.number().nullable(),
      lastErrorCode: z.enum(["timeout", "network", "server_5xx", "validation_4xx", "unknown"]).nullable(),
    }),
    exams: z.object({
      lastSuccessAt: z.number().nullable(),
      lastFailureAt: z.number().nullable(),
      lastErrorCode: z.enum(["timeout", "network", "server_5xx", "validation_4xx", "unknown"]).nullable(),
    }),
    vault: z.object({
      exists: z.boolean(),
      version: z.number().nullable(),
      updatedAt: z.number().nullable(),
    }),
    crdt: z.object({ exists: z.boolean(), updatedAt: z.number().nullable() }),
    unreadSyncFailures: z.number().int(),
  }),
  localCounts: z.object({
    favorites: z.number().int(),
    folders: z.number().int(),
    searches: z.number().int(),
    recentEvents: z.number().int(),
  }),
  serverBackup: z.object({ status: z.literal("unknown"), reason: z.literal("not-instrumented") }),
  checks: z.array(
    z.looseObject({
      id: z.string(),
      label: z.string(),
      status: SafetyStatus,
      detail: z.string(),
    }),
  ),
});

/** POST /api/me/prune：按域回传实际清理行数（未选中的域不出现） */
export const MePruneResponse = z.looseObject({
  ok: z.literal(true),
  identity: z.string(),
  pruned: z.record(z.string(), z.number()),
});

/** DELETE /api/me：键集由数据清单驱动，未来新增可删表不破坏此契约 */
export const MeDeleteResponse = z.looseObject({
  ok: z.literal(true),
  deleted: z.record(z.string(), z.number()),
});

/**
 * POST /api/me/merge：幂等命中（alreadyMerged=true）与首次合并返回同一形状，
 * 统计字段恒在（幂等命中时取首次落库的快照），前端不需要两个分支。
 */
export const MeMergeResponse = z.looseObject({
  ok: z.literal(true),
  alreadyMerged: z.boolean(),
  source: z.string(),
  target: z.string(),
  favoritesMoved: z.number().int(),
  favoritesSkipped: z.number().int(),
  examFollowsMoved: z.number().int(),
  foldersMoved: z.number().int(),
  searchesMoved: z.number().int(),
  eventsMoved: z.number().int(),
  pluginsMoved: z.number().int(),
  starsMoved: z.number().int(),
  reviewsMoved: z.number().int(),
  llmConfigMoved: z.boolean(),
  settingsMoved: z.boolean(),
  workspacesMoved: z.boolean(),
  vaultNeedsChoice: z.boolean(),
});

/**
 * POST /api/me/favorites/sync：契约承诺的是同步信封（applied/version/截断计数）；
 * items/folders 的条目形状由收藏仓储演进，集成方应配合 GET /api/favorites 使用。
 */
export const MeFavoritesSyncResponse = z.looseObject({
  ok: z.literal(true),
  applied: z.number().int(),
  version: z.number(),
  items: z.array(z.unknown()),
  folders: z.array(z.unknown()),
  truncatedNotes: z.number().int(),
});

/**
 * GET /api/me/favorites/trash：回收站列表。items 是墓碑行 + site join，
 * 条目形状由收藏仓储演进；folderName 由路由拼装（夹子可能已删，缺失为 null）。
 */
export const MeFavoriteTrashListResponse = z.looseObject({
  ok: z.literal(true),
  items: z.array(z.unknown()),
  total: z.number().int(),
});

/** POST /api/me/favorites/trash/{siteId}/restore：复活单条墓碑 */
export const MeFavoriteTrashRestoreResponse = z.looseObject({
  ok: z.literal(true),
  favorite: z.unknown(),
  /** 原收藏夹已不存在时 true：收藏已恢复到未分组 */
  folderLost: z.boolean(),
});

/** POST /api/me/favorites/trash/restore-batch：逐条恢复，返回成功数与失败清单 */
export const MeFavoriteTrashRestoreBatchResponse = z.looseObject({
  ok: z.literal(true),
  restored: z.array(z.string()),
  failed: z.array(
    z.looseObject({
      siteId: z.string(),
      error: z.string(),
    }),
  ),
});

/** DELETE /api/me/favorites/trash/{siteId}：物理删除单条墓碑 */
export const MeFavoriteTrashPurgeResponse = z.looseObject({
  ok: z.literal(true),
  purged: z.boolean(),
});

/** DELETE /api/me/favorites/trash：物理清空回收站（body 必须带 confirm: true） */
export const MeFavoriteTrashClearResponse = z.looseObject({
  ok: z.literal(true),
  purged: z.number().int(),
});

/**
 * POST /api/me/watchlist/sync：与收藏同步同一信封口径（applied/version）；
 * entries 的条目形状由追剧仓储演进，集成方以同步回执的 entries 为准。
 */
export const MeWatchlistSyncResponse = z.looseObject({
  ok: z.literal(true),
  applied: z.number().int(),
  version: z.number(),
  entries: z.array(z.unknown()),
});

/**
 * POST /api/me/exams/sync（U-379）：与追剧同步同一信封口径（applied/version）；
 * items 是一场考试一行的关注记录（examId/checked/createdAt/updatedAt/deletedAt），
 * 条目形状由考试关注仓储定义。
 */
export const MeExamsSyncResponse = z.looseObject({
  ok: z.literal(true),
  applied: z.number().int(),
  version: z.number(),
  items: z.array(z.unknown()),
});

/**
 * 用户自定义站点（/api/me/custom-sites）：条目形状由自定义站点仓储定义，
 * 字段与建表列一一对应；note 可空，其余必填。
 */
export const CustomSiteItem = z.looseObject({
  id: z.string(),
  userId: z.string(),
  title: z.string(),
  url: z.string(),
  note: z.string().nullable(),
  sortOrder: z.number().int(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

/** GET /api/me/custom-sites */
export const MeCustomSitesListResponse = z.looseObject({
  ok: z.literal(true),
  items: z.array(CustomSiteItem),
  total: z.number().int(),
});

/** POST /api/me/custom-sites（201）与 PATCH /api/me/custom-sites/{id}（200） */
export const MeCustomSiteItemResponse = z.looseObject({
  ok: z.literal(true),
  item: CustomSiteItem,
});

/** POST /api/me/custom-sites/reorder：返回重排后的全量清单 */
export const MeCustomSitesReorderResponse = z.looseObject({
  ok: z.literal(true),
  items: z.array(CustomSiteItem),
});

/** DELETE /api/me/custom-sites/{id} */
export const MeCustomSiteDeleteResponse = z.looseObject({
  ok: z.literal(true),
  removed: z.boolean(),
});

/** 待找单条（/api/me/wanted） */
export const WantedSearchItem = z.looseObject({
  id: z.string(),
  identity: z.string(),
  query: z.string(),
  correctedQuery: z.string().nullable(),
  status: z.enum(["open", "notified"]),
  notifiedSiteId: z.string().nullable(),
  notifiedAt: z.number().nullable(),
  createdAt: z.number(),
});

/** GET /api/me/wanted */
export const MeWantedSearchesListResponse = z.looseObject({
  ok: z.literal(true),
  items: z.array(WantedSearchItem),
});

/** POST /api/me/wanted（201；去重时 200 + duplicate: true） */
export const MeWantedSearchItemResponse = z.looseObject({
  ok: z.literal(true),
  item: WantedSearchItem,
  duplicate: z.literal(true).optional(),
});

/** DELETE /api/me/wanted/{id} */
export const MeWantedSearchDeleteResponse = z.looseObject({
  ok: z.literal(true),
  removed: z.boolean(),
});

/** POST /api/me/import：回执只报「实际恢复了多少」，跳过/截断/失败分支都要能说清 */
export const MeImportResponse = z.looseObject({
  ok: z.literal(true),
  identity: z.string(),
  foldersImported: z.number().int(),
  favoritesImported: z.number().int(),
  favoritesSkipped: z.number().int(),
  favoritesSkippedMissingSite: z.number().int(),
  searchesImported: z.number().int(),
  searchesSkippedDuplicate: z.number().int(),
  searchesTruncated: z.number().int(),
  settingsRestored: z.boolean(),
  settingsError: z.string().nullable(),
  backupHistoryTruncated: z.boolean(),
  historyExportLimit: z.number().int(),
  historyImportCap: z.number().int(),
  nextHistoryOffset: z.number().int().nullable(),
  starsImported: z.number().int(),
  starsSkippedDuplicate: z.number().int(),
  starsSkippedMissing: z.number().int(),
  reviewsImported: z.number().int(),
  reviewsSkippedMissing: z.number().int(),
  reviewsSkippedNotInstalled: z.number().int(),
  reviewsSkippedInvalid: z.number().int(),
  favoritesExportLimit: z.number().int(),
});

/** DELETE /api/profile：重置画像与行为事件（收藏与搜索历史不动） */
export const ProfileResetResponse = z.looseObject({
  ok: z.literal(true),
  profileCleared: z.boolean(),
  eventsRemoved: z.number().int(),
});

/** DELETE /api/profile/signals/{kind}：清一类信号并立即重建画像 */
export const ProfileSignalClearResponse = z.looseObject({
  ok: z.literal(true),
  kind: z.enum(["click", "search", "favorite"]),
  removed: z.number().int(),
  profileRebuilt: z.boolean(),
});

/** POST /api/search-history/batch-delete：两种筛选口径共用 removed */
export const SearchHistoryBatchDeleteResponse = z.looseObject({
  ok: z.literal(true),
  removed: z.number().int(),
});

/** POST /api/search-history：只记历史、不跑检索；recorded=false 表示开关关了没记 */
export const SearchHistoryRecordResponse = z.looseObject({
  ok: z.literal(true),
  recorded: z.boolean(),
});

/** POST /api/users/sync：OAuth upsert 后回传的账号行（不含任何令牌） */
export const OauthUserSyncResponse = z.looseObject({
  id: z.string(),
  username: z.string(),
  email: z.string().nullable(),
  avatar: z.string().nullable(),
  source: z.string(),
});

const WorkspaceMemberPayload = z.looseObject({
  userId: z.string(),
  username: z.string(),
  role: z.enum(["owner", "maintainer", "member", "viewer"]),
  joinedAt: z.number(),
  avatar: z.string().optional(),
  email: z.string().optional(),
});

const WorkspacePayload = z.looseObject({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  description: z.string().optional(),
  type: z.enum(["personal", "team"]),
  role: z.enum(["owner", "maintainer", "member", "viewer"]),
  icon: z.string().optional(),
  memberCount: z.number().int(),
  isDefault: z.boolean().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export const WorkspaceCreateResponse = z.looseObject({
  ok: z.literal(true),
  workspace: WorkspacePayload,
});

export const WorkspaceUpdateResponse = WorkspaceCreateResponse;

export const WorkspaceDeleteResponse = z.looseObject({
  ok: z.literal(true),
  deletedId: z.string(),
});

/** POST/DELETE /api/workspaces/{id}/members 共用名册回执 */
export const WorkspaceMembersResponse = z.looseObject({
  ok: z.literal(true),
  members: z.array(WorkspaceMemberPayload),
});

/**
 * POST /api/speculation/rules：W3C Speculation Rules 编译结果。
 * rules/script 随浏览器规范演进，契约只承诺信封与可空性，不重写规范本身。
 */
export const SpeculationRulesResponse = z.looseObject({
  ok: z.literal(true),
  hasRules: z.boolean(),
  rules: z.unknown().nullable(),
  script: z.string(),
  fallbackTags: z.array(z.unknown()),
});
