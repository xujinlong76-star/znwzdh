/**
 * NavHub 中枢 API 客户端（浏览器侧）。
 *
 * 与首页的 StorageAdapter 读路径分工：
 *   - 首页导航数据（navigation.json）仍走服务端 getFileContent（SSR，零延迟）
 *   - 搜索 / 收藏 / 标签 / 榜单 / 事件走这里的 REST 客户端（CSR，按需加载）
 *
 * 走**同源相对路径** /api/hub/*：由 next.config.js 的 rewrite 代理到中枢，
 * 因此没有 CORS 问题，也兼容 docker 内部主机名（api:8787 浏览器解析不了）。
 * 本地开发时需要 Web(3000) 与中枢(8787) 同时运行。
 *
 * 降级原则（与中枢一致）：任何网络失败都返回可用的空结果并标记 degraded，
 * 绝不把异常抛给 UI——导航站的首屏体验不能依赖中枢可用性。
 */

/**
 * 本文件现为 barrel：实现已按域拆至 ./navhub-api/ 子模块（巨型模块瘦身批二），
 * 此处逐名再导出，公开导出面与拆分前逐一一致，调用方 import 路径不变。
 */
export { anonHeaders, getApiToken, hubGet, hubSend, hubUrl, setApiToken } from './navhub-api/core'
export type { HubSearchHit, HubSearchResult, HubSite, HubSiteRelation, HubSiteRelationsPayload, HubTag } from './navhub-api/types'
export { buildClickEventBody, buildImpressionEventBody, flushClickOutbox, newClickEventId, reportClick, reportImpressions, resetImpressionDedupeForTest, searchSites } from './navhub-api/search'
export type { ClickReportContext, ImpressionReportItem, SearchParams } from './navhub-api/search'
export { fetchCategories, fetchCategoryCounts, fetchHyperbolicAlternatives, fetchNewSites, fetchRelatedTags, fetchSimilar, fetchSimilarByTags, fetchSite, fetchTags, fetchTrending, fetchTrendingMeta } from './navhub-api/catalog'
export type { HubCategoryLite, HubHyperbolicHit, HubHyperbolicPayload, RelatedTag, RelatedTagsResponse, TrendingMeta } from './navhub-api/catalog'
export { fetchSimilarSuggestions, fetchSiteSimilarInsights, lookupSimilarSites } from './navhub-api/similar'
export type { HubSimilarAppliedConstraints, HubSimilarDecisionAttributes, HubSimilarExternalPreview, HubSimilarPricingTier, HubSimilarQueryParams, HubSimilarScenarioGroup, HubSimilarScopeFilter, HubSimilarSignalBreakdown, HubSimilarSiteMatch, HubSimilarSitesReport, HubSimilarSitesSummary, HubSimilarSortBy, HubSimilarSuggestion, HubSimilarTargetProfile } from './navhub-api/similar'
export { addFavorite, clearCloudFavorites, clearFavoriteTrash, createCustomSite, createFavoriteFolder, deleteFavoriteFolder, deleteWanted, listFavoriteTrash, listFavorites, listWanted, purgeFavoriteTrash, removeFavorite, restoreFavoriteTrash, restoreFavoriteTrashBatch, saveWanted, syncFavoritesBatch, syncMyExamsBatch, syncWatchlistBatch, updateFavoriteFolder, updateFavoriteMeta } from './navhub-api/favorites'
export type { CustomSiteItem, FavoriteSyncOp, HubExamFollowItem, HubFavorite, HubFavoriteFolder, HubFavoriteSyncItem, HubFavoriteTrashItem, HubFavoriteTrashList, HubFavoritesPayload, HubFavoritesSyncPayload, HubMyExamsSyncPayload, HubWatchSyncPayload, MyExamSyncOp, RestoreFavoriteTrashBatchResult, RestoreFavoriteTrashResult, WantedSearchItem, WatchSyncOp } from './navhub-api/favorites'
export { batchCleanZeroResultSearchHistory, clearCloudSearchHistory, clearProfileSignals, deleteSearchHistoryItem, fetchProfileExplain, fetchSearchHistory, fetchSearchHistoryPage, fetchVisitsPage } from './navhub-api/history'
export { recordLocalSearchHistory } from './search-history-record';
export type { HubProfileExplain, HubSearchHistoryItem, HubVisitItem } from './navhub-api/history'
export { deleteCloudVault, fetchCloudVault, fetchImportVaultEnvelope, saveCloudVault, saveImportVaultEnvelope } from './navhub-api/vault'
export type { CloudVaultData, CloudVaultDeleteOutcome, ImportVaultConflictCode, ImportVaultEnvelope, ImportVaultFetchOutcome, ImportVaultSaveOutcome, VaultConflictCode, VaultSaveOutcome } from './navhub-api/vault'
export { fetchCollectionDetail, fetchCollections, fetchSiteAlternatives, fetchSiteCollections, fetchSiteHealthHistory, fetchSiteRelations } from './navhub-api/collections'
export type { HealthCheckPoint, HubCollection, HubCollectionDetailSite } from './navhub-api/collections'
export { PLUGIN_REVIEW_SORTS, autoFixPlugin, deletePluginReview, disablePlugin, enablePlugin, fetchAdminPlugins, fetchAuthorPlugins, undoPluginReject, fetchInstalledPlugins, fetchMyPlugins, fetchPluginDetail, fetchPluginInstallTrend, fetchPluginReviews, fetchPluginTelemetry, fetchPluginVersionDetail, fetchPluginVersions, fetchPlugins, fetchSimilarPlugins, importPlugin, installPlugin, markPluginReviewHelpful, preAuditPlugin, publishPlugin, replyPluginReview, reportPlugin, reportPluginReview, reviewPlugin, rollbackPlugin, runAiPluginAudit, saveAuthorProfile, searchPlugins, starPlugin, submitPluginReview, submitPluginVersion, uninstallPlugin, unstarPlugin, updatePlugin, validatePlugin } from './navhub-api/plugins'
export type { HubMyPluginStats, HubPluginAuthorResponse, HubPluginBundleMember, HubPluginInstalledItem, HubPluginItem, HubPluginReviewItem, HubPluginReviewsResponse, HubPluginSearchResponse, HubPluginTelemetryMetrics, HubPluginVersionDetail, HubPluginVersionItem, HubPluginsResponse, PluginAuthorProfile, PluginInstallConflict, PluginInstallTrend, PluginInstallTrendDay, PluginReviewSort, PluginUpgradeDiff } from './navhub-api/plugins'
export { DIY_TELEMETRY_KINDS, FIRST_VISIT_TELEMETRY_KINDS, FIRST_VISIT_TELEMETRY_OUTCOMES, SETTINGS_HANDOFF_CODES, SETTINGS_HANDOFF_TELEMETRY_KINDS, SETTINGS_HANDOFF_TELEMETRY_OUTCOMES, VAULT_RESULT_CODES, VAULT_TELEMETRY_KINDS, VAULT_TELEMETRY_OUTCOMES, checkPluginUrls, createPluginShortLink, createShortLinkForTarget, diffPluginManifestsApi, diyTelemetryVocabulary, firstVisitTelemetryVocabulary, fetchAdminPluginReviews, fetchPluginFunnel, fetchPluginGovernance, moderatePluginReview, setPluginFeatured, settingsHandoffTelemetryVocabulary, trackDiyEvent, trackFirstVisitEvent, trackPluginEvent, trackSettingsHandoffEvent, trackVaultEvent, vaultTelemetryVocabulary } from './navhub-api/governance'
export type { DiyTelemetryKind, FirstVisitTelemetryKind, FirstVisitTelemetryOutcome, HubAdminPluginReview, HubPluginFunnel, HubPluginFunnelDay, HubPluginGovernanceAlert, SettingsHandoffCode, SettingsHandoffTelemetryKind, SettingsHandoffTelemetryOutcome, VaultResultCode, VaultTelemetryKind, VaultTelemetryOutcome } from './navhub-api/governance'
export { chatWithUserLlm, createSiteFromReview, deleteUserLlmConfig, enrichSitePreview, fetchAdminLlmConfig, fetchUserLlmConfig, generateAiCanvas, generateAiPlugin, resetAdminLlmConfig, saveAdminLlmConfig, saveUserLlmConfig, sendCopilotChat, testAdminLlmConfig, testUserLlmConfig } from './navhub-api/ai'
export type { AiPluginGenerateParams, AiPluginGenerateResponse, CopilotChatResponse, EnrichFieldSource, HubAdminLlmConfigResponse, HubAiCanvasGenerateResult, HubAiChatMessage, HubAiChatResult, HubEnrichField, HubEnrichPreview, HubEnrichmentFields, HubJsonMode, HubLlmConfigInput, HubLlmConfigView, HubLlmFallbackInput, HubLlmFallbackView, HubLlmTestResult, HubUserLlmConfigView, ReviewedSiteDraft } from './navhub-api/ai'
export { addPluginTap, deletePluginTap, fetchOfficialSeedStatus, fetchPluginAudit, fetchPluginTaps, fetchPublicPluginTaps, fetchSiteWayback, healSiteWayback, syncOfficialSeedCatalog, syncPluginTap } from './navhub-api/ecosystem'
export type { HubFeaturedTapItem, HubPluginAuditReport, HubPluginTap, HubPublicPluginTap, HubSeedCatalogStatus, HubSeedSyncResult, HubWaybackHealResult, HubWaybackInfo, PluginTapSyncResult } from './navhub-api/ecosystem'
export { fetchAdminAiObservability, fetchAdminAiPrices, saveAdminAiPrices } from './navhub-api/admin-ai'
export type { HubAdminAiPricesResponse, HubAiCanvasQuality, HubAiCostCoverage, HubAiDailyModelPoint, HubAiDailyTrendPoint, HubAiHourlyTrendPoint, HubAiInvocationLog, HubAiModelStat, HubAiObservabilityResponse, HubAiQuotaMeter, HubAiQuotaSnapshot, HubAiScenarioStat, HubLlmModelPrice } from './navhub-api/admin-ai'
export { addWorkspaceMember, createWorkspace, deleteWorkspace, fetchCrdtSync, fetchWorkspaceMembers, fetchWorkspaces, pushCrdtSync, removeWorkspaceMember, updateWorkspace } from './navhub-api/workspaces'
export type { HubWorkspace, HubWorkspaceMember, HubWorkspaceRole, HubWorkspaceType } from './navhub-api/workspaces'
export { applySiteHealingAction, createSiteArchive, fetchKnowledgeMesh, fetchSiteArchive, fetchSiteDuplicates, fetchSiteHealthAuditReport, findTechGraphPath, recommendSiteAlternatives, runSiteHealthScan } from './navhub-api/health'
export type { HubCandidateConfidence, HubCandidateGrade, HubCandidateProbeSummary, HubSiteAlternative, HubSiteAlternativesResult, HubSiteHealthIssue, HubSiteHealthSummary, SiteDuplicatePair, SiteDuplicateReport, SiteKnowledgeEdge, SiteKnowledgeMesh, SiteKnowledgeNode, SiteOfflineArchive, TechGraphPath, TechGraphStep } from './navhub-api/health'
