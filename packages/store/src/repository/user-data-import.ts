/**
 * 用户数据导入恢复（P1-3 3b）：把导出包逐域恢复到目标身份。
 *
 * 此前导入逻辑散在 /api/me/import 路由里，且只恢复 folders/favorites/
 * searchHistory/settings/pluginStars/pluginReviews 六域——导出包里的
 * pluginInstalls、comparisonSnapshots、sitePrices、workspaces、crdt、
 * llmConfig、profile 被 zod 静默剥离，响应不申报忽略了什么，导出→导入
 * 往返静默丢数据。现在恢复逻辑收口到 store 层（与 exportUserData 对称），
 * 恢复域与 data-inventory.ts 的 import 策略一一对应：
 *  - import=restore 的域逐域恢复，跳过/去重/冲突分别计数；
 *  - import=ignore-declared 的域不恢复，但必须进 ignoredFields 申报
 *    （派生画像、事件聚合、账号行、金库密文、投稿归属等）；
 *  - 互动数据不伪造：评价的作者回复/有用数属他人互动，恢复评价时不带，
 *    申报 pluginReviews.authorReply / pluginReviews.helpfulCount。
 *  - 价格信任不伪造：sitePrices 的 official_scrape 标记无抓取凭证佐证，
 *    导入降级 manual 并申报 sitePrices.sourceType，verifiedAt 不晚于导入时刻。
 *
 * 路由层只做鉴权、zod 校验、版本判别、未知字段申报与审计，恢复语义
 * 全部在这里，store 层往返契约测试与 API 往返测试共用同一实现。
 */
import type { Repository } from "../repository.ts";
import { USER_DATA_DOMAINS } from "../data-inventory.ts";
import { EXPORT_HISTORY_LIMIT, type ExportedLlmConfig } from "./user-data.ts";
import type { UserSettingsPatch } from "./settings.ts";
import type { WatchCadence } from "./records.ts";

/** 单次导入最多恢复的搜索历史条数（逐条写入成本线性；剩余条数申报并给续导起点） */
export const HISTORY_IMPORT_CAP = 200;

export interface ImportFavoriteItem {
  siteId: string;
  folderId?: string | null;
  note?: string | null;
  tags?: string[] | null;
  quickPrefix?: string | null;
  templateUrl?: string | null;
}

export interface ImportPluginInstallItem {
  pluginId?: string;
  slug?: string | null;
  version?: string;
  installedAt?: number;
  removedAt?: number | null;
  disabledAt?: number | null;
  meta?: unknown;
}

export interface ImportWatchItem {
  key: string;
  title?: string;
  platformSiteId?: string;
  platformTitle?: string;
  playUrl?: string;
  icon?: string | null;
  episode?: number;
  priority?: "high" | "normal";
  cadence?: WatchCadence;
  remind?: boolean;
  dismissedOn?: string | null;
  lastProgressAt?: number;
  createdAt?: number;
  updatedAt?: number;
}

/** 导入载荷：导出包的可恢复子集 + 申报用字段（路由 zod 校验后传入） */
export interface UserDataImportPayload {
  /** 导出包里的源身份（workspaces 键改写用） */
  identity?: string;
  favoriteFolders?: Array<{ id?: string; name: string }>;
  favorites?: ImportFavoriteItem[];
  favoritesTruncated?: boolean;
  searchHistory?:
    | { items?: Array<{ query: string; resultCount?: number }>; truncated?: boolean }
    | Array<{ query: string; resultCount?: number }>;
  searchHistoryOffset?: number;
  /** 已由路由 settingsPatchSchema 校验的设置补丁；校验失败时为 null 且 settingsError 非空 */
  settingsPatch?: UserSettingsPatch | null;
  settingsError?: string | null;
  growthSnapshot?: unknown;
  pluginStars?: Array<{ slug: string; starredAt?: number }>;
  pluginReviews?: Array<{
    slug: string;
    rating: number;
    title?: string | null;
    content?: string | null;
    authorReply?: string | null;
    helpfulCount?: number;
  }>;
  pluginInstalls?: ImportPluginInstallItem[];
  pluginReviewHelpfulVotes?: Array<{ reviewId: string; createdAt?: number }>;
  watchEntries?: ImportWatchItem[];
  /** 旧备份兼容：考试关注已整删（2026-12-11），该字段只申报忽略、不恢复 */
  examFollows?: unknown;
  customSites?: Array<{ title: string; url: string; note?: string | null; sortOrder?: number }>;
  wantedSearches?: Array<{
    query: string;
    correctedQuery?: string | null;
    status?: string;
    notifiedSiteId?: string | null;
    notifiedAt?: number | null;
  }>;
  publicPages?: Array<{
    slug: string;
    title: string;
    description?: string | null;
    folderId?: string | null;
    status?: string;
  }>;
  sceneSubmissions?: Array<{
    id: string;
    title: string;
    description?: string | null;
    steps?: string[];
    sceneId?: string | null;
    status?: string;
    xpAwarded?: number;
    createdAt?: number;
  }>;
  sceneFavorites?: Array<{ sceneId: string; createdAt?: number }>;
  comparisonSnapshots?: Array<{ id: string; siteIds?: string[]; items?: unknown; createdAt?: number }>;
  comparisonSnapshotShares?: Array<{
    id?: string;
    snapshotId: string;
    slug: string;
    publishedFields?: string[];
    publishedJson?: unknown;
    status?: string;
    createdAt?: number;
    updatedAt?: number;
  }>;
  sitePrices?: Array<{
    siteId: string;
    amountMinor: number;
    currency: string;
    period: string;
    freeTierLimit?: string | null;
    sourceType: string;
    sourceUrl?: string | null;
    verifiedAt?: number;
    updatedAt?: number;
  }>;
  workspaces?: Array<{ key: string; payload?: string | null; updatedAt?: number }>;
  crdt?: { exists?: boolean; payload?: string | null; updatedAt?: number } | null;
  llmConfig?: ExportedLlmConfig | null;
  pluginAuthorProfile?: {
    displayName?: string | null;
    bio?: string | null;
    avatar?: string | null;
    links?: { homepage?: string; github?: string; x?: string };
    donateUrl?: string | null;
  } | null;
  truncatedDomains?: string[];
  /** 以下字段只用于「未恢复申报」判定，恢复逻辑不读它们的值 */
  profile?: unknown;
  eventsSummary?: unknown;
  user?: unknown;
  vault?: unknown;
  submissionOwners?: unknown;
}

export interface UserDataImportResult {
  foldersImported: number;
  favoritesImported: number;
  favoritesSkipped: number;
  favoritesSkippedMissingSite: number;
  searchesImported: number;
  searchesSkippedDuplicate: number;
  searchesTruncated: number;
  nextHistoryOffset: number | null;
  backupHistoryTruncated: boolean;
  backupFavoritesTruncated: boolean;
  backupTruncatedDomains: string[];
  settingsRestored: boolean;
  settingsError: string | null;
  starsImported: number;
  starsSkippedDuplicate: number;
  starsSkippedMissing: number;
  reviewsImported: number;
  reviewsSkippedMissing: number;
  reviewsSkippedNotInstalled: number;
  reviewsSkippedInvalid: number;
  installsImported: number;
  installsRemovedRestored: number;
  installsSkippedDuplicate: number;
  installsSkippedMissing: number;
  installsSkippedVersion: number;
  votesImported: number;
  votesSkippedDuplicate: number;
  votesSkippedMissing: number;
  votesSkippedSelf: number;
  watchImported: number;
  watchSkipped: number;
  customSitesImported: number;
  customSitesSkippedDuplicate: number;
  customSitesSkippedCap: number;
  wantedSearchesImported: number;
  wantedSearchesSkippedDuplicate: number;
  wantedSearchesSkippedCap: number;
  publicPagesImported: number;
  publicPagesSkippedDuplicate: number;
  publicPagesSkippedSlugTaken: number;
  sceneSubmissionsImported: number;
  sceneSubmissionsSkippedDuplicate: number;
  sceneFavoritesImported: number;
  sceneFavoritesSkippedDuplicate: number;
  snapshotsImported: number;
  snapshotsRebuilt: number;
  snapshotsSkippedDuplicate: number;
  snapshotSharesImported: number;
  snapshotSharesSkippedDuplicate: number;
  snapshotSharesSkippedSlugTaken: number;
  snapshotSharesSkippedMissingSnapshot: number;
  sitePricesImported: number;
  sitePricesSkippedNewer: number;
  sitePricesSkippedMissingSite: number;
  sitePricesSkippedInvalid: number;
  workspacesRestored: number;
  workspacesSkippedNewer: number;
  crdtRestored: boolean;
  crdtSkippedNewer: boolean;
  llmConfigRestored: boolean;
  llmConfigNeedsKey: boolean;
  authorProfileRestored: boolean;
  authorProfileError: string | null;
  /** 备份里存在但未恢复的字段/域（如实申报，绝不静默剥离） */
  ignoredFields: string[];
}

function isNonEmptyPayloadValue(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value as Record<string, unknown>).length > 0;
  return true;
}

/**
 * 把导出包恢复到 identity。幂等：重复导入同一备份不重复造数，
 * 跳过原因分别计数。返回的是「实际恢复了多少 + 忽略了什么」。
 */
export async function importUserData(
  repo: Repository,
  identity: string,
  payload: UserDataImportPayload,
): Promise<UserDataImportResult> {
  const result: UserDataImportResult = {
    foldersImported: 0,
    favoritesImported: 0,
    favoritesSkipped: 0,
    favoritesSkippedMissingSite: 0,
    searchesImported: 0,
    searchesSkippedDuplicate: 0,
    searchesTruncated: 0,
    nextHistoryOffset: null,
    backupHistoryTruncated: false,
    backupFavoritesTruncated: Boolean(payload.favoritesTruncated),
    backupTruncatedDomains: Array.isArray(payload.truncatedDomains) ? payload.truncatedDomains : [],
    settingsRestored: false,
    settingsError: payload.settingsError ?? null,
    starsImported: 0,
    starsSkippedDuplicate: 0,
    starsSkippedMissing: 0,
    reviewsImported: 0,
    reviewsSkippedMissing: 0,
    reviewsSkippedNotInstalled: 0,
    reviewsSkippedInvalid: 0,
    installsImported: 0,
    installsRemovedRestored: 0,
    installsSkippedDuplicate: 0,
    installsSkippedMissing: 0,
    installsSkippedVersion: 0,
    votesImported: 0,
    votesSkippedDuplicate: 0,
    votesSkippedMissing: 0,
    votesSkippedSelf: 0,
    watchImported: 0,
    watchSkipped: 0,
    customSitesImported: 0,
    customSitesSkippedDuplicate: 0,
    customSitesSkippedCap: 0,
    wantedSearchesImported: 0,
    wantedSearchesSkippedDuplicate: 0,
    wantedSearchesSkippedCap: 0,
    publicPagesImported: 0,
    publicPagesSkippedDuplicate: 0,
    publicPagesSkippedSlugTaken: 0,
    sceneSubmissionsImported: 0,
    sceneSubmissionsSkippedDuplicate: 0,
    sceneFavoritesImported: 0,
    sceneFavoritesSkippedDuplicate: 0,
    snapshotsImported: 0,
    snapshotsRebuilt: 0,
    snapshotsSkippedDuplicate: 0,
    snapshotSharesImported: 0,
    snapshotSharesSkippedDuplicate: 0,
    snapshotSharesSkippedSlugTaken: 0,
    snapshotSharesSkippedMissingSnapshot: 0,
    sitePricesImported: 0,
    sitePricesSkippedNewer: 0,
    sitePricesSkippedMissingSite: 0,
    sitePricesSkippedInvalid: 0,
    workspacesRestored: 0,
    workspacesSkippedNewer: 0,
    crdtRestored: false,
    crdtSkippedNewer: false,
    llmConfigRestored: false,
    llmConfigNeedsKey: false,
    authorProfileRestored: false,
    authorProfileError: null,
    ignoredFields: [],
  };

  // 1. 恢复收藏夹（按名称去重并建立旧 folderId -> 新/现存 folderId 映射）
  const existingFolders = await repo.listFavoriteFolders(identity);
  const folderByName = new Map(existingFolders.map((f) => [f.name.trim().toLowerCase(), f.id]));
  const folderIdMap = new Map<string, string>();
  for (const f of existingFolders) folderIdMap.set(f.id, f.id);
  for (const incomingFolder of payload.favoriteFolders ?? []) {
    const key = incomingFolder.name.trim().toLowerCase();
    let targetFolderId = folderByName.get(key);
    if (!targetFolderId) {
      const created = await repo.createFavoriteFolder(identity, incomingFolder.name.trim());
      targetFolderId = created.id;
      folderByName.set(key, targetFolderId);
      result.foldersImported += 1;
    }
    if (incomingFolder.id) folderIdMap.set(incomingFolder.id, targetFolderId);
  }

  // 2. 恢复收藏（仅导入数据库中存在的合法站点 ID，防止悬空外键）
  const incomingFavs = payload.favorites ?? [];
  if (incomingFavs.length > 0) {
    const siteIds = [...new Set(incomingFavs.map((f) => f.siteId))];
    const validSites = await repo.getSitesByIds(siteIds);
    for (const fav of incomingFavs) {
      if (!validSites.has(fav.siteId)) {
        result.favoritesSkipped += 1;
        result.favoritesSkippedMissingSite += 1;
        continue;
      }
      const mappedFolderId = fav.folderId ? (folderIdMap.get(fav.folderId) ?? null) : null;
      const res = await repo.addFavorite({
        userId: identity,
        siteId: fav.siteId,
        folderId: mappedFolderId,
        note: fav.note ?? null,
        tags: fav.tags ?? null,
        quickPrefix: fav.quickPrefix ?? null,
        templateUrl: fav.templateUrl ?? null,
      });
      if (res.existed) result.favoritesSkipped += 1;
      else result.favoritesImported += 1;
    }
  }

  // 3. 恢复搜索历史（跳过已存在的相同搜索词；分批续导窗口语义与原路由一致）
  const rawHistoryList = Array.isArray(payload.searchHistory)
    ? payload.searchHistory
    : (payload.searchHistory?.items ?? []);
  result.backupHistoryTruncated =
    !Array.isArray(payload.searchHistory) && Boolean(payload.searchHistory?.truncated);
  if (rawHistoryList.length > 0) {
    const windowStart = Math.min(payload.searchHistoryOffset ?? 0, rawHistoryList.length);
    const batch = rawHistoryList.slice(windowStart, windowStart + HISTORY_IMPORT_CAP);
    const windowEnd = windowStart + HISTORY_IMPORT_CAP;
    result.searchesTruncated = Math.max(0, rawHistoryList.length - windowEnd);
    const existingHist = await repo.listSearchHistory(identity, EXPORT_HISTORY_LIMIT);
    const existingQueries = new Set(existingHist.map((h) => h.query.trim().toLowerCase()));
    for (const item of batch) {
      const q = item.query.trim();
      if (!q || existingQueries.has(q.toLowerCase())) {
        result.searchesSkippedDuplicate += 1;
        continue;
      }
      await repo.recordSearch(identity, q, Number(item.resultCount ?? 0));
      existingQueries.add(q.toLowerCase());
      result.searchesImported += 1;
    }
    if (result.searchesTruncated > 0) result.nextHistoryOffset = windowEnd;
  }

  // 4. 恢复个人设置（补丁已由路由校验；校验失败的 settingsError 已在结果里）
  if (payload.settingsPatch) {
    await repo.updateUserSettings(identity, payload.settingsPatch);
    result.settingsRestored = true;
  }

  // 5. 恢复插件安装（必须先于评价恢复：评价有「已安装」门禁）。
  //    活跃安装走 installPlugin 全路径（权限/版本/副作用与正常安装一致），
  //    再按导出态回填停用；已卸载记录直写（不触发安装副作用）。
  for (const item of payload.pluginInstalls ?? []) {
    const slug = item.slug?.trim();
    if (!slug) {
      result.installsSkippedMissing += 1;
      continue;
    }
    const plugin = await repo.getPluginBySlug(slug);
    if (!plugin) {
      result.installsSkippedMissing += 1;
      continue;
    }
    const existingInstall = await repo.getPluginInstall(plugin.id, identity);
    if (existingInstall) {
      result.installsSkippedDuplicate += 1;
      continue;
    }
    if (item.removedAt != null) {
      // 已卸载历史记录：直写恢复（removed_at 保真），不重跑安装副作用
      const removed = await repo.run(
        "INSERT INTO plugin_installs (plugin_id, identity, version, meta, installed_at, removed_at, disabled_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT (plugin_id, identity) DO NOTHING",
        [
          plugin.id,
          identity,
          item.version ?? plugin.version,
          item.meta == null ? null : JSON.stringify(item.meta),
          item.installedAt ?? item.removedAt,
          item.removedAt,
          item.disabledAt ?? null,
        ],
      );
      void removed;
      result.installsRemovedRestored += 1;
      continue;
    }
    try {
      await repo.installPlugin(slug, identity, undefined, {
        version: item.version && item.version !== plugin.version ? item.version : undefined,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/找不到版本/.test(message)) result.installsSkippedVersion += 1;
      // installPlugin 的未上架文案是「只有已上架（published）插件可以安装」
      else if (/已上架|未上架|不存在/.test(message)) result.installsSkippedMissing += 1;
      else throw error;
      continue;
    }
    if (item.disabledAt != null) {
      await repo.disablePluginInstall(slug, identity);
    }
    result.installsImported += 1;
  }

  // 6. 恢复插件星标（仅当插件在本地库存在；starredAt 仅作元数据）
  for (const star of payload.pluginStars ?? []) {
    const slug = star.slug.trim();
    if (!slug) {
      // 导出时插件已删（slug=null）：无从恢复，如实计入缺失跳过，不静默吞掉
      result.starsSkippedMissing += 1;
      continue;
    }
    const starred = await repo.isPluginStarredBySlug(slug, identity);
    if (starred === null) {
      result.starsSkippedMissing += 1;
      continue;
    }
    if (starred) {
      result.starsSkippedDuplicate += 1;
      continue;
    }
    await repo.starPlugin(slug, identity);
    result.starsImported += 1;
  }

  // 7. 恢复插件评价（走 createPluginReview 全门禁：已安装/评分校验；
  //    作者回复与有用数是他人互动，不伪造，见 ignoredFields 申报）。
  //    createPluginReview 是 upsert：本人已有评价时按备份内容恢复并计入
  //    reviewsImported（与 main P0C 往返口径一致——恢复语义下备份是真相源，
  //    同用户导回自己的备份应恢复评价，而不是因「已有评价」跳过）。
  for (const review of payload.pluginReviews ?? []) {
    const slug = review.slug.trim();
    if (!slug) {
      // 导出时插件已删（pluginSlug=null）：按「插件不存在」计数跳过，不连坐整份备份
      result.reviewsSkippedMissing += 1;
      continue;
    }
    const plugin = await repo.getPluginBySlug(slug);
    if (!plugin) {
      result.reviewsSkippedMissing += 1;
      continue;
    }
    try {
      await repo.createPluginReview(slug, identity, {
        rating: review.rating,
        title: review.title ?? null,
        content: review.content ?? null,
      });
      result.reviewsImported += 1;
    } catch (error) {
      // 领域级失败（插件不存在/未安装/校验）只计数跳过，不连坐整份备份
      // （与 main T2 口径一致）；内部错误（读回失败/DB 故障）照抛，
      // 让整单事务回滚重试，而不是把故障伪报成「条目无效」。
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("不存在")) result.reviewsSkippedMissing += 1;
      else if (/已安装|未上架/.test(message)) result.reviewsSkippedNotInstalled += 1;
      else if (/评分|标题|正文|不能超过|无效|评价提交冲突/.test(message)) result.reviewsSkippedInvalid += 1;
      else throw error;
    }
  }

  // 8. 恢复「有用」票（评价须存在；自票/重复/缺失分别计数，计数按票行重算）
  const touchedVoteReviews = new Set<string>();
  for (const vote of payload.pluginReviewHelpfulVotes ?? []) {
    const reviewRows = await repo.raw("SELECT identity FROM plugin_reviews WHERE id = ?", [vote.reviewId]);
    if (reviewRows.length === 0) {
      result.votesSkippedMissing += 1;
      continue;
    }
    if (String(reviewRows[0]?.identity) === identity) {
      result.votesSkippedSelf += 1;
      continue;
    }
    const inserted = await repo.run(
      "INSERT INTO plugin_review_helpful_votes (review_id, identity, created_at) VALUES (?,?,?) ON CONFLICT (review_id, identity) DO NOTHING",
      [vote.reviewId, identity, vote.createdAt ?? Date.now()],
    );
    void inserted;
    const check = await repo.raw(
      "SELECT COUNT(*) AS c FROM plugin_review_helpful_votes WHERE review_id = ? AND identity = ?",
      [vote.reviewId, identity],
    );
    if (Number(check[0]?.c) > 0 && !touchedVoteReviews.has(vote.reviewId + ":counted")) {
      touchedVoteReviews.add(vote.reviewId + ":counted");
      result.votesImported += 1;
    } else {
      result.votesSkippedDuplicate += 1;
    }
    touchedVoteReviews.add(vote.reviewId);
  }
  for (const reviewId of touchedVoteReviews) {
    if (reviewId.endsWith(":counted")) continue;
    await repo.run(
      "UPDATE plugin_reviews SET helpful_count = (SELECT COUNT(*) FROM plugin_review_helpful_votes WHERE review_id = ?) WHERE id = ?",
      [reviewId, reviewId],
    );
  }

  // 9. 恢复追剧清单（走 applyWatchOps upsert：墓碑语义/上限校验与正常写入一致）
  const watchItems = payload.watchEntries ?? [];
  if (watchItems.length > 0) {
    const existingWatch = await repo.listWatchEntries(identity);
    const existingWatchKeys = new Set(existingWatch.map((e) => e.key));
    const ops = watchItems.map((item) => ({
      op: "add" as const,
      key: item.key,
      title: item.title ?? item.key,
      platformSiteId: item.platformSiteId ?? "",
      platformTitle: item.platformTitle ?? "",
      playUrl: item.playUrl ?? "",
      icon: item.icon ?? null,
      episode: item.episode ?? 1,
      priority: item.priority ?? ("normal" as const),
      cadence: item.cadence ?? { kind: "unknown" },
      remind: item.remind ?? true,
      dismissedOn: item.dismissedOn ?? null,
      lastProgressAt: item.lastProgressAt ?? item.updatedAt ?? item.createdAt ?? 0,
      createdAt: item.createdAt ?? item.updatedAt ?? 0,
      at: item.updatedAt ?? item.createdAt ?? 0,
    }));
    await repo.applyWatchOps(identity, ops);
    const afterWatch = await repo.listWatchEntries(identity);
    const afterKeys = new Set(afterWatch.map((e) => e.key));
    result.watchImported = ops.filter((op) => !existingWatchKeys.has(op.key) && afterKeys.has(op.key)).length;
    result.watchSkipped = ops.length - result.watchImported;
  }

  // 11. 恢复自定义站点（按 URL 去重；createCustomSite 的每人上限如实计数）
  const customItems = [...(payload.customSites ?? [])].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  if (customItems.length > 0) {
    const existingCustom = await repo.listCustomSites(identity);
    const existingUrls = new Set(existingCustom.map((s) => s.url.trim().toLowerCase()));
    for (const item of customItems) {
      const urlKey = item.url.trim().toLowerCase();
      if (existingUrls.has(urlKey)) {
        result.customSitesSkippedDuplicate += 1;
        continue;
      }
      const created = await repo.createCustomSite({
        userId: identity,
        title: item.title,
        url: item.url,
        note: item.note ?? null,
      });
      if (!created) {
        result.customSitesSkippedCap += 1;
        continue;
      }
      existingUrls.add(urlKey);
      result.customSitesImported += 1;
    }
    // 还原导出时的排序（createCustomSite 按创建时间排，导入批量同刻会打乱）
    if (result.customSitesImported > 0) {
      const afterCustom = await repo.listCustomSites(identity);
      const byUrl = new Map(afterCustom.map((s) => [s.url.trim().toLowerCase(), s.id]));
      const orderedIds = customItems
        .map((item) => byUrl.get(item.url.trim().toLowerCase()))
        .filter((id): id is string => Boolean(id));
      if (orderedIds.length > 0) await repo.reorderCustomSites(identity, orderedIds);
    }
  }

  // 12. 恢复待找（createWantedSearch 去重/上限；通知状态随后回填）
  for (const item of payload.wantedSearches ?? []) {
    const res = await repo.createWantedSearch({
      identity,
      query: item.query,
      correctedQuery: item.correctedQuery ?? null,
    });
    if (res && !res.duplicate) {
      result.wantedSearchesImported += 1;
      if (item.status === "notified" && item.notifiedSiteId) {
        await repo.run(
          "UPDATE wanted_searches SET status = 'notified', notified_site_id = ?, notified_at = ? WHERE id = ?",
          [item.notifiedSiteId, item.notifiedAt ?? Date.now(), res.item.id],
        );
      }
    } else if (res?.duplicate) {
      result.wantedSearchesSkippedDuplicate += 1;
    } else {
      result.wantedSearchesSkippedCap += 1;
    }
  }

  // 13. 恢复公开导航页（slug 本人已有跳过、他人占用跳过；文件夹按映射；
  //     unpublished 状态回填——createPublicPage 默认 published）
  for (const page of payload.publicPages ?? []) {
    const existing = await repo.getPublicPageBySlug(page.slug);
    if (existing) {
      if (existing.ownerIdentity === identity) result.publicPagesSkippedDuplicate += 1;
      else result.publicPagesSkippedSlugTaken += 1;
      continue;
    }
    const mappedFolderId = page.folderId ? (folderIdMap.get(page.folderId) ?? null) : null;
    const created = await repo.createPublicPage({
      ownerIdentity: identity,
      slug: page.slug,
      title: page.title,
      description: page.description ?? null,
      folderId: mappedFolderId,
    });
    if (page.status === "unpublished") {
      await repo.setPublicPageStatus(created.id, "unpublished");
    }
    result.publicPagesImported += 1;
  }

  // 14. 恢复场景投稿（保原 id；已存在跳过。status/xp 原样带回——这是
  //     用户自己的投稿历史，恢复不重新走审核管线）
  for (const item of payload.sceneSubmissions ?? []) {
    const existing = await repo.raw("SELECT id FROM scene_submissions WHERE id = ?", [item.id]);
    if (existing.length > 0) {
      result.sceneSubmissionsSkippedDuplicate += 1;
      continue;
    }
    await repo.run(
      "INSERT INTO scene_submissions (id, identity, title, description, steps, scene_id, status, xp_awarded, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
      [
        item.id,
        identity,
        item.title,
        item.description ?? null,
        JSON.stringify(item.steps ?? []),
        item.sceneId ?? null,
        item.status ?? "pending",
        item.xpAwarded ?? 0,
        item.createdAt ?? Date.now(),
      ],
    );
    result.sceneSubmissionsImported += 1;
  }

  // 15. 恢复场景收藏（去重直写）
  for (const item of payload.sceneFavorites ?? []) {
    const existing = await repo.raw(
      "SELECT 1 AS x FROM scene_favorites WHERE scene_id = ? AND identity = ?",
      [item.sceneId, identity],
    );
    if (existing.length > 0) {
      result.sceneFavoritesSkippedDuplicate += 1;
      continue;
    }
    await repo.run("INSERT INTO scene_favorites (scene_id, identity, created_at) VALUES (?,?,?)", [
      item.sceneId,
      identity,
      item.createdAt ?? Date.now(),
    ]);
    result.sceneFavoritesImported += 1;
  }

  // 16. 恢复对照快照（保原 id 与 created_at；id 被他人占用时重建并建映射，
  //     分享恢复据映射改指——绝不把分享挂到他人快照上）
  const snapshotIdMap = new Map<string, string>();
  for (const item of payload.comparisonSnapshots ?? []) {
    const existing = await repo.raw("SELECT owner_identity FROM comparison_snapshots WHERE id = ?", [item.id]);
    if (existing.length > 0) {
      if (String(existing[0]?.owner_identity) === identity) {
        snapshotIdMap.set(item.id, item.id);
        result.snapshotsSkippedDuplicate += 1;
      } else {
        const created = await repo.createComparisonSnapshot({
          ownerIdentity: identity,
          siteIds: item.siteIds ?? [],
          items: (item.items ?? []) as never,
        });
        snapshotIdMap.set(item.id, created.id);
        result.snapshotsRebuilt += 1;
        result.snapshotsImported += 1;
      }
      continue;
    }
    await repo.run(
      "INSERT INTO comparison_snapshots (id, owner_identity, site_ids, snapshot_json, created_at) VALUES (?,?,?,?,?)",
      [
        item.id,
        identity,
        JSON.stringify(item.siteIds ?? []),
        JSON.stringify(item.items ?? []),
        item.createdAt ?? Date.now(),
      ],
    );
    snapshotIdMap.set(item.id, item.id);
    result.snapshotsImported += 1;
  }

  // 17. 恢复对照分享（快照须已恢复；slug 被他人占用跳过；每快照最多一行）
  for (const item of payload.comparisonSnapshotShares ?? []) {
    const snapshotId = snapshotIdMap.get(item.snapshotId);
    if (!snapshotId) {
      const own = await repo.raw(
        "SELECT id FROM comparison_snapshots WHERE id = ? AND owner_identity = ?",
        [item.snapshotId, identity],
      );
      if (own.length === 0) {
        result.snapshotSharesSkippedMissingSnapshot += 1;
        continue;
      }
    }
    const targetSnapshotId = snapshotId ?? item.snapshotId;
    const slugTaken = await repo.raw(
      "SELECT owner_identity FROM comparison_snapshot_shares WHERE slug = ?",
      [item.slug],
    );
    if (slugTaken.length > 0) {
      if (String(slugTaken[0]?.owner_identity) === identity) result.snapshotSharesSkippedDuplicate += 1;
      else result.snapshotSharesSkippedSlugTaken += 1;
      continue;
    }
    const snapshotShared = await repo.raw(
      "SELECT id FROM comparison_snapshot_shares WHERE snapshot_id = ?",
      [targetSnapshotId],
    );
    if (snapshotShared.length > 0) {
      result.snapshotSharesSkippedDuplicate += 1;
      continue;
    }
    await repo.run(
      "INSERT INTO comparison_snapshot_shares (id, snapshot_id, owner_identity, slug, published_fields, published_json, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
      [
        item.id ?? `share-${item.slug}`,
        targetSnapshotId,
        identity,
        item.slug,
        JSON.stringify(item.publishedFields ?? []),
        JSON.stringify(item.publishedJson ?? []),
        item.status === "unpublished" ? "unpublished" : "published",
        item.createdAt ?? Date.now(),
        item.updatedAt ?? item.createdAt ?? Date.now(),
      ],
    );
    result.snapshotSharesImported += 1;
  }

  // 18. 恢复站点价格（updated_at LWW：备份不比现存新则跳过；站点须存在）
  // 信任字段不伪造（与直写 POST /price 的 NIT 2 同口径）：备份里的
  // sourceType=official_scrape 无抓取确认凭证佐证，导入一律降级 manual
  // 并申报；verifiedAt 钳制不晚于导入时刻，防未来时间让价格永不 stale。
  // 金额/货币/周期与直写同口径复核（路由 zod 之外防直调 store 绕过），
  // 不合口径跳过计数，不让脏值进枚举域或溢出 PG integer 半程导入。
  const PRICE_CURRENCIES = new Set(["CNY", "USD", "EUR", "GBP", "JPY", "HKD", "AUD", "CAD", "SGD", "KRW"]);
  const PRICE_PERIODS = new Set(["month", "year", "once", "usage"]);
  // 旧备份周期别名归一（monthly/yearly 曾被写入），其余枚举外值跳过。
  const PERIOD_ALIASES: Record<string, string> = { monthly: "month", yearly: "year" };
  let sitePriceTrustDeclared = false;
  for (const item of payload.sitePrices ?? []) {
    if (
      !Number.isInteger(item.amountMinor) ||
      item.amountMinor < 1 ||
      item.amountMinor > 999_999_999 ||
      !PRICE_CURRENCIES.has(item.currency) ||
      !PRICE_PERIODS.has(PERIOD_ALIASES[item.period] ?? item.period)
    ) {
      result.sitePricesSkippedInvalid += 1;
      continue;
    }
    const validSites = await repo.getSitesByIds([item.siteId]);
    if (!validSites.has(item.siteId)) {
      result.sitePricesSkippedMissingSite += 1;
      continue;
    }
    const existing = await repo.getSitePrice(identity, item.siteId);
    if (existing && (item.updatedAt ?? 0) <= existing.updatedAt) {
      result.sitePricesSkippedNewer += 1;
      continue;
    }
    if (item.sourceType !== "manual" && !sitePriceTrustDeclared) {
      result.ignoredFields.push("sitePrices.sourceType");
      sitePriceTrustDeclared = true;
    }
    const now = Date.now();
    const verifiedAt =
      typeof item.verifiedAt === "number" && Number.isFinite(item.verifiedAt) && item.verifiedAt > 0
        ? Math.min(item.verifiedAt, now)
        : now;
    await repo.upsertSitePrice({
      siteId: item.siteId,
      ownerIdentity: identity,
      amountMinor: item.amountMinor,
      currency: item.currency as never,
      period: (PERIOD_ALIASES[item.period] ?? item.period) as never,
      freeTierLimit: item.freeTierLimit ?? null,
      sourceType: "manual",
      sourceUrl: item.sourceUrl ?? null,
      verifiedAt,
    });
    result.sitePricesImported += 1;
  }

  // 19. 恢复工作区（键的身份段改写到目标身份；updated_at LWW 不覆盖更新的现存数据）
  const sourceIdentity = payload.identity?.trim() ?? "";
  for (const item of payload.workspaces ?? []) {
    let key = item.key;
    if (sourceIdentity && sourceIdentity !== identity) {
      if (key === sourceIdentity) key = identity;
      else if (key === `workspaces:${sourceIdentity}`) key = `workspaces:${identity}`;
      else if (key.startsWith(`ws_members:${sourceIdentity}:`)) {
        key = `ws_members:${identity}:${key.slice(`ws_members:${sourceIdentity}:`.length)}`;
      } else {
        // 键不属于备份源身份：不恢复（防把他人键写进目标账号），申报
        result.ignoredFields.push(`workspaces[${item.key}]`);
        continue;
      }
    }
    const existing = await repo.getWorkspaceBlob(key);
    if (existing && (item.updatedAt ?? 0) <= existing.updatedAt) {
      result.workspacesSkippedNewer += 1;
      continue;
    }
    await repo.saveWorkspaceBlob(key, item.payload ?? "");
    result.workspacesRestored += 1;
  }

  // 20. 恢复 CRDT 编辑日志（LWW：备份更新才覆盖）
  if (payload.crdt?.exists && payload.crdt.payload) {
    const existing = await repo.getUserVault(`crdt:${identity}`);
    if (!existing || (payload.crdt.updatedAt ?? 0) > existing.updatedAt) {
      await repo.saveUserVault(`crdt:${identity}`, payload.crdt.payload);
      result.crdtRestored = true;
    } else {
      result.crdtSkippedNewer = true;
    }
  }

  // 21. 恢复 LLM 配置（导出不带密钥：合并非敏感字段，保留目标已有密钥；
  //     备份带密钥时因导出端已脱敏恒为空，恢复后无密钥则申报 needsKey）
  if (payload.llmConfig) {
    const existing = await repo.getUserLlmConfig(identity);
    // provider 是 JSON 载荷：备份的非敏感字段覆盖，目标已有 apiKeyEnc 等
    // 敏感/未导出字段原样保留（导出端已脱敏，备份里没有密钥可恢复）
    const merged: Record<string, unknown> = { ...(existing?.provider ?? {}) };
    merged.model = payload.llmConfig.model;
    merged.baseUrl = payload.llmConfig.baseUrl;
    if (payload.llmConfig.timeoutMs != null) merged.timeoutMs = payload.llmConfig.timeoutMs;
    if (payload.llmConfig.jsonMode != null) merged.jsonMode = payload.llmConfig.jsonMode;
    if (payload.llmConfig.allowPrivateNetwork != null) {
      merged.allowPrivateNetwork = payload.llmConfig.allowPrivateNetwork;
    }
    await repo.upsertUserLlmConfig(identity, merged);
    result.llmConfigRestored = true;
    const key = merged.apiKeyEnc;
    result.llmConfigNeedsKey = !(typeof key === "string" && key.length > 0);
  }

  // 22. 恢复作者档案（备份胜：这是用户自己的公开资料；走 upsert 全校验，
  //     校验失败申报错误而不是整单失败）
  if (payload.pluginAuthorProfile) {
    try {
      await repo.upsertPluginAuthorProfile(identity, {
        displayName: payload.pluginAuthorProfile.displayName ?? null,
        bio: payload.pluginAuthorProfile.bio ?? null,
        avatar: payload.pluginAuthorProfile.avatar ?? null,
        links: payload.pluginAuthorProfile.links ?? {},
        donateUrl: payload.pluginAuthorProfile.donateUrl ?? null,
      });
      result.authorProfileRestored = true;
    } catch (error) {
      result.authorProfileError = error instanceof Error ? error.message : String(error);
    }
  }

  // 23. 未恢复申报：清单声明 ignore-declared 的域在备份里存在且非空 →
  //     逐域进 ignoredFields；字段级互动数据单独申报。绝不静默剥离。
  const payloadRecord = payload as unknown as Record<string, unknown>;
  for (const domain of USER_DATA_DOMAINS) {
    if (domain.import.mode !== "ignore-declared" || !domain.exportField) continue;
    if (isNonEmptyPayloadValue(payloadRecord[domain.exportField])) {
      result.ignoredFields.push(domain.exportField);
    }
  }
  // 旧备份兼容申报：成长快照与考试关注已整删（2026-12-11），备份里带了
  // 就如实进 ignoredFields——忽略不报错，也不静默剥离。
  if (payload.growthSnapshot !== undefined && payload.growthSnapshot !== null) result.ignoredFields.push("growthSnapshot");
  if (isNonEmptyPayloadValue(payload.examFollows)) result.ignoredFields.push("examFollows");
  const reviewsWithReply = (payload.pluginReviews ?? []).some((r) => r.authorReply);
  if (reviewsWithReply) result.ignoredFields.push("pluginReviews.authorReply");
  const reviewsWithHelpful = (payload.pluginReviews ?? []).some((r) => (r.helpfulCount ?? 0) > 0);
  if (reviewsWithHelpful) result.ignoredFields.push("pluginReviews.helpfulCount");
  if (result.llmConfigNeedsKey) result.ignoredFields.push("llmConfig.apiKey");

  return result;
}
