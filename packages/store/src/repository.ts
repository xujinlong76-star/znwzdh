import { getDbAccessState, isActiveTransaction, registerDbAccessAlias } from "./db-access.ts";
import {
  type Category,
  type Collection,
  type CollectionKind,
  type CollectionSiteItem,
  type Site,
  type SiteRelation,
  type SiteStatus,
  type FacetGroupSummary,
  type SkosConcept,
  type TaxonomyProposal,
  type TaxonomyProposalKind,
  type SiteOfflineArchive,
} from "@navhub/core";
import type { Db, DbRow } from "./driver.ts";
// ADR-0012 P2 段二：访问器接口层用 drizzle 双驱动精确实例类型（type-only，零运行时依赖）。
// 不用 any：apps 侧 drizzleAdapter 接线要靠这里做编译期静态保护。
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { betterAuthSchema } from "./schema.ts";
import { collectionInPredicate } from "./sql-in.ts";
import type { SyncPageRequest } from "./sync-protocol.ts";
import { isWriteStatement } from "./sql-statement.ts";
import type {
    ApiTokenRecord,
    AuditLogRecord,
    CategoryDistributionItem,
    CategorySemanticDetail,
    SiteKnowledgeGraph,
    MatchedSiteRelation,
    DashboardOverview,
    FavoriteFolderRecord,
    FavoriteRecord,
    JobRecord,
    MaintenanceStatus,
    SecurityOverview,
    SiteInput,
    SitePatch,
    SiteRadarRecord,
    TagAliasRecord,
    TagWithCount,
    UserProfileRecord,
    UserRecord,
    UserVaultRecord,
} from "./repository/records.ts";

import * as sitesRepo from "./repository/sites.ts";
import * as sitesBatchRepo from "./repository/sites-batch.ts";
import * as categoriesRepo from "./repository/categories.ts";
import * as registrySeedRepo from "./repository/category-registry.ts";
import * as embeddingsRepo from "./repository/embeddings.ts";
import * as statsRepo from "./repository/stats.ts";
import * as dashboardRepo from "./repository/dashboard.ts";
import * as eventsRepo from "./repository/events.ts";
import * as llmUsageRepo from "./repository/llm-usage.ts";
import * as llmPriceRepo from "./repository/llm-prices.ts";
import * as llmQuotaRepo from "./repository/llm-quota.ts";
import * as navVersionRepo from "./repository/nav-version.ts";
import * as healthRepo from "./repository/health.ts";
import * as popularityRepo from "./repository/popularity.ts";
import * as categorySortRepo from "./repository/category-sort.ts";
import * as categoryAlignRepo from "./repository/category-align.ts";
import * as screenshotsRepo from "./repository/screenshots.ts";
import * as tagsRepo from "./repository/tags.ts";
import * as favoritesRepo from "./repository/favorites.ts";
import * as watchlistRepo from "./repository/watchlist.ts";
import * as examFollowsRepo from "./repository/exam-follows.ts";
import * as hotlistRepo from "./repository/hotlist.ts";
import * as behaviorRepo from "./repository/behavior.ts";

import * as siteReportsRepo from "./repository/site-reports.ts";
import * as newsRepo from "./repository/news.ts";
import * as profilesRepo from "./repository/profiles.ts";
import * as vaultRepo from "./repository/vault.ts";
import * as workspaceBlobRepo from "./repository/workspace-blobs.ts";
import * as historyRepo from "./repository/history.ts";
import * as sessionsRepo from "./repository/sessions.ts";
import type { SessionDeviceRecord } from "./repository/sessions.ts";
import * as notificationsRepo from "./repository/notifications.ts";
import * as dramaCheckRepo from "./repository/drama-check.ts";
import * as usersRepo from "./repository/users.ts";
import * as authTokensRepo from "./repository/auth-tokens.ts";
import * as tokensRepo from "./repository/tokens.ts";
import * as collectionsRepo from "./repository/collections.ts";
import * as submissionReviewsRepo from "./repository/submission-reviews.ts";
export type { SubmissionFeedbackItem, SubmissionReviewRecord } from "./repository/submission-reviews.ts";
import * as publicPagesRepo from "./repository/public-pages.ts";
export type { PublicPage, PublicPageStatus } from "./repository/public-pages.ts";
import * as compareSnapshotsRepo from "./repository/compare-snapshots.ts";
export type { ComparisonSnapshot } from "./repository/compare-snapshots.ts";
import * as compareSnapshotSharesRepo from "./repository/compare-snapshot-shares.ts";
export type {
  ComparisonSnapshotShare,
  ComparisonSnapshotShareStatus,
  PublishedComparisonItem,
} from "./repository/compare-snapshot-shares.ts";
import * as sitePricesRepo from "./repository/site-prices.ts";
export type {
  SitePriceCurrency,
  SitePricePeriod,
  SitePriceRecord,
  SitePriceSourceType,
  UpsertSitePriceInput,
} from "./repository/site-prices.ts";
import * as analyticsRepo from "./repository/analytics.ts";
import * as jobsRepo from "./repository/jobs.ts";
import * as systemRepo from "./repository/system.ts";
import * as llmConfigRepo from "./repository/llm-config.ts";
import * as maintenanceRepo from "./repository/maintenance.ts";
import * as taxonomyRepo from "./repository/taxonomy-governance.ts";
import * as pluginsRepo from "./repository/plugins.ts";
import * as ioRepo from "./repository/io.ts";
import * as identityRepo from "./repository/identity.ts";
import * as settingsRepo from "./repository/settings.ts";
import * as customSitesRepo from "./repository/custom-sites.ts";
import * as wantedSearchesRepo from "./repository/wanted-searches.ts";
import * as userDataRepo from "./repository/user-data.ts";
import * as userDataImportRepo from "./repository/user-data-import.ts";
import * as safetyRepo from "./repository/safety.ts";
import * as crawlSourcesRepo from "./repository/crawl-sources.ts";
export type { CrawlSourceKind, CrawlSourceRecord } from "./repository/crawl-sources.ts";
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
/**
 * 数据仓储。
 *
 * 这一层是「NavSphere 的 JSON 世界」与「真实数据库」之间的翻译层。
 * NavSphere 全站只通过 getFileContent/commitFile 读写 3 个 JSON 文件，
 * 因此只要本层能提供等价语义，前端就完全不需要改。
 *
 * 关键点：写入时必须同步维护 fts_tokens / pinyin_* 这些检索线索，
 * 否则搜索会静默失效（而不是报错）——这是最容易埋雷的地方。
 */
/**
 * better-auth drizzleAdapter 接线所需的既有 Drizzle 实例句柄（ADR-0012 P2 段二）。
 *
 * `orm` 用 drizzle 双驱动真实实例类型的联合（带 betterAuthSchema 作 TSchema），
 * **不是 any**：apps 侧接线时表名/列名/provider 写错可在编译期报错。
 * 运行时实例由 driver.ts 的 `drizzle(raw)` / `drizzle(pool)` 构造（未传 schema 参数），
 * 但 drizzle 的 schema 仅参与类型推导与关系查询，表定义本身来自 schema.ts 的表对象，
 * 故此处把 TSchema 精确化为 betterAuthSchema 不影响适配器实际读写。
 */
export type BetterAuthDrizzleOrm =
  | BetterSQLite3Database<typeof betterAuthSchema>
  | NodePgDatabase<typeof betterAuthSchema>;

export interface BetterAuthOrmHandle {
  /** driver.ts 每次开库构造的 Drizzle 实例（与 Db.orm 同一引用，精确类型） */
  readonly orm: BetterAuthDrizzleOrm;
  /** 仓库方言：'sqlite' | 'pg' */
  readonly dialect: string;
  /** better-auth drizzleAdapter 的 provider 口径：'sqlite' | 'postgres' */
  readonly provider: "sqlite" | "postgres";
}

/**
 * 编译期守卫：直接钉住接口字段 `BetterAuthOrmHandle["orm"]` 非 any。
 * 一旦有人把 orm 字段改回 any（或被 any 污染），`IsAny<any>` → true，
 * `_AssertOrmNotAny` → never，下面赋值立即类型错误 → typecheck 门禁 exit 1。
 * 放在 src 目录下（store tsconfig 的 include 覆盖 src 全部 ts），根 typecheck 一定扫描到。
 */
type IsAny<T> = 0 extends (1 & T) ? true : false;
type _AssertOrmNotAny = IsAny<BetterAuthOrmHandle["orm"]> extends false ? true : never;
const _ormTypeGuard: _AssertOrmNotAny = true;
void _ormTypeGuard;

export class Repository {
  /** @internal 仓储上下文：供 repository/* 域函数使用，对外视为内部 API */
  readonly db: Db;
  /** @internal token 触点节流表：供 repository/tokens 使用 */
  readonly tokenTouchAt = new Map<string, number>();
  /**
   * 「当前异步上下文已在事务内」标记。
   *
   * 不能用实例上的计数器（原 `txDepth`）判断嵌套：那是**跨请求共享**的状态，
   * A 请求开事务后，B 请求看到计数 > 0 就会绕过 BEGIN 直接执行，
   * 其写入被并入 A 的事务 —— A 回滚时 B 已「提交」的数据一起消失。
   * AsyncLocalStorage 把判断范围收窄到「同一条异步调用链」，并发请求互不可见。
   *
   * 必须与 SqliteVecStore / dashboard / maintenance / search 等直读域模块共用同一
   * AsyncLocalStorage 与同一把闸门，否则同一物理库会出现两套互不相识的锁，事务隔离失效。
   * 由 db-access.ts 的共享 state 提供，见构造函数。
   */
  private readonly txContext: ReturnType<typeof getDbAccessState>["txContext"];
  /**
   * 事务 / 普通查询互斥闸门（复用 db-access.ts 的共享实例）。
   *
   * SQLite 只有一个连接；PostgreSQL 分支为了原子性会临时把 `db.pg` 指向独占连接。
   * 事务期间必须阻止普通查询插进同一个连接，否则事务回滚会连带丢失外部写入。
   */
  private readonly dbGate: ReturnType<typeof getDbAccessState>["gate"];
  /** 集合绑定（json_each / ANY）能力探测结果：null = 尚未探测 */
  private collectionBindOk: boolean | null = null;

/** 构造仓储：用 Proxy 包装 db，使事务内 db.pg 路由到事务独占的 PG 连接，事务外回落到连接池。 */
  constructor(db: Db) {
    // 代理 db 对象：当处于事务作用域且存在事务独占 PG 连接时，db.pg 自动安全路由到该连接，
    // 彻底解耦对全局共享 db.pg 单例属性的破坏性重写，保证并发只读查询不受阻塞且避免连接池引用损坏。
    this.db = new Proxy(db, {
// Proxy 的 get 拦截：事务活跃且有独占 PG 连接时返回该连接，否则走默认读取。
      get: (target, prop, receiver) => {
        if (prop === 'pg') {
          const store = this.txContext.getStore();
          // 只有「活跃事务」才路由到独占连接；事务结束后滞留的旧 context（active=false）
          // 不能再借用已释放的 pgClient，必须回到 pool。
          if (isActiveTransaction(store) && store?.pgClient) return store.pgClient;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    // repo.db 是 PG 事务连接路由用的 Proxy。域模块若仍以 repo.db 为键，会给同一物理库
    // 再建一套闸门/AsyncLocalStorage，事务隔离随之失效——把 Proxy 注册为原始 db 的别名，
    // 两者共享同一 state（gate + txContext）。
    const state = registerDbAccessAlias(this.db, db);
    this.txContext = state.txContext;
    this.dbGate = state.gate;
  }

  /**
   * ADR-0012 P2 段二 · better-auth 官方 drizzleAdapter 接线点（additive，不改既有行为）。
   *
   * 仓库每次 openDb 都已在 driver.ts 构造 Drizzle 实例并挂在 Db.orm 上
   *（sqlite `drizzle(raw)` / pg `drizzle(pool)`）；本方法只把该既有实例与方言透出，
   * 供 apps 侧 `drizzleAdapter(repo.drizzleOrm().orm, { provider, schema: betterAuthSchema })`
   * 直接消费——apps 无需自己 import drizzle-orm、无需新建连接、无需改 lock。
   *
   * 返回的是**同一引用**（不是副本）：`this.db` 是 PG 事务路由用的 Proxy，
   * 但 `orm` 属性经 Reflect.get 原样透传，故 `this.db.orm === db.orm`。
   * dialect 映射按裁决：`'sqlite' → 'sqlite'`、`'pg' → 'postgres'`（better-auth provider 口径）。
   */
  drizzleOrm(): BetterAuthOrmHandle {
    return {
      // driver 构造的是未绑 schema 的裸 drizzle 实例；better-auth 适配器按其 schema
      // 口径消费同一引用，这里做一次显式收窄（运行时引用不变）。
      orm: this.db.orm as unknown as BetterAuthDrizzleOrm,
      dialect: this.db.dialect,
      provider: this.db.dialect === "pg" ? "postgres" : "sqlite",
    };
  }

  async withTransaction<T>(action: () => Promise<T>): Promise<T> {
    // 真嵌套（同一异步调用链、外层事务仍活跃）：复用外层事务，不重复 BEGIN
    if (isActiveTransaction(this.txContext.getStore())) return action();

    // 写锁覆盖整个 BEGIN ... COMMIT，普通查询在此期间排队
    return this.dbGate.write(() => this.runTransaction(action));
  }

  /**
   * 只重试单条语句（BEGIN / COMMIT），绝不重跑整个 action。
   *
   * 历史缺陷：把 BEGIN + action + COMMIT 包在同一个循环里遇到 BUSY 就整体重试，
   * 导致 action 的副作用（外部写、发消息）被执行多次。BEGIN 失败时 action 还没跑，
   * 可以重试；COMMIT 失败时 action 已经产生副作用，只能重试 COMMIT 本身。
   */
  private async execWithBusyRetry(exec: () => void): Promise<void> {
    let lastErr: unknown = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        exec();
        return;
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        if (!/BUSY|LOCKED/i.test(msg) || attempt === 3) throw err;
        await new Promise((r) => setTimeout(r, 50 * 2 ** (attempt - 1)));
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
  }

  private async runTransaction<T>(action: () => Promise<T>): Promise<T> {
    if (this.db.dialect === "sqlite" && this.db.sqlite) {
      try { this.db.sqlite.exec("PRAGMA busy_timeout = 5000"); } catch { /* ignore */ }
      // BEGIN 可重试：此刻 action 尚未执行。
      await this.execWithBusyRetry(() => this.db.sqlite!.exec("BEGIN IMMEDIATE"));
      // 事务上下文对象按引用被子异步链捕获；事务结束必须翻转 active，
      // 否则延迟回调仍持有旧 context 绕过闸门，读到回滚掉的数据。
      const ctx = { inTx: true, active: true, pgClient: undefined as unknown };
      let result: T;
      try {
        result = await this.txContext.run(ctx, action);
      } catch (err) {
        try { this.db.sqlite.exec("ROLLBACK"); } catch { /* ignore */ }
        throw err;
      } finally {
        ctx.active = false;
      }
      // COMMIT 只重试 COMMIT 本身；BUSY 不回滚（事务已生效，回滚反而丢失提交）。
      await this.execWithBusyRetry(() => this.db.sqlite!.exec("COMMIT"));
      return result;
    } else if (this.db.dialect === "pg" && this.db.pg) {
      // PG 死锁（40P01）/序列化失败（40001）：受害事务已被 PG 整体
      // 回滚，DB 副作用未生效，按 PG 官方建议整体重试（上限 3 次、
      // 指数退避）。与 SQLite BUSY 的 COMMIT 只重试不同：死锁发生在
      // 事务中途，COMMIT 尚未发出，重放 action 不会重复已提交写。
      // round22 跨方言测试实证：mergeIdentity 并发下死锁偶发。
      for (let attempt = 1; ; attempt++) {
        try {
          return await this.runPgTransactionOnce(action);
        } catch (err) {
          const code = (err as { code?: string } | null)?.code;
          if ((code !== "40P01" && code !== "40001") || attempt >= 3) throw err;
          await new Promise((r) => setTimeout(r, 50 * 2 ** (attempt - 1)));
        }
      }
    }
    const ctx = { inTx: true, active: true, pgClient: undefined as unknown };
    try {
      return await this.txContext.run(ctx, action);
    } finally {
      ctx.active = false;
    }
  }

  /** PG 单次事务尝试（死锁重试由 runTransaction 外层循环负责）。 */
  private async runPgTransactionOnce<T>(action: () => Promise<T>): Promise<T> {
    // 必须在独占连接上跑 BEGIN/COMMIT，否则 pool 会把语句打散到不同连接，原子性丢失。
    const poolAny = this.db.pg as unknown as {
      query(sql: string, params?: unknown[]): Promise<unknown>;
      connect(): Promise<{ query(sql: string, params?: unknown[]): Promise<unknown>; release(): void }>;
    };
    if (typeof poolAny.connect === "function") {
      const client = await poolAny.connect();
      const ctx = { inTx: true, active: true, pgClient: client as unknown };
      try {
        await client.query("BEGIN", []);
        const result = await this.txContext.run(ctx, action);
        await client.query("COMMIT", []);
        return result;
      } catch (err) {
        try { await client.query("ROLLBACK", []); } catch { /* ignore */ }
        throw err;
      } finally {
        ctx.active = false;
        client.release();
      }
    }
    const ctx = { inTx: true, active: true, pgClient: undefined as unknown };
    try {
      await this.db.pg!.query("BEGIN");
      const result = await this.txContext.run(ctx, action);
      await this.db.pg!.query("COMMIT");
      return result;
    } catch (err) {
      try { await this.db.pg!.query("ROLLBACK"); } catch { /* ignore */ }
      throw err;
    } finally {
      ctx.active = false;
    }
  }

  /* ------------------------- 站点 ------------------------- */

  async listSites(filter: { categoryId?: string | undefined; status?: SiteStatus | undefined; excludeStatuses?: SiteStatus[] | undefined; limit?: number | undefined; offset?: number | undefined; source?: string | undefined; facets?: Record<string, string[]> | undefined; cursor?: string | undefined} = {}): Promise<Site[]> {
    return sitesRepo.listSites(this, filter);
  }

  /**
   * 全量站点（快照层专用，不分页；普通列表请用 listSites）。
   *
   * `facets: false` 省掉一条按站点数计代价的分面聚合查询 —— 快照投影里没有分面字段。
   */
  async listAllSites(limit?: number | undefined, options: { facets?: boolean | undefined} = {}): Promise<Site[]> {
    return sitesRepo.listAllSites(this, limit, options);
  }

  /** 首轮补探队列：从未探测的活跃站点（未探测优先、老站点优先），见 sites.ts 的说明 */
  async listUncheckedSites(limit = 100): Promise<Site[]> {
    return sitesRepo.listUncheckedSites(this, limit);
  }

  /** 复核队列：已探测站点里最久没查的排最前 */
  async listStalestCheckedSites(limit = 100): Promise<Site[]> {
    return sitesRepo.listStalestCheckedSites(this, limit);
  }

  /** 巡检覆盖面基数（未探测 / 已探测），用于把未知状态的存量写进任务事件 */
  async countSitesByPatrolState(): Promise<{ unchecked: number; checked: number }> {
    return sitesRepo.countSitesByPatrolState(this);
  }

  /** 导航快照版本号（P1-1）：单行主键点查；取不到返回 null，见 repository/nav-version.ts */
  async readNavDataVersion(): Promise<number | null> {
    return navVersionRepo.readNavDataVersion(this);
  }

  /** 版本号触发器探针：present/missing 供 /api/health 与测试核对 */
  async navVersionProbe(): Promise<navVersionRepo.NavVersionProbe> {
    return navVersionRepo.navVersionProbe(this);
  }

/** 按 id 批量取站点（id → 站点）。 */
  async getSitesByIds(ids: string[]): Promise<Map<string, Site>> {
    return sitesRepo.getSitesByIds(this, ids);
  }

  /** U-7 对比公开维度：站点在各自分类内的热度名次（见 sites.ts 口径）。 */
  async categoryRanksForSites(
    sites: readonly Pick<Site, "id" | "categoryId">[],
  ): Promise<Map<string, { rank: number; total: number }>> {
    return sitesRepo.categoryRanksForSites(this, sites);
  }

  /** @internal repository/* 域函数使用 */
  selectSitesSql(): string {
    return sitesRepo.selectSitesSql(this);
  }

/** 按标签相似取同类站点（默认 6 个）。 */
  async listSimilarSitesByTags(siteId: string, limit = 6): Promise<Site[]> {
    return sitesRepo.listSimilarSitesByTags(this, siteId, limit);
  }

/** 按 id 或 URL 取站点；找不到返回 null。 */
  async getSite(idOrUrl: string): Promise<Site | null> {
    return sitesRepo.getSite(this, idOrUrl);
  }

  /** P1-4A 批量站点摘要（id→{title,url}）：一条 IN 查询 + 别名兜底，消除列表 N+1。 */
  async getSiteSummariesByIds(ids: string[]) { return sitesBatchRepo.getSiteSummariesByIds(this, ids); }
  /** P1-4A 批量启停站点：存在性 IN + 单条 UPDATE，返回成功解析的输入 id 集合。 */
  async batchSetSitesEnabled(ids: string[], enabled: boolean) { return sitesBatchRepo.batchSetSitesEnabled(this, ids, enabled); }

/** 取已软删的站点；找不到或未删除返回 null。 */
  async getDeletedSite(id: string): Promise<Site | null> {
    return sitesRepo.getDeletedSite(this, id);
  }

/** 按规范化 URL 找站点；找不到返回 null。 */
  async findSiteByUrl(url: string): Promise<Site | null> {
    return sitesRepo.findSiteByUrl(this, url);
  }

  /** 批量 URL 去重：一次 IN 查询替代 N 次 findSiteByUrl（批量导入/恢复用）。 */
  async findExistingSiteUrls(urls: string[]): Promise<Set<string>> {
    return sitesRepo.findExistingSiteUrls(this, urls);
  }

/** 新建站点（写站点行与标签关联）。 */
  async createSite(input: SiteInput): Promise<Site> {
    return sitesRepo.createSite(this, input);
  }

/** 以指定 id 新建站点（恢复 / 导入用）。 */
  async createSiteWithId(input: SiteInput & { id: string }): Promise<Site> {
    return sitesRepo.createSiteWithId(this, input);
  }

  /**
   * 批量插入站点（备份恢复专用）：多值 INSERT + 批量标签 + 可选回读。
   * 语义与 createSite 的「新建」分支对齐，不处理软删 id 复活。
   */
  async insertSitesBulk(
    inputs: Array<SiteInput & { id: string; createdAt?: number | undefined }>,
    options: { hydrate?: boolean } = {},
  ): Promise<{
    count: number;
    sites: Site[];
    skipped: Array<{ id: string; url: string; urlKey: string; existingSiteId?: string }>;
  }> {
    return sitesRepo.insertSitesBulk(this, inputs, options);
  }

/** 局部更新站点；找不到返回 null。 */
  async updateSite(id: string, patch: SitePatch): Promise<Site | null> {

    return sitesRepo.updateSite(this, id, patch);
  }

/**
   * 批量重算站点检索索引列（`fts_tokens` / 拼音），**零回读**，供 reindex 用。
   * 语义与逐行 `updateSite` 等价的部分：索引字段取自同一套 `buildIndexFields`；
   * 不等价的部分（有意）：不重写 title / description / metadata，也不返回整行。
   */
  async reindexSiteSearch(rows: sitesRepo.SiteSearchIndexInput[]): Promise<number> {
    return sitesRepo.reindexSiteSearch(this, rows);
  }

  /**
   * W285：防御式一键重算（只修「活跃但索引为空」的站点，幂等）。
   * 调用方：任何批量写收尾；返回本次重算行数，第二遍恒为 0。
   * 注：insertSitesBulk(hydrate:false) 已写入索引列，不是空索引来源（W277 假设已证伪）。
   */
  async reindexAllSiteSearch(limit?: number): Promise<number> {
    return sitesRepo.reindexAllSiteSearch(this, limit);
  }

/** 软删站点：置 deleted_at，不删行；不存在或已软删也返回 true。 */
  async deleteSite(id: string): Promise<boolean> {
    return sitesRepo.deleteSite(this, id);
  }

  /** 快照写回（P1-2）：先 diff，再按「更新 / 复活 / 新增 / 软删」四类批量落库 */
  async listDeletedSiteIds(ids: string[]): Promise<Set<string>> {
    return sitesRepo.listDeletedSiteIds(this, ids);
  }

/** 快照写回：批量更新已存在的站点行，返回入参行数（非实际更新行数）。 */
  async updateSitesFromSnapshot(rows: sitesRepo.SnapshotSiteWrite[]): Promise<number> {
    return sitesRepo.updateSitesFromSnapshot(this, rows);
  }

/** 快照写回：复活已软删的站点行，返回入参行数（非实际复活行数）。 */
  async reviveSitesFromSnapshot(rows: sitesRepo.SnapshotSiteWrite[]): Promise<number> {
    return sitesRepo.reviveSitesFromSnapshot(this, rows);
  }

/** 批量软删站点，返回入参 id 个数（非实际更新行数）。 */
  async softDeleteSites(ids: string[]): Promise<number> {
    return sitesRepo.softDeleteSites(this, ids);
  }

/** 恢复已软删的站点；找不到返回 null。 */
  async restoreSite(id: string): Promise<Site | null> {
    return sitesRepo.restoreSite(this, id);
  }

/** 彻底删除站点行及全部附属行，不可逆；不存在也返回 true。 */
  async purgeSite(id: string): Promise<boolean> {
    return sitesRepo.purgeSite(this, id);
  }

/** 列已软删的站点（默认 100 条）。 */
  async listDeletedSites(limit = 100): Promise<Site[]> {
    return sitesRepo.listDeletedSites(this, limit);
  }

  async reorderSites(order: Array<{ id: string; sort: number }>): Promise<void> {
    return sitesRepo.reorderSites(this, order);
  }

/** 重置某站点的标签集合（写关联表）。 */
  async setSiteTags(siteId: string, tagNames: string[]): Promise<void> {
    return sitesRepo.setSiteTags(this, siteId, tagNames);
  }

/** 重置某站点的分面属性（写 facets 表）。 */
  async setSiteFacets(siteId: string, facets: Record<string, string[] | string | null | undefined>): Promise<void> {
    return sitesRepo.setSiteFacets(this, siteId, facets);
  }

/** 某分面缺失时才补值；已有值不覆盖。 */
  async fillSiteFacetIfAbsent(siteId: string, facetKey: string, facetValue: string): Promise<void> {
    return sitesRepo.fillSiteFacetIfAbsent(this, siteId, facetKey, facetValue);
  }

/** 取某站点的全部分面属性。 */
  async getSiteFacets(siteId: string): Promise<Record<string, string[]>> {
    return sitesRepo.getSiteFacets(this, siteId);
  }

  async categoryRankOf(site: { id: string; categoryId: string; sort: number; trendScore?: number }): Promise<{ rank: number; total: number } | null> {
    return sitesRepo.categoryRankOf(this, site);
  }

  async categoryRanksOf(sites: Array<{ id: string; categoryId: string }>): Promise<Map<string, { rank: number; total: number } | null>> {
    return sitesRepo.categoryRanksOf(this, sites);
  }

/** 按分面过滤，返回匹配的站点 id。 */
  async filterSiteIdsByFacets(facets: Record<string, string[] | string | null | undefined>): Promise<string[]> {
    return sitesRepo.filterSiteIdsByFacets(this, facets);
  }

  async listFacetsSummary(filter?: { categoryId?: string | undefined; tag?: string | undefined }): Promise<FacetGroupSummary[]> {
    return sitesRepo.listFacetsSummary(this, filter);
  }

/** 重置某站点的出站关联（写 relations 表）。 */
  async setSiteRelations(siteId: string, relations: SiteRelation[]): Promise<void> {
    return sitesRepo.setSiteRelations(this, siteId, relations);
  }

/** 取某站点的出站关联。 */
  async getSiteRelations(siteId: string): Promise<SiteRelation[]> {
    return sitesRepo.getSiteRelations(this, siteId);
  }

/** 取某站点的出站 / 入站 / 全部关联。 */
  async getDetailedSiteRelations(siteId: string): Promise<{ outgoing: SiteRelation[]; incoming: SiteRelation[]; all: SiteRelation[] }> {
    return sitesRepo.getDetailedSiteRelations(this, siteId);
  }

/** 取某站点的知识图谱邻居；找不到返回 null。 */
  async getSiteKnowledgeGraph(siteId: string, maxNeighbors?: number): Promise<SiteKnowledgeGraph | null> {
    return sitesRepo.getSiteKnowledgeGraph(this, siteId, maxNeighbors);
  }

/** 按查询文本匹配站点关联（默认 5 条）。 */
  async findRelationsByQuery(query: string, limit = 5): Promise<MatchedSiteRelation[]> {
    return sitesRepo.findRelationsByQuery(this, query, limit);
  }

/** 保存站点离线归档快照。 */
  async saveSiteArchive(archive: SiteOfflineArchive): Promise<void> {
    return sitesRepo.saveSiteArchive(this, archive);
  }

/** 取某站点的最新离线归档；没有返回 null。 */
  async getLatestSiteArchive(siteId: string): Promise<SiteOfflineArchive | null> {
    return sitesRepo.getLatestSiteArchive(this, siteId);
  }

  /** 站点 AI 透视的持久结果；model/提示词指纹不匹配或 JSON 损坏时返回 null（调用方重算） */
  async getSiteRadar(
    siteId: string,
    expectedModel: string,
    expectedSrc: string
  ): Promise<SiteRadarRecord | null> {
    return sitesRepo.getSiteRadar(this, siteId, expectedModel, expectedSrc);
  }

  /** 只写大模型真实产出，降级兜底文案不写（否则一次失败永久固化） */
  async saveSiteRadar(siteId: string, radar: unknown, model: string, src: string): Promise<void> {
    return sitesRepo.saveSiteRadar(this, siteId, radar, model, src);
  }

  /** @internal repository/* 域函数使用 */
  async upsertTag(name: string, slug: string, group = "topic"): Promise<string> {
    return sitesRepo.upsertTag(this, name, slug, group);
  }


  /* ------------------------- 类目 ------------------------- */

  async listCategories(): Promise<Category[]> {
    return categoriesRepo.listCategories(this);
  }

  async listCategoriesPage(
    filter: { limit?: number | undefined; offset?: number | undefined; parentId?: string | null | undefined; level?: number | undefined; cursor?: string | undefined} = {}
  ): Promise<{ items: Category[]; total: number; limit: number; offset: number; nextCursor: string | null }> {
    return categoriesRepo.listCategoriesPage(this, filter);
  }

/** 各类目的站点数（categoryId → 站点数）。 */
  async categorySiteCounts(): Promise<Array<{ categoryId: string; sites: number }>> {
    return categoriesRepo.categorySiteCounts(this);
  }

/** 按 id 取类目；找不到返回 null。 */
  async getCategory(id: string): Promise<Category | null> {
    return categoriesRepo.getCategory(this, id);
  }

  /** 按 slug 取类目（/category/{slug} 的读路径；slug 全局唯一） */
  async getCategoryBySlug(slug: string): Promise<Category | null> {
    return categoriesRepo.getCategoryBySlug(this, slug);
  }

/** 取类目及其语义详情（别名 / 关联类目等）；找不到返回 null。 */
  async getCategoryWithSemantic(id: string): Promise<CategorySemanticDetail | null> {
    return categoriesRepo.getCategoryWithSemantic(this, id);
  }

/** 导出 SKOS 概念清单（类目本体导出用）。 */
  async exportSkosConcepts(baseUri?: string): Promise<SkosConcept[]> {
    return categoriesRepo.exportSkosConcepts(this, baseUri);
  }

  async createCategory(input: categoriesRepo.CreateCategoryInput): Promise<Category> {
    return categoriesRepo.createCategory(this, input);
  }

/** 按标题确保类目存在（缺则建），返回类目 id。 */
  async ensureCategory(title: string, source?: string): Promise<string> {
    return categoriesRepo.ensureCategory(this, title, source);
  }

  /** 「未分类」兜底类目（固定 id cat-uncategorized），缺则建 */
  async ensureUncategorized(): Promise<string> {
    return categoriesRepo.ensureUncategorized(this);
  }

  /** 站点归属的边界校验：类目存在且不是「一级根」（未分类除外）；写入口据此返回 400，成功时回吐解析后的真实 id */
  async checkSiteCategoryAttachment(
    categoryId: string | null | undefined,
  ): Promise<{ ok: true; categoryId: string | null } | { ok: false; error: string }> {
    return categoriesRepo.checkSiteCategoryAttachment(this, categoryId);
  }

  /** 权威树：补齐单个条目（含它的父级）；slug 不在树里返回 null，调用方走「未分类 + 提案」 */
  async ensureRegistryCategory(slug: string): Promise<Category | null> {
    return registrySeedRepo.ensureRegistryCategory(this, slug);
  }

  /** 权威树全量播种（幂等，装包/富化前都能安全调用） */
  async seedCategoryRegistry(): Promise<{ total: number; created: number; patched: number; failed: string[]; moved: number; removedRoots: string[] }> {
    return registrySeedRepo.seedCategoryRegistry(this);
  }

/** 移动类目到新父级；找不到返回 null。 */
  async moveCategory(id: string, parentId: string | null): Promise<Category | null> {
    return categoriesRepo.moveCategory(this, id, parentId);
  }

  /** @internal repository/* 域函数使用 */
  async replaceAnchorPrefix(oldPrefix: string, newPrefix: string): Promise<void> {
    return categoriesRepo.replaceAnchorPrefix(this, oldPrefix, newPrefix);
  }

/** 合并源类目到目标类目：站点迁过去、源类目删除，返回 { movedSites, removedCategories }。 */
  async mergeCategories(sourceId: string, targetId: string): Promise<{ movedSites: number; removedCategories: number }> {
    return categoriesRepo.mergeCategories(this, sourceId, targetId);
  }

  async updateCategory(
    id: string,
    patch: { [K in "title" | "titleEn" | "slug" | "icon" | "description" | "enabled" | "sort" | "altLabels" | "relatedCategories"]?: Category[K] | undefined }
  ): Promise<Category | null> {
    return categoriesRepo.updateCategory(this, id, patch);
  }

/** 删除类目（其下站点归属按域函数处理）。 */
  async deleteCategory(id: string): Promise<void> {
    return categoriesRepo.deleteCategory(this, id);
  }


  /* ------------------------- 向量 ------------------------- */

  async saveEmbedding(siteId: string, model: string, vector: Float32Array): Promise<void> {
    return embeddingsRepo.saveEmbedding(this, siteId, model, vector);
  }

  /** 批量向量写入：一条多值 UPSERT，替代 N 次 saveEmbedding 往返。 */
  async saveEmbeddingsBatch(
    records: Array<{ siteId: string; model: string; vector: Float32Array }>,
  ): Promise<void> {
    return embeddingsRepo.saveEmbeddingsBatch(this, records);
  }

async savedEmbeddings(filter?: {
    model?: string;
    dim?: number;
  }): Promise<Array<{ key: number; siteId: string; vector: Float32Array }>> {
    return embeddingsRepo.savedEmbeddings(this, filter);
  }

  /**
   * 轻量向量索引（只取 site_id）：启动时恢复进程内映射用。
   * 口径与 `savedEmbeddings` 完全一致，避免为「计数一致」这一常态读入全部向量。
   */
  async savedEmbeddingIndex(filter?: { model?: string; dim?: number }): Promise<Array<{ key: number; siteId: string }>> {
    return embeddingsRepo.savedEmbeddingIndex(this, filter);
  }

/** 保存插件向量（按 slug UPSERT）。 */
  async savePluginEmbedding(slug: string, model: string, vector: Float32Array): Promise<void> {
    return embeddingsRepo.savePluginEmbedding(this, slug, model, vector);
  }

async savedPluginEmbeddings(filter?: {
    model?: string;
    dim?: number;
  }): Promise<Array<{ key: number; siteId: string; vector: Float32Array }>> {
    return embeddingsRepo.savedPluginEmbeddings(this, filter);
  }

  /** 插件向量轻量索引（只取 slug），同 `savedPluginEmbeddings` 行集口径。 */
  async savedPluginEmbeddingIndex(filter?: { model?: string; dim?: number }): Promise<Array<{ key: number; siteId: string }>> {
    return embeddingsRepo.savedPluginEmbeddingIndex(this, filter);
  }

/** 取某插件的持久化向量；没有返回 null。 */
  async getPluginEmbedding(slug: string): Promise<Float32Array | null> {
    return embeddingsRepo.getPluginEmbedding(this, slug);
  }

/** 删除某插件的持久化向量。 */
  async deletePluginEmbedding(slug: string): Promise<void> {
    return embeddingsRepo.deletePluginEmbedding(this, slug);
  }


  /* ------------------------- 统计 ------------------------- */

  async stats(): Promise<{ sites: number; categories: number; tags: number; broken: number; pending: number; trashed: number }> {
    return statsRepo.stats(this);
  }


  /* ------------------------- 总览仪表盘 ------------------------- */

  async dashboardOverview(): Promise<DashboardOverview> {
    return dashboardRepo.dashboardOverview(this);
  }

/** 类目站点分布 Top（默认 10 个，附占比）。 */
  async categorySiteDistribution(limit = 10): Promise<CategoryDistributionItem[]> {
    return dashboardRepo.categorySiteDistribution(this, limit);
  }

/** 取数据库存储指标（库文件 / WAL 大小与各表行数）。 */
  async dbStorageMetrics(): Promise<{ dbSizeBytes: number | null; walSizeBytes: number | null; tableCounts: Record<string, number> }> {
    return dashboardRepo.dbStorageMetrics(this);
  }


  /* ------------------------- 数据库维护 ------------------------- */

  async maintenanceCheck(): Promise<MaintenanceStatus> {
    return maintenanceRepo.maintenanceCheck(this);
  }

/** 整理数据库（VACUUM），返回耗时与结果。 */
  async vacuumDatabase(): Promise<{ ok: boolean; tookMs: number; message: string }> {
    return maintenanceRepo.vacuumDatabase(this);
  }

/** 优化全文索引，返回耗时与结果（PG 下跳过）。 */
  async optimizeFts(): Promise<{ ok: boolean; tookMs: number; skipped?: boolean }> {
    return maintenanceRepo.optimizeFts(this);
  }

/** 执行 WAL 检查点（默认 passive），返回耗时与结果。 */
  async checkpointWal(mode: "passive" | "full" | "restart" | "truncate" = "passive"): Promise<{ ok: boolean; tookMs: number; logSize?: number }> {
    return maintenanceRepo.checkpointWal(this, mode);
  }

  /** 物理一致性快照（VACUUM INTO）；失败抛错，不假报成功。 */
  async createSqliteSnapshot(targetPath: string): Promise<{ tookMs: number }> {
    return maintenanceRepo.createSqliteSnapshot(this, targetPath);
  }

  /** 只读体检一份快照文件：integrity_check + 表计数（备份登记与恢复演练共用）。 */
  async inspectSqliteSnapshot(snapshotPath: string): Promise<maintenanceRepo.SqliteSnapshotInspection> {
    return maintenanceRepo.inspectSqliteSnapshot(snapshotPath);
  }


  /* ------------------------- 总览仪表盘 ------------------------- */

  async securityOverview(hours = 24): Promise<SecurityOverview> {
    return dashboardRepo.securityOverview(this, hours);
  }

/** 任务队列深度（pending / running 数）。 */
  async jobsQueueDepth(): Promise<{ pending: number; running: number }> {
    return dashboardRepo.jobsQueueDepth(this);
  }



  /* ------------------------- 快讯（SPEC-NEWS §2/§5） ------------------------- */

  /** A 管道：人工撰写，默认 pending 待审 */
  async insertNewsItem(input: newsRepo.InsertNewsInput): Promise<newsRepo.NewsItem> {
    return newsRepo.insertNewsItem(this, input);
  }

  /** C 管道：数据派生，带来源标记且直接 approved */
  async insertDerivedNewsItem(input: newsRepo.InsertNewsInput & { derivedFrom: string }): Promise<newsRepo.NewsItem> {
    return newsRepo.insertDerivedNewsItem(this, input);
  }

  /** C 管道批次幂等写入（W359）：同一 derived_from 已有行则整批跳过，批内按主站点去重 */
  async insertDerivedNewsBatch(
    input: { derivedFrom: string; items: newsRepo.InsertNewsInput[]; now?: number },
  ): Promise<newsRepo.InsertDerivedNewsBatchResult> {
    return newsRepo.insertDerivedNewsBatch(this, input);
  }

  async listNewsItems(options: { status?: newsRepo.NewsStatus; limit?: number } = {}): Promise<newsRepo.NewsItem[]> {
    return newsRepo.listNewsItems(this, options);
  }

  async getNewsItem(id: string): Promise<newsRepo.NewsItem | null> {
    return newsRepo.getNewsItem(this, id);
  }

  /** 审核流：仅待审条目（pending）可迁移至 approved / rejected，返回是否发生真实状态变更 */
  async reviewNewsItem(
    id: string,
    decision: "approved" | "rejected",
    now = Date.now(),
  ): Promise<{ changed: boolean; item: newsRepo.NewsItem | null }> {
    return newsRepo.reviewNewsItem(this, id, decision, now);
  }

  /** 真实受众共现信号（同收藏夹共现）：返回关联站点重合度（0..1） */
  async getAudienceOverlapForSite(siteId: string, limit = 40): Promise<Map<string, number>> {
    return favoritesRepo.getAudienceOverlapForSite(this, siteId, limit);
  }

  /* ------------------------- 事件与审计 ------------------------- */

  async recordEvent(
    kind: string,
    payload: {
      siteId?: string | undefined;
      query?: string | undefined;
      categoryId?: string | undefined;
      identity?: string | undefined;
      meta?: unknown;
      eventId?: string | undefined;
      clientCreatedAt?: number | undefined;
    } = {},
  ): Promise<boolean> {
    return eventsRepo.recordEvent(this, kind, payload);
  }

  /** 按身份的访问历史分页（T23：events kind=click），新在前 */
  async listVisitsPage(
    identity: string,
    limit: number,
    offset: number,
    cursor?: string | undefined,
  ): Promise<{ items: eventsRepo.VisitItem[]; hasMore: boolean; nextCursor: string | null }> {
    return eventsRepo.listVisitsPage(this, identity, limit, offset, cursor);
  }

  /** 该身份的访问历史总条数（T23） */
  async countVisits(identity: string): Promise<number> {
    return eventsRepo.countVisits(this, identity);
  }

  async audit(entry: { actor: string; actorKind?: string | undefined; action: string; target?: string | undefined; diff?: unknown; ip?: string | undefined }): Promise<void> {
    return eventsRepo.audit(this, entry);
  }

  /** P1-4A 存量审计脱敏：apply 必须先经 archive 导出原 diff（脱敏不可逆）。 */
  async scrubAuditLogDiffs(options: eventsRepo.ScrubAuditLogDiffsOptions = {}) { return eventsRepo.scrubAuditLogDiffs(this, options); }

  async listAuditLogs(filter: {
    limit?: number | undefined;
    offset?: number | undefined;
    action?: string | undefined;
    actor?: string | undefined;
    cursor?: string | undefined;
  } = {}): Promise<{ items: AuditLogRecord[]; hasMore: boolean; nextCursor: string | null }> {
    return eventsRepo.listAuditLogs(this, filter);
  }

/** 列审计日志里的去重操作名（按最新出现倒序，默认 50）。 */
  async listAuditActions(limit = 50): Promise<string[]> {
    return eventsRepo.listAuditActions(this, limit);
  }


  /* ------------------------- 健康与趋势 ------------------------- */

  async updateSiteHealth(siteId: string, health: {
    httpStatus: number | null
    ok: boolean
    latencyMs: number
    redirectTo: string | null
    error: string | null
    /** 失败时是否把 status 置为 broken */
    markBroken?: boolean | undefined
    currentStatus?: string
  }): Promise<void> {
    return healthRepo.updateSiteHealth(this, siteId, health);
  }

/** 某时段内的巡检序列（时间升序，上限 5000）。 */
  async healthCheckSeries(since: number, limit = 5000): Promise<Array<{ siteId: string; checkedAt: number; ok: boolean; latencyMs: number | null }>> {
    return healthRepo.healthCheckSeries(this, since, limit);
  }

  /** 某站点最近 N 次巡检（新→旧），供「连续失败才判 broken」使用 */
  async recentHealthChecks(siteId: string, limit = 5): Promise<Array<{ ok: boolean; checkedAt: number; error: string | null }>> {
    return healthRepo.recentHealthChecks(this, siteId, limit);
  }

  async recentHealthChecksBatch(siteIds: string[], limit = 30): Promise<Map<string, Array<{ ok: boolean; checkedAt: number; error: string | null }>>> {
    return healthRepo.recentHealthChecksBatch(this, siteIds, limit);
  }

  /** 某站点持久连续失败计数（sites.consecutive_failures，事实源） */
  async getConsecutiveFailures(siteId: string): Promise<number> {
    return healthRepo.getSiteConsecutiveFailures(this, siteId);
  }

  /* ------------------------- 站点截图采集（U-5） ------------------------- */

  async getScreenshotCapture(siteId: string): Promise<screenshotsRepo.ScreenshotCaptureRecord | null> {
    return screenshotsRepo.getScreenshotCapture(this, siteId);
  }

  async listScreenshotDueSites(options: { limit: number; now?: number; ttlMs?: number }): Promise<screenshotsRepo.ScreenshotDueSite[]> {
    return screenshotsRepo.listScreenshotDueSites(this, options);
  }

  async recordScreenshotSuccess(siteId: string, input: { assetKey: string; bytes: number; width: number; height: number; now?: number }): Promise<void> {
    return screenshotsRepo.recordScreenshotSuccess(this, siteId, input);
  }

  async recordScreenshotFailure(siteId: string, input: { error: string; now?: number }): Promise<void> {
    return screenshotsRepo.recordScreenshotFailure(this, siteId, input);
  }

  async deleteScreenshotCapture(siteId: string): Promise<void> {
    return screenshotsRepo.deleteScreenshotCapture(this, siteId);
  }

  async screenshotStats(options: { now?: number; ttlMs?: number } = {}): Promise<screenshotsRepo.ScreenshotStats> {
    return screenshotsRepo.screenshotStats(this, options);
  }

  /* ------------------------------ LLM 用量 ------------------------------ */

  /** 记录一次模型调用（成功/失败都记；失败静默，不影响调用结果） */
  async recordLlmUsage(input: Parameters<typeof llmUsageRepo.recordLlmUsage>[1]): Promise<void> {
    return llmUsageRepo.recordLlmUsage(this, input);
  }

  /** 聚合窗口内用量（总量/成功率/p50/p95/按场景/按来源/真实小时分桶） */
  async aggregateLlmUsage(options: { since: number; until?: number; maxRows?: number }) {
    return llmUsageRepo.aggregateLlmUsage(this, options);
  }

  /** 窗口内用量合计（次数/token/失败数/最早一条）——额度闸门用，不拉明细 */
  async sumLlmUsage(options: {
    since: number;
    until?: number;
    identity?: string | null | undefined;
    excludeUserSource?: boolean | undefined;
  }) {
    return llmUsageRepo.sumLlmUsage(this, options);
  }

  /** 最近 N 条调用明细（新→旧） */
  async listRecentLlmUsage(limit = 20) {
    return llmUsageRepo.listRecentLlmUsage(this, limit);
  }

  /** 按 retention 清理旧用量，返回删除条数 */
  async pruneLlmUsage(before: number): Promise<number> {
    return llmUsageRepo.pruneLlmUsage(this, before);
  }

  /* ------------------------------ LLM 单价簿 ------------------------------ */

  async listLlmModelPrices() {
    return llmPriceRepo.listLlmModelPrices(this);
  }

/** 按模型名取单价；空名或找不到返回 null。 */
  async getLlmModelPrice(model: string) {
    return llmPriceRepo.getLlmModelPrice(this, model);
  }

  async replaceLlmModelPrices(items: Array<{ model: string; promptPer1kRmb: number; completionPer1kRmb: number }>) {
    return llmPriceRepo.replaceLlmModelPrices(this, items);
  }

  /* ------------------------------ LLM 配额预留 ------------------------------ */

  /** 原子「查已用+已预留 vs 上限并占位」：额度闸门的唯一入口，见 repository/llm-quota.ts */
  async reserveLlmQuota(input: Parameters<typeof llmQuotaRepo.reserveLlmQuota>[1]) {
    return llmQuotaRepo.reserveLlmQuota(this, input);
  }

  /** 结算预留（删行）。返回是否真的删掉了一行 */
  async settleLlmQuotaReservation(id: string | null | undefined): Promise<boolean> {
    return llmQuotaRepo.settleLlmQuotaReservation(this, id);
  }

  /** 窗口内未过期预留的合计（次数/token/最早到期） */
  async sumLlmQuotaReservations(options: {
    identity?: string | null | undefined;
    excludeUserSource?: boolean | undefined;
    now?: number;
  }) {
    return llmQuotaRepo.sumLlmQuotaReservations(this, options);
  }

/** 列 LLM 额度预留（创建时间倒序，上限 200，默认 50）。 */
  async listLlmQuotaReservations(limit = 50) {
    return llmQuotaRepo.listLlmQuotaReservations(this, limit);
  }

/** 删除指定时间前过期的额度预留，返回删除行数。 */
  async pruneLlmQuotaReservations(before: number): Promise<number> {
    return llmQuotaRepo.pruneLlmQuotaReservations(this, before);
  }

  /** 全局在途预留合计（/metrics 与观测面板用） */
  async sumAllLlmQuotaReservations(options?: { now?: number }) {
    return llmQuotaRepo.sumAllLlmQuotaReservations(this, options);
  }

/** 删除指定时间前的巡检记录，返回删除行数。 */
  async pruneHealthChecks(before: number): Promise<number> {
    return healthRepo.pruneHealthChecks(this, before);
  }

/** 点击计数 +1 并刷新最后访问时间。 */
  async bumpVisit(siteId: string): Promise<void> {
    return healthRepo.bumpVisit(this, siteId);
  }

  async setTrendScores(scores: Array<{ id: string; trendScore: number }>): Promise<void> {
    return healthRepo.setTrendScores(this, scores);
  }

  /** 知名度回填（方案 A）：id 优先、规范化 URL 次之，只写 popularity 三列，幂等 */
  async applyPopularityScores(entries: popularityRepo.PopularityEntry[]): Promise<popularityRepo.PopularityApplyResult> {
    return popularityRepo.applyPopularityScores(this, entries);
  }

  /** 按回填前的回滚快照恢复 popularity 三列 */
  async restorePopularityScores(rollback: popularityRepo.PopularityRollbackRow[]): Promise<number> {
    return popularityRepo.restorePopularityScores(this, rollback);
  }

  /** 分类排序回填：注册表类目 sort 单量纲重编号（根 sort×1000 + 叶声明序），幂等 */
  async applyCategorySortOrder(): Promise<categorySortRepo.CategorySortApplyResult> {
    return categorySortRepo.applyCategorySortOrder(this);
  }

  /** 按回填前的回滚快照恢复 categories.sort */
  async restoreCategorySortOrder(rollback: categorySortRepo.CategorySortRollbackRow[]): Promise<number> {
    return categorySortRepo.restoreCategorySortOrder(this, rollback);
  }

  /** 类目对齐回填：种子站迁回策展类目（id 优先、URL 次之），只写 category_id，幂等 */
  async alignSiteCategories(entries: categoryAlignRepo.CategoryAlignEntry[]): Promise<categoryAlignRepo.CategoryAlignResult> {
    return categoryAlignRepo.alignSiteCategories(this, entries);
  }

  /** 按对齐前的回滚快照迁回原类目并删除已空的新建类目 */
  async restoreSiteCategories(snapshot: categoryAlignRepo.CategoryAlignSnapshot): Promise<number> {
    return categoryAlignRepo.restoreSiteCategories(this, snapshot);
  }


  /* ------------------------- 标签 ------------------------- */

  async listTagsWithCounts(minCount = 1, group?: string | undefined, limit?: number): Promise<TagWithCount[]> {
    return tagsRepo.listTagsWithCounts(this, minCount, group, limit);
  }

/** 重命名标签（写标签行）。 */
  async renameTag(id: string, newName: string): Promise<void> {
    return tagsRepo.renameTag(this, id, newName);
  }

  async updateTag(
    id: string,
    patch: { name?: string | undefined; group?: string | undefined; color?: string | null | undefined; description?: string | null | undefined},
  ): Promise<void> {
    return tagsRepo.updateTag(this, id, patch);
  }

/** 删除标签并解绑站点，返回 { unbound }，unbound 为解绑的站点数。 */
  async deleteTag(id: string): Promise<{ unbound: number }> {
    return tagsRepo.deleteTag(this, id);
  }

/** 合并源标签到目标标签，返回 { moved }，moved 为迁移的站点数。 */
  async mergeTags(sourceId: string, targetId: string): Promise<{ moved: number }> {
    return tagsRepo.mergeTags(this, sourceId, targetId);
  }

/** 给标签加一个别名，返回 { alias }，alias 为新增的别名。 */
  async addTagAlias(tagId: string, alias: string): Promise<{ alias: string }> {
    return tagsRepo.addTagAlias(this, tagId, alias);
  }

/** 删除标签别名（可限定标签）。 */
  async removeTagAlias(alias: string, tagId?: string): Promise<void> {
    return tagsRepo.removeTagAlias(this, alias, tagId);
  }

/** 列标签别名（可按标签过滤）。 */
  async listTagAliases(tagId?: string): Promise<TagAliasRecord[]> {
    return tagsRepo.listTagAliases(this, tagId);
  }

/** 按名称或别名解析标签；找不到返回 null。 */
  async resolveTag(nameOrAlias: string): Promise<{ id: string; name: string; slug: string; group: string; description: string | null } | null> {
    return tagsRepo.resolveTag(this, nameOrAlias);
  }

/** 按 id 或 slug 取标签原始记录；找不到返回 null。 */
  async getRawTag(ref: string): Promise<{ id: string; name: string; slug: string } | null> {
    return tagsRepo.getRawTag(this, ref);
  }

/** 列与某标签相关的标签（默认 12 个）。 */
  async listRelatedTags(tagId: string, limit = 12): Promise<import("./repository/records.ts").RelatedTag[]> {
    return tagsRepo.listRelatedTags(this, tagId, limit);
  }



  /* ------------------------- 收藏夹 ------------------------- */

  async listFavorites(userId: string): Promise<FavoriteRecord[]> {
    return favoritesRepo.listFavorites(this, userId);
  }

  /** 列表 UI 用的分页/检索版；导出与画像聚合仍走上面的全量 `listFavorites` */
  async listFavoritesPage(
    userId: string,
    query: favoritesRepo.FavoriteListQuery = {},
  ): Promise<favoritesRepo.FavoriteListPage> {
    return favoritesRepo.listFavoritesPage(this, userId, query);
  }

  async addFavorite(input: { userId: string; siteId: string; folderId?: string | null; note?: string | null | undefined; tags?: string[] | null | undefined}): Promise<{ favorite: FavoriteRecord; existed: boolean }> {
    return favoritesRepo.addFavorite(this, input);
  }

/** 取消收藏（写墓碑）；不存在返回 false。 */
  async removeFavorite(userId: string, siteId: string): Promise<boolean> {
    return favoritesRepo.removeFavorite(this, userId, siteId);
  }

/** 列某用户的收藏文件夹。 */
  async listFavoriteFolders(userId: string): Promise<FavoriteFolderRecord[]> {
    return favoritesRepo.listFavoriteFolders(this, userId);
  }

/** 新建收藏文件夹。 */
  async createFavoriteFolder(userId: string, name: string): Promise<FavoriteFolderRecord> {
    return favoritesRepo.createFavoriteFolder(this, userId, name);
  }

/** 删除收藏文件夹（其下收藏的处理见域函数）。 */
  async deleteFavoriteFolder(userId: string, folderId: string): Promise<void> {
    return favoritesRepo.deleteFavoriteFolder(this, userId, folderId);
  }

  async updateFavorite(
    userId: string,
    siteId: string,
    patch: { folderId?: string | null | undefined; note?: string | null | undefined},
  ): Promise<favoritesRepo.FavoriteUpdateResult> {
    return favoritesRepo.updateFavorite(this, userId, siteId, patch);
  }

/** 软删某用户的全部收藏，返回删除数。 */
  async clearFavorites(userId: string): Promise<number> {
    return favoritesRepo.clearFavorites(this, userId);
  }

  /** 收藏回收站：读某用户的墓碑列表（deleted_at 倒序，limit 默认 200） */
  async listTrashedFavorites(userId: string, limit = 200): Promise<FavoriteRecord[]> {
    return favoritesRepo.listTrashedFavorites(this, userId, limit);
  }

  /** 收藏回收站：读单条墓碑（恢复/彻底删除先确认它确实在回收站里） */
  async getTrashedFavorite(userId: string, siteId: string): Promise<FavoriteRecord | null> {
    return favoritesRepo.getTrashedFavorite(this, userId, siteId);
  }

  /** 收藏回收站：物理删除单条墓碑（"彻底删除"，无快照可回） */
  async purgeFavorite(userId: string, siteId: string): Promise<boolean> {
    return favoritesRepo.purgeFavorite(this, userId, siteId);
  }

  /** 收藏回收站：物理清空某用户的全部墓碑 */
  async clearTrashedFavorites(userId: string): Promise<number> {
    return favoritesRepo.clearTrashedFavorites(this, userId);
  }

  /**
   * 收藏回收站：物理清理过期墓碑。D6：v1 不接进 purge_trash 定时任务，
   * 也不在前端/路由里提供自动清理入口——需 Ryan 明确点头才能启用。
   */
  async purgeExpiredDeletedFavorites(olderThanMs: number): Promise<{ purged: number }> {
    return favoritesRepo.purgeExpiredDeletedFavorites(this, olderThanMs);
  }

  /** 增量拉取收藏（含墓碑）+ 水位 */
  /** 轻量水位查询（B3 多端一致性轮询） */
  async getFavoritesVersion(userId: string): Promise<number> {
    return favoritesRepo.getFavoritesVersion(this, userId);
  }

  /** 增量拉取收藏：updated_at > since 的行（含墓碑）；page 缺省走旧协议全量，传 page 走 3d 分页。 */
  async listFavoritesSince(userId: string, since: number, page?: SyncPageRequest): Promise<favoritesRepo.FavoriteSyncSlice> {
    return favoritesRepo.listFavoritesSince(this, userId, since, page);
  }

  /** 批量应用客户端收藏 ops（LWW + 事务；U-371：回传被跳过的 siteId；3c：回传被钳制的 op 数） */
  async applyFavoriteOps(userId: string, ops: favoritesRepo.FavoriteOp[]): Promise<{ applied: number; version: number; skippedSiteIds: string[]; clampedOps: number }> {
    return favoritesRepo.applyFavoriteOps(this, userId, ops);
  }

  /* ------------------------- 追剧清单 ------------------------- */

  async listWatchEntries(userId: string) {
    return watchlistRepo.listWatchEntries(this, userId);
  }

  /** 增量拉取追剧条目：updated_at > since 的行（含墓碑）；page 缺省走旧协议全量，传 page 走 3d 分页。 */
  async listWatchSince(userId: string, since: number, page?: SyncPageRequest): Promise<watchlistRepo.WatchSyncSlice> {
    return watchlistRepo.listWatchSince(this, userId, since, page);
  }

  /** 批量应用客户端追剧 ops（与收藏同一套 LWW + 墓碑协议；3c：回传被钳制的 op 数） */
  async applyWatchOps(userId: string, ops: watchlistRepo.WatchOp[]): Promise<{ applied: number; version: number; clampedOps: number }> {
    return watchlistRepo.applyWatchOps(this, userId, ops);
  }

/** 软删某用户的全部追剧条目，返回删除数。 */
  async clearWatchEntries(userId: string): Promise<number> {
    return watchlistRepo.clearWatchEntries(this, userId);
  }

  /* ------------------------- 考试关注（U-379） ------------------------- */

  async listExamFollows(userId: string) {
    return examFollowsRepo.listExamFollows(this, userId);
  }

  /** 增量拉取考试关注：updated_at > since 的行（含墓碑）；page 缺省走旧协议全量，传 page 走 3d 分页。 */
  async listExamFollowsSince(userId: string, since: number, page?: SyncPageRequest): Promise<examFollowsRepo.ExamFollowSyncSlice> {
    return examFollowsRepo.listExamFollowsSince(this, userId, since, page);
  }

  /** 批量应用客户端考试关注 ops（与追剧同一套 LWW + 墓碑协议；3c：回传被钳制的 op 数） */
  async applyExamFollowOps(userId: string, ops: examFollowsRepo.ExamFollowOp[]): Promise<{ applied: number; version: number; clampedOps: number }> {
    return examFollowsRepo.applyExamFollowOps(this, userId, ops);
  }

/** 清空某用户的考试关注（写墓碑），返回删除数。 */
  async clearExamFollows(userId: string): Promise<number> {
    return examFollowsRepo.clearExamFollows(this, userId);
  }

  /* ------------------------------ 短剧新集检查状态 ------------------------------ */

  async getDramaCheckState(userId: string, dramaKey: string) {
    return dramaCheckRepo.getDramaCheckState(this, userId, dramaKey);
  }

  async upsertDramaCheckState(
    userId: string,
    dramaKey: string,
    state: dramaCheckRepo.DramaCheckUpsert,
    now?: number,
  ): Promise<void> {
    return dramaCheckRepo.upsertDramaCheckState(this, userId, dramaKey, state, now);
  }

/** 关注了某部剧的用户 id（去重，不含已删除条目）。 */
  async listDramaFollowers(dramaKey: string): Promise<string[]> {
    return dramaCheckRepo.listDramaFollowers(this, dramaKey);
  }

/** 按用户列全部新集检查状态。 */
  async listDramaCheckStates(userId: string): Promise<dramaCheckRepo.DramaCheckState[]> {
    return dramaCheckRepo.listDramaCheckStates(this, userId);
  }

/** 关注了某部剧的用户 id + 各自的更新提醒开关（去重）。 */
  async listDramaFollowersWithRemind(dramaKey: string): Promise<dramaCheckRepo.DramaFollowerWithRemind[]> {
    return dramaCheckRepo.listDramaFollowersWithRemind(this, dramaKey);
  }

  /* ------------------------- 全网热榜缓存 / 每日简报 ------------------------- */

  async replaceHotlistSource(
    source: string,
    items: Array<Omit<import("./repository/records.ts").HotlistEntryRecord, "source" | "fetchedAt">>,
    fetchedAt: number,
  ): Promise<void> {
    return hotlistRepo.replaceHotlistSource(this, source, items, fetchedAt);
  }

/** 记一次热榜源拉取失败（写失败状态与错误信息）。 */
  async markHotlistSourceFailed(source: string, error: string, attemptedAt: number): Promise<void> {
    return hotlistRepo.markHotlistSourceFailed(this, source, error, attemptedAt);
  }

/** 列全部热榜源状态（按源名排序）。 */
  async listHotlistSources() {
    return hotlistRepo.listHotlistSources(this);
  }

/** 列某源的热榜条目（按 rank 升序）。 */
  async listHotlistEntries(source: string) {
    return hotlistRepo.listHotlistEntries(this, source);
  }

/** 列全部源的热榜条目（按源名、rank 排序）。 */
  async listAllHotlistEntries() {
    return hotlistRepo.listAllHotlistEntries(this);
  }

  async upsertDailyBrief(brief: import("./repository/records.ts").DailyBriefRecord): Promise<void> {
    return hotlistRepo.upsertDailyBrief(this, brief);
  }

/** 取某日简报；没有返回 null。 */
  async getDailyBrief(date: string) {
    return hotlistRepo.getDailyBrief(this, date);
  }

/** 取最新一日简报；没有返回 null。 */
  async getLatestDailyBrief() {
    return hotlistRepo.getLatestDailyBrief(this);
  }

  async listDailyBriefs(opts: { limit: number; beforeDate?: string | undefined }) {
    return hotlistRepo.listDailyBriefs(this, opts);
  }

  async updateFavoriteFolder(
    userId: string,
    folderId: string,
    patch: { name?: string | undefined; sort?: number | undefined },
  ): Promise<favoritesRepo.FavoriteFolderUpdateResult> {
    return favoritesRepo.updateFavoriteFolder(this, userId, folderId, patch);
  }


  /* ------------------------- 行为事件聚合 ------------------------- */

  async behaviorEvents(identity: string, since: number, limit = 500): Promise<Array<{ kind: string; siteId: string; categoryId: string | null; tags: string[]; createdAt: number }>> {
    return behaviorRepo.behaviorEvents(this, identity, since, limit);
  }

/** 某身份的搜索历史总条数。 */
  async countSearches(userId: string): Promise<number> {
    return behaviorRepo.countSearches(this, userId);
  }

/** 自 since 起某身份的画像信号数（点击 / 收藏 / 搜索）。 */
  async signalCounts(identity: string, since: number): Promise<{ click: number; favorite: number; searches: number }> {
    return behaviorRepo.signalCounts(this, identity, since);
  }

/** 自 since 起各站点的点击次数（siteId → 次数）。 */
  async clickCountsSince(since: number): Promise<Map<string, number>> {
    return behaviorRepo.clickCountsSince(this, since);
  }

/** 自 since 起各站点的收藏次数（siteId → 次数）。 */
  async favoriteCountsSince(since: number): Promise<Map<string, number>> {
    return behaviorRepo.favoriteCountsSince(this, since);
  }

  async favoriteCountOf(siteId: string): Promise<number> {
    return behaviorRepo.favoriteCountOf(this, siteId);
  }

  /** U-7 对比公开维度：若干站点的全站收藏量（只回计数聚合）。 */
  async favoriteCountsBySiteIds(siteIds: string[]): Promise<Map<string, number>> {
    return behaviorRepo.favoriteCountsBySiteIds(this, siteIds);
  }


  /* ------------------------- 画像 ------------------------- */

  async getUserProfile(userId: string): Promise<UserProfileRecord | null> {
    return profilesRepo.getUserProfile(this, userId);
  }

/** 删除某用户的画像记录。 */
  async deleteUserProfile(userId: string): Promise<void> {
    return profilesRepo.deleteUserProfile(this, userId);
  }

/** 删除行为事件：传 kind 只删该类，不传清 click + favorite 两类；返回删除数。 */
  async deleteBehaviorEvents(identity: string, kind?: "click" | "favorite" | undefined): Promise<number> {

    return profilesRepo.deleteBehaviorEvents(this, identity, kind);
  }

/** 保存 / 更新某用户的画像记录（按 user_id UPSERT）。 */
  async saveUserProfile(userId: string, profile: Omit<UserProfileRecord, "userId" | "updatedAt">): Promise<void> {
    return profilesRepo.saveUserProfile(this, userId, profile);
  }


  /* ------------------------- 金库 ------------------------- */

  async getUserVault(userId: string): Promise<UserVaultRecord | null> {
    return vaultRepo.getUserVault(this, userId);
  }

/** 保存 / 更新金库（版本号 +1），返回写后版本号与更新时间。 */
  async saveUserVault(userId: string, payload: string): Promise<{ version: number; updatedAt: number }> {
    return vaultRepo.saveUserVault(this, userId, payload);
  }

  /* --------------- 工作区明文存储（非 E2EE，见 workspace-blobs.ts） --------------- */

  async getWorkspaceBlob(key: string) {
    return workspaceBlobRepo.getWorkspaceBlob(this, key);
  }

  /** P1-4A 批量取工作区 blob：一条 IN 查询，消除 workspaces 列表 N+1。 */
  async getWorkspaceBlobs(keys: string[]) { return workspaceBlobRepo.getWorkspaceBlobs(this, keys); }

/** 保存 / 更新工作区 blob（按 key UPSERT）。 */
  async saveWorkspaceBlob(key: string, payload: string): Promise<void> {
    return workspaceBlobRepo.saveWorkspaceBlob(this, key, payload);
  }

  async saveUserVaultIfUnchanged(
    userId: string,
    payload: string,
    expectedVersion: number,
  ): Promise<vaultRepo.VaultSaveResult> {
    return vaultRepo.saveUserVaultIfUnchanged(this, userId, payload, expectedVersion);
  }

/** 删除某用户的金库行（恒返回 true）。 */
  async deleteUserVault(userId: string): Promise<boolean> {
    return vaultRepo.deleteUserVault(this, userId);
  }

  /* -------- 导入 E2EE 加密信封同步（commit 6 Step 4，与 user_vault_sync 分表） -------- */

  async getImportVaultEnvelope(userId: string): Promise<vaultRepo.ImportVaultRecord | null> {
    return vaultRepo.getImportVaultEnvelope(this, userId);
  }

  async saveImportVaultEnvelope(
    userId: string,
    envelope: string,
    envelopeVersion: number,
    expectedRevision?: number,
  ): Promise<vaultRepo.ImportVaultSaveResult> {
    return vaultRepo.saveImportVaultEnvelope(this, userId, envelope, envelopeVersion, expectedRevision);
  }

  async deleteImportVaultEnvelope(userId: string): Promise<{ tombstoned: boolean; revision: number | null }> {
    return vaultRepo.deleteImportVaultEnvelope(this, userId);
  }

  async saveImportVaultConflictSnapshot(
    userId: string,
    envelope: string,
    revision: number,
  ): Promise<{ id: string; createdAt: number }> {
    return vaultRepo.saveImportVaultConflictSnapshot(this, userId, envelope, revision);
  }

  async getLatestImportVaultConflictSnapshot(userId: string): Promise<vaultRepo.ImportVaultConflictSnapshot | null> {
    return vaultRepo.getLatestImportVaultConflictSnapshot(this, userId);
  }

  async purgeImportVaultTombstones(now?: number): Promise<number> {
    return vaultRepo.purgeImportVaultTombstones(this, now);
  }


  /* ------------------------- 搜索历史 ------------------------- */

  async recordSearch(userId: string, query: string, resultCount: number): Promise<void> {
    return historyRepo.recordSearch(this, userId, query, resultCount);
  }

/** 列搜索历史（创建时间倒序，默认 10 条）。 */
  async listSearchHistory(userId: string, limit = 10): Promise<historyRepo.SearchHistoryItem[]> {
    return historyRepo.listSearchHistory(this, userId, limit);
  }

  async listSearchHistoryPage(
    userId: string,
    limit: number,
    offset: number,
  ): Promise<{ items: historyRepo.SearchHistoryItem[]; hasMore: boolean }> {
    return historyRepo.listSearchHistoryPage(this, userId, limit, offset);
  }

/** 删除一条搜索历史（仅限本人）；不存在返回 false。 */
  async deleteSearchHistoryItem(userId: string, id: number): Promise<boolean> {
    return historyRepo.deleteSearchHistoryItem(this, userId, id);
  }

  /** 批量删除历史（T4）：按 id 集合，只删该身份的行，返回实际删除数 */
  async deleteSearchHistoryItems(userId: string, ids: number[]): Promise<number> {
    return historyRepo.deleteSearchHistoryItems(this, userId, ids);
  }

  /** 服务端筛选删除全部零结果历史（T4），返回删除数 */
  async deleteZeroResultSearchHistory(userId: string): Promise<number> {
    return historyRepo.deleteZeroResultSearchHistory(this, userId);
  }

  /** 按身份删除早于 cutoff 的历史（T11 保留期自动化），返回删除数 */
  async deleteSearchHistoryBefore(userId: string, cutoff: number): Promise<number> {
    return historyRepo.deleteSearchHistoryBefore(this, userId, cutoff);
  }

  /** 显式设置了非默认历史保留期的用户（T11） */
  async listCustomHistoryRetention(): Promise<Array<{ identity: string; retentionDays: number }>> {
    return settingsRepo.listCustomHistoryRetention(this);
  }

/** 清空某身份的全部搜索历史。 */
  async clearSearchHistory(userId: string): Promise<void> {
    return historyRepo.clearSearchHistory(this, userId);
  }

  /* --------------------------- 会话治理（T8） --------------------------- */

  /** BFF 每次代理 /api/me/* 时惰性登记会话活跃（幂等 upsert） */
  async upsertSessionActivity(input: { token: string; userId: string; userAgent?: string | null; expiresAt: number }): Promise<void> {
    return sessionsRepo.upsertSessionActivity(this, input);
  }

/** 会话是否已被用户踢出；无行且有整体吊销记录即已吊销（revoked_users 兜底）；passwordVersion 先于会话行校验 */
async isSessionRevoked(token: string, userId?: string, issuedAt?: number, passwordVersion?: number): Promise<boolean> {
  return sessionsRepo.isSessionRevoked(this, token, userId, issuedAt, passwordVersion);
  }

  /** 设备列表：未吊销且未过期的会话，按最近活跃排序 */
  async listSessionDevices(userId: string): Promise<SessionDeviceRecord[]> {
    return sessionsRepo.listSessionDevices(this, userId);
  }

  /** 按 users.id 及 raw / credentials / provider 全部别名列设备（兼容 legacy OAuth 会话） */
  async listSessionDevicesForUser(userId: string): Promise<SessionDeviceRecord[]> {
    return sessionsRepo.listSessionDevicesForUser(this, userId);
  }

  /** 踢出设备；跨用户 token 无效返回 false */
  async revokeSessionDevice(userId: string, token: string): Promise<boolean> {
    return sessionsRepo.revokeSessionDevice(this, userId, token);
  }

  /** 按用户全部身份别名踢出单个设备，兼容 legacy raw / credentials / provider 会话 */
  async revokeSessionDeviceForUser(userId: string, token: string): Promise<boolean> {
    return sessionsRepo.revokeSessionDeviceForUser(this, userId, token);
  }

/** 整体吊销（P0-2）：吊销全部已登记会话并写 revoked_users 兜底行，返回吊销数。 */
async revokeAllSessions(userId: string): Promise<number> {
  return sessionsRepo.revokeAllSessions(this, userId);
}

  /** 按 users.id 吊销 raw / credentials / canonical provider 等全部别名会话 */
  async revokeAllSessionsForUser(userId: string): Promise<number> {
    return sessionsRepo.revokeAllSessionsForUser(this, userId);
  }

  /* --------------------------- 站内通知（T13） --------------------------- */

  async createNotification(input: { identity: string; kind: string; title: string; body?: string | null }) {
    return notificationsRepo.createNotification(this, input);
  }

/** 发一条通知（按幂等键去重），返回 { ids }，ids 为各渠道的通知 id 列表。 */
  async emitNotification(input: notificationsRepo.EmitNotificationInput): Promise<{ ids: string[] }> {
    return notificationsRepo.emitNotification(this, input);
  }

/** 中继待发通知（默认 50 条）：写 outbox / 发邮件，返回中继结果。 */
  async relayNotifications(limit = 50, emailSender?: notificationsRepo.NotificationEmailSender): Promise<notificationsRepo.RelayNotificationsResult> {
    // 必须拥有顶层事务边界，失败后才能完整回滚并独立记录重试。
    if (isActiveTransaction(this.txContext.getStore())) throw new Error("relayNotifications must run outside a transaction");
    return notificationsRepo.relayNotifications(this, limit, emailSender);
  }

  /** 仅供管理员调用；调用层负责鉴权。 */
  async listNotificationDeliveries(
    options: notificationsRepo.ListNotificationDeliveriesOptions = {},
  ): Promise<{ items: notificationsRepo.NotificationDeliverySummary[]; hasMore: boolean; nextCursor: string | null }> {
    return notificationsRepo.listNotificationDeliveries(this, options);
  }

  /** 同 kind 通知的去重窗口（触发源据此降噪） */
  async hasRecentNotification(identity: string, kind: string, withinMs: number): Promise<boolean> {
    return notificationsRepo.hasRecentNotification(this, identity, kind, withinMs);
  }

  async listNotificationsPage(
    identity: string,
    limit: number,
    offset: number,
    unreadOnly: boolean,
    cursor?: string | undefined,
  ): Promise<{ items: notificationsRepo.NotificationRecord[]; hasMore: boolean; nextCursor: string | null }> {
    return notificationsRepo.listNotificationsPage(this, identity, limit, offset, unreadOnly, cursor);
  }

/** 某身份的未读通知数。 */
  async countUnreadNotifications(identity: string): Promise<number> {
    return notificationsRepo.countUnreadNotifications(this, identity);
  }

/** 标一条通知已读（仅限本人）；不存在或已读返回 false。 */
  async markNotificationRead(identity: string, id: string): Promise<boolean> {
    return notificationsRepo.markNotificationRead(this, identity, id);
  }

/** 标某身份全部通知已读，返回标读数。 */
  async markAllNotificationsRead(identity: string): Promise<number> {
    return notificationsRepo.markAllNotificationsRead(this, identity);
  }

/** 某身份的搜索历史总条数。 */
  async countSearchHistory(userId: string): Promise<number> {
    return historyRepo.countSearchHistory(this, userId);
  }


  /* ------------------------- 用户 ------------------------- */

  async upsertOauthUser(input: { id?: string; username: string; email?: string | null | undefined; avatar?: string | null | undefined; source?: string | undefined}): Promise<UserRecord> {
    return usersRepo.upsertOauthUser(this, input);
  }

/** 按 id 或用户名取用户；找不到返回 null。 */
  async getUser(idOrUsername: string): Promise<UserRecord | null> {
    return usersRepo.getUser(this, idOrUsername);
  }

  async updateUserProfileInfo(
    identity: string,
    patch: { username?: string | undefined; avatar?: string | null | undefined; email?: string | null | undefined},
  ): Promise<{
    ok: true;
    user: UserRecord;
  } | {
    ok: false;
    reason: "username_taken" | "email_taken" | "email_change_unverified" | "invalid_input";
  }> {
    return usersRepo.updateUserProfileInfo(this, identity, patch);
  }

  /* ------------------------- 账号生命周期（注册/登录/找回） ------------------------- */

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    return usersRepo.findUserByEmail(this, email);
  }

  /** 按用户 id 查邮箱（通知 email 渠道投递用）；无邮箱返回 null */
  async findUserEmailById(userId: string): Promise<string | null> {
    return usersRepo.findUserEmailById(this, userId);
  }

/** 按邮箱 / 用户名 / id 找用户；找不到返回 null。 */
  async findUserByIdentifier(identifier: string): Promise<UserRecord | null> {
    return usersRepo.findUserByIdentifier(this, identifier);
  }

  /**
   * ADR-0012 P2 段二 · 读单数 `user` 表（additive，当前未接线）。
   * 段二原子切换时用它替换 findUserByIdentifier 作为活真源；复数 users 转只读遗留。
   */
  async findBetterAuthUserByIdentity(identity: string): Promise<usersRepo.BetterAuthUser | null> {
    return usersRepo.findBetterAuthUserByIdentity(this, identity);
  }

  async createUserWithPassword(username: string, email: string, password: string) {
    return usersRepo.createUserWithPassword(this, username, email, password);
  }

  /** E2E/dev 播种专用特权建号（绕保留名/保留域校验，邮箱预验证）；调用方须已做 env 门控。 */
  async seedPrivilegedUser(username: string, email: string, password: string) {
    return usersRepo.seedPrivilegedUser(this, username, email, password);
  }

  /** 校验口令登录；返回 null = 用户不存在或密码错误（不区分，防账号枚举） */
  async verifyUserPassword(identifier: string, password: string): Promise<UserRecord | null> {
    return usersRepo.verifyUserPassword(this, identifier, password);
  }

/** 更新用户密码，返回是否改到行。 */
  async updateUserPassword(userId: string, newPassword: string): Promise<boolean> {
    return usersRepo.updateUserPassword(this, userId, newPassword);
  }

/** 标用户邮箱已验证，返回是否改到行。 */
  async setUserEmailVerified(userId: string): Promise<boolean> {
    return usersRepo.setUserEmailVerified(this, userId);
  }

  /* ------------------------- 认证令牌（邮箱验证/密码重置） ------------------------- */

  async createAuthToken(input: authTokensRepo.CreateAuthTokenInput): Promise<string> {
    return authTokensRepo.createAuthToken(this, input);
  }

  /** 原子消费一次性令牌；成功 true，失败（不存在/已用/过期/用途不符）false */
  async consumeAuthToken(input: { userId: string; purpose: authTokensRepo.AuthTokenPurpose; tokenHash: string; now?: number }): Promise<boolean> {
    return authTokensRepo.consumeAuthToken(this, input);
  }

/** 判断某用户某用途是否有未过期的认证 token。 */
  async hasActiveAuthToken(userId: string, purpose: authTokensRepo.AuthTokenPurpose, now?: number): Promise<boolean> {
    return authTokensRepo.hasActiveAuthToken(this, userId, purpose, now);
  }

/** 删除指定时间前过期的认证 token，返回删除行数。 */
  async pruneAuthTokens(before: number): Promise<number> {
    return authTokensRepo.pruneAuthTokens(this, before);
  }

  /* ------------------------- 投稿收录汇报 ------------------------- */

  /** 审核通过/未通过时写「状态 + AI 原因说明」（复审覆盖写，最新结果即汇报） */
  async recordSubmissionReview(input: { siteId: string; reviewStatus: "approved" | "rejected"; reason: string; reviewerNote?: string | null }): Promise<void> {
    return submissionReviewsRepo.recordSubmissionReview(this, input);
  }

  /** 按投稿人查收录汇报列表（反馈目录数据源） */
  async listSubmissionFeedback(identity: string, limit?: number): Promise<submissionReviewsRepo.SubmissionFeedbackItem[]> {
    return submissionReviewsRepo.listSubmissionFeedback(this, identity, limit);
  }

  /** 列出未删除投稿站点 id */
  async listSubmissionSiteIds(): Promise<string[]> {
    return submissionReviewsRepo.listSubmissionSiteIds(this);
  }

  /** 事务内锁定站点行 */
  async lockSiteRow(siteId: string): Promise<void> {
    return submissionReviewsRepo.lockSiteRow(this, siteId);
  }

  /** 查询投稿站点归属身份 */
  async getSubmissionOwnerIdentity(siteId: string): Promise<string | null> {
    return submissionReviewsRepo.getSubmissionOwnerIdentity(this, siteId);
  }

  /* ------------------------- 站点纠错上报 ------------------------- */

  async insertSiteReport(input: {
    id: string;
    siteId: string;
    kindsJson: string;
    detail: string;
    contact: string | null;
    source: string;
    status?: string;
    createdAt?: number;
  }): Promise<void> {
    return siteReportsRepo.insertSiteReport(this, input);
  }

  async listSiteReports(options: {
    status?: string;
    limit: number;
    offset: number;
  }): Promise<{ items: siteReportsRepo.SiteReportRow[]; total: number }> {
    return siteReportsRepo.listSiteReports(this, options);
  }

  async getSiteReportById(id: string): Promise<siteReportsRepo.SiteReportRow | null> {
    return siteReportsRepo.getSiteReportById(this, id);
  }

  async updateSiteReportStatus(id: string, status: string): Promise<void> {
    return siteReportsRepo.updateSiteReportStatus(this, id, status);
  }

  /* ------------------------- 身份合并 / 用户中心 ------------------------- */

  /** 解析旧 anonId 到合并后的 canonical userId */
  async resolveIdentity(identity: string): Promise<string> {
    return identityRepo.resolveIdentity(this, identity);
  }

  /** 匿名身份 -> 登录身份（幂等、事务、写入别名与合并记录） */
  async mergeIdentity(source: string, target: string): Promise<identityRepo.IdentityMergeResult> {
    return identityRepo.mergeIdentity(this, source, target);
  }

  /** 用户中心概览聚合（计数 + 各域存在性 + 别名） */
  async getUserCenterOverview(identity: string): Promise<identityRepo.UserCenterOverview> {
    return identityRepo.getUserCenterOverview(this, identity);
  }

  /* ------------------------- 用户中心设置 / 数据主权 ------------------------- */

  async getUserSettings(identity: string): Promise<settingsRepo.UserSettingsRecord> {
    return settingsRepo.getUserSettings(this, identity);
  }

  async updateUserSettings(
    identity: string,
    patch: settingsRepo.UserSettingsPatch,
  ): Promise<settingsRepo.UserSettingsRecord> {
    return settingsRepo.updateUserSettings(this, identity, patch);
  }

  async getUserCrawlConfigs(identity: string): Promise<{ items: settingsRepo.UserCrawlConfigItem[]; updatedAt: number }> {
    return settingsRepo.getUserCrawlConfigs(this, identity);
  }

  async saveUserCrawlConfigs(
    identity: string,
    items: settingsRepo.UserCrawlConfigItem[],
  ): Promise<{ items: settingsRepo.UserCrawlConfigItem[]; updatedAt: number }> {
    return settingsRepo.saveUserCrawlConfigs(this, identity, items);
  }

/** 删除某身份的设置行。 */
  async deleteUserSettings(identity: string): Promise<void> {
    return settingsRepo.deleteUserSettings(this, identity);
  }

  /* ------------------------- 用户自定义站点 ------------------------- */

  async listCustomSites(userId: string): Promise<customSitesRepo.CustomSiteRecord[]> {
    return customSitesRepo.listCustomSites(this, userId);
  }

  async createCustomSite(input: {
    userId: string;
    title: string;
    url: string;
    note?: string | null | undefined;
  }): Promise<customSitesRepo.CustomSiteRecord | null> {
    return customSitesRepo.createCustomSite(this, input);
  }

  async updateCustomSite(
    userId: string,
    id: string,
    patch: { title?: string | undefined; url?: string | undefined; note?: string | null | undefined},
  ): Promise<customSitesRepo.CustomSiteRecord | null> {
    return customSitesRepo.updateCustomSite(this, userId, id, patch);
  }

/** 删除一条自定义站点（仅限本人）；不存在返回 false。 */
  async deleteCustomSite(userId: string, id: string): Promise<boolean> {
    return customSitesRepo.deleteCustomSite(this, userId, id);
  }

/** 重排自定义站点顺序（按给定 id 顺序写 sort）；校验不通过返回 null。 */
  async reorderCustomSites(userId: string, ids: string[]): Promise<customSitesRepo.CustomSiteRecord[] | null> {
    return customSitesRepo.reorderCustomSites(this, userId, ids);
  }

/** 删除某用户的全部自定义站点，返回删除数。 */
  async deleteAllCustomSites(userId: string): Promise<number> {
    return customSitesRepo.deleteAllCustomSites(this, userId);
  }

  /* ------------------------- 待找（零结果出口） ------------------------- */

  async listWantedSearches(identity: string): Promise<wantedSearchesRepo.WantedSearchRecord[]> {
    return wantedSearchesRepo.listWantedSearches(this, identity);
  }

  async createWantedSearch(input: {
    identity: string;
    query: string;
    correctedQuery?: string | null;
  }): Promise<{ item: wantedSearchesRepo.WantedSearchRecord; duplicate: boolean } | null> {
    return wantedSearchesRepo.createWantedSearch(this, input);
  }

/** 删除一条待找（仅限本人）；不存在返回 false。 */
  async deleteWantedSearch(identity: string, id: string): Promise<boolean> {
    return wantedSearchesRepo.deleteWantedSearch(this, identity, id);
  }

  /** 投稿审核通过后匹配待找并通知（v1 只钩审核通过，不钩导入/种子/管理员建站） */
  async matchWantedSearches(site: { id: string; title: string; url: string }): Promise<wantedSearchesRepo.WantedSearchRecord[]> {
    return wantedSearchesRepo.matchWantedSearches(this, site);
  }

  /** 导出用户全部数据（密钥字段已脱敏，金库只带版本元信息） */
  async exportUserData(identity: string): Promise<userDataRepo.UserDataExport> {
    return userDataRepo.exportUserData(this, identity);
  }

  /** 把导出包逐域恢复到某身份（P1-3：与 exportUserData 对称，忽略字段如实申报） */
  async importUserData(identity: string, payload: userDataImportRepo.UserDataImportPayload): Promise<userDataImportRepo.UserDataImportResult> {
    return userDataImportRepo.importUserData(this, identity, payload);
  }

  /** 数据安全可见（第 15 项）：导出/同步/金库状态一次聚合 */
  async getUserSafetyStatus(identity: string): Promise<safetyRepo.DataSafety> {
    return safetyRepo.getUserSafetyStatus(this, identity);
  }

  /** 同步成功/失败水位（只记时间戳与错误码，不记内容） */
  async getUserSyncState(identity: string, domain: safetyRepo.SyncDomain): Promise<safetyRepo.SyncState> {
    return safetyRepo.getUserSyncState(this, identity, domain);
  }

/** 记一次同步成功水位（只记时间戳，不记内容）。 */
  async recordSyncSuccess(identity: string, domain: safetyRepo.SyncDomain): Promise<void> {
    return safetyRepo.recordSyncSuccess(this, identity, domain);
  }

  async recordSyncFailure(
    identity: string,
    domain: safetyRepo.SyncDomain,
    errorCode: safetyRepo.SyncErrorCode,
  ): Promise<void> {
    return safetyRepo.recordSyncFailure(this, identity, domain, errorCode);
  }

  /** 未读同步失败通知数（notifications 表，kind='sync_failed'） */
  async countUnreadSyncFailures(identity: string): Promise<number> {
    return safetyRepo.countUnreadSyncFailures(this, identity);
  }

  /** 24h 内 user.sync_failed 审计条数 */
  async countRecentSyncFailures(identity: string, sinceMs: number): Promise<number> {
    return safetyRepo.countRecentSyncFailures(this, identity, sinceMs);
  }

  /** 注销：单事务级联删除该身份的全部用户数据 */
  async deleteUserData(identity: string): Promise<userDataRepo.UserDataDeletionCounts> {
    return userDataRepo.deleteUserData(this, identity);
  }


  /* ------------------------- API 令牌 ------------------------- */

  async createApiToken(input: {
    name: string;
    tokenHash: string;
    scopes?: string | undefined;
    expiresAt?: number | null | undefined;
    /** 明文前缀（不含可还原部分），供列表页区分凭据 */
    tokenPrefix?: string | null;
    /** 归属用户身份（T20）：非空 = 用户自建个人令牌 */
    ownerIdentity?: string | null;
  }): Promise<ApiTokenRecord> {
    return tokensRepo.createApiToken(this, input);
  }

  /** 用户自建令牌列表（T20）：只返回自己的、未吊销的 */
  async listApiTokensByOwner(ownerIdentity: string): Promise<ApiTokenRecord[]> {
    return tokensRepo.listApiTokensByOwner(this, ownerIdentity);
  }

  /** 用户吊销自己的令牌（ownership 校验在 SQL 条件里） */
  async revokeApiTokenByOwner(ownerIdentity: string, id: string): Promise<boolean> {
    return tokensRepo.revokeApiTokenByOwner(this, ownerIdentity, id);
  }

  async updateApiToken(id: string, patch: { name?: string | undefined; scopes?: string | undefined; expiresAt?: number | null | undefined}): Promise<ApiTokenRecord | null> {
    return tokensRepo.updateApiToken(this, id, patch);
  }

  async rotateApiToken(
    id: string,
    tokenHash: string,
    expiresAt?: number | null | undefined,
    tokenPrefix?: string | null
  ): Promise<ApiTokenRecord | null> {
    return tokensRepo.rotateApiToken(this, id, tokenHash, expiresAt, tokenPrefix);
  }

/** 吊销 API token，返回吊销后的记录；找不到返回 null。 */
  async revokeApiToken(id: string): Promise<ApiTokenRecord | null> {
    return tokensRepo.revokeApiToken(this, id);
  }

/** 按 token 哈希找 API token；找不到返回 null。 */
  async findApiTokenByHash(tokenHash: string): Promise<ApiTokenRecord | null> {
    return tokensRepo.findApiTokenByHash(this, tokenHash);
  }

/** 刷新 API token 的最后使用时间。 */
  async touchApiToken(id: string): Promise<void> {
    return tokensRepo.touchApiToken(this, id);
  }

/** 列全部 API token。 */
  async listApiTokens(): Promise<ApiTokenRecord[]> {
    return tokensRepo.listApiTokens(this);
  }

/** 删除 API token；不存在返回 false。 */
  async deleteApiToken(id: string): Promise<boolean> {
    return tokensRepo.deleteApiToken(this, id);
  }


  /* ------------------------- 合集 ------------------------- */

  async upsertCollection(input: {
    id?: string;
    slug: string;
    title: string;
    description?: string | null | undefined;
    kind?: CollectionKind | undefined;
    icon?: string | null | undefined;
    sort?: number | undefined;
    enabled?: boolean | undefined;
    sites?: Array<string | { site: string; note?: string | null | undefined; sort?: number | undefined }> | undefined;
  }): Promise<Collection> {
    return collectionsRepo.upsertCollection(this, input);
  }

/** 列合集（默认只列启用的）。 */
  async listCollections(onlyEnabled = true): Promise<Collection[]> {
    return collectionsRepo.listCollections(this, onlyEnabled);
  }

/** 按 slug 取合集；找不到返回 null。 */
  async getCollectionBySlug(slug: string): Promise<Collection | null> {
    return collectionsRepo.getCollectionBySlug(this, slug);
  }

/** 按 id 取合集；找不到返回 null。 */
  async getCollectionById(id: string): Promise<Collection | null> {
    return collectionsRepo.getCollectionById(this, id);
  }

  async updateCollection(id: string, patch: collectionsRepo.CollectionPatch): Promise<Collection | null> {
    return collectionsRepo.updateCollection(this, id, patch);
  }

/** 删除合集；不存在返回 false。 */
  async deleteCollection(id: string): Promise<boolean> {
    return collectionsRepo.deleteCollection(this, id);
  }

/** 列某合集的站点（按 slug）。 */
  async listCollectionSites(slug: string): Promise<CollectionSiteItem[]> {
    return collectionsRepo.listCollectionSites(this, slug);
  }

/** 列某合集的条目详情（含站点信息）。 */
  async listCollectionItemsDetail(collectionId: string): Promise<collectionsRepo.CollectionItemDetail[]> {
    return collectionsRepo.listCollectionItemsDetail(this, collectionId);
  }

  async addCollectionItem(
    collectionId: string,
    siteId: string,
    note?: string | null | undefined,
    sort?: number | undefined,
  ): Promise<void> {
    return collectionsRepo.addCollectionItem(this, collectionId, siteId, note, sort);
  }

  async updateCollectionItem(
    collectionId: string,
    siteId: string,
    patch: { note?: string | null | undefined; sort?: number | undefined },
  ): Promise<boolean> {
    return collectionsRepo.updateCollectionItem(this, collectionId, siteId, patch);
  }

/** 从合集移除一条站点：DELETE 后恒返回 true，不存在也返回 true。 */
  async removeCollectionItem(collectionId: string, siteId: string): Promise<boolean> {
    return collectionsRepo.removeCollectionItem(this, collectionId, siteId);
  }

  async listSiteCollections(
    siteId: string,
    onlyEnabled = true,
  ): Promise<Array<Collection & { collectionNote: string | null; collectionSort: number }>> {
    return collectionsRepo.listSiteCollections(this, siteId, onlyEnabled);
  }

  /* ------------------------- 公开导航页 ------------------------- */

  /** 公开导航页（Batch 3 第 6 项）：live 引用一个收藏文件夹的发布关系。 */
  async createPublicPage(input: {
    slug: string;
    ownerIdentity: string;
    title: string;
    description?: string | null | undefined;
    folderId?: string | null;
  }): Promise<publicPagesRepo.PublicPage> {
    return publicPagesRepo.createPublicPage(this, input);
  }

/** 按 slug 取公开页（含未发布）；找不到返回 null。 */
  async getPublicPageBySlug(slug: string): Promise<publicPagesRepo.PublicPage | null> {
    return publicPagesRepo.getPublicPageBySlug(this, slug);
  }

/** 按 slug 取已发布的公开页；未发布或找不到返回 null。 */
  async getPublishedPublicPageBySlug(slug: string): Promise<publicPagesRepo.PublicPage | null> {
    return publicPagesRepo.getPublishedPublicPageBySlug(this, slug);
  }

/** 列某身份的公开页。 */
  async listPublicPagesByOwner(ownerIdentity: string): Promise<publicPagesRepo.PublicPage[]> {
    return publicPagesRepo.listPublicPagesByOwner(this, ownerIdentity);
  }

  async setPublicPageStatus(
    id: string,
    status: publicPagesRepo.PublicPageStatus,
  ): Promise<publicPagesRepo.PublicPage | null> {
    return publicPagesRepo.setPublicPageStatus(this, id, status);
  }

/** 删除公开页；不存在返回 false。 */
  async deletePublicPage(id: string): Promise<boolean> {
    return publicPagesRepo.deletePublicPage(this, id);
  }

  /* ------------------------- 对照快照 ------------------------- */

  /**
   * 对照快照（Batch 4 Phase 2 P2-3）：冻结的对照表，只增不改。
   * 读路径一律按 owner 过滤；跨 owner 读不到（路由层再验一次 owner）。
   */
  async createComparisonSnapshot(input: {
    ownerIdentity: string;
    siteIds: string[];
    items: compareSnapshotsRepo.ComparisonSnapshot["items"];
  }): Promise<compareSnapshotsRepo.ComparisonSnapshot> {
    return compareSnapshotsRepo.createComparisonSnapshot(this, input);
  }

/** 按 id 取对照快照；找不到返回 null。 */
  async getComparisonSnapshotById(id: string): Promise<compareSnapshotsRepo.ComparisonSnapshot | null> {
    return compareSnapshotsRepo.getComparisonSnapshotById(this, id);
  }

  async listComparisonSnapshotsByOwner(
    ownerIdentity: string,
  ): Promise<compareSnapshotsRepo.ComparisonSnapshot[]> {
    return compareSnapshotsRepo.listComparisonSnapshotsByOwner(this, ownerIdentity);
  }

  /* ------------------------- 对照分享 ------------------------- */

  /**
   * 对照分享（Batch 4 Phase 2 P2-4）：快照的冻结公开副本，只 serving
   * published_json。读路径一律按 owner 过滤（公开读除外，走
   * getPublishedComparisonSnapshotShareBySlug）；跨 owner 读不到
   * （路由层再验一次 owner）。
   */
  async createComparisonSnapshotShare(input: {
    snapshotId: string;
    ownerIdentity: string;
    slug: string;
    publishedFields: string[];
    publishedJson: compareSnapshotSharesRepo.PublishedComparisonItem[];
  }): Promise<compareSnapshotSharesRepo.ComparisonSnapshotShare> {
    return compareSnapshotSharesRepo.createComparisonSnapshotShare(this, input);
  }

  async getComparisonSnapshotShareBySlug(
    slug: string,
  ): Promise<compareSnapshotSharesRepo.ComparisonSnapshotShare | null> {
    return compareSnapshotSharesRepo.getComparisonSnapshotShareBySlug(this, slug);
  }

  async getPublishedComparisonSnapshotShareBySlug(
    slug: string,
  ): Promise<compareSnapshotSharesRepo.ComparisonSnapshotShare | null> {
    return compareSnapshotSharesRepo.getPublishedComparisonSnapshotShareBySlug(this, slug);
  }

  async getComparisonSnapshotShareBySnapshotId(
    snapshotId: string,
  ): Promise<compareSnapshotSharesRepo.ComparisonSnapshotShare | null> {
    return compareSnapshotSharesRepo.getComparisonSnapshotShareBySnapshotId(this, snapshotId);
  }

  async setComparisonSnapshotShareStatus(
    id: string,
    status: compareSnapshotSharesRepo.ComparisonSnapshotShareStatus,
    republished?: {
      publishedFields: string[];
      publishedJson: compareSnapshotSharesRepo.PublishedComparisonItem[];
    },
  ): Promise<compareSnapshotSharesRepo.ComparisonSnapshotShare | null> {
    return compareSnapshotSharesRepo.setComparisonSnapshotShareStatus(this, id, status, republished);
  }

/** 删除对照分享；不存在返回 false。 */
  async deleteComparisonSnapshotShare(id: string): Promise<boolean> {
    return compareSnapshotSharesRepo.deleteComparisonSnapshotShare(this, id);
  }

  /* ------------------------- 对照价格数值 ------------------------- */

  /**
   * 对照价格数值（Batch 4 Phase 2 P2-2）：每用户每站只留最新一条，
   * upsert 覆盖写；读路径一律按 owner 过滤。
   */
  async upsertSitePrice(
    input: sitePricesRepo.UpsertSitePriceInput,
  ): Promise<sitePricesRepo.SitePriceRecord> {
    return sitePricesRepo.upsertSitePrice(this, input);
  }

  async getSitePrice(
    ownerIdentity: string,
    siteId: string,
  ): Promise<sitePricesRepo.SitePriceRecord | null> {
    return sitePricesRepo.getSitePrice(this, ownerIdentity, siteId);
  }

  async getSitePricesBySiteIds(
    ownerIdentity: string,
    siteIds: string[],
  ): Promise<Map<string, sitePricesRepo.SitePriceRecord>> {
    return sitePricesRepo.getSitePricesBySiteIds(this, ownerIdentity, siteIds);
  }

  async listSitePricesByOwner(
    ownerIdentity: string,
  ): Promise<sitePricesRepo.SitePriceRecord[]> {
    return sitePricesRepo.listSitePricesByOwner(this, ownerIdentity);
  }

/** 删除一条价格记录；无记录返回 false。 */
  async deleteSitePrice(ownerIdentity: string, siteId: string): Promise<boolean> {
    return sitePricesRepo.deleteSitePrice(this, ownerIdentity, siteId);
  }

  /* ------------------------- 榜单与分析 ------------------------- */

  async topQueries(days = 30, limit = 20): Promise<Array<{ query: string; count: number }>> {
    return analyticsRepo.topQueries(this, days, limit);
  }

  /**
   * 可推荐热榜（前端建议位专用）——与 topQueries 故意不同口径：
   * 按身份数排序、过形状闸与人数门槛，且不把本次请求自己写入的行算进榜单。
   */
  async suggestableTopQueries(
    days = 30,
    limit = 20,
    opts: analyticsRepo.SuggestableTopQueriesOptions = {},
  ): Promise<Array<{ query: string; count: number; identities: number }>> {
    return analyticsRepo.suggestableTopQueries(this, days, limit, opts);
  }

  /** 建议位形状闸的独立出口（运维/测试问「这个词为什么被毙」）。 */
  suggestQueryRejection(query: string): string | null {
    return analyticsRepo.suggestQueryRejection(query);
  }

/** 近 N 天零结果查询 Top：按次数倒序，附最后出现时间。 */
  async zeroResultQueries(days = 30, limit = 20): Promise<Array<{ query: string; count: number; lastAt: number }>> {
    return analyticsRepo.zeroResultQueries(this, days, limit);
  }

/** 上次重算排名的时间（recompute_rank 事件的最新时间）；无记录返回 null。 */
  async lastRecomputeRankAt(): Promise<number | null> {
    return analyticsRepo.lastRecomputeRankAt(this);
  }

/** 热榜站点：只收 active + 启用 + 未删除；按 trend_score 第一、visit_count 与 popularity 决胜。 */
  async hotSites(limit = 20): Promise<Site[]> {
    return analyticsRepo.hotSites(this, limit);
  }

/** 最新站点：只收 active + 启用 + 未删除，按创建时间倒序。 */
  async newestSites(limit = 20): Promise<Site[]> {
    return analyticsRepo.newestSites(this, limit);
  }

/** 取某站点的持久化向量；没有或过短返回 null。 */
  async getEmbedding(siteId: string): Promise<Float32Array | null> {
    return analyticsRepo.getEmbedding(this, siteId);
  }

  /** 批量取多站点持久化向量（Phase B：供 /api/ask 复用与消除单站循环查） */
  async getEmbeddingsBySiteIds(siteIds: readonly string[]): Promise<Map<string, Float32Array>> {
    return analyticsRepo.getEmbeddingsBySiteIds(this, siteIds);
  }


  /* ------------------------- 任务队列 ------------------------- */

  async enqueueJob(kind: string, payload: unknown): Promise<string> {
    return jobsRepo.enqueueJob(this, kind, payload);
  }

  /** 幂等入队：同 kind 已有未跑完的行则跳过（独立 cron 定时器用） */
  async enqueueJobIfAbsent(kind: string, payload: unknown): Promise<string | null> {
    return jobsRepo.enqueueJobIfAbsent(this, kind, payload);
  }

  /**
   * 长任务进度上报（只对 running 生效，同时刷新 updated_at 供僵尸判定）。
   * `runToken` 是认领时拿到的执行令牌：进度写回按令牌 CAS，只写自己的那次执行，
   * 迟到的旧执行体写不进别人重跑后的行。
   */
  async updateJobProgress(id: string, progress: { done: number; total: number }, runToken: string): Promise<void> {
    return jobsRepo.updateJobProgress(this, id, progress, runToken);
  }

/** 领一个待处理任务（写领取标记）；无可领任务返回 null。 */
  async claimNextJob(opts: jobsRepo.ClaimJobOptions = {}): Promise<jobsRepo.ClaimedJob | null> {
    return jobsRepo.claimNextJob(this, opts);
  }

/** 完成一个任务（成功或记错），返回是否改到行。 */
  async completeJob(id: string, error: string | null, opts: jobsRepo.JobCompletionOptions): Promise<boolean> {
    return jobsRepo.completeJob(this, id, error, opts);
  }

  /**
   * 执行心跳：续期并回报当前执行态。
   * `running` = 正常；`cancelling` = 已要求停手；`null` = 行已离开执行态，必须停手。
   * `runToken` 是认领时拿到的执行令牌：只给自己的那次执行续期。
   */
  async heartbeatJob(id: string, runToken: string): Promise<"running" | "cancelling" | null> {
    return jobsRepo.heartbeatJob(this, id, runToken);
  }

/** 列任务（可按状态过滤，游标分页，默认 50 条）。 */
  async listJobs(status?: string, limit = 50, offset = 0, options: { cursor?: string | undefined } = {}): Promise<JobRecord[]> {

    return jobsRepo.listJobs(this, status, limit, offset, options);
  }

  /** 按 kind 的待跑任务数（/metrics 的 jobs_pending） */
  async pendingJobsByKind(): Promise<Map<string, number>> {
    return jobsRepo.pendingJobsByKind(this);
  }

/** 按 id 取任务；找不到返回 null。 */
  async getJob(id: string): Promise<JobRecord | null> {
    return jobsRepo.getJob(this, id);
  }

  /** 取消请求：running 只到 `cancelling`（等 Runner 收尾），其余直接 `cancelled` */
  async cancelJob(id: string): Promise<"cancelled" | "cancelling" | null> {
    return jobsRepo.cancelJob(this, id);
  }

  /** 预算到点：由 Runner 把 running 标成「已要求停手、尚未确认」 */
  async markJobCancelling(id: string, note: string, runToken: string): Promise<boolean> {
    return jobsRepo.markJobCancelling(this, id, note, runToken);
  }

  /** handler 确认停手后，把 `cancelling` 收成 cancelled / failed 终态 */
  async settleCancellingJob(
    id: string,
    terminal: "cancelled" | "failed",
    opts: { error?: string | null; durationMs?: number; runToken: string },
  ): Promise<boolean> {
    return jobsRepo.settleCancellingJob(this, id, terminal, opts);
  }

/** 重试一个失败 / 已取消的任务；其他状态原样返回该任务，仅不存在的 id 返回 null。 */
  async retryJob(id: string): Promise<JobRecord | null> {
    return jobsRepo.retryJob(this, id);
  }

/** 清理指定天数前的终态任务，返回 { pruned }，pruned 为清理数。 */
  async pruneJobs(olderThanDays = 7, statuses: string[] = ["done", "failed", "cancelled"]): Promise<{ pruned: number }> {
    return jobsRepo.pruneJobs(this, olderThanDays, statuses);
  }

/** 回收超时的运行中任务（默认 15 分钟），返回回收数。 */
  async reapStaleJobs(timeoutMs = 15 * 60 * 1000): Promise<number> {
    return jobsRepo.reapStaleJobs(this, timeoutMs);
  }

  /**
   * 抢 JobRunner 单例租约（同一 Db 上多个 Runner 只一个能跑任务消费）。
   * 返回 true = 拿到租约；false = 已有别人持有且未过期，TTL 到点可被接管。
   */
  async acquireJobRunnerLease(holder: string, ttlMs: number): Promise<boolean> {
    return jobsRepo.acquireJobRunnerLease(this, holder, ttlMs);
  }

  /** holder 条件续期：返回续到的行数，0 = 租约已被夺，旧 Runner 必须立即停手。 */
  async renewJobRunnerLease(holder: string): Promise<number> {
    return jobsRepo.renewJobRunnerLease(this, holder);
  }

  /** 只释放自己的租约，迟到的旧持有者不能删掉新持有者的锁。 */
  async releaseJobRunnerLease(holder: string): Promise<void> {
    jobsRepo.releaseJobRunnerLease(this, holder);
  }

  /** 协调租约读数，用于运维观测与 fencing 回归测试。 */
  async getJobRunnerLease(): Promise<jobsRepo.JobRunnerLease | null> {
    return jobsRepo.getJobRunnerLease(this);
  }


  /* ------------------------- 系统状态 ------------------------- */

  async getSystemState<T = unknown>(key: string): Promise<T | null> {
    return systemRepo.getSystemState(this, key);
  }

/** 写一条系统状态（字符串原样存，其他值存 JSON）。 */
  async setSystemState(key: string, value: unknown): Promise<void> {
    return systemRepo.setSystemState(this, key, value);
  }

  /** @internal 多实例「窗口内只做一次」：单条 UPSERT 原子占坑，见 repository/system.ts */
  async claimSystemState(key: string, value: unknown, windowMs: number, now = Date.now()): Promise<boolean> {
    return systemRepo.claimSystemState(this, key, value, windowMs, now);
  }


  /* ------------------------- 任务队列 ------------------------- */

  async purgeExpiredDeletedSites(olderThanMs: number): Promise<{ purged: number; ids: string[] }> {
    return jobsRepo.purgeExpiredDeletedSites(this, olderThanMs);
  }


  /* ------------------------- 分类与标签体系治理 (Taxonomy Governance) ------------------------- */

  async saveTaxonomyProposals(proposals: TaxonomyProposal[]): Promise<number> {
    return taxonomyRepo.saveTaxonomyProposals(this, proposals);
  }

  /** AI / MCP 建议了树里不存在的类目名时记账，而不是直接建根 */
  async recordCategoryGap(input: {
    title: string;
    siteId?: string;
    siteUrl?: string;
    source: string;
    ambiguousCategoryIds?: string[];
    reasonNote?: string;
  }): Promise<{ proposalId: string; seenCount: number }> {
    return taxonomyRepo.recordCategoryGap(this, input);
  }

  async listTaxonomyProposals(filter: { status?: string | undefined; kind?: string | undefined; limit?: number | undefined; offset?: number | undefined; cursor?: string | undefined} = {}): Promise<{ items: TaxonomyProposal[]; total: number; nextCursor: string | null }> {
    return taxonomyRepo.listTaxonomyProposals(this, filter);
  }

/** 按 id 取分类治理提案；找不到返回 null。 */
  async getTaxonomyProposal(id: string): Promise<TaxonomyProposal | null> {
    return taxonomyRepo.getTaxonomyProposal(this, id);
  }

  async applyTaxonomyProposal(
    id: string,
    actor = "admin",
    overrides?: { parentId?: string | null | undefined; titleEn?: string | null | undefined; icon?: string | null | undefined}
  ): Promise<{ ok: boolean; message: string; proposal: TaxonomyProposal }> {
    return taxonomyRepo.applyTaxonomyProposal(this, id, actor, overrides);
  }

/** 驳回一条分类治理提案，返回处理结果与提案。 */
  async dismissTaxonomyProposal(id: string, actor = "admin"): Promise<{ ok: boolean; proposal: TaxonomyProposal }> {
    return taxonomyRepo.dismissTaxonomyProposal(this, id, actor);
  }

  async runTaxonomyAudit(options: { dryRun?: boolean; siteLimit?: number } = {}): Promise<{
    proposalsCount: number;
    proposals: TaxonomyProposal[];
    byKind: Partial<Record<TaxonomyProposalKind, number>>;
  }> {
    return taxonomyRepo.runTaxonomyAudit(this, options);
  }


  /* ------------------------- 插件市场 (Plugin Marketplace) ------------------------- */

  async createPlugin(input: pluginsRepo.PluginCreateInput, actor?: pluginsRepo.PluginActor): Promise<pluginsRepo.PluginRecord> {
    return pluginsRepo.createPlugin(this, input, actor);
  }

/** 按 slug 取插件；找不到返回 null。 */
  async getPluginBySlug(slug: string): Promise<pluginsRepo.PluginRecord | null> {
    return pluginsRepo.getPluginBySlug(this, slug);
  }

/** 按 slug 批量取插件。 */
  async getPluginsBySlugs(slugs: string[]): Promise<pluginsRepo.PluginRecord[]> {
    return pluginsRepo.getPluginsBySlugs(this, slugs);
  }

/** 列插件（可过滤），附总数。 */
  async listPlugins(filter: pluginsRepo.PluginListFilter = {}): Promise<{ items: pluginsRepo.PluginRecord[]; total: number }> {
    return pluginsRepo.listPlugins(this, filter);
  }

/** 列某身份的插件（可过滤），附总数。 */
  async listPluginsByOwner(identity: string, filter: Omit<pluginsRepo.PluginListFilter, "ownerIdentity" | "status" | "ownerKey"> = {}): Promise<{ items: pluginsRepo.PluginRecord[]; total: number }> {
    return pluginsRepo.listPluginsByOwner(this, identity, filter);
  }

  /** 作者中心全量聚合：状态计数与安装/星标/remix 合计（不限前 100 个） */
  async getOwnerPluginStats(identity: string): Promise<pluginsRepo.OwnerPluginStats> {
    return pluginsRepo.getOwnerPluginStats(this, identity);
  }

/** 按 ownerKey 列插件（可过滤），附总数。 */
  async listPluginsByOwnerKey(ownerKey: string, filter: Omit<pluginsRepo.PluginListFilter, "ownerKey" | "status" | "ownerIdentity"> = {}): Promise<{ items: pluginsRepo.PluginRecord[]; total: number }> {
    return pluginsRepo.listPluginsByOwnerKey(this, ownerKey, filter);
  }

  /** 公开作者页全量聚合：已上架插件数与安装/星标之和（不限前 100 个） */
  async getAuthorPluginStats(ownerKey: string): Promise<pluginsRepo.AuthorPluginStats> {
    return pluginsRepo.getAuthorPluginStats(this, ownerKey);
  }

/** 取插件作者档案；没有返回 null。 */
  async getPluginAuthorProfile(ownerKey: string): Promise<pluginsRepo.PluginAuthorProfile | null> {
    return pluginsRepo.getPluginAuthorProfile(this, ownerKey);
  }

/** 保存 / 更新插件作者档案（按 identity UPSERT）。 */
  async upsertPluginAuthorProfile(identity: string, input: pluginsRepo.PluginAuthorProfileInput): Promise<pluginsRepo.PluginAuthorProfile> {
    return pluginsRepo.upsertPluginAuthorProfile(this, identity, input);
  }

/** 更新插件清单（写插件行与版本记录）。 */
  async updatePlugin(slug: string, manifest: pluginsRepo.PluginManifest, actor?: pluginsRepo.PluginActor): Promise<pluginsRepo.PluginRecord> {
    return pluginsRepo.updatePlugin(this, slug, manifest, actor);
  }

/** 提交插件新版本（写版本记录与待审状态）。 */
  async submitPluginVersion(slug: string, manifest: pluginsRepo.PluginManifest, changelog: string | null, actor?: pluginsRepo.PluginActor): Promise<pluginsRepo.PluginRecord> {
    return pluginsRepo.submitPluginVersion(this, slug, manifest, changelog, actor);
  }

/** 设置插件精选状态与排序。 */
  async setPluginFeatured(slug: string, featured: boolean, rank: number, actor?: pluginsRepo.PluginActor): Promise<pluginsRepo.PluginRecord> {
    return pluginsRepo.setPluginFeatured(this, slug, featured, rank, actor);
  }

/** 审核插件（通过 / 驳回等），返回审核后的插件。 */
  async reviewPlugin(slug: string, action: pluginsRepo.PluginReviewAction, note: string | null = null, actor?: pluginsRepo.PluginActor): Promise<pluginsRepo.PluginRecord> {
    return pluginsRepo.reviewPlugin(this, slug, action, note, actor);
  }

  /** 撤销一次驳回（B6）：按 rejected_* 快照恢复驳回前状态；无快照/已失效时抛错（路由转 409） */
  async undoPluginReject(slug: string, actor?: pluginsRepo.PluginActor): Promise<pluginsRepo.PluginRecord> {
    return pluginsRepo.undoPluginReject(this, slug, actor);
  }

  /** 已上架插件复审：只刷新审核结论，不改变 published 状态 */
  async recordPluginAuditNote(slug: string, note: string | null, at?: number): Promise<pluginsRepo.PluginRecord> {
    return pluginsRepo.recordPluginAuditNote(this, slug, note, at);
  }

/** 安装插件（写安装记录与站点导入），返回安装结果。 */
  async installPlugin(slug: string, identity: string, actor?: pluginsRepo.PluginActor, options?: pluginsRepo.PluginInstallOptions): Promise<pluginsRepo.PluginInstallResult> {
    return pluginsRepo.installPlugin(this, slug, identity, actor, options);
  }

  /** 安装时冲突检测（D 批）：返回需用户确认才继续的冲突清单，无冲突返回空数组 */
  async detectInstallConflicts(slug: string, identity: string, options?: { version?: string | undefined }): Promise<pluginsRepo.PluginInstallConflict[]> {
    return pluginsRepo.detectInstallConflicts(this, slug, identity, options);
  }

  /** 真实回滚到历史版本（B-1）：先移除新版独有站点再按目标清单安装，安装记录版本与实际内容一致 */
  async rollbackPlugin(slug: string, identity: string, targetVersion: string, actor?: pluginsRepo.PluginActor): Promise<pluginsRepo.PluginRollbackResult> {
    return pluginsRepo.rollbackPlugin(this, slug, identity, targetVersion, actor);
  }

/** 隔离插件（写隔离状态），返回隔离后的插件。 */
  async quarantinePlugin(slug: string, reason: string, actor?: pluginsRepo.PluginActor): Promise<pluginsRepo.PluginRecord> {
    return pluginsRepo.quarantinePlugin(this, slug, reason, actor);
  }

/** 取某插件包的成员插件。 */
  async getPluginBundleMembers(plugin: pluginsRepo.PluginRecord): Promise<pluginsRepo.PluginBundleMember[]> {
    return pluginsRepo.getPluginBundleMembers(this, plugin);
  }

/** 卸载插件（可连带删导入站点），返回卸载结果。 */
  async uninstallPlugin(slug: string, identity: string, options: { removeSites?: boolean } = {}, actor?: pluginsRepo.PluginActor): Promise<pluginsRepo.PluginUninstallResult> {
    return pluginsRepo.uninstallPlugin(this, slug, identity, options, actor);
  }

  /** 禁用已安装插件（D 批）：只停运行效果，不删数据、不降版本；幂等 */
  async disablePluginInstall(slug: string, identity: string, actor?: pluginsRepo.PluginActor): Promise<pluginsRepo.PluginDisableResult> {
    return pluginsRepo.disablePluginInstall(this, slug, identity, actor);
  }

  /** 启用已禁用的插件（D 批）：与 disable 对称；幂等 */
  async enablePluginInstall(slug: string, identity: string, actor?: pluginsRepo.PluginActor): Promise<pluginsRepo.PluginDisableResult> {
    return pluginsRepo.enablePluginInstall(this, slug, identity, actor);
  }

/** 取某身份对某插件的安装记录；未安装返回 null。 */
  async getPluginInstall(pluginId: string, identity: string): Promise<pluginsRepo.PluginInstallRecord | null> {
    return pluginsRepo.getPluginInstall(this, pluginId, identity);
  }

/** 给插件加星，返回星标状态与总数。 */
  async starPlugin(slug: string, identity: string): Promise<{ starred: boolean; starCount: number }> {
    return pluginsRepo.starPlugin(this, slug, identity);
  }

  /** 备份导入重放用：null=插件不存在，boolean=是否已星标 */
  async isPluginStarredBySlug(slug: string, identity: string): Promise<boolean | null> {
    return pluginsRepo.isPluginStarredBySlug(this, slug, identity);
  }

/** 取消插件星标，返回星标状态与总数。 */
  async unstarPlugin(slug: string, identity: string): Promise<{ starred: boolean; starCount: number }> {
    return pluginsRepo.unstarPlugin(this, slug, identity);
  }

  async reportPlugin(slug: string, input: { reason: string; identity?: string | undefined }, actor?: pluginsRepo.PluginActor): Promise<{ reportCount: number; status: pluginsRepo.PluginStatus; quarantined: boolean; deduplicated: boolean }> {
    return pluginsRepo.reportPlugin(this, slug, input, actor);
  }

/** 取某身份与某插件的互动状态（是否安装 / 是否星标）。 */
  async pluginInteraction(pluginId: string, identity: string): Promise<{ installed: boolean; starred: boolean }> {
    return pluginsRepo.pluginInteraction(this, pluginId, identity);
  }

/** 判断某身份是否给某插件加过星。 */
  async hasUserStarredPlugin(pluginId: string, identity: string): Promise<boolean> {
    return pluginsRepo.hasUserStarredPlugin(this, pluginId, identity);
  }

/** 列某身份已安装的插件。 */
  async listPluginInstallsByIdentity(identity: string): Promise<pluginsRepo.PluginInstalledItem[]> {
    return pluginsRepo.listPluginInstallsByIdentity(this, identity);
  }

/** 列某身份加过星的插件 id。 */
  async listStarredPluginIdsByIdentity(identity: string): Promise<string[]> {
    return pluginsRepo.listStarredPluginIdsByIdentity(this, identity);
  }

/** 取某身份已安装插件的清单；未安装返回 null。 */
  async getPluginInstalledManifest(pluginId: string, identity: string): Promise<pluginsRepo.PluginManifest | null> {
    return pluginsRepo.getPluginInstalledManifest(this, pluginId, identity);
  }

/** 取插件遥测汇总指标。 */
  async getPluginTelemetry(): Promise<pluginsRepo.PluginTelemetryMetrics> {
    return pluginsRepo.getPluginTelemetry(this);
  }

/** 列某插件的全部版本。 */
  async listPluginVersions(pluginId: string): Promise<pluginsRepo.PluginVersionRecord[]> {
    return pluginsRepo.listPluginVersions(this, pluginId);
  }

/** 按版本号取插件版本；找不到返回 null。 */
  async getPluginVersion(pluginId: string, version: string): Promise<pluginsRepo.PluginVersionRecord | null> {
    return pluginsRepo.getPluginVersion(this, pluginId, version);
  }

  async createPluginReview(
    slug: string,
    identity: string,
    input: { rating: number; title?: string | null; content?: string | null },
    actor?: pluginsRepo.PluginActor,
  ): Promise<{ review: pluginsRepo.PluginReviewRecord; created: boolean }> {
    return pluginsRepo.createPluginReview(this, slug, identity, input, actor);
  }

  async listPluginReviews(
    pluginId: string,
    options?: { limit?: number | undefined; offset?: number | undefined; includeHidden?: boolean; cursor?: string | undefined; sort?: pluginsRepo.PluginReviewSort | string | undefined; identity?: string | undefined},
  ): Promise<{ items: pluginsRepo.PluginReviewWithInstallStatus[]; total: number; nextCursor: string | null }> {
    return pluginsRepo.listPluginReviews(this, pluginId, options);
  }

  /** 评价「有用」投票切换（P2-3）：一人一票，再点即撤回；不能投自己的评价 */
  async togglePluginReviewHelpful(
    slug: string,
    reviewId: string,
    identity: string,
    actor?: pluginsRepo.PluginActor,
  ): Promise<{ helpful: boolean; helpfulCount: number; review: pluginsRepo.PluginReviewRecord }> {
    return pluginsRepo.togglePluginReviewHelpful(this, slug, reviewId, identity, actor);
  }

  /** 删除自己的评价（B-3）：本人或管理员（actorKind === "admin"）可删 */
  async deletePluginReview(
    slug: string,
    reviewId: string,
    identity: string,
    actor?: pluginsRepo.PluginActor,
  ): Promise<{ deleted: boolean; review: pluginsRepo.PluginReviewRecord }> {
    return pluginsRepo.deletePluginReview(this, slug, reviewId, identity, actor);
  }

/** 取某插件的评价统计（均分 / 各星级数）。 */
  async getPluginReviewStats(pluginId: string): Promise<pluginsRepo.PluginReviewStats> {
    return pluginsRepo.getPluginReviewStats(this, pluginId);
  }

/** 取某身份对某插件的评价；没有返回 null。 */
  async getUserPluginReview(pluginId: string, identity: string): Promise<pluginsRepo.PluginReviewRecord | null> {
    return pluginsRepo.getUserPluginReview(this, pluginId, identity);
  }

  async listPluginReviewsForAdmin(options?: { status?: string | undefined; limit?: number | undefined; offset?: number | undefined}): Promise<{ items: pluginsRepo.PluginReviewAdminItem[]; total: number }> {
    return pluginsRepo.listPluginReviewsForAdmin(this, options);
  }

/** 审核一条插件评价（隐藏 / 恢复），返回处理后的评价。 */
  async moderatePluginReview(reviewId: string, action: "hide" | "restore", note: string | null = null, actor?: pluginsRepo.PluginActor): Promise<pluginsRepo.PluginReviewRecord> {
    return pluginsRepo.moderatePluginReview(this, reviewId, action, note, actor);
  }

/** 举报一条插件评价（同一举报人去重），返回处理后的评价。 */
  async reportPluginReview(slug: string, reviewId: string, reason: string, reporterIdentity: string | null, actor?: pluginsRepo.PluginActor): Promise<pluginsRepo.PluginReviewRecord & { deduplicated: boolean }> {
    return pluginsRepo.reportPluginReview(this, slug, reviewId, reason, reporterIdentity, actor);
  }

/** 回复一条插件评价，返回回复后的评价。 */
  async replyPluginReview(reviewId: string, replyText: string, actor: pluginsRepo.PluginActor): Promise<pluginsRepo.PluginReviewRecord> {
    return pluginsRepo.replyPluginReview(this, reviewId, replyText, actor);
  }

/** 取插件转化漏斗（默认 30 天）。 */
  async getPluginFunnel(days = 30): Promise<pluginsRepo.PluginFunnelMetrics> {
    return pluginsRepo.getPluginFunnel(this, days);
  }

  /** 单插件安装趋势（D 批）：按天聚合 plugin_install_success 真实事件 */
  async getPluginInstallTrend(slug: string, days = 30): Promise<pluginsRepo.PluginInstallTrend> {
    return pluginsRepo.getPluginInstallTrend(this, slug, days);
  }

/** 列插件治理告警。 */
  async getPluginGovernanceAlerts(): Promise<pluginsRepo.PluginGovernanceAlert[]> {
    return pluginsRepo.getPluginGovernanceAlerts(this);
  }

  async createShortLink(input: { target: string; pluginSlug?: string | null }): Promise<pluginsRepo.ShortLinkRecord> {
    return pluginsRepo.createShortLink(this, input);
  }

/** 按短码解析短链；找不到返回 null。 */
  async resolveShortLink(code: string): Promise<pluginsRepo.ShortLinkRecord | null> {
    return pluginsRepo.resolveShortLink(this, code);
  }

  /* ---------------------- LLM 配置（系统/用户） ---------------------- */

  /** 读用户级 LLM 配置（原始 JSON，密钥为加密信封） */
  async getUserLlmConfig(identity: string): Promise<llmConfigRepo.UserLlmConfigRecord | null> {
    return llmConfigRepo.getUserLlmConfig(this, identity);
  }

  /** 写入/覆盖用户级 LLM 配置 */
  async upsertUserLlmConfig(identity: string, provider: Record<string, unknown>): Promise<void> {
    return llmConfigRepo.upsertUserLlmConfig(this, identity, provider);
  }

  /** 删除用户级 LLM 配置（回退系统默认） */
  async deleteUserLlmConfig(identity: string): Promise<void> {
    return llmConfigRepo.deleteUserLlmConfig(this, identity);
  }

  /** 删除系统状态键（「恢复环境变量默认」用） */
  async deleteSystemState(key: string): Promise<void> {
    return systemRepo.deleteSystemState(this, key);
  }

  /* ---------------------- 采集来源注册表（P1-3 收口） ---------------------- */

  async listCrawlSources(limit = 100): Promise<crawlSourcesRepo.CrawlSourceRecord[]> {
    return crawlSourcesRepo.listCrawlSources(this, limit);
  }

  async getCrawlSourceById(id: string): Promise<crawlSourcesRepo.CrawlSourceRecord | null> {
    return crawlSourcesRepo.getCrawlSourceById(this, id);
  }

  async findCrawlSourceByUrl(url: string, excludeId?: string): Promise<crawlSourcesRepo.CrawlSourceRecord | null> {
    return crawlSourcesRepo.findCrawlSourceByUrl(this, url, excludeId);
  }

  async createCrawlSource(input: {
    url: string;
    kind: crawlSourcesRepo.CrawlSourceKind;
    priority: number;
    intervalMs: number;
    now?: number;
  }): Promise<crawlSourcesRepo.CrawlSourceRecord> {
    return crawlSourcesRepo.createCrawlSource(this, input);
  }

  async updateCrawlSource(
    id: string,
    patch: {
      url?: string;
      kind?: crawlSourcesRepo.CrawlSourceKind;
      enabled?: boolean;
      priority?: number;
      intervalMs?: number;
    },
  ): Promise<crawlSourcesRepo.CrawlSourceRecord | null> {
    return crawlSourcesRepo.updateCrawlSource(this, id, patch);
  }

  async deleteCrawlSource(id: string): Promise<boolean> {
    return crawlSourcesRepo.deleteCrawlSource(this, id);
  }

  async listDueCrawlSources(now = Date.now(), limit = 20): Promise<crawlSourcesRepo.CrawlSourceRecord[]> {
    return crawlSourcesRepo.listDueCrawlSources(this, now, limit);
  }

  async recordCrawlSourceRun(
    id: string,
    input: { status: "ok" | "partial" | "failed"; error?: string | null; nextRunAt: number; now?: number },
  ): Promise<void> {
    return crawlSourcesRepo.recordCrawlSourceRun(this, id, input);
  }


  /* ------------------------- 底层执行 ------------------------- */

/** @internal repository/* 域函数使用 */
  get enabledLiteral(): string {
    return ioRepo.getEnabledLiteral(this);
  }

  /**
   * 行级悲观锁子句（`FOR UPDATE`）——方言能力只在存储层暴露。
   *
   * 与 `enabledLiteral` 同一模式：路由此前内联
   * `ctx.repo.db.dialect === "pg" ? " FOR UPDATE" : ""`，把方言语义散到了 apps 之外。
   */
  get rowLockClause(): string {
    return ioRepo.getRowLockClause(this);
  }

  /**
   * 事务级 advisory lock（PG 跨进程串行化；SQLite 空操作，已被事务写锁覆盖）。
   * 必须在 `withTransaction` 内调用。调用方不再直接读写 `db.pg`。
   */
  async acquireAdvisoryXactLock(key: string): Promise<void> {
    return ioRepo.acquireAdvisoryXactLock(this, key);
  }

/**
   * @internal repository/* 域函数使用
   *
   * 按 SQL 类型路由：写语句（含 `raw` 跑的 `INSERT/UPDATE … RETURNING`）走写队列，
   * 只读语句才走零阻塞读路径。`runCount` 名字看着像读，实际几乎都是写（DELETE/UPDATE）。
   */
  async runCount(sqlText: string, params: unknown[]): Promise<number> {
    if (isActiveTransaction(this.txContext.getStore())) return ioRepo.runCount(this, sqlText, params);
// 事务内直跑，否则按语句类型走写队列 / 读路径。
    const exec = () => ioRepo.runCount(this, sqlText, params);
    return isWriteStatement(sqlText) ? this.dbGate.write(exec) : this.dbGate.read(exec);
  }

  /** @internal repository/* 域函数使用（同上：写语句走写队列，只读走读路径） */
  async raw(sqlText: string, params: unknown[] = []): Promise<DbRow[]> {
    if (isActiveTransaction(this.txContext.getStore())) return ioRepo.raw(this, sqlText, params);
    const write = isWriteStatement(sqlText);
    if (
      !write &&
      this.db.dialect === "sqlite" &&
      this.db.sqliteRead &&
      !/^\s*PRAGMA\b/i.test(sqlText) &&
      !/\bsites_vec\b/i.test(sqlText)
    ) {
      return ioRepo.rawOnSqliteRead(this, sqlText, params);
    }
    // 事务内直跑，否则按语句类型走写队列 / 读路径。
    const exec = () => ioRepo.raw(this, sqlText, params);
    return write ? this.dbGate.write(exec) : this.dbGate.read(exec);
  }

  /**
   * 把整个 id 列表绑成**一个**参数的 IN 谓词（绕开语句级绑参上限）。
   *
   * 首次调用做一次能力探测：老 SQLite 构建没有 JSON1，`json_each` 会直接抛错；
   * 探测结果缓存在实例上（Repository 每个进程一个，探测成本可忽略），
   * 失败后恒返回 null，调用方退回「分片 + JS 归并」的老路径——行为与引入前一致。
   *
   * 空列表返回 null：空集合的业务语义是「无匹配」，调用方必须自己短路，
   * 不能把它交给 SQL 的空 IN 行为（各方言不一致）。
   *
   * @internal repository/* 域函数使用
   */
  async collectionIn(
    column: string,
    values: Array<string | number>,
  ): Promise<{ sql: string; params: unknown[] } | null> {
    if (values.length === 0) return null;
    if (this.collectionBindOk === null) {
      if (this.db.dialect === "pg") {
        // PostgreSQL 原生支持 = ANY($1::text[])，无需任何扩展
        this.collectionBindOk = true;
      } else {
        try {
          // 走与业务查询完全相同的执行路径（含参数绑定），避免探测与真实查询的方言漂移
          await this.raw("SELECT COUNT(*) AS c FROM json_each(?)", ["[]"]);
          this.collectionBindOk = true;
        } catch {
          this.collectionBindOk = false;
        }
      }
    }
    return this.collectionBindOk ? collectionInPredicate(this.db.dialect, column, values) : null;
  }

  /** @internal repository/* 域函数使用 */
  async run(sqlText: string, params: unknown[] = []): Promise<void> {
    if (isActiveTransaction(this.txContext.getStore())) return ioRepo.run(this, sqlText, params);
    return this.dbGate.write(() => ioRepo.run(this, sqlText, params));
  }

}
