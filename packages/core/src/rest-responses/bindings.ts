import { z } from "zod";
import { CollectionDeleteResponse, CollectionDetailResponse, CollectionItemMutationResponse, CollectionListResponse, CollectionPayload } from "./collections.ts";
import { AskStatusResponse, CompareResponse, ComparisonSharePublishResponse, ComparisonShareReadResponse, ComparisonShareUpdateResponse, ComparisonSnapshotCreateResponse, ComparisonSnapshotDiffResponse, ComparisonSnapshotListResponse, FavoriteCreateResponse, FavoriteFolderPayload, FavoriteFolderUpdateResponse, FavoriteRemovalResponse, FavoriteSiteRemovalResponse, FavoriteUpdateResponse, FavoritesListResponse, PriceScrapeResponse, SitePriceDeleteResponse, SitePriceUpsertResponse, SiteVerifyResponse, SiteVerifyStatusResponse } from "./favorites.ts";
import { MeCustomSiteDeleteResponse, MeCustomSiteItemResponse, MeCustomSitesListResponse, MeCustomSitesReorderResponse, MeDeleteResponse, MeDiagnosticsResponse, MeExamsSyncResponse, MeFavoriteTrashClearResponse, MeFavoriteTrashListResponse, MeFavoriteTrashPurgeResponse, MeFavoriteTrashRestoreBatchResponse, MeFavoriteTrashRestoreResponse, MeFavoritesSyncResponse, MeImportResponse, MeMergeResponse, MeOverviewResponse, MeProfileUpdateResponse, MePruneResponse, MeSafetyResponse, MeSessionCheckResponse, MeSettingsResponse, MeTokenCreateResponse, MeWantedSearchDeleteResponse, MeWantedSearchItemResponse, MeWantedSearchesListResponse, MeWatchlistSyncResponse, OauthUserSyncResponse, ProfileResetResponse, ProfileSignalClearResponse, SearchHistoryBatchDeleteResponse, SearchHistoryRecordResponse, SpeculationRulesResponse, WorkspaceCreateResponse, WorkspaceDeleteResponse, WorkspaceMembersResponse, WorkspaceUpdateResponse } from "./me.ts";
import { AdminAiPricesResponse, AuthSessionResponse, ImportHealthProbeResponse, ImportVaultSyncGetResponse, ImportVaultSyncResponse, NewsCreateResponse, NewsDetailResponse, NewsListResponse, NewsReviewResponse, SceneGenerateResponse, SceneSubmissionCreateResponse, SceneSubmissionsMineResponse, ScreenshotDueResponse, ScreenshotFailureResponse, ScreenshotStatsResponse, ScreenshotUploadResponse, SiteDecisionBatchResponse, SiteDecisionResponse } from "./misc.ts";
import { CategoryImpactResponse, NotificationDeliveryListResponse, NotificationListResponse, NotificationUnreadCountResponse } from "./notifications.ts";
import { BackupRestoreStageResponse, LinkHealthOverviewResponse, LinkHealthVisibilityResponse, MaintenanceActionResult, MaintenanceStatusResponse, SiteAssetUploadResponse, SiteAuditApplyResponse, SiteAuditScanResponse, StorageAssetListResponse, StorageDeleteResponse, StorageWriteResponse } from "./ops.ts";
import { AccountRegisterResponse, OkMessageResponse, OkResponse, PluginAuthorProfileResponse, PluginDisableResponse, PluginFeaturedResponse, PluginInstallResponse, PluginInstallTrendResponse, PluginReviewDeleteResponse, PluginReviewHelpfulResponse, PluginRollbackResponse, PluginStarResponse, PluginUninstallResponse } from "./plugin-lifecycle.ts";
import { InstalledPluginsResponse, PluginListResponse, PluginTapsResponse, PublicPluginTapsResponse } from "./plugin-market.ts";
import { FacetsResponse, PluginDetailResponse, RelatedTagsResponse, RelationsUpdateResponse, ResolveTagResponse, SiteFacetsResponse } from "./public-read.ts";
import { BriefHistoryResponse, BriefTodayResponse, DramaCalendarResponse, DramaCheckStatesResponse, DramaRankingsResponse, HotlistResponse, RankNewResponse, RankTrendingResponse } from "./rank-brief.ts";
import { SceneDetailResponse, SceneListResponse } from "./scene.ts";
import { SearchHistoryPageResponse } from "./search-history.ts";
import { SearchHotwordsResponse, SearchResponse } from "./search.ts";
import { HealthResponse, SiteListResponse, SitePayload } from "./site.ts";
import { ShortlinkCreateResponse, SiteReportCreateResponse, SiteReportReviewResponse, SiteReportsListResponse, SubmissionCreateResponse } from "./submissions.ts";
import { TaxonomyAuditResponse, TaxonomyBatchResponse, TaxonomyProposalMutationResponse } from "./taxonomy-admin.ts";
import { CategoryCountsResponse, CategoryListResponse, CategoryPageResponse, CategoryPayload, TagListResponse } from "./taxonomy.ts";
import { VideoDetailResponse, VideoListResponse } from "./videos.ts";
import { ApiTokenIssueResponse, ApiTokenListResponse, ApiTokenPayload, CategoryMergeResponse, CrawlModerationEvaluateResponse, CrawlModerationGoldClaimResponse, CrawlModerationRunResponse, JobCancelResponse, JobEnqueuedResponse, JobPruneResponse, JobRetryResponse, NotificationReadAllResponse, SiteBatchResponse, SiteBulkResponse, SubmissionFeedbackResponse, SubmissionReviewResponse, TagMutationResponse } from "./write-receipts.ts";
import { SceneFavoritesMutationResponse, SceneSubmissionReviewResponse } from "../contracts/scenes-write.ts";
import { CrawlSourceMutationResponse, CrawlSourceRunResponse } from "../contracts/crawl-sources.ts";
import { PublicPageCreateResponse, PublicPageUpdateResponse } from "../contracts/public-pages.ts";
import { VaultSyncWriteResponse, VaultSyncDeleteResponse, CrdtSyncWriteResponse } from "../contracts/sync.ts";
import { AdminAiConfigMutationResponse } from "../contracts/ai-admin.ts";
import { CrawlCandidateReviewResponse, CrawlGoldCaseCreateResponse, CrawlGoldAnnotationResponse, CrawlGoldAdjudicateResponse, CrawlModerationPolicyResponse, CrawlProbePreviewResponse, CrawlHealthSummaryResponse, MeCrawlConfigsResponse, MeCrawlRunResponse } from "../contracts/crawl-ops.ts";
import { PluginSeedSyncResponse, AdminPluginReviewModerateResponse, PluginReviewUpsertResponse, PluginReviewReplyResponse, PluginReviewReportResponse, PluginReportResponse, PluginTapCreateResponse, PluginTapSyncResponse, PluginUrlHealthJobEnqueueResponse, PluginUrlHealthJobCancelResponse, PluginUrlHealthJobRetryResponse } from "../contracts/plugins-write.ts";
import { UserAiConfigMutationResponse, UserAiChatResponse, AiChatResponse, AiFindResponse, VideoBiliSummaryResponse, RetentionPreviewResponse } from "../contracts/ai-interactive.ts";

/* ------------------------------------------------------------------ *
 * 绑定表
 * ------------------------------------------------------------------ */

export interface ResponseSchemaBinding {
  /**
   * 响应体契约。`noContent: true` 的绑定没有响应体，此字段可省略——
   * 204 端点若硬塞一个 `{ok:true}` schema，文档会说谎（客户端会尝试解析空 body）。
   */
  schema?: z.ZodTypeAny;
  /**
   * OpenAPI components.schemas 里的组件名。
   * 显式命名（而不是从路由派生）是为了让生成的客户端类型可直接引用。
   */
  name: string;
  /**
   * 成功状态码，默认 "200"。
   * 写路由常以 201 表示「已创建」，收藏创建还会在幂等命中时回 200——
   * 声明多个状态码时 OpenAPI 里每个都指向同一份组件。
   */
  status?: string | string[];
  /** true = 成功响应无 body（204）。与 schema 互斥。 */
  noContent?: true;
}

/* ------------------------------------------------------------------ *
 * 统一错误包络（P2-2）
 * ------------------------------------------------------------------ */

/**
 * 错误响应契约。
 *
 * 兼容口径：`error` 仍是字符串（B1 后为机器码，与 `code` 同值）——前端与 BFF 里大量
 * `data.error || "..."` 在直接读它。一次改成嵌套对象会让所有存量调用方拿到 `[object Object]`，
 * 所以新增字段并列扩展：
 *   - `code`：稳定错误码（客户端按它分支，而不是匹配中文文案）
 *   - `requestId`：Fastify 请求 id，报障时把它交给运维即可定位日志
 *   - `details`：校验 issue 等结构化细节（旧路由里的 `detail` 已统一为 `details`）
 *   - `retryable`：明确「重试是否有意义」，避免客户端对所有 5xx 盲目重试
 *
 * looseObject 是因为历史路由会附带 `siteId` / `existingSiteId` 这类上下文；
 * 它们不是统一契约的一部分，但也不该让文档与实现互相否认。
 */
export const ErrorResponse = z.looseObject({
  error: z.string().describe("机器码（与 code 同值；兼容字段：存量客户端直接读这个字符串）"),
  code: z.string().optional().describe("稳定错误码（如 INVALID_ARGUMENT / NOT_FOUND / INTERNAL_ERROR）"),
  message: z.string().optional().describe("给人看的文案（新客户端优先读它；error 现为机器码）"),
  requestId: z.string().optional().describe("请求 id，用于在日志中定位同一次失败"),
  details: z.unknown().optional().describe("结构化细节（字段校验 issues 等）"),
  retryable: z.boolean().optional().describe("是否值得重试（false 时客户端不应自动重试）"),
});

/** GET /api/admin/ai/prices：模型单价簿 + 旧版单一价回落值 */

export const RESPONSE_SCHEMA_BINDINGS: Record<string, ResponseSchemaBinding> = {
  "GET /api/auth-nh/session": { schema: AuthSessionResponse, name: "AuthSessionResponse" },
  "GET /api/health": { schema: HealthResponse, name: "HealthResponse" },
  // 会话治理读取（ADR-0012 P2）：Web 侧网关拿治理字段做管理员判定与防串号
  "GET /api/search": { schema: SearchResponse, name: "SearchResponse" },
  // POST 与 GET 共用同一处理器，必须共用同一份契约，否则两边会各自漂移
  "POST /api/search": { schema: SearchResponse, name: "SearchResponse" },
  // 搜索框热词：/search 空态「大家都在搜」chips 的数据源（只读公开端点）
  "GET /api/search/hotwords": { schema: SearchHotwordsResponse, name: "SearchHotwordsResponse" },
  "GET /api/sites": { schema: SiteListResponse, name: "SiteListResponse" },
  "GET /api/categories": { schema: CategoryListResponse, name: "CategoryListResponse" },
  "GET /api/categories/page": { schema: CategoryPageResponse, name: "CategoryPageResponse" },
  "GET /api/categories/counts": { schema: CategoryCountsResponse, name: "CategoryCountsResponse" },
  "GET /api/tags": { schema: TagListResponse, name: "TagListResponse" },
  "GET /api/rank/trending": { schema: RankTrendingResponse, name: "RankTrendingResponse" },
  "GET /api/rank/new": { schema: RankNewResponse, name: "RankNewResponse" },
  // 场景包落地页取数：列表是索引页数据源、详情是 /scenes/{id} 的数据源
  "GET /api/scenes": { schema: SceneListResponse, name: "SceneListResponse" },
  "GET /api/scenes/{id}": { schema: SceneDetailResponse, name: "SceneDetailResponse" },
  // 场景 P2 增长三件套（main 67fd4f2 新增）：生成/投稿/我的投稿
  "POST /api/scenes/generate": { schema: SceneGenerateResponse, name: "SceneGenerateResponse" },
  "POST /api/scenes/submissions": { schema: SceneSubmissionCreateResponse, name: "SceneSubmissionCreateResponse" },
  "GET /api/scenes/submissions/mine": { schema: SceneSubmissionsMineResponse, name: "SceneSubmissionsMineResponse" },
  // 全网热榜缓存与每日简报：/brief 页与首页简报模块的数据源
  "GET /api/hotlist": { schema: HotlistResponse, name: "HotlistResponse" },
  "GET /api/brief/today": { schema: BriefTodayResponse, name: "BriefTodayResponse" },
  "GET /api/brief/history": { schema: BriefHistoryResponse, name: "BriefHistoryResponse" },
  // 短剧开播日历：/drama 页“开播日历”区块的数据源（快照只读）
  "GET /api/drama/calendar": { schema: DramaCalendarResponse, name: "DramaCalendarResponse" },
  // 短剧真榜单：/drama 页“三榜”区块的数据源（快照只读）
  "GET /api/drama/rankings": { schema: DramaRankingsResponse, name: "DramaRankingsResponse" },
  "GET /api/plugins": { schema: PluginListResponse, name: "PluginListResponse" },
  "GET /api/plugins/installed": { schema: InstalledPluginsResponse, name: "InstalledPluginsResponse" },
  // 单插件安装趋势（D 批）：真实安装记录按天聚合
  "GET /api/plugins/{slug}/trend": { schema: PluginInstallTrendResponse, name: "PluginInstallTrendResponse" },
  "GET /api/plugins/taps": { schema: PluginTapsResponse, name: "PluginTapsResponse" },
  "GET /api/plugins/taps/public": { schema: PublicPluginTapsResponse, name: "PublicPluginTapsResponse" },
  // 单站详情与列表共用同一份站点形状（路由直接返回站点对象，没有外壳）
  "GET /api/sites/{id}": { schema: SitePayload, name: "SitePayload" },
  "GET /api/search-history": { schema: SearchHistoryPageResponse, name: "SearchHistoryPageResponse" },
  "GET /api/me": { schema: MeOverviewResponse, name: "MeOverviewResponse" },
  "GET /api/me/safety": { schema: MeSafetyResponse, name: "MeSafetyResponse" },
  "GET /api/me/drama-check-states": { schema: DramaCheckStatesResponse, name: "DramaCheckStatesResponse" },
  "GET /api/favorites": { schema: FavoritesListResponse, name: "FavoritesListResponse" },
  // 问问我的收藏前置状态：POST /api/ask 是 SSE 流式（见未绑定清单），只绑这个只读端点
  "GET /api/ask/status": { schema: AskStatusResponse, name: "AskStatusResponse" },
  // 跨站对照：2–4 个已收藏站点的六维对照（Batch 4 Phase 1）
  "GET /api/compare": { schema: CompareResponse, name: "CompareResponse" },
  // 对照快照与分享（Batch 4 Phase 2 P2-3/P2-4）：新建 201，上下线/删除 200
  "POST /api/compare/snapshots": {
    schema: ComparisonSnapshotCreateResponse,
    name: "ComparisonSnapshotCreateResponse",
    status: "201",
  },
  "POST /api/compare/snapshots/{id}/publish": {
    schema: ComparisonSharePublishResponse,
    name: "ComparisonSharePublishResponse",
    status: "201",
  },
  "PATCH /api/compare/shares/{slug}": {
    schema: ComparisonShareUpdateResponse,
    name: "ComparisonShareUpdateResponse",
  },
  "DELETE /api/compare/shares/{slug}": { schema: OkResponse, name: "OkResponse" },
  // 站点截图采集（U-5）：上传/失败登记/清除三条写 + 到期清单与统计两条管理读
  "POST /api/admin/sites/{id}/screenshot": { schema: ScreenshotUploadResponse, name: "ScreenshotUploadResponse" },
  "POST /api/admin/sites/{id}/screenshot/failure": { schema: ScreenshotFailureResponse, name: "ScreenshotFailureResponse" },
  "DELETE /api/admin/sites/{id}/screenshot": { schema: OkResponse, name: "OkResponse" },
  "GET /api/admin/screenshots/due": { schema: ScreenshotDueResponse, name: "ScreenshotDueResponse" },
  "GET /api/admin/screenshots/stats": { schema: ScreenshotStatsResponse, name: "ScreenshotStatsResponse" },
  // 站点价格与刷新验证（Batch 4 Phase 2 P2-2/P2-1）：verify 的 202 与 200 同形
  "POST /api/sites/{id}/price": { schema: SitePriceUpsertResponse, name: "SitePriceUpsertResponse" },
  "DELETE /api/sites/{id}/price": { schema: SitePriceDeleteResponse, name: "SitePriceDeleteResponse" },
  "POST /api/sites/{id}/price/scrape": { schema: PriceScrapeResponse, name: "PriceScrapeResponse" },
  "POST /api/sites/{id}/verify": {
    schema: SiteVerifyResponse,
    name: "SiteVerifyResponse",
    status: ["200", "202"],
  },
  // 对照快照/分享的读端（Batch 4 Phase 2 P2-3/P2-4）与验证轮询（P2-1）
  "GET /api/compare/snapshots": {
    schema: ComparisonSnapshotListResponse,
    name: "ComparisonSnapshotListResponse",
  },
  "GET /api/compare/snapshots/{id}/diff": {
    schema: ComparisonSnapshotDiffResponse,
    name: "ComparisonSnapshotDiffResponse",
  },
  "GET /api/compare/shares/{slug}": {
    schema: ComparisonShareReadResponse,
    name: "ComparisonShareReadResponse",
  },
  "GET /api/sites/{id}/verify": {
    schema: SiteVerifyStatusResponse,
    name: "SiteVerifyStatusResponse",
  },
  "GET /api/collections": { schema: CollectionListResponse, name: "CollectionListResponse" },
  "GET /api/collections/{slug}": { schema: CollectionDetailResponse, name: "CollectionDetailResponse" },
  // 通知中心：用户面与管理端共用分页壳（管理端多一个收件人维度，形状一致）
  "GET /api/me/notifications": { schema: NotificationListResponse, name: "NotificationListResponse" },
  "GET /api/admin/notifications": { schema: NotificationListResponse, name: "NotificationListResponse" },
  "GET /api/me/notifications/unread-count": {
    schema: NotificationUnreadCountResponse,
    name: "NotificationUnreadCountResponse",
  },
  "GET /api/admin/ai/prices": { schema: AdminAiPricesResponse, name: "AdminAiPricesResponse" },
  "GET /api/admin/notifications/deliveries": {
    schema: NotificationDeliveryListResponse,
    name: "NotificationDeliveryListResponse",
  },
  "GET /api/categories/{id}/impact": { schema: CategoryImpactResponse, name: "CategoryImpactResponse" },
  "GET /api/categories/{id}": { schema: CategoryPayload, name: "CategoryPayload" },
  "GET /api/categories/by-slug/{slug}": { schema: CategoryPayload, name: "CategoryPayload" },
  "GET /api/tags/resolve": { schema: ResolveTagResponse, name: "ResolveTagResponse" },
  "GET /api/facets": { schema: FacetsResponse, name: "FacetsResponse" },
  "GET /api/sites/{id}/facets": { schema: SiteFacetsResponse, name: "SiteFacetsResponse" },
  // 详情页决策数据：五件套 + 热度信号，null 均为无数据明说
  "GET /api/sites/{id}/decision": { schema: SiteDecisionResponse, name: "SiteDecisionResponse" },
  // 批量卡片信号：首页/分类卡回填，口径与单站 decision 一致
  "POST /api/sites/decision-batch": { schema: SiteDecisionBatchResponse, name: "SiteDecisionBatchResponse" },
  // 详情页相似推荐：与站点列表同形（直接返回站点数组，没有外壳）
  "GET /api/sites/{id}/similar": { schema: SiteListResponse, name: "SiteListResponse" },
  "GET /api/tags/{id}/related": { schema: RelatedTagsResponse, name: "RelatedTagsResponse" },
  "GET /api/plugins/{slug}": { schema: PluginDetailResponse, name: "PluginDetailResponse" },
  // 视频库只读查询：列表/详情共用条目形状，来源字段由服务端如实标注
  "GET /api/videos": { schema: VideoListResponse, name: "VideoListResponse" },
  "GET /api/videos/{id}": { schema: VideoDetailResponse, name: "VideoDetailResponse" },

  /* 写侧：创建返回 201，更新/删除返回 200；收藏创建在幂等命中时回 200 */
  "POST /api/sites": { schema: SitePayload, name: "SitePayload", status: "201" },
  "PATCH /api/sites/{id}": { schema: SitePayload, name: "SitePayload" },
  "POST /api/plugins/{slug}/install": { schema: PluginInstallResponse, name: "PluginInstallResponse" },
  "POST /api/plugins/{slug}/uninstall": { schema: PluginUninstallResponse, name: "PluginUninstallResponse" },
  "DELETE /api/plugins/{slug}/install": { schema: PluginUninstallResponse, name: "PluginUninstallResponse" },
  "POST /api/plugins/{slug}/star": { schema: PluginStarResponse, name: "PluginStarResponse" },
  // 禁用/启用（D 批）：与 install/uninstall 同口径的用户域写面，扁平回执
  "POST /api/plugins/{slug}/disable": { schema: PluginDisableResponse, name: "PluginDisableResponse" },
  "POST /api/plugins/{slug}/enable": { schema: PluginDisableResponse, name: "PluginDisableResponse" },
  // 真实回滚（B-1）：安装回执 + 回滚三元组
  "POST /api/plugins/{slug}/rollback": { schema: PluginRollbackResponse, name: "PluginRollbackResponse" },
  // 作者档案写入（D 批）：{ ok: true, profile }
  "POST /api/plugins/author/profile": { schema: PluginAuthorProfileResponse, name: "PluginAuthorProfileResponse" },
  // 管理员删评价（B-3）：硬删除，review 是删除前的快照
  "DELETE /api/plugins/{slug}/reviews/{id}": { schema: PluginReviewDeleteResponse, name: "PluginReviewDeleteResponse" },
  // 评价「有用」投票切换（P2-3）：一人一票，再点撤回
  "POST /api/plugins/{slug}/reviews/{id}/helpful": { schema: PluginReviewHelpfulResponse, name: "PluginReviewHelpfulResponse" },
  "POST /api/favorites": { schema: FavoriteCreateResponse, name: "FavoriteCreateResponse", status: ["200", "201"] },
  "PATCH /api/favorites/{siteId}": { schema: FavoriteUpdateResponse, name: "FavoriteUpdateResponse" },
  "DELETE /api/favorites/{siteId}": { schema: FavoriteSiteRemovalResponse, name: "FavoriteSiteRemovalResponse" },
  "DELETE /api/favorites": { schema: FavoriteRemovalResponse, name: "FavoriteRemovalResponse" },
  "POST /api/favorites/folders": { schema: FavoriteFolderPayload, name: "FavoriteFolderPayload", status: ["200", "201"] },
  "PATCH /api/favorites/folders/{id}": { schema: FavoriteFolderUpdateResponse, name: "FavoriteFolderUpdateResponse" },
  "DELETE /api/favorites/folders/{id}": { schema: OkResponse, name: "OkResponse" },
  "POST /api/collections": { schema: CollectionPayload, name: "CollectionPayload", status: "201" },
  "PATCH /api/collections/{id}": { schema: CollectionPayload, name: "CollectionPayload" },
  "DELETE /api/collections/{id}": { schema: CollectionDeleteResponse, name: "CollectionDeleteResponse" },
  "POST /api/collections/{id}/items": { schema: CollectionItemMutationResponse, name: "CollectionItemMutationResponse" },
  "PATCH /api/collections/{id}/items/{siteId}": { schema: CollectionItemMutationResponse, name: "CollectionItemMutationResponse" },
  "DELETE /api/collections/{id}/items/{siteId}": { schema: CollectionItemMutationResponse, name: "CollectionItemMutationResponse" },

  /* 站点/回收站写路由 */
  "DELETE /api/sites/{id}": { name: "NoContent", status: "204", noContent: true },
  "POST /api/sites/bulk": { schema: SiteBulkResponse, name: "SiteBulkResponse" },
  "POST /api/sites/batch": { schema: SiteBatchResponse, name: "SiteBatchResponse", status: "201" },
  "POST /api/trash/{id}/restore": { schema: SitePayload, name: "SitePayload" },
  "DELETE /api/trash/{id}": { name: "NoContent", status: "204", noContent: true },

  /* 类目/标签写路由 */
  "POST /api/categories": { schema: CategoryPayload, name: "CategoryPayload", status: "201" },
  "PATCH /api/categories/{id}": { schema: CategoryPayload, name: "CategoryPayload" },
  "POST /api/categories/{id}/move": { schema: CategoryPayload, name: "CategoryPayload" },
  "POST /api/categories/merge": { schema: CategoryMergeResponse, name: "CategoryMergeResponse" },
  "DELETE /api/categories/{id}": { name: "NoContent", status: "204", noContent: true },
  "PATCH /api/tags/{id}": { schema: OkResponse, name: "OkResponse" },
  "DELETE /api/tags/{id}": { schema: TagMutationResponse, name: "TagMutationResponse" },
  "POST /api/tags/merge": { schema: TagMutationResponse, name: "TagMutationResponse" },
  "POST /api/tags/{id}/aliases": { schema: TagMutationResponse, name: "TagMutationResponse" },
  "DELETE /api/tags/{id}/aliases/{alias}": { schema: OkResponse, name: "OkResponse" },
  "PUT /api/sites/{id}/facets": { schema: SiteFacetsResponse, name: "SiteFacetsResponse" },
  "PUT /api/sites/{id}/relations": { schema: RelationsUpdateResponse, name: "RelationsUpdateResponse" },

  /* 类目/标签治理 */
  "POST /api/taxonomy/audit": { schema: TaxonomyAuditResponse, name: "TaxonomyAuditResponse" },
  "POST /api/taxonomy/proposals/{id}/apply": {
    schema: TaxonomyProposalMutationResponse,
    name: "TaxonomyProposalMutationResponse",
  },
  "POST /api/taxonomy/proposals/{id}/dismiss": {
    schema: TaxonomyProposalMutationResponse,
    name: "TaxonomyProposalMutationResponse",
  },
  "POST /api/taxonomy/proposals/batch": { schema: TaxonomyBatchResponse, name: "TaxonomyBatchResponse" },

  /* 采集审核（P1-2 线B）：金标领取、离线评测与 shadow 审核入队 */
  "POST /api/admin/crawl/moderation-gold-cases/{id}/claim": {
    schema: CrawlModerationGoldClaimResponse,
    name: "CrawlModerationGoldClaimResponse",
  },
  "POST /api/admin/crawl/moderation-evaluate": {
    schema: CrawlModerationEvaluateResponse,
    name: "CrawlModerationEvaluateResponse",
  },
  "POST /api/admin/crawl/moderation-run": {
    schema: CrawlModerationRunResponse,
    name: "CrawlModerationRunResponse",
    status: "202",
  },

  /* 任务队列 */
  "POST /api/jobs": { schema: JobEnqueuedResponse, name: "JobEnqueuedResponse", status: "201" },
  "POST /api/jobs/{id}/cancel": { schema: JobCancelResponse, name: "JobCancelResponse" },
  "POST /api/jobs/{id}/retry": { schema: JobRetryResponse, name: "JobRetryResponse" },
  "POST /api/jobs/prune": { schema: JobPruneResponse, name: "JobPruneResponse" },

  /* API 凭据 */
  "GET /api/tokens": { schema: ApiTokenListResponse, name: "ApiTokenListResponse" },
  "POST /api/tokens": { schema: ApiTokenIssueResponse, name: "ApiTokenIssueResponse", status: "201" },
  "PATCH /api/tokens/{id}": { schema: ApiTokenPayload, name: "ApiTokenPayload" },
  "POST /api/tokens/{id}/rotate": { schema: ApiTokenIssueResponse, name: "ApiTokenIssueResponse" },
  "POST /api/tokens/{id}/revoke": { schema: ApiTokenPayload, name: "ApiTokenPayload" },
  "DELETE /api/tokens/{id}": { name: "NoContent", status: "204", noContent: true },

  /* 审核与通知 */
  "POST /api/submissions": { schema: SubmissionCreateResponse, name: "SubmissionCreateResponse", status: "201" },
  "PATCH /api/submissions/{number}": { schema: SubmissionReviewResponse, name: "SubmissionReviewResponse" },
  "GET /api/submissions/feedback": { schema: SubmissionFeedbackResponse, name: "SubmissionFeedbackResponse" },
  /* 站点纠错上报与复核（升级第 10 条） */
  "POST /api/sites/{id}/reports": { schema: SiteReportCreateResponse, name: "SiteReportCreateResponse", status: "201" },
  "GET /api/admin/site-reports": { schema: SiteReportsListResponse, name: "SiteReportsListResponse" },
  "PATCH /api/admin/site-reports/{id}": { schema: SiteReportReviewResponse, name: "SiteReportReviewResponse" },
  "POST /api/admin/notifications/read-all": {
    schema: NotificationReadAllResponse,
    name: "NotificationReadAllResponse",
  },
  "POST /api/me/notifications/read-all": {
    schema: NotificationReadAllResponse,
    name: "NotificationReadAllResponse",
  },
  "POST /api/me/notifications/{id}/read": {
    schema: NotificationReadAllResponse,
    name: "NotificationReadAllResponse",
  },

  /* 插件市场公开写路由 */
  "DELETE /api/plugins/{slug}/star": { schema: PluginStarResponse, name: "PluginStarResponse" },
  "PATCH /api/plugins/{slug}/featured": { schema: PluginFeaturedResponse, name: "PluginFeaturedResponse" },
  "POST /api/shortlinks": { schema: ShortlinkCreateResponse, name: "ShortlinkCreateResponse" },

  /* 运维/存储管理面 */
  "GET /api/admin/maintenance/status": { schema: MaintenanceStatusResponse, name: "MaintenanceStatusResponse" },
  "GET /api/admin/link-health": { schema: LinkHealthOverviewResponse, name: "LinkHealthOverviewResponse" },
  "POST /api/admin/link-health/visibility": { schema: LinkHealthVisibilityResponse, name: "LinkHealthVisibilityResponse" },
  "POST /api/admin/maintenance/checkpoint": { schema: MaintenanceActionResult, name: "MaintenanceActionResult" },
  "POST /api/admin/maintenance/optimize": { schema: MaintenanceActionResult, name: "MaintenanceActionResult" },
  "POST /api/admin/maintenance/vacuum": { schema: MaintenanceActionResult, name: "MaintenanceActionResult" },
  "POST /api/admin/maintenance/backups/restore": { schema: BackupRestoreStageResponse, name: "BackupRestoreStageResponse" },
  "GET /api/storage/list": { schema: StorageAssetListResponse, name: "StorageAssetListResponse" },
  "PUT /api/storage": { schema: StorageWriteResponse, name: "StorageWriteResponse" },
  "DELETE /api/storage": { schema: StorageDeleteResponse, name: "StorageDeleteResponse" },
  "POST /api/site/asset": { schema: SiteAssetUploadResponse, name: "SiteAssetUploadResponse" },
  "POST /api/admin/audit/scan": { schema: SiteAuditScanResponse, name: "SiteAuditScanResponse" },
  "POST /api/admin/audit/apply": { schema: SiteAuditApplyResponse, name: "SiteAuditApplyResponse" },
  "DELETE /api/admin/client-errors": { schema: OkResponse, name: "OkResponse" },

  /* 用户域写路由（设置/资料/令牌/会话/数据主权） */
  "PATCH /api/me/settings": { schema: MeSettingsResponse, name: "MeSettingsResponse" },
  "PATCH /api/me/profile": { schema: MeProfileUpdateResponse, name: "MeProfileUpdateResponse" },
  "POST /api/me/tokens": { schema: MeTokenCreateResponse, name: "MeTokenCreateResponse" },
  "DELETE /api/me/tokens/{id}": { schema: OkResponse, name: "OkResponse" },
  "DELETE /api/me/sessions/{id}": { schema: OkResponse, name: "OkResponse" },
  "POST /api/me/sessions/check": { schema: MeSessionCheckResponse, name: "MeSessionCheckResponse" },
  "POST /api/me/diagnostics": { schema: MeDiagnosticsResponse, name: "MeDiagnosticsResponse" },
  "POST /api/me/prune": { schema: MePruneResponse, name: "MePruneResponse" },
  "DELETE /api/me": { schema: MeDeleteResponse, name: "MeDeleteResponse" },
  "POST /api/me/merge": { schema: MeMergeResponse, name: "MeMergeResponse" },
  "POST /api/me/favorites/sync": { schema: MeFavoritesSyncResponse, name: "MeFavoritesSyncResponse" },
  /* 收藏回收站：墓碑即回收站（恢复 = add 复活，彻底删除 = 物理删行） */
  "GET /api/me/favorites/trash": { schema: MeFavoriteTrashListResponse, name: "MeFavoriteTrashListResponse" },
  "POST /api/me/favorites/trash/{siteId}/restore": {
    schema: MeFavoriteTrashRestoreResponse,
    name: "MeFavoriteTrashRestoreResponse",
  },
  "POST /api/me/favorites/trash/restore-batch": {
    schema: MeFavoriteTrashRestoreBatchResponse,
    name: "MeFavoriteTrashRestoreBatchResponse",
  },
  "DELETE /api/me/favorites/trash/{siteId}": {
    schema: MeFavoriteTrashPurgeResponse,
    name: "MeFavoriteTrashPurgeResponse",
  },
  "DELETE /api/me/favorites/trash": { schema: MeFavoriteTrashClearResponse, name: "MeFavoriteTrashClearResponse" },
  "POST /api/me/watchlist/sync": { schema: MeWatchlistSyncResponse, name: "MeWatchlistSyncResponse" },
  "POST /api/me/exams/sync": { schema: MeExamsSyncResponse, name: "MeExamsSyncResponse" },
  "GET /api/me/custom-sites": { schema: MeCustomSitesListResponse, name: "MeCustomSitesListResponse" },
  "POST /api/me/custom-sites": { schema: MeCustomSiteItemResponse, name: "MeCustomSiteItemResponse" },
  "PATCH /api/me/custom-sites/{id}": { schema: MeCustomSiteItemResponse, name: "MeCustomSiteItemResponse" },
  "DELETE /api/me/custom-sites/{id}": { schema: MeCustomSiteDeleteResponse, name: "MeCustomSiteDeleteResponse" },
  "POST /api/me/custom-sites/reorder": { schema: MeCustomSitesReorderResponse, name: "MeCustomSitesReorderResponse" },
  "GET /api/me/wanted": { schema: MeWantedSearchesListResponse, name: "MeWantedSearchesListResponse" },
  "POST /api/me/wanted": { schema: MeWantedSearchItemResponse, name: "MeWantedSearchItemResponse" },
  "DELETE /api/me/wanted/{id}": { schema: MeWantedSearchDeleteResponse, name: "MeWantedSearchDeleteResponse" },
  "POST /api/me/import": { schema: MeImportResponse, name: "MeImportResponse" },
  "POST /api/import/health-probe": { schema: ImportHealthProbeResponse, name: "ImportHealthProbeResponse" },
  "DELETE /api/profile": { schema: ProfileResetResponse, name: "ProfileResetResponse" },
  "DELETE /api/profile/signals/{kind}": {
    schema: ProfileSignalClearResponse,
    name: "ProfileSignalClearResponse",
  },
  "DELETE /api/search-history/{id}": { schema: OkResponse, name: "OkResponse" },
  "DELETE /api/search-history": { schema: OkResponse, name: "OkResponse" },
  "POST /api/search-history": { schema: SearchHistoryRecordResponse, name: "SearchHistoryRecordResponse" },
  "POST /api/search-history/batch-delete": {
    schema: SearchHistoryBatchDeleteResponse,
    name: "SearchHistoryBatchDeleteResponse",
  },
  "POST /api/users/sync": { schema: OauthUserSyncResponse, name: "OauthUserSyncResponse" },

  /* 公开遥测写路由：204 无响应体也算「已绑定」 */
  "POST /api/events": { schema: OkResponse, name: "OkResponse" },
  "POST /api/vitals": { name: "NoContent", status: "204", noContent: true },
  "POST /api/errors": { name: "NoContent", status: "204", noContent: true },

  /* 团队空间（名册写回执） */
  "POST /api/workspaces": { schema: WorkspaceCreateResponse, name: "WorkspaceCreateResponse", status: "201" },
  "PATCH /api/workspaces/{id}": { schema: WorkspaceUpdateResponse, name: "WorkspaceUpdateResponse" },
  "DELETE /api/workspaces/{id}": { schema: WorkspaceDeleteResponse, name: "WorkspaceDeleteResponse" },
  "POST /api/workspaces/{id}/members": {
    schema: WorkspaceMembersResponse,
    name: "WorkspaceMembersResponse",
  },
  "DELETE /api/workspaces/{id}/members/{userId}": {
    schema: WorkspaceMembersResponse,
    name: "WorkspaceMembersResponse",
  },
  "POST /api/speculation/rules": { schema: SpeculationRulesResponse, name: "SpeculationRulesResponse" },
  /* 账号生命周期（注册/验证/登录/找回/重置） */
  "POST /api/account/register": { schema: AccountRegisterResponse, name: "AccountRegisterResponse", status: "201" },
  "POST /api/account/verify-email": { schema: OkMessageResponse, name: "OkMessageResponse" },
  "POST /api/account/resend-verification": { schema: OkMessageResponse, name: "OkMessageResponse" },
  "POST /api/account/forgot-password": { schema: OkMessageResponse, name: "OkMessageResponse" },
  "POST /api/account/reset-password": { schema: OkMessageResponse, name: "OkMessageResponse" },
  // 导入 E2EE 加密信封同步（commit 6 Step 4）：成功回执固定四字段
  "POST /api/vault/import-sync": { schema: ImportVaultSyncResponse, name: "ImportVaultSyncResponse" },
  "GET /api/vault/import-sync": { schema: ImportVaultSyncGetResponse, name: "ImportVaultSyncGetResponse" },
  /* 快讯栏目（W355） */
  "GET /api/news": { schema: NewsListResponse, name: "NewsListResponse" },
  "GET /api/news/{id}": { schema: NewsDetailResponse, name: "NewsDetailResponse" },
  "POST /api/news": { schema: NewsCreateResponse, name: "NewsCreateResponse", status: "201" },
  "POST /api/admin/news/{id}/review": { schema: NewsReviewResponse, name: "NewsReviewResponse" },
  "POST /api/me/scene-favorites": { schema: SceneFavoritesMutationResponse, name: "SceneFavoritesMutationResponse", status: "201" },
  "DELETE /api/me/scene-favorites/{sceneId}": { schema: SceneFavoritesMutationResponse, name: "SceneFavoritesMutationResponse" },
  "PATCH /api/admin/scene-submissions/{id}": { schema: SceneSubmissionReviewResponse, name: "SceneSubmissionReviewResponse" },
  "POST /api/admin/crawl-sources": { schema: CrawlSourceMutationResponse, name: "CrawlSourceMutationResponse" },
  "PATCH /api/admin/crawl-sources/{id}": { schema: CrawlSourceMutationResponse, name: "CrawlSourceMutationResponse" },
  "POST /api/admin/crawl-sources/{id}/run": { schema: CrawlSourceRunResponse, name: "CrawlSourceRunResponse" },
  "POST /api/public-pages": { schema: PublicPageCreateResponse, name: "PublicPageCreateResponse", status: "201" },
  "PATCH /api/public-pages/{slug}": { schema: PublicPageUpdateResponse, name: "PublicPageUpdateResponse" },
  "PUT /api/vault/sync": { schema: VaultSyncWriteResponse, name: "VaultSyncWriteResponse" },
  "DELETE /api/vault/sync": { schema: VaultSyncDeleteResponse, name: "VaultSyncDeleteResponse" },
  "POST /api/crdt/sync": { schema: CrdtSyncWriteResponse, name: "CrdtSyncWriteResponse" },
  "PUT /api/admin/ai/config": { schema: AdminAiConfigMutationResponse, name: "AdminAiConfigMutationResponse" },
  "POST /api/admin/ai/config/reset": { schema: AdminAiConfigMutationResponse, name: "AdminAiConfigMutationResponse" },
  "POST /api/admin/ai/config/rotate-key": { schema: AdminAiConfigMutationResponse, name: "AdminAiConfigMutationResponse" },
  "POST /api/admin/crawl/candidates/{id}/review": { schema: CrawlCandidateReviewResponse, name: "CrawlCandidateReviewResponse" },
  "POST /api/admin/crawl/moderation-gold-cases": { schema: CrawlGoldCaseCreateResponse, name: "CrawlGoldCaseCreateResponse", status: "201" },
  "POST /api/admin/crawl/moderation-gold-cases/{id}/annotations": { schema: CrawlGoldAnnotationResponse, name: "CrawlGoldAnnotationResponse" },
  "POST /api/admin/crawl/moderation-gold-cases/{id}/adjudicate": { schema: CrawlGoldAdjudicateResponse, name: "CrawlGoldAdjudicateResponse" },
  "PUT /api/admin/crawl-moderation/policy": { schema: CrawlModerationPolicyResponse, name: "CrawlModerationPolicyResponse" },
  "POST /api/admin/crawl/probe-preview": { schema: CrawlProbePreviewResponse, name: "CrawlProbePreviewResponse" },
  "GET /api/admin/crawl/health-summary": { schema: CrawlHealthSummaryResponse, name: "CrawlHealthSummaryResponse" },
  "GET /api/me/crawl-configs": { schema: MeCrawlConfigsResponse, name: "MeCrawlConfigsResponse" },
  "POST /api/me/crawl-configs": { schema: MeCrawlConfigsResponse, name: "MeCrawlConfigsResponse" },
  "POST /api/me/crawl/run": { schema: MeCrawlRunResponse, name: "MeCrawlRunResponse" },
  "POST /api/me/crawl/probe": { schema: CrawlProbePreviewResponse, name: "CrawlProbePreviewResponse" },
  "POST /api/admin/plugins/seed-sync": { schema: PluginSeedSyncResponse, name: "PluginSeedSyncResponse" },
  "PATCH /api/admin/plugin-reviews/{id}": { schema: AdminPluginReviewModerateResponse, name: "AdminPluginReviewModerateResponse" },
  "POST /api/plugins/{slug}/reviews": { schema: PluginReviewUpsertResponse, name: "PluginReviewUpsertResponse", status: "201" },
  "POST /api/plugins/{slug}/reviews/{id}/reply": { schema: PluginReviewReplyResponse, name: "PluginReviewReplyResponse" },
  "POST /api/plugins/{slug}/reviews/{id}/report": { schema: PluginReviewReportResponse, name: "PluginReviewReportResponse" },
  "POST /api/plugins/{slug}/report": { schema: PluginReportResponse, name: "PluginReportResponse" },
  "POST /api/plugins/taps": { schema: PluginTapCreateResponse, name: "PluginTapCreateResponse" },
  "POST /api/plugins/taps/{id}/sync": { schema: PluginTapSyncResponse, name: "PluginTapSyncResponse" },
  "POST /api/plugins/url-health/jobs": { schema: PluginUrlHealthJobEnqueueResponse, name: "PluginUrlHealthJobEnqueueResponse", status: "202" },
  "POST /api/plugins/url-health/jobs/{id}/cancel": { schema: PluginUrlHealthJobCancelResponse, name: "PluginUrlHealthJobCancelResponse" },
  "POST /api/plugins/url-health/jobs/{id}/retry": { schema: PluginUrlHealthJobRetryResponse, name: "PluginUrlHealthJobRetryResponse" },
  "PUT /api/user/ai/config": { schema: UserAiConfigMutationResponse, name: "UserAiConfigMutationResponse" },
  "DELETE /api/user/ai/config": { schema: UserAiConfigMutationResponse, name: "UserAiConfigMutationResponse" },
  "POST /api/user/ai/chat": { schema: UserAiChatResponse, name: "UserAiChatResponse" },
  "POST /api/ai/chat": { schema: AiChatResponse, name: "AiChatResponse" },
  "POST /api/ai/find": { schema: AiFindResponse, name: "AiFindResponse" },
  "POST /api/videos/bili-summary": { schema: VideoBiliSummaryResponse, name: "VideoBiliSummaryResponse" },
  "POST /api/jobs/retention/preview": { schema: RetentionPreviewResponse, name: "RetentionPreviewResponse" },
};
