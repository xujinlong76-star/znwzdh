export * from "./repository/records.ts";
export { bindSqlite, normalizeTokenScopes, slugify, toPgSql } from "./repository/dialect.ts";
export { TOKEN_TOUCH_THROTTLE_MS } from "./repository/tokens.ts";
// 导入侧的条数上限要跟导出侧对齐，否则合法备份会被自己的上限拒掉
export { EXPORT_HISTORY_LIMIT, EXPORT_FAVORITES_LIMIT, EXPORT_SCHEMA_VERSION, EXPORT_DOMAIN_LIMITS } from "./repository/user-data.ts";
export { HISTORY_IMPORT_CAP, type UserDataImportPayload, type UserDataImportResult } from "./repository/user-data-import.ts";
export {
  EXPORT_FRESH_DAYS,
  EXPORT_STALE_DAYS,
  SYNC_FAILURE_CRITICAL_MS,
  SYNC_SUCCESS_WINDOW_MS,
  classifyExportFreshness,
  classifySyncState,
  mapSyncErrorCode,
  parseAuditDiff,
  worstStatus,
  type DataSafety,
  type SafetyCheck,
  type SafetyStatus,
  type SyncDomain,
  type SyncErrorCode,
  type SyncState,
} from "./repository/safety.ts";
export { CUSTOM_SITES_MAX_PER_USER, type CustomSiteRecord } from "./repository/custom-sites.ts";
export {
  WANTED_SEARCHES_MAX_OPEN_PER_USER,
  WANTED_QUERY_MAX_LENGTH,
  type WantedSearchRecord,
} from "./repository/wanted-searches.ts";
export type { SessionDeviceRecord } from "./repository/sessions.ts";
// Keyset 键值提取器（M12）：路由层据此给末行编 nextCursor。
export { siteKeysetValues, SITE_KEYSET_KEYS, SiteUrlConflictError } from "./repository/sites.ts";
export { jobKeysetValues, JOB_KEYSET_KEYS } from "./repository/jobs.ts";
export { videoItemKeysetValues, VIDEO_ITEM_KEYSET_KEYS } from "./repository/videos.ts";
export type { NotificationRecord } from "./repository/notifications.ts";
