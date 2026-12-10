/**
 * 用户数据主权：导出与注销。
 *
 * 导出是「用户能看到自己的全部数据」；注销是「用户能真正删掉自己的全部数据」。
 * 两个动作都只接受 canonical 登录身份（匿名身份由前端本地清理，不走这里）。
 *
 * 导出刻意不包含任何可还原的密钥：LLM 配置只保留模型/地址等非敏感字段，
 * apiKeyEnc 加密信封与金库 payload 密文都不导出（密文对用户没有意义，
 * 泄露却是额外的攻击面）。
 */
import type { Repository } from "../repository.ts";
import type {
  FavoriteFolderRecord,
  FavoriteRecord,
  UserProfileRecord,
  UserRecord,
  UserVaultRecord,
} from "./records.ts";
import { getSearchHistoryAll, type SearchHistoryItem } from "./history.ts";
import type { UserSettingsRecord } from "./settings.ts";
import type { UserLlmConfigRecord } from "./llm-config.ts";
import { genericDeleteDomains } from "../data-inventory.ts";
import { listWatchEntries } from "./watchlist.ts";
import { listExamFollows } from "./exam-follows.ts";
import { listCustomSites, type CustomSiteRecord } from "./custom-sites.ts";
import { listWantedSearches, type WantedSearchRecord } from "./wanted-searches.ts";
import { listPublicPagesByOwner, type PublicPage } from "./public-pages.ts";
// pluginOwnerKey 同时供导出（作者档案按哈希读取）与注销（P0-2 按哈希删档案）使用
import { getPluginAuthorProfile, pluginOwnerKey, type PluginAuthorProfile } from "./plugins.ts";
import type { ComparisonSnapshotShare } from "./compare-snapshot-shares.ts";
import type { ExamFollowRecord, WatchEntryRecord } from "./records.ts";

/**
 * LIKE 前缀转义：identity 里可能出现 `_`（GitHub 用户名）或 `%`，
 * 不转义会把 `ws_members:a_b:` 匹配成 `ws_members:axb:`。
 */
function escapeLikePrefix(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => "\\" + ch);
}

/** 导出时单身份最多带上的搜索历史条数，避免超大账号把响应撑爆 */
export const EXPORT_HISTORY_LIMIT = 5000;

/**
 * 导出时单身份最多带上的收藏条数。必须与导入端 favorites 的 zod 上限同源：
 * 历史域曾修过「导出无上限、导入有上限」的往返不对称（超限的合法备份整份 400），
 * 收藏域按同一修法对齐（T2）。
 */
export const EXPORT_FAVORITES_LIMIT = 20000;

/**
 * 当前导出格式版本。导入端据此判别「备份比服务新」的向前兼容场景。
 * v2（P1-3）：补齐 watchEntries/examFollows/customSites/wantedSearches/
 * publicPages/sceneSubmissions/sceneFavorites/comparisonSnapshotShares/
 * pluginAuthorProfile/pluginReviewHelpfulVotes/submissionOwners 等域，
 * pluginInstalls 带 removedAt/disabledAt、pluginReviews 带作者回复与有用数。
 * 升版使旧服务导入新备份时明确拒绝（而不是静默剥离新域假装恢复成功）。
 */
export const EXPORT_SCHEMA_VERSION = 2;

/**
 * P1-3 新增域的导出条数上限，与导入端 zod 上限同源（防「导出无上限、
 * 导入有上限」的往返不对称）；超限的域记入 truncatedDomains 如实申报。
 */
export const EXPORT_DOMAIN_LIMITS = {
  watchEntries: 10000,
  examFollows: 5000,
  customSites: 5000,
  wantedSearches: 5000,
  publicPages: 1000,
  sceneSubmissions: 5000,
  sceneFavorites: 5000,
  comparisonSnapshots: 1000,
  comparisonSnapshotShares: 1000,
  sitePrices: 5000,
  pluginInstalls: 5000,
  pluginReviewHelpfulVotes: 10000,
  workspaces: 1000,
} as const;

export interface ExportedLlmConfig {
  model: string;
  baseUrl: string;
  timeoutMs: number | null;
  jsonMode: string | null;
  allowPrivateNetwork: boolean | null;
  updatedAt: number;
}

/**
 * 本机成长快照（U-372 诚实化小步）。
 *
 * 成长档案只存浏览器 localStorage、不回传服务端（见 growth.ts），服务端从不
 * 持有它：服务端导出的这一字段恒为 null，浏览器在下载导出文件时把本机档案
 * 读出来填进同一字段（scope 恒为 "local-only"）。导入端不回写它（见
 * /api/me/import：快照只作备份存档，growthSnapshotIgnored 如实回传）。
 * profile 是本机档案原文（GrowthProfile），供用户在换设备前留档。
 */
export interface ExportedGrowthSnapshot {
  /** 快照口径：永远是本机快照，绝不是云端数据 */
  scope: "local-only";
  source: "browser-localStorage";
  note: string;
  exportedAt: number;
  level: number;
  title: string;
  totalXp: number;
  streak: number;
  longestStreak: number;
  freezeCards: number;
  profile: unknown;
}

export interface UserDataExport {
  /** 备份格式版本（导入端向前兼容判别用；见 EXPORT_SCHEMA_VERSION） */
  schemaVersion: number;
  exportedAt: number;
  identity: string;
  user: UserRecord | null;
  favorites: FavoriteRecord[];
  /** 备份里的收藏是否达到了 EXPORT_FAVORITES_LIMIT（与历史域同语义） */
  favoritesTruncated: boolean;
  favoriteFolders: FavoriteFolderRecord[];
  searchHistory: { items: SearchHistoryItem[]; truncated: boolean };
  profile: UserProfileRecord | null;
  settings: UserSettingsRecord;
  llmConfig: ExportedLlmConfig | null;
  /** 插件星标（导出补齐：原先只有安装记录） */
  pluginStars: Array<{ pluginId: string; slug: string | null; name: string | null; starredAt: number }>;
  /**
   * 本机成长快照（U-372 诚实化小步）：服务端恒为 null——成长档案只存本机
   * localStorage，服务端没有它；浏览器下载导出文件时把本机档案填进这里。
   */
  growthSnapshot: ExportedGrowthSnapshot | null;
  /** 用户撰写的插件评价（含正文——这是用户自己的内容，属于数据主权范围） */
  pluginReviews: Array<{
    id: string;
    pluginSlug: string | null;
    pluginName: string | null;
    rating: number;
    title: string | null;
    content: string | null;
    installedVersion: string;
    status: string;
    /** 作者对本人评价的回复与有用数：用户有权看到自己评价的互动（导入不恢复互动，申报） */
    authorReply: string | null;
    authorRepliedAt: number | null;
    helpfulCount: number;
    createdAt: number;
    updatedAt: number;
  }>;
  /** 本人投出的「有用」票（P1-3 补齐：票是用户自己的行为记录） */
  pluginReviewHelpfulVotes: Array<{
    reviewId: string;
    pluginSlug: string | null;
    createdAt: number;
  }>;
  /** 本人名下的工作区原始记录（workspaces:<identity> 与 ws_members:<identity>:*） */
  workspaces: Array<{ key: string; payload: string | null; updatedAt: number }>;
  /** 行为事件按 kind 聚合（不导出逐条明细：events 180 天自动过期，聚合同等可用且体积可控） */
  eventsSummary: Array<{ kind: string; count: number; lastAt: number }>;
  pluginInstalls: Array<{
    pluginId: string;
    slug: string | null;
    name: string | null;
    version: string;
    installedAt: number;
    /** 已卸载/已停用状态（P1-3 保真：导出不再把停用洗成启用） */
    removedAt: number | null;
    disabledAt: number | null;
    /** 安装元信息（已卸载记录直写恢复时原样带回；活跃安装由安装路径重建） */
    meta: unknown;
  }>;
  /** 追剧清单（活行；墓碑是同步信号不是资产，不导出） */
  watchEntries: WatchEntryRecord[];
  /** 考试关注（活行） */
  examFollows: ExamFollowRecord[];
  /** 用户自定义站点 */
  customSites: CustomSiteRecord[];
  /** 待找（含通知状态） */
  wantedSearches: WantedSearchRecord[];
  /** 公开导航页（含未发布） */
  publicPages: PublicPage[];
  /** 场景包投稿 */
  sceneSubmissions: Array<{
    id: string;
    title: string;
    description: string | null;
    steps: string[];
    sceneId: string | null;
    status: string;
    xpAwarded: number;
    createdAt: number;
  }>;
  /** 场景收藏 */
  sceneFavorites: Array<{ sceneId: string; createdAt: number }>;
  /** 对照分享（冻结公开副本） */
  comparisonSnapshotShares: ComparisonSnapshotShare[];
  /** 作者档案（P1-3 修复清单声明 exportField 却未发出的漂移） */
  pluginAuthorProfile: PluginAuthorProfile | null;
  /** 本人投稿过的站点 id（归属映射；导入不恢复——归属不可由备份自证） */
  submissionOwners: string[];
  /** 导出时被条数上限截断的域名单（与 favoritesTruncated 同语义，导入端如实带回） */
  truncatedDomains: string[];
  vault: Pick<UserVaultRecord, "version" | "updatedAt"> & { exists: boolean };
  /**
   * CRDT 编辑日志（`crdt:<identity>` 行）。
   *
   * 它此前既不在导出包里、也不在注销删除清单里：用户换设备后自建分类/
   * 自定义站点全部消失，注销后这些日志仍留在服务端（删除权未履行）。
   */
  crdt: { exists: boolean; payload: string | null; updatedAt: number };
  /** 对照快照（Batch 4 Phase 2 P2-3）：冻结的对照表，导出即快照原文 */
  comparisonSnapshots: Array<{
    id: string;
    siteIds: string[];
    items: unknown;
    createdAt: number;
  }>;
  /** 对照价格数值（Batch 4 Phase 2 P2-2）：用户手工填写或官方页抓取的价格记录 */
  sitePrices: Array<{
    id: string;
    siteId: string;
    amountMinor: number;
    currency: string;
    period: string;
    freeTierLimit: string | null;
    sourceType: string;
    sourceUrl: string | null;
    verifiedAt: number;
    createdAt: number;
    updatedAt: number;
  }>;
}

// 导出用的 LLM 配置脱敏：只留模型 / baseUrl / 超时 / JSON 模式 / 内网开关与更新时间
function safeLlmConfig(config: UserLlmConfigRecord | null): ExportedLlmConfig | null {
  if (!config) return null;
  const p = config.provider;
  const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);
  const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const bool = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);
  return {
    model: str(p.model),
    baseUrl: str(p.baseUrl),
    timeoutMs: num(p.timeoutMs),
    jsonMode: typeof p.jsonMode === "string" ? p.jsonMode : null,
    allowPrivateNetwork: bool(p.allowPrivateNetwork),
    updatedAt: config.updatedAt,
  };
}

/** 导出某身份的全部用户数据：用户、收藏、文件夹、历史、画像、设置、LLM 配置、插件安装、金库、快照、价格、星标、评价、工作区与事件。 */
export async function exportUserData(repo: Repository, identity: string): Promise<UserDataExport> {
  const [user, favorites, folders, history, profile, settings, llm, vault, crdtVault, snapshots, prices] = await Promise.all([
    repo.getUser(identity),
    repo.listFavorites(identity),
    repo.listFavoriteFolders(identity),
    getSearchHistoryAll(repo, identity, EXPORT_HISTORY_LIMIT),
    repo.getUserProfile(identity),
    repo.getUserSettings(identity),
    repo.getUserLlmConfig(identity),
    repo.getUserVault(identity),
    // 编辑日志是该身份的独立 vault 行（`crdt:<id>`），不属于默认 vault
    repo.getUserVault("crdt:" + identity),
    repo.listComparisonSnapshotsByOwner(identity),
    repo.listSitePricesByOwner(identity),
  ]);
  // 星标 / 评价 / 工作区 / 事件聚合：原先导出缺这四类，用户拿到的「全部数据」名不副实
  const [starRows, reviewRows, workspaceRows, eventRows] = await Promise.all([
    repo.raw(
      "SELECT s.plugin_id, p.slug, p.name, s.created_at FROM plugin_stars s LEFT JOIN plugins p ON p.id = s.plugin_id WHERE s.identity = ? ORDER BY s.created_at DESC",
      [identity],
    ),
    repo.raw(
      "SELECT r.id, p.slug AS plugin_slug, p.name AS plugin_name, r.rating, r.title, r.content, r.installed_version, r.status, r.author_reply, r.author_replied_at, r.helpful_count, r.created_at, r.updated_at FROM plugin_reviews r LEFT JOIN plugins p ON p.id = r.plugin_id WHERE r.identity = ? ORDER BY r.created_at DESC LIMIT 1000",
      [identity],
    ),
    repo.raw(
      "SELECT user_id, payload, updated_at FROM user_workspace_blobs WHERE user_id = ? OR user_id = ? OR user_id LIKE ? ESCAPE '\\'",
      [identity, "workspaces:" + identity, escapeLikePrefix("ws_members:" + identity + ":") + "%"],
    ),
    repo.raw(
      "SELECT kind, COUNT(*) AS c, MAX(created_at) AS last FROM events WHERE identity = ? GROUP BY kind",
      [identity],
    ),
  ]);
  // P1-3 补齐域：追剧/考试/自定义站点/待找/公开页/场景投稿与收藏/对照分享/
  // 作者档案/有用票/投稿归属/安装全状态。此前这些域要么不在导出包、要么
  // 清单声明了却没发出（pluginAuthorProfile 漂移），导出「全部数据」名不副实。
  const [watchEntries, examFollows, customSites, wantedSearches, publicPages, authorProfile] = await Promise.all([
    listWatchEntries(repo, identity),
    listExamFollows(repo, identity),
    listCustomSites(repo, identity),
    listWantedSearches(repo, identity),
    listPublicPagesByOwner(repo, identity),
    getPluginAuthorProfile(repo, pluginOwnerKey(identity)),
  ]);
  const [installRows, shareRows, submissionRows, sceneFavRows, voteRows, ownerRows] = await Promise.all([
    // 安装全状态（含已卸载行）：listPluginInstallsByIdentity 只给活跃安装，
    // 导出要带 removedAt/disabledAt 才不把「已停用」洗成启用
    repo.raw(
      "SELECT i.plugin_id, p.slug, p.name, i.version, i.meta, i.installed_at, i.removed_at, i.disabled_at FROM plugin_installs i LEFT JOIN plugins p ON p.id = i.plugin_id WHERE i.identity = ? ORDER BY i.installed_at DESC",
      [identity],
    ),
    repo.raw(
      "SELECT * FROM comparison_snapshot_shares WHERE owner_identity = ? ORDER BY created_at DESC",
      [identity],
    ),
    repo.raw(
      "SELECT id, title, description, steps, scene_id, status, xp_awarded, created_at FROM scene_submissions WHERE identity = ? ORDER BY created_at DESC",
      [identity],
    ),
    repo.raw("SELECT scene_id, created_at FROM scene_favorites WHERE identity = ? ORDER BY created_at DESC", [
      identity,
    ]),
    repo.raw(
      "SELECT v.review_id, p.slug AS plugin_slug, v.created_at FROM plugin_review_helpful_votes v LEFT JOIN plugin_reviews r ON r.id = v.review_id LEFT JOIN plugins p ON p.id = r.plugin_id WHERE v.identity = ? ORDER BY v.created_at DESC",
      [identity],
    ),
    repo.raw("SELECT site_id FROM submission_owners WHERE identity = ? ORDER BY created_at ASC", [identity]),
  ]);

  // 收藏截断与历史同语义：导出端先声明上限，导入端的 zod 上限与之同源
  const favoritesTruncated = favorites.length > EXPORT_FAVORITES_LIMIT;
  const favoritesCapped = favoritesTruncated ? favorites.slice(0, EXPORT_FAVORITES_LIMIT) : favorites;

  // P1-3 新增域统一截断口径：超限域记入 truncatedDomains，导入端如实带回
  const truncatedDomains: string[] = [];
  const cap = <T>(domain: keyof typeof EXPORT_DOMAIN_LIMITS, items: T[]): T[] => {
    const limit = EXPORT_DOMAIN_LIMITS[domain];
    if (items.length > limit) {
      truncatedDomains.push(domain);
      return items.slice(0, limit);
    }
    return items;
  };
  const parseJsonArray = (raw: unknown): unknown[] => {
    if (typeof raw !== "string") return [];
    try {
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };

  return {
    schemaVersion: EXPORT_SCHEMA_VERSION,
    exportedAt: Date.now(),
    identity,
    user,
    favorites: favoritesCapped,
    favoritesTruncated,
    favoriteFolders: folders,
    searchHistory: history,
    profile,
    settings,
    llmConfig: safeLlmConfig(llm),
    pluginStars: starRows.map((row) => ({
      pluginId: String(row.plugin_id),
      slug: row.slug == null ? null : String(row.slug),
      name: row.name == null ? null : String(row.name),
      starredAt: Number(row.created_at),
    })),
    // 成长快照：服务端没有本机档案，诚实地置 null；浏览器下载时填本机快照
    // （见 apps/web-overlay/src/app/me/data/page.tsx handleExport）。
    growthSnapshot: null,
    pluginReviews: reviewRows.map((row) => ({
      id: String(row.id),
      pluginSlug: row.plugin_slug == null ? null : String(row.plugin_slug),
      pluginName: row.plugin_name == null ? null : String(row.plugin_name),
      rating: Number(row.rating),
      title: row.title == null ? null : String(row.title),
      content: row.content == null ? null : String(row.content),
      installedVersion: String(row.installed_version),
      status: String(row.status),
      authorReply: row.author_reply == null ? null : String(row.author_reply),
      authorRepliedAt: row.author_replied_at == null ? null : Number(row.author_replied_at),
      helpfulCount: Number(row.helpful_count ?? 0),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    })),
    pluginReviewHelpfulVotes: cap(
      "pluginReviewHelpfulVotes",
      voteRows.map((row) => ({
        reviewId: String(row.review_id),
        pluginSlug: row.plugin_slug == null ? null : String(row.plugin_slug),
        createdAt: Number(row.created_at),
      })),
    ),
    workspaces: cap(
      "workspaces",
      workspaceRows.map((row) => ({
        key: String(row.user_id),
        payload: row.payload == null ? null : String(row.payload),
        updatedAt: Number(row.updated_at ?? 0),
      })),
    ),
    eventsSummary: eventRows.map((row) => ({
      kind: String(row.kind),
      count: Number(row.c),
      lastAt: Number(row.last),
    })),
    pluginInstalls: cap(
      "pluginInstalls",
      installRows.map((row) => ({
        pluginId: String(row.plugin_id),
        slug: row.slug == null ? null : String(row.slug),
        name: row.name == null ? null : String(row.name),
        version: String(row.version),
        installedAt: Number(row.installed_at),
        removedAt: row.removed_at == null ? null : Number(row.removed_at),
        disabledAt: row.disabled_at == null ? null : Number(row.disabled_at),
        meta: (() => {
          if (typeof row.meta !== "string") return null;
          try {
            return JSON.parse(row.meta) as unknown;
          } catch {
            return null;
          }
        })(),
      })),
    ),
    watchEntries: cap("watchEntries", watchEntries),
    examFollows: cap("examFollows", examFollows),
    customSites: cap("customSites", customSites),
    wantedSearches: cap("wantedSearches", wantedSearches),
    publicPages: cap("publicPages", publicPages),
    sceneSubmissions: cap(
      "sceneSubmissions",
      submissionRows.map((row) => ({
        id: String(row.id),
        title: String(row.title),
        description: row.description == null ? null : String(row.description),
        steps: parseJsonArray(row.steps).map((s) => String(s)),
        sceneId: row.scene_id == null ? null : String(row.scene_id),
        status: String(row.status),
        xpAwarded: Number(row.xp_awarded ?? 0),
        createdAt: Number(row.created_at),
      })),
    ),
    sceneFavorites: cap(
      "sceneFavorites",
      sceneFavRows.map((row) => ({
        sceneId: String(row.scene_id),
        createdAt: Number(row.created_at),
      })),
    ),
    comparisonSnapshotShares: cap(
      "comparisonSnapshotShares",
      shareRows.map((row) => ({
        id: String(row.id),
        snapshotId: String(row.snapshot_id),
        ownerIdentity: String(row.owner_identity),
        slug: String(row.slug),
        publishedFields: parseJsonArray(row.published_fields).map((f) => String(f)),
        publishedJson: parseJsonArray(row.published_json) as ComparisonSnapshotShare["publishedJson"],
        status: String(row.status) === "unpublished" ? ("unpublished" as const) : ("published" as const),
        createdAt: Number(row.created_at),
        updatedAt: Number(row.updated_at),
      })),
    ),
    pluginAuthorProfile: authorProfile,
    submissionOwners: ownerRows.map((row) => String(row.site_id)),
    truncatedDomains,
    vault: vault
      ? { exists: true, version: vault.version, updatedAt: vault.updatedAt }
      : { exists: false, version: 0, updatedAt: 0 },
    crdt: crdtVault
      ? { exists: true, payload: crdtVault.payload, updatedAt: crdtVault.updatedAt }
      : { exists: false, payload: null, updatedAt: 0 },
    comparisonSnapshots: cap(
      "comparisonSnapshots",
      snapshots.map((s) => ({
        id: s.id,
        siteIds: [...s.siteIds],
        items: s.items,
        createdAt: s.createdAt,
      })),
    ),
    sitePrices: cap(
      "sitePrices",
      prices.map((p) => ({
        id: p.id,
        siteId: p.siteId,
        amountMinor: p.amountMinor,
        currency: p.currency,
        period: p.period,
        freeTierLimit: p.freeTierLimit,
        sourceType: p.sourceType,
        sourceUrl: p.sourceUrl,
        verifiedAt: p.verifiedAt,
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
      })),
    ),
  };
}

export interface UserDataDeletionCounts {
  favorites: number;
  favoriteFolders: number;
  /** 收藏问答向量行数（P1-1 线A 1b 派生数据）：通用删除循环按 user_id 精确删除 */
  favoriteAskEmbeddings: number;
  watchEntries: number;
  /** 考试关注行数（U-379） */
  examFollows: number;
  searchHistory: number;
  events: number;
  profile: number;
  vault: number;
  llmConfig: number;
  settings: number;
  identityAliases: number;
  identityMerges: number;
  pluginInstalls: number;
  pluginStars: number;
  pluginReviews: number;
  /** 「有用」投票票数（P2-3）：custom 域，删除前先扣减各评价 helpful_count */
  pluginReviewHelpfulVotes: number;
  /** 对照快照（Batch 4 Phase 2 P2-3）：通用删除循环按 owner_identity 精确删除 */
  comparisonSnapshots: number;
  /** 对照分享（Batch 4 Phase 2 P2-4）：通用删除循环按 owner_identity 精确删除 */
  comparisonSnapshotShares: number;
  /** 对照价格数值（Batch 4 Phase 2 P2-2）：通用删除循环按 owner_identity 精确删除 */
  sitePrices: number;
  sessions: number;
  /** 已匿名化的用量行数（UPDATE ... SET identity = NULL） */
  llmUsage: number;
  workspaces: number;
  userRow: number;
}

/**
 * 删除某身份的全部用户数据（单事务）。
 *
 * 注意「工作区」也以 vault 的 `workspaces:` 前缀存着，但那是多人共享的协作数据，
 * 单方面注销账号不该把其他成员的工作区一起删掉——这里只清该身份的私有数据。
 */
export async function deleteUserData(repo: Repository, identity: string): Promise<UserDataDeletionCounts> {
  return repo.withTransaction(async () => {
    const count = async (sql: string, params: unknown[]): Promise<number> =>
      Number((await repo.raw(sql, params))[0]?.c ?? 0);

    // 凭据用户：users 行主键是裸 UUID（source='local'），canonical 为 credentials:<uuid>；
    // 只有凭据分支才按裸 id 锚定，绝不写无锚定的 DELETE/COUNT ... WHERE source='local'。
    const credentialId = identity.startsWith("credentials:")
      ? identity.slice("credentials:".length)
      : null;
    // better-auth 四表（session/account/verification/user）的归属键不是 canonical
    // identity：session/account.user_id 与 user.id 是 BA 用户 id（凭据用户=裸 UUID，
    // OAuth 用户=BA 生成 UUID，经 account.provider_id+account_id 反查），
    // verification.identifier 是邮箱。通用循环按 canonical 删这四表恒匹配 0 行
    // （P0-2：注销后 BA 凭据残留、原邮箱密码仍可登录且 UNIQUE 挡重注册），
    // 故先解析 BA 归属键，循环里对 BA 表改用它匹配。
    const baUserTable = repo.db.dialect === "pg" ? '"user"' : "user";
    let baUserId: string | null = credentialId;
    if (!baUserId) {
      const sep = identity.indexOf(":");
      if (sep > 0) {
        const baAccount = (
          await repo.raw("SELECT user_id FROM account WHERE provider_id = ? AND account_id = ? LIMIT 1", [
            identity.slice(0, sep),
            identity.slice(sep + 1),
          ])
        )[0];
        baUserId = baAccount?.user_id != null ? String(baAccount.user_id) : null;
      }
    }
    let baEmail: string | null = null;
    if (baUserId) {
      const baUser = (
        await repo.raw(`SELECT email FROM ${baUserTable} WHERE id = ? LIMIT 1`, [baUserId])
      )[0];
      baEmail = baUser?.email != null ? String(baUser.email) : null;
    }
    const counts: UserDataDeletionCounts = {
      favorites: await count("SELECT COUNT(*) AS c FROM favorites WHERE user_id = ?", [identity]),
      favoriteFolders: await count("SELECT COUNT(*) AS c FROM favorite_folders WHERE user_id = ?", [identity]),
      favoriteAskEmbeddings: await count("SELECT COUNT(*) AS c FROM favorite_ask_embeddings WHERE user_id = ?", [identity]),
      watchEntries: await count("SELECT COUNT(*) AS c FROM watch_entries WHERE user_id = ?", [identity]),
      examFollows: await count("SELECT COUNT(*) AS c FROM exam_follows WHERE user_id = ?", [identity]),
      searchHistory: await count("SELECT COUNT(*) AS c FROM search_history WHERE user_id = ?", [identity]),
      events: await count("SELECT COUNT(*) AS c FROM events WHERE identity = ?", [identity]),
      profile: await count("SELECT COUNT(*) AS c FROM user_profiles WHERE user_id = ?", [identity]),
      // 默认金库 + CRDT 编辑日志：回执里的删除数必须与真实清理范围一致
      vault: await count("SELECT COUNT(*) AS c FROM user_vault_sync WHERE user_id = ? OR user_id = ?", [
        identity,
        "crdt:" + identity,
      ]),
      llmConfig: await count("SELECT COUNT(*) AS c FROM user_llm_configs WHERE identity = ?", [identity]),
      settings: await count("SELECT COUNT(*) AS c FROM user_settings WHERE identity = ?", [identity]),
      identityAliases: await count(
        "SELECT COUNT(*) AS c FROM identity_aliases WHERE alias = ? OR canonical = ?",
        [identity, identity],
      ),
      identityMerges: await count(
        "SELECT COUNT(*) AS c FROM identity_merges WHERE source = ? OR target = ?",
        [identity, identity],
      ),
      pluginInstalls: await count("SELECT COUNT(*) AS c FROM plugin_installs WHERE identity = ?", [identity]),
      pluginStars: await count("SELECT COUNT(*) AS c FROM plugin_stars WHERE identity = ?", [identity]),
      pluginReviews: await count("SELECT COUNT(*) AS c FROM plugin_reviews WHERE identity = ?", [identity]),
      pluginReviewHelpfulVotes: await count(
        "SELECT COUNT(*) AS c FROM plugin_review_helpful_votes WHERE identity = ?",
        [identity],
      ),
      comparisonSnapshots: await count("SELECT COUNT(*) AS c FROM comparison_snapshots WHERE owner_identity = ?", [identity]),
      comparisonSnapshotShares: await count("SELECT COUNT(*) AS c FROM comparison_snapshot_shares WHERE owner_identity = ?", [identity]),
      sitePrices: await count("SELECT COUNT(*) AS c FROM site_prices WHERE owner_identity = ?", [identity]),
      sessions: await count("SELECT COUNT(*) AS c FROM sessions WHERE user_id = ?", [identity]),
      llmUsage: await count("SELECT COUNT(*) AS c FROM llm_usage WHERE identity = ?", [identity]),
      workspaces:
        (await count(
          "SELECT COUNT(*) AS c FROM user_workspace_blobs WHERE user_id = ? OR user_id LIKE ? ESCAPE '\\'",
          ["workspaces:" + identity, escapeLikePrefix("ws_members:" + identity + ":") + "%"],
        )) +
        (await count(
          "SELECT COUNT(*) AS c FROM user_vault_sync WHERE user_id = ? OR user_id LIKE ? ESCAPE '\\'",
          ["workspaces:" + identity, escapeLikePrefix("ws_members:" + identity + ":") + "%"],
        )),
      // 凭据分支按裸 UUID + source='local' + 排除内置 admin 计数；其他身份仍按 canonical 行计数。
      userRow: credentialId
        ? await count(
            "SELECT COUNT(*) AS c FROM users WHERE id = ? AND source = 'local' AND id <> 'admin'",
            [credentialId],
          )
        : await count("SELECT COUNT(*) AS c FROM users WHERE id = ? AND id LIKE '%:%'", [identity]),
    };

    // 通用路径：清单里 disposition=delete 的表按 owner 列精确删除
    // revoked_users 为 retain（墓碑）：注销不删，旧 JWT 凭此拒绝重建会话，见 data-inventory.ts。
    // （收藏/收藏夹/历史/事件/画像/LLM 配置/设置/评价/会话/通知/令牌）。
    // 新增用户表时只需登记到 data-inventory.ts，这里自动覆盖；表名/列名来自
    // 冻结的内部常量（不是用户输入），不构成 SQL 注入面。
    for (const domain of genericDeleteDomains()) {
      // BA 表改用 BA 归属键匹配（见上方 baUserId/baEmail 解析）：session/account
      // 按 BA 用户 id、verification 按邮箱；解析不到时回退 canonical（匹配 0 行，
      // 与无 BA 行的旧部署等价，不误删他人行）。
      let match = identity;
      if ((domain.table === "session" || domain.table === "account") && baUserId) match = baUserId;
      if (domain.table === "verification" && baEmail) match = baEmail;
      await repo.run("DELETE FROM " + domain.table + " WHERE " + domain.ownerColumns[0] + " = ?", [match]);
    }
    // BA 用户主表（disposition=custom，通用循环跳过）：按 BA 用户 id 真删，
    // 内置 admin 永远不删。删净后原邮箱不再被 user.email UNIQUE 占用，可重注册。
    if (baUserId) {
      await repo.run(`DELETE FROM ${baUserTable} WHERE id = ? AND id <> 'admin'`, [baUserId]);
    }
    // BA 搬迁幂等日志：subject_id 是 users.id（凭据=裸 UUID、OAuth=canonical），
    // 注销后不留身份残留；用户行已删，搬迁不会因删日志而复活该行。
    await repo.run("DELETE FROM _better_auth_backfill_log WHERE subject_id = ? OR subject_id = ?", [
      identity,
      baUserId ?? identity,
    ]);
    // 作者档案的 owner_key 是身份不可逆哈希，通用循环按 identity 恒删不到；
    // 按哈希删档案，并抹掉其插件上的归属键（插件是市场公共资产且被他人安装，
    // 不删本体，只去归属；author 展示名随档案删除后作者页不可达）。
    await repo.run("DELETE FROM plugin_author_profiles WHERE owner_key = ?", [pluginOwnerKey(identity)]);
    await repo.run("UPDATE plugins SET owner_identity = NULL, owner_key = NULL WHERE owner_identity = ?", [
      identity,
    ]);
    // AI 生成场景是公共内容：只抹生成者归属，不删内容（与 llm_usage 同口径）。
    await repo.run("UPDATE scene_generated SET created_by = NULL WHERE created_by = ?", [identity]);
    // 以下是「一个表多种归属形态」的特例，通用循环覆盖不到：
    // 默认金库 + CRDT 编辑日志（`crdt:<id>` 是独立行，精确匹配删不到）
    await repo.run("DELETE FROM user_vault_sync WHERE user_id = ?", [identity]);
    await repo.run("DELETE FROM user_vault_sync WHERE user_id = ?", ["crdt:" + identity]);
    // 身份别名/合并记录：alias/canonical、source/target 双列归属
    await repo.run("DELETE FROM identity_aliases WHERE alias = ? OR canonical = ?", [identity, identity]);
    await repo.run("DELETE FROM identity_merges WHERE source = ? OR target = ?", [identity, identity]);
  // auth_tokens 的 user_id 存裸 UUID（凭据用户注册/重置以原始 users.id 落库），
  // 通用循环只按 canonical 删会漏掉；凭据分支再按裸 UUID 删一次，避免残留令牌被冒用。
  if (credentialId) {
    await repo.run("DELETE FROM auth_tokens WHERE user_id = ?", [credentialId]);
  }

    // 同步扣减活跃插件安装数与星标数，避免重复注册-安装/星标-注销造成计数无限膨胀与失真
    const activeInstallRows = await repo.raw(
      "SELECT plugin_id FROM plugin_installs WHERE identity = ? AND removed_at IS NULL",
      [identity],
    );
    for (const row of activeInstallRows) {
      await repo.run(
        "UPDATE plugins SET install_count = CASE WHEN install_count > 0 THEN install_count - 1 ELSE 0 END WHERE id = ?",
        [row.plugin_id],
      );
    }
    const starredRows = await repo.raw("SELECT plugin_id FROM plugin_stars WHERE identity = ?", [identity]);
    for (const row of starredRows) {
      await repo.run(
        "UPDATE plugins SET star_count = CASE WHEN star_count > 0 THEN star_count - 1 ELSE 0 END WHERE id = ?",
        [row.plugin_id],
      );
    }
    // 「有用」投票（P2-3）：删票前按 review_id 扣减各评价的 helpful_count，
    // 票行是 custom 域、通用循环跳过，下面的显式 DELETE 才清票。
    const helpfulVoteRows = await repo.raw(
      "SELECT review_id FROM plugin_review_helpful_votes WHERE identity = ?",
      [identity],
    );
    for (const row of helpfulVoteRows) {
      await repo.run(
        "UPDATE plugin_reviews SET helpful_count = CASE WHEN helpful_count > 0 THEN helpful_count - 1 ELSE 0 END WHERE id = ?",
        [row.review_id],
      );
    }

    await repo.run("DELETE FROM plugin_installs WHERE identity = ?", [identity]);
    await repo.run("DELETE FROM plugin_stars WHERE identity = ?", [identity]);
    await repo.run("DELETE FROM plugin_review_helpful_votes WHERE identity = ?", [identity]);
    // 评价/会话/通知/个人令牌已由上面的通用循环删除（见 data-inventory.ts）。
    // 用量保留聚合价值但抹掉身份（可逆性为零，等同匿名化）。
    await repo.run("UPDATE llm_usage SET identity = NULL WHERE identity = ?", [identity]);
    // 本人名下的工作区记录（workspaces:<id> 与成员名册）。其他成员的工作区不受影响。
    // 新表为主；同时清 vault 里的历史残留（迁移失败/未跑到的部署也能删干净）。
    await repo.run("DELETE FROM user_workspace_blobs WHERE user_id = ? OR user_id LIKE ? ESCAPE '\\'", [
      "workspaces:" + identity,
      escapeLikePrefix("ws_members:" + identity + ":") + "%",
    ]);
    await repo.run("DELETE FROM user_vault_sync WHERE user_id = ? OR user_id LIKE ? ESCAPE '\\'", [
      "workspaces:" + identity,
      escapeLikePrefix("ws_members:" + identity + ":") + "%",
    ]);
    // 账号行真删：凭据用户删裸 UUID 行，OAuth 用户删 canonical 行；内置 admin 永远不删。
    // 同时清理 Better Auth 核心四表（user / account / session / verification）：
    // 这些表对凭据用户存裸 UUID，通用循环按 canonical 删会漏掉，导致注销后仍可登录且邮箱永久被 UNIQUE 锁死。
    const betterAuthUserIds = credentialId ? [credentialId, identity] : [identity];
    const emailsToPurge = new Set<string>();
    for (const uid of betterAuthUserIds) {
      if (!uid || uid === "admin") continue;
      try {
        const baUsers = (await repo.raw("SELECT email FROM \"user\" WHERE id = ?", [uid])) as Array<{ email?: unknown }>;
        for (const r of baUsers) {
          if (typeof r.email === "string" && r.email.trim()) emailsToPurge.add(r.email.trim());
        }
        await repo.run("DELETE FROM \"session\" WHERE user_id = ?", [uid]);
        await repo.run("DELETE FROM \"account\" WHERE user_id = ?", [uid]);
        await repo.run("DELETE FROM \"user\" WHERE id = ? AND id <> 'admin'", [uid]);
      } catch {
        // 兼容未跑 Better Auth 迁移的极简测试库：核心表不存在时忽略，不阻断旧表清理
      }
    }
    for (const email of emailsToPurge) {
      try {
        await repo.run("DELETE FROM \"verification\" WHERE identifier = ?", [email]);
      } catch {
        // 同上
      }
    }

    if (credentialId) {
      // 凭据账号行：主键是裸 UUID，按 id + source='local' + 排除内置 admin 锚定删除；
      // 绝不写无锚定的 DELETE FROM users WHERE source='local'。
      await repo.run(
        "DELETE FROM users WHERE id = ? AND source = 'local' AND id <> 'admin'",
        [credentialId],
      );
    } else {
      // OAuth 账号行：只删 canonical 形态（含 ':'）—内置管理员账号 id 不含 ':'，不会被误删。
      await repo.run("DELETE FROM users WHERE id = ? AND id LIKE '%:%'", [identity]);
    }

    return counts;
  });
}
