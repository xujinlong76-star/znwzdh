/**
 * 版本化数据库迁移台账（_schema_migrations）。
 *
 * 架构目标（DB-01）：
 * 1. 提供确定性、幂等、可审计的迁移执行记录；
 * 2. 避免冷启动及每次建立连接时重复跑几十个 DDL / PRAGMA / 字符串扫描；
 * 3. 双方言对齐（SQLite 与 PostgreSQL 同构）；
 * 4. 记录校验和（checksum）与执行时间戳（applied_at），支持诊断与健康巡检。
 *    checksum 是提交进仓库的静态串（2026-12-16 根治）：此前用 up.toString()
 *    运行时指纹，函数源码文本随转译器（Vitest/esbuild、Node 类型剥离、
 *    esbuild bundle、tsc）而变，同一台账换运行时即 32/38 条不一致拒启，
 *    且指纹不覆盖 import helper / 外部 DDL 常量闭包——不稳定又查不全。
 *    静态串跨运行时确定；完整迁移源码闭包由 migration-source-manifest
 *    + CI 校验保护。历史 16 位 hex 仅在与当前迁移回调的精确重算值相等，
 *    或命中逐版本核验白名单时才一次性升级；未知 hex 不自动豁免。
 */

import { createHash } from "node:crypto";
import type { Db, DbRow } from "../driver.ts";
import {
  migrateColumns,
  dedupeUserEmails,
  migrateSiteIndexes,
  migrateEventIdentity,
  migrateCategorySlugs,
  migrateWorkspaceBlobs,
  migrateWantedSearches,
  migrateBetterAuthTables,
  migrateBetterAuthAccountBackfill,
  migrateUserSyncState,
  migrateUserImportVaultSync,
  migrateCrawlSources,
  migrateCrawlGovernanceTables,
  migrateCrawlGoldSourceCandidate,
  cleanTaxonomyAndDuplicates,
  normalizeSiteCreatedAt,
  migrateSiteReportsAndReviews,
  migrateSitesPatrolIndex,
  rebuildColumnScopedSiteVersionTrigger,
  migrateSitesSubCategoryIndex,
  withMigrationTransaction,
  recordMigrationFailure,
} from "../migrate.ts";
import { migrateCrawlTasksRunningHostIndex } from "./crawl-tasks-indexes.ts";
import { migrateEventsReplayIndex } from "./events-replay.ts";
import { migrateEventsNullSiteIdempotency } from "./events-null-site-idempotency.ts";
import { dropUseless20261211 } from "./drop-useless-20261211.ts";
import { migrateSiteHealingProposals } from "./site-healing-proposals.ts";
import { migrateSceneSubmissions } from "./scene-submissions.ts";
import { migrateSceneFavorites } from "./scene-favorites.ts";
import { migrateSceneGenerated } from "./scene-generated.ts";
import { dedupeSitesV4 } from "../site-dedupe.ts";
import { migrateCategoryAudit20261202 } from "./category-audit-20261202.ts";
import { migrateCategoryTreeRestructure, rollbackCategoryTreeRestructure } from "./category-tree-restructure.ts";
import { migrateSitesBrowseCovering } from "./20261209_idx_sites_browse_covering.ts";
import { migrateLegacyTokenExpiry } from "./legacy-token-expiry.ts";
import { migrateLangToLanguage, rollbackLangToLanguage } from "./lang-to-language.ts";

export interface MigrationRecord {
  version: string;
  name: string;
  applied_at: number;
  checksum: string;
}

export interface RegisteredMigration {
  version: string;
  name: string;
  /**
   * 返回 { deferred: true } 表示本轮主动跳过（如删表守卫未放行）：
   * 台账不记账，下次启动重试；其余迁移照常执行。无返回值 = 已应用。
   */
  up: (db: Db) => Promise<void | { deferred?: boolean }>;
  /**
   * 显式校验和：内置迁移必须写静态串（有测试钉住，跨运行时确定）；
   * 自定义 / 测试迁移留空时走内容指纹（expectedMigrationChecksum）。
   */
  checksum?: string | undefined;
}

/** 计算迁移定义的稳定指纹 */
export function computeMigrationChecksum(name: string, content: string): string {
  return createHash("sha256").update(`${name}:${content}`).digest("hex").slice(0, 16);
}

/**
 * 迁移的期望校验和：显式静态 checksum 优先（内置迁移全部如此）；
 * 无显式串的自定义迁移才取注册回调指纹。禁止让内置迁移走 up.toString()
 * 指纹：源码文本随转译器而变，台账换运行时即误判篡改拒启（2026-12-16）。
 */
export function expectedMigrationChecksum(m: RegisteredMigration): string {
  return m.checksum ?? computeMigrationChecksum(m.name, m.up.toString());
}

/**
 * 2026-12-08 之前记账的静态 checksum（DS-05 祖父化）。
 *
 * 这些串仅保留作历史诊断元数据；它们不是豁免白名单。校验只接受当前静态
 * expected 值或逐版本精确核验的历史内容哈希，防止旧串掩盖静态 checksum 被改。
 */
export const LEGACY_MIGRATION_CHECKSUMS: Record<string, string> = {
  "20261001_column_alters": "v1_col_alters",
  "20261010_dedupe_user_emails": "v1_dedupe_emails",
  "20261015_site_indexes": "v1_site_indexes",
  "20261020_event_identity": "v1_event_identity",
  "20261025_category_slugs": "v1_cat_slugs",
  "20261028_workspace_blobs": "v1_workspace_blobs",
  "20261107_clean_taxonomy_and_duplicates": "v1_clean_taxonomy_and_duplicates",
  "20261108_normalize_site_created_at": "v1_normalize_site_created_at",
  "20261113_wanted_searches": "v1_wanted_searches",
  "20261113_user_sync_state": "v1_user_sync_state",
  "20261124_crawl_sources": "v1_crawl_sources",
  "20261124_crawl_governance_tables": "v1_crawl_governance_tables",
  "20261124_site_reports_and_reviews": "v1_site_reports_and_reviews",
  "20261126_sites_patrol_idx": "v1_sites_patrol_idx",
  "20261127_sites_sub_category_idx": "v1_sites_sub_category_idx",
  "20261126_taxonomy_dedup_safety_v2": "v2_clean_taxonomy_and_duplicates",
  "20261130_user_import_vault_sync": "v1_user_import_vault_sync",
  "20261129_events_replay_index": "v1_events_replay_index",
  "20261201_events_event_id_null_site_uniq": "v1_events_null_site_idempotency",
  "20261202_site_dedupe_v4": "v1_site_dedupe_v4",
  "20261203_better_auth_core_tables": "v1_better_auth_core_tables",
  "20261203_better_auth_account_backfill": "v1_better_auth_account_backfill",
  "20261204_scene_submissions": "v1_scene_submissions",
  "20261204_scene_favorites": "v1_scene_favorites",
  "20261204_scene_generated": "v1_scene_generated",
  "20261204_news_items": "v1_news_items",
  "20261202_category_audit_fixes": "v1_category_audit_fixes",
  "20261202_category_tree_restructure": "v1_category_tree_restructure",
  "20261205_better_auth_stranded_backfill": "v1_better_auth_stranded_backfill",
};

/**
 * 跨运行时历史内容哈希的逐版本精确白名单。
 * 只允许从生产库只读导出的 _schema_migrations 台账核验后登记；禁止用正则
 * 或“任意 16 位 hex”代替证据。当前运行时生成的精确旧值无需重复登记。
 */
const LEGACY_MIGRATION_CONTENT_CHECKSUMS: Readonly<Record<string, readonly string[]>> = Object.freeze({});

function isLegacyMigrationContentChecksum(migration: RegisteredMigration, stored: string): boolean {
  if (!migration.checksum) return false;
  if (stored === computeMigrationChecksum(migration.name, migration.up.toString())) return true;
  return LEGACY_MIGRATION_CONTENT_CHECKSUMS[migration.version]?.includes(stored) === true;
}

/** 台账与代码不一致的版本（已记账迁移被原地改过，DS-01 同根）。 */
export interface MigrationChecksumMismatch {
  version: string;
  stored: string;
  expected: string;
  legacy: string | null;
}

/**
 * 校验台账 vs 代码：逐条比对已记账版本的 checksum。
 *
 * 通过条件：存值等于静态期望值，或等于当前运行时对同一迁移回调重算出的
 * 历史内容哈希 / 逐版本核验白名单值。旧静态串仅在仍等于当前 expected 时
 * 自然通过；它不是独立豁免。仅匹配 16 位 hex 格式不构成豁免；未知值拒绝。
 * 清单外的版本（自定义 / 已下线）不在内置清单里，不校验。
 * 本函数只返回差异、不抛错；是否拒绝启动由 runVersionedMigrations 决定。
 */
export async function verifyMigrationLedger(
  db: Db,
  migrations: RegisteredMigration[] = BUILTIN_MIGRATIONS,
): Promise<MigrationChecksumMismatch[]> {
  const ledger = await getMigrationLedger(db);
  const byVersion = new Map(migrations.map((m) => [m.version, m]));
  const mismatches: MigrationChecksumMismatch[] = [];
  for (const row of ledger) {
    const m = byVersion.get(row.version);
    if (!m) continue;
    const expected = expectedMigrationChecksum(m);
    const legacy = LEGACY_MIGRATION_CHECKSUMS[row.version] ?? null;
    const historicalHash = isLegacyMigrationContentChecksum(m, row.checksum);
    if (row.checksum !== expected && !historicalHash) {
      mismatches.push({ version: row.version, stored: row.checksum, expected, legacy });
    }
  }
  return mismatches;
}

/** 无可用句柄必须抛错（F1-12 fail-open）：静默跳过却记账 applied 是事故源。 */
function assertDbHandle(db: Db): void {
  if (db.dialect === "pg" ? !db.pg : !db.sqlite) {
    throw new Error("数据迁移需要可用的 SQLite 或 PostgreSQL 连接（句柄缺失，拒绝静默跳过）");
  }
}

/**
 * 初始化迁移台账表（_schema_migrations）
 */
export async function initSchemaMigrationsTable(db: Db): Promise<void> {
  assertDbHandle(db);
  const ddlSqlite = `
    CREATE TABLE IF NOT EXISTS _schema_migrations (
      version TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at INTEGER NOT NULL,
      checksum TEXT NOT NULL
    );
  `;
  const ddlPg = `
    CREATE TABLE IF NOT EXISTS _schema_migrations (
      version TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at BIGINT NOT NULL,
      checksum TEXT NOT NULL
    );
  `;

  if (db.dialect === "pg" && db.pg) {
    try {
      await db.pg.query(ddlPg);
    } catch (err) {
      // 并发冷启动：多个 vitest worker（pg-dialect / rollup-pg /
      // llm-quota-reservation-pg）同时对全新库跑 openDb 时，都会走到这里。
      // CREATE TABLE IF NOT EXISTS 的存在检查与建表不是原子的：输的一方报
      // duplicate key violates unique constraint "pg_type_typname_nsp_index"
      //（23505，复合类型行撞键），偶发还会漏出 relation already exists（42P07）
      // 或 type "..." already exists（42710）——同一竞态的三种报错面孔。
      // 表已存在即说明另一路已建好，直接放行；否则原样抛出，不掩盖真错误。
      // 复现实测（2026-11-16，本地 PG 16.2 + pg_trgm + pgvector）：
      // 修前 5 路并发建表 10/10 轮撞键（每轮 1–4 路失败）；修后 20/20 轮、
      // 100/100 路全部成功。中间态只覆 23505/42P07 时 36 轮漏网 2 次，
      // 均为 42710，补上后归零。
      const code = (err as { code?: string } | null)?.code;
      if (code !== "23505" && code !== "42P07" && code !== "42710") throw err;
      const exists = await db.pg.query(
        "SELECT to_regclass('public._schema_migrations') AS t",
      );
      // to_regclass 未找到时返回 NULL；rows 为 unknown[]，显式标注行类型
      //（PgRunner.query 不带泛型，直接读 .t 会在 TS 7 下报 TS2339）。
      const row = exists.rows[0] as { t: string | null } | undefined;
      if (!row?.t) throw err;
    }
  } else if (db.sqlite) {
    db.sqlite.exec(ddlSqlite);
  }
}

/**
 * 查询已执行的迁移版本列表
 */
export async function getAppliedMigrations(db: Db): Promise<Set<string>> {
  await initSchemaMigrationsTable(db);
  const set = new Set<string>();

  if (db.dialect === "pg" && db.pg) {
    const res = await db.pg.query("SELECT version FROM _schema_migrations ORDER BY version ASC");
    for (const row of res.rows as DbRow[]) {
      if (row.version) set.add(String(row.version));
    }
  } else if (db.sqlite) {
    // initSchemaMigrationsTable 已建表；查询失败是真错误，抛错而非
    // 返回空集合误判「全未应用」重跑破坏性迁移（F1-12）。
    const rows = db.sqlite.prepare("SELECT version FROM _schema_migrations ORDER BY version ASC").all() as DbRow[];
    for (const row of rows) {
      if (row.version) set.add(String(row.version));
    }
  }

  return set;
}

/**
 * 记录单条迁移完成
 */
export async function recordMigration(
  db: Db,
  record: { version: string; name: string; checksum?: string | undefined }
): Promise<void> {
  assertDbHandle(db);
  const appliedAt = Date.now();
  const checksum = record.checksum ?? computeMigrationChecksum(record.name, record.version);

  // ON CONFLICT DO NOTHING（F1-5）：台账是审计记录，force 重跑或
  // 竞态重复记账不得覆盖原 applied_at/checksum——此前覆盖写让
  // 「改已发布迁移」连审计都看不出来。
  if (db.dialect === "pg" && db.pg) {
    await db.pg.query(
      `INSERT INTO _schema_migrations (version, name, applied_at, checksum)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (version) DO NOTHING`,
      [record.version, record.name, appliedAt, checksum]
    );
  } else if (db.sqlite) {
    db.sqlite
      .prepare(
        `INSERT INTO _schema_migrations (version, name, applied_at, checksum)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(version) DO NOTHING`
      )
      .run(record.version, record.name, appliedAt, checksum);
  }
}

/**
 * 获取完整迁移台账（用于监控诊断 API 与仪表板）
 */
export async function getMigrationLedger(db: Db): Promise<MigrationRecord[]> {
  await initSchemaMigrationsTable(db);
  if (db.dialect === "pg" && db.pg) {
    const res = await db.pg.query(
      "SELECT version, name, applied_at, checksum FROM _schema_migrations ORDER BY version ASC"
    );
    return (res.rows as DbRow[]).map((r) => ({
      version: String(r.version),
      name: String(r.name),
      applied_at: Number(r.applied_at),
      checksum: String(r.checksum),
    }));
  } else if (db.sqlite) {
    const rows = db.sqlite
      .prepare("SELECT version, name, applied_at, checksum FROM _schema_migrations ORDER BY version ASC")
      .all() as DbRow[];
    return rows.map((r) => ({
      version: String(r.version),
      name: String(r.name),
      applied_at: Number(r.applied_at),
      checksum: String(r.checksum),
    }));
  }
  return [];
}

/**
 * 仓库标准版本化迁移列表（按时间排序）
 */
export const BUILTIN_MIGRATIONS: RegisteredMigration[] = [
  {
    version: "20261001_column_alters",
    checksum: "v1_col_alters",
    name: "全量列迁移与动态列扩容",
// 执行 dedupeUserEmails：清重复邮箱
    up: async (db: Db) => {
      await migrateColumns(db);
    },
  },
  {
    version: "20261010_dedupe_user_emails",
    checksum: "v1_dedupe_emails",
    name: "用户唯一邮箱清洗与多账号冲突处理",
// 执行 migrateSiteIndexes：补建站点与事件索引
    up: async (db: Db) => {
      await dedupeUserEmails(db);
    },
  },
  {
    version: "20261015_site_indexes",
    checksum: "v1_site_indexes",
    name: "站点与事件高性能索引/部分索引迁移",
// 执行 migrateEventIdentity：事件身份回填与物化日桶
    up: async (db: Db) => {
      await migrateSiteIndexes(db);
    },
  },
  {
    version: "20261020_event_identity",
    checksum: "v1_event_identity",
    name: "事件流身份回填与物化日桶",
// 执行 migrateCategorySlugs：分类层级 slug 生成与去重
    up: async (db: Db) => {
      await migrateEventIdentity(db);
    },
  },
  {
    version: "20261025_category_slugs",
    checksum: "v1_cat_slugs",
    name: "分类层级 Slug 历史生成与去重",
// 执行 migrateWorkspaceBlobs：工作区数据从 Vault 解耦迁移
    up: async (db: Db) => {
      await migrateCategorySlugs(db);
    },
  },
  {
    version: "20261028_workspace_blobs",
    checksum: "v1_workspace_blobs",
    name: "工作区数据从 Vault 安全解耦迁移",
// 首次执行必须真写（dryRun:false），落 3 个 reg-* 叶子类目并清洗重复站点
    up: async (db: Db) => {
      await migrateWorkspaceBlobs(db);
    },
  },
  {
    version: "20261107_clean_taxonomy_and_duplicates",
    checksum: "v1_clean_taxonomy_and_duplicates",
    name: "类目重构、错位纠偏与存量重复站点数据清洗",
// 执行 normalizeSiteCreatedAt：TEXT 日期串归一为 epoch 毫秒
    up: async (db: Db) => {
      // a0b00ba2 把 cleanTaxonomyAndDuplicates 的默认改成 dry-run 后，不传参会空跑：
      // 首次执行也落不了 3 个 reg-* 叶（db-rehearse 的 countsAfter.categories 只剩 1）。
      // 首次执行必须真写；已记账的部署不会重跑本版本，v2 干跑报告另有 dry-run 入口。
      await cleanTaxonomyAndDuplicates(db, { dryRun: false });
    },
  },
  {
    // 2026-11-08：修掉 3 行 TEXT 日期串的 sites.created_at。
    // 它是 recompute_rank 每小时整任务失败（NOT NULL constraint failed: sites.weight）
    // 的源头脏数据，细节见 packages/store/src/migrate.ts 的 normalizeSiteCreatedAt。
    version: "20261108_normalize_site_created_at",
    checksum: "v1_normalize_site_created_at",
    name: "站点创建时间存量数据归一（TEXT 日期串 → epoch 毫秒）",
// 执行 migrateWantedSearches：建待找表
    up: async (db: Db) => {
      await normalizeSiteCreatedAt(db);
    },
  },
  {
    // 2026-11-13：待找（wanted_searches）建表 + (identity, query) 唯一索引。
    version: "20261113_wanted_searches",
    checksum: "v1_wanted_searches",
    name: "待找（零结果存为待找）建表",
// 执行 migrateUserSyncState：建同步水位表
    up: async (db: Db) => {
      await migrateWantedSearches(db);
    },
  },
  {
    // 2026-11-13：数据安全可见补完（第 15 项）——同步成功/失败水位表 user_sync_state。
    version: "20261113_user_sync_state",
    checksum: "v1_user_sync_state",
    name: "同步成功/失败水位表 user_sync_state 建表",
// 执行 migrateCrawlSources：建采集来源注册表
    up: async (db: Db) => {
      await migrateUserSyncState(db);
    },
  },
  {
    // 2026-11-24：采集运营页来源管理接口的存储底座。
    version: "20261124_crawl_sources",
    checksum: "v1_crawl_sources",
    name: "采集来源注册表 crawl_sources 建表",
// 执行 migrateCrawlGovernanceTables：建采集候选 / AI 账本 / 金标表
    up: async (db: Db) => {
      await migrateCrawlSources(db);
    },
  },
  {
    // 2026-11-24：采集治理仓储模块回归，补回候选队列 / AI 账本 / 双人金标表。
    version: "20261124_crawl_governance_tables",
    checksum: "v1_crawl_governance_tables",
    name: "采集候选、AI 审核账本与金标标注表建表",
// 执行 migrateSiteReportsAndReviews：补建上报与投稿汇报表
    up: async (db: Db) => {
      await migrateCrawlGovernanceTables(db);
    },
  },
  {
    // 2026-12-13：为金标样本持久化原始采集候选 ID；单独版本确保旧部署也会执行。
    version: "20261213_crawl_gold_source_candidate",
    name: "金标样本原始采集候选来源关联",
    up: async (db: Db) => {
      await migrateCrawlGoldSourceCandidate(db);
    },
    checksum: "v1_crawl_gold_source_candidate",
  },
  {
    // 2026-11-24：site_reports / submission_reviews 曾被追加进 20261015_site_indexes
    // 的语句表（已记账版本不会再跑）→ 存量库缺表、/api/admin/site-reports 500。
    // 单独版本补建；DDL 真相见 migrate.ts 的 SITE_REPORTS_AND_REVIEWS_DDL。
    version: "20261124_site_reports_and_reviews",
    checksum: "v1_site_reports_and_reviews",
    name: "站点纠错上报 site_reports 与投稿汇报 submission_reviews 补建",
// 执行 migrateSitesPatrolIndex：补建巡检索引
    up: async (db: Db) => {
      await migrateSiteReportsAndReviews(db);
    },
  },
  {
    // 2026-11-26：sites_patrol_idx 曾被追加进 20261015_site_indexes 的语句表
    //（已记账版本不会再跑）→ 存量库缺索引、daily health_check 全表扫。
    // 单独版本补建；DDL 真相见 migrate.ts 的 SITES_PATROL_INDEX_DDL。
    version: "20261126_sites_patrol_idx",
    checksum: "v1_sites_patrol_idx",
    name: "巡检索引 sites_patrol_idx 存量库补建",
// 执行 migrateSitesSubCategoryIndex：补建 sub_category_id 索引
    up: async (db: Db) => {
      await migrateSitesPatrolIndex(db);
    },
  },
  {
    // 2026-11-27 性能审计 P0-3：sub_category_id 无索引致 OR 谓词全表扫。
    // DDL 真相见 migrate.ts 的 SITES_SUB_CATEGORY_INDEX_DDL；新库 schema.ts 已建，本版本给存量库补建。
    version: "20261127_sites_sub_category_idx",
    checksum: "v1_sites_sub_category_idx",
    name: "sub_category_id 索引 sites_sub_category_idx 存量库补建",
// 只出无损冲突报告（dryRun:true），不删站点
    up: async (db: Db) => {
      await migrateSitesSubCategoryIndex(db);
    },
  },
  {
    // 旧版本已记账的部署不会重跑 20261107；新的 v2 只做无损冲突报告。
    // cleanTaxonomyAndDuplicates 默认 dry-run，即使 force 重跑也不会删站点。
    version: "20261126_taxonomy_dedup_safety_v2",
    checksum: "v2_clean_taxonomy_and_duplicates",
    name: "重复站点无损冲突报告（默认 dry-run，不自动删除）",
// 执行 migrateEventsReplayIndex：建回放复合索引
    up: async (db: Db) => {
      await cleanTaxonomyAndDuplicates(db, { dryRun: true });
    },
  },
  {
    // 2026-11-30：导入 E2EE 加密同步（commit 6 Step 4）——导入信封独立表
    // user_import_vault_sync（不复用 user_vault_sync 单行槽位，DIY 配置已占用）
    // + 冲突快照表 user_import_vault_conflict_snapshots。
    // DDL 真相见 migrate.ts 的 migrateUserImportVaultSync；新库 schema.ts 已建，
    // 本版本给存量库补建。
    version: "20261130_user_import_vault_sync",
    checksum: "v1_user_import_vault_sync",
    name: "导入加密信封同步表 user_import_vault_sync 与冲突快照表建表",
    up: async (db: Db) => {
      await migrateUserImportVaultSync(db);
    },
  },
  {
    // W106：LinUCB 冷启动回放索引。纯索引、无损、可回滚，
    // 为「WHERE identity=? AND query=? AND site_id=?」提供 seek 路径。
    version: "20261129_events_replay_index",
    checksum: "v1_events_replay_index",
    name: "行为事件回放复合索引 events_identity_query_site_idx",
// 执行 migrateEventsNullSiteIdempotency：建 NULL-site 幂等唯一索引
    up: async (db: Db) => {
      await migrateEventsReplayIndex(db);
    },
  },
  {
    // W208：幂等缺口 A（选项 3）——site_id IS NULL 事件的部分唯一索引。
    // 迁移前探测存量重复，有重复则拒绝建索引并报明细，绝不自动删数据。
    version: "20261201_events_event_id_null_site_uniq",
    checksum: "v1_events_null_site_idempotency",
    name: "site_id IS NULL 事件幂等唯一索引 events_event_id_null_site_uniq",
// 首次执行必须真写（dryRun:false），合并存量变体重复并落 url_key 守卫
    up: async (db: Db) => {
      await migrateEventsNullSiteIdempotency(db);
    },
  },
  {
    // 2026-12-02：全站网址去重 v4。v3 的 canonical key 刻意保留 www/scheme/query
    // 且要求标题全等，变体重复漏网（实况盘点键相等 22 组等）。v4 以 siteDedupeKey
    // 宽归一化 + 同主机同标题路径变体 + 重定向证据 + 人工核实对合并存量重复，
    // 并落 url_key 列与部分唯一索引作入库守卫底座。首次执行必须真写（dryRun:false），
    // 与 20261107 同口径；附属冲突对跳过并记 migration_failures，不强删。
    version: "20261202_site_dedupe_v4",
    checksum: "v1_site_dedupe_v4",
    name: "站点去重 v4：变体重复合并与 url_key 守卫底座",
// 执行 migrateBetterAuthTables：建 better-auth 核心四表
    up: async (db: Db) => {
      await dedupeSitesV4(db, { dryRun: false });
    },
  },
  {
    // ADR-0012 P2：better-auth 1.7.29 核心四表。新库由 driver DDL 建，存量库靠本版本补建。
    // 纯建表 + 索引、IF NOT EXISTS 幂等、无数据搬迁，天然可回滚（DROP 四表即可）；
    // 与既有复数 users/sessions（JWT 栈）并存，语义互不干扰。
    version: "20261203_better_auth_core_tables",
    checksum: "v1_better_auth_core_tables",
    name: "better-auth 核心会话四表 user/session/account/verification 建表",
// 执行 migrateBetterAuthAccountBackfill：存量账号保 id 搬迁（须人工审批窗口）
    up: async (db: Db) => {
      await migrateBetterAuthTables(db);
    },
  },
  {
    // ADR-0012 P2 段二：存量账号保 id 搬迁（users 复数 → user 单数 + credential account）。
    // 必须排在 20261203_better_auth_core_tables 之后（依赖四表与三列已存在）。
    // up 幂等（ON CONFLICT DO NOTHING + log 表）。虽然有逆向 helper，但它会删除
    // log 记录的 user/account 行；迁移后这些行可能已承载新会话与账号状态，因此不登记为安全回滚。
    // 搬迁时 password_hash 原样搬运（字节安全），旧 scrypt 格式由 apps 侧 verify 桥解析。
    // 这是本次唯一涉及存量数据写的操作，执行时点在部署窗口、须用户人工审批。
    version: "20261203_better_auth_account_backfill",
    checksum: "v1_better_auth_account_backfill",
    name: "better-auth 存量账号保 id 搬迁 users→user + credential account",
// 执行 migrateSceneSubmissions：建场景包投稿表
    up: async (db: Db) => {
      await migrateBetterAuthAccountBackfill(db);
    },
  },
  {
    // 2026-12-04：场景包 UGC 投稿（P2 增长项）——用户投稿的标题/说明/步骤落库，
    // 按条计经验（+200）。纯建表 + 索引、IF NOT EXISTS，无存量数据搬迁。
    version: "20261204_scene_submissions",
    checksum: "v1_scene_submissions",
    name: "场景包投稿 scene_submissions 建表",
// 执行 migrateSceneFavorites：建场景收藏表
    up: async (db: Db) => {
      await migrateSceneSubmissions(db);
    },
  },
  {
    // 2026-12-04：场景收藏账号域同步——本机 localStorage 之上补一张跨设备表。
    // 主键 (identity, scene_id)、幂等写入、直接删行（不做墓碑/水位）。
    version: "20261204_scene_favorites",
    checksum: "v1_scene_favorites",
    name: "场景收藏 scene_favorites 建表",
// 执行 migrateSceneFavorites：建场景收藏表
    up: async (db: Db) => {
      await migrateSceneFavorites(db);
    },
  },
  {
    // 2026-12-04：AI 生成场景包持久化——给临时清单一个稳定 id 供分享，
    // 打开时按存下的检索词重新召回，不存站点快照。
    version: "20261204_scene_generated",
    checksum: "v1_scene_generated",
    name: "AI 生成场景包 scene_generated 建表",
// 执行 migrateSceneGenerated：建 AI 生成场景包表
    up: async (db: Db) => {
      await migrateSceneGenerated(db);
    },
  },
  {
    // 2026-12-04：快讯栏目试点（SPEC-NEWS §2 / U2 冻结 Schema）。
    // 2026-12-11 快讯整删：建表实现已随功能删除，本条改为 no-op——
    // 已记账的存量部署不会重跑本版本，其 news_items 表由
    // 20261211_drop_useless_features 删除；新库不再建此表。
    // version/checksum 不变，台账连续性不受影响。
    version: "20261204_news_items",
    checksum: "v1_news_items",
    name: "快讯条目 news_items 建表（含 status/published_at 索引）",
    up: async (_db: Db) => {},
  },
  {
    // 2026-12-02 分类深审：547 站错归纠正（URL+原分类双守卫幂等）+ SEKO 标题/简介纠正。
    // 清单与逐条理由见 migrations/category-audit-20261202-data.ts 与 docs/CATEGORY-AUDIT-2026-12-02.md。
    version: "20261202_category_audit_fixes",
    checksum: "v1_category_audit_fixes",
    name: "分类深审错归纠正 547 站 + SEKO 计量泵定性纠正",
    up: async (db: Db) => {
      await migrateCategoryAudit20261202(db);
    },
  },
  {
    // 2026-12-02 分类树结构调整：建 4 新叶（MCP 生态/AI PPT/影音与自建服务/
    // CRM 与企业管理）、114 站双守卫迁移、删 5 空根。实况已先行落地，迁移在
    // 实况重跑零改动；全效依赖深审迁移（PR #297）先合入，守卫不命中即跳过。
    version: "20261202_category_tree_restructure",
    checksum: "v1_category_tree_restructure",
    name: "分类树结构调整：4 新叶 + 114 站迁移 + 5 空根删除",
    up: async (db: Db) => {
      await migrateCategoryTreeRestructure(db);
    },
  },
  {
    // DS-01（R3-18）：20261202_category_tree_restructure 在 #480 里被原地追加了
    // 47 叶搬移，版本号与 checksum 都没变；2026-12-02→12-07 间建库/升级的存量库
    // 已把旧版本记为 applied，runVersionedMigrations 只按版本判重，搬叶步骤在
    // 这些库上永远不会再跑，DP-05 在存量库上并未真正闭合。正确先例是
    // 20261126_taxonomy_dedup_safety_v2（原地改旧版本后另发新版本），这里照做：
    // 新版本只重跑同一组幂等步骤（47 叶搬移 + 删 5 空根；4 新叶与 114 站迁移
    // 同样幂等，重跑零改动）。已合入该修复的新库：各守卫全部不命中，重跑零改动。
    // 各部署另需核查一次 _schema_migrations：旧版本已记账且本版本未记账的库，
    // 下次启动即由本版本补跑（见 PR 说明的核查清单）。
    version: "20261208_category_tree_leaf_moves_repair",
    name: "分类树 47 叶搬移补跑：存量库 19 根→14 根（DS-01）",
    up: async (db: Db) => {
      await migrateCategoryTreeRestructure(db);
    },
    checksum: "v1_category_tree_leaf_moves_repair",
  },
  {
    // DS1204-A7：20261203 回填之后、注册双写修复之前经 /api/account/register
    // 注册的用户只落在旧 users 表，better-auth 登录恒 401（滞留用户）。重跑
    // 幂等回填补搬这批行；回填函数 ON CONFLICT DO NOTHING + log 表，重跑安全。
    version: "20261205_better_auth_stranded_backfill",
    checksum: "v1_better_auth_stranded_backfill",
    name: "better-auth 滞留注册用户补搬 users→user + credential account",
    up: async (db: Db) => {
      await migrateBetterAuthAccountBackfill(db);
    },
  },
  {
    // 2026-12-06：修复 PG Standard 5 张表 32 位 INTEGER 时间戳写入 Date.now() 22003 溢出
    version: "20261206_pg_timestamp_bigint",
    name: "PG 毫秒时间戳列升级为 BIGINT（watch_entries/exam_follows/drama_check_states/plugin_reviews/video_categories）",
    up: async (db: Db) => {
      if (db.dialect !== "pg" || !db.pg) return;
      const alters = [
        "ALTER TABLE watch_entries ALTER COLUMN last_progress_at TYPE BIGINT, ALTER COLUMN created_at TYPE BIGINT, ALTER COLUMN updated_at TYPE BIGINT, ALTER COLUMN deleted_at TYPE BIGINT",
        // 合并 20261211_drop_useless_features 后 exam_follows 表已随功能整删：
        // 新库不再建此表，直接 ALTER 会让全新 PG 部署在启动迁移时 42P01 崩溃。
        // 存量库表尚在（本版本先于 drop 记账）时才升级；已删则跳过。
        "ALTER TABLE IF EXISTS exam_follows ALTER COLUMN created_at TYPE BIGINT, ALTER COLUMN updated_at TYPE BIGINT, ALTER COLUMN deleted_at TYPE BIGINT",
        "ALTER TABLE drama_check_states ALTER COLUMN last_checked_at TYPE BIGINT, ALTER COLUMN created_at TYPE BIGINT, ALTER COLUMN updated_at TYPE BIGINT",
        "ALTER TABLE plugin_reviews ALTER COLUMN author_replied_at TYPE BIGINT",
        "ALTER TABLE video_categories ALTER COLUMN created_at TYPE BIGINT, ALTER COLUMN updated_at TYPE BIGINT",
      ];
      for (const sql of alters) {
        await db.pg.query(sql);
      }
    },
    checksum: "v1_pg_timestamp_bigint",
  },
  {
    // 2026-12-06 Phase A：将 nav_version_sites_update 升级为目录展示列级触发，根治点击/巡检引发的 5 层缓存雪崩
    version: "20261206_nav_version_column_scoped",
    name: "sites 导航版本号触发器收敛为列级触发",
    up: async (db: Db) => {
      await rebuildColumnScopedSiteVersionTrigger(db);
    },
    checksum: "v1_nav_version_column_scoped",
  },
  {
    // 2026-12-06 Phase A：补齐 4 个核心热路径复合索引（浏览排序 / 新品榜 / 向量加载 / LLM 身份配额）
    version: "20261206_core_hotpath_indexes",
    name: "补齐核心热路径复合索引（sites/embeddings/llm_usage）",
    up: async (db: Db) => {
      const ddls = [
        "CREATE INDEX IF NOT EXISTS sites_default_browse_idx ON sites(popularity_score DESC, sort ASC, trend_score DESC, id ASC) WHERE deleted_at IS NULL",
        "CREATE INDEX IF NOT EXISTS sites_newest_active_idx ON sites(status, created_at DESC, id ASC) WHERE deleted_at IS NULL",
        "CREATE INDEX IF NOT EXISTS embeddings_model_dim_site_idx ON embeddings(model, dim, site_id) WHERE vector IS NOT NULL",
        "CREATE INDEX IF NOT EXISTS llm_usage_identity_created_idx ON llm_usage(identity, created_at DESC)",
      ];
      for (const sql of ddls) {
        if (db.dialect === "pg") await db.pg!.query(sql);
        else db.sqlite!.exec(sql);
      }
    },
    checksum: "v1_core_hotpath_indexes",
  },
  {
    version: "20261209_idx_sites_active_tag",
    name: "sites 标签聚合查询优化索引",
    up: async (db: Db) => {
      // 2026-12-09 修：原写 db.run（不存在）→ db.exec（也不在 Db 上）。
      // 正确惯例与 20261206_core_hotpath_indexes 一致：PG 走 pg.query，SQLite 走 sqlite.exec。
      const sql = `CREATE INDEX IF NOT EXISTS idx_sites_active_tag ON sites (enabled, status, deleted_at, id) WHERE deleted_at IS NULL`;
      if (db.dialect === "pg") await db.pg!.query(sql);
      else db.sqlite!.exec(sql);
    },
    checksum: "v1_idx_sites_active_tag",
  },
  {
    version: "20261209_idx_sites_browse_covering",
    name: "sites 默认浏览排序覆盖索引（/api/sites 消除全表扫描）",
    up: async (db: Db) => {
      await migrateSitesBrowseCovering(db);
    },
    checksum: "v1_idx_sites_browse_covering",
  },
  {
    // P1-2 线C（2026-12-06）：死链修复提案落表——提案从「每次现算」变成
    // 有状态实体（pending/adopted/dismissed/expired，每站至多一条 pending）。
    // 纯建表 + 索引、IF NOT EXISTS 幂等；DDL 真相见 site-healing-proposals.ts。
    version: "20261206_site_healing_proposals",
    checksum: "v1_site_healing_proposals",
    name: "死链修复提案 site_healing_proposals 建表",
    up: async (db: Db) => {
      await migrateSiteHealingProposals(db);
    },
  },
  {
    // 2026-12-06（P1-2 线A）：采集执行器落地，crawl_tasks 首次有生产写入。
    // host 串行硬约束：同 host 至多一条 running 任务（部分唯一索引兜底
    // 双副本认领竞态）。存量 crawl_tasks 此前零写入、无 running 行，不撞冲突。
    // 不能放进 migrate.ts 主 DDL 语句表：该表在 crawl_tasks 建表（本文件
    // 20261124_crawl_governance_tables）之前执行，新库会因表不存在而失败。
    version: "20261206_crawl_tasks_running_host_idx",
    checksum: "v1_crawl_tasks_running_host_idx",
    name: "采集任务 host 串行部分唯一索引 crawl_tasks_running_host_idx",
    up: async (db: Db) => {
      await migrateCrawlTasksRunningHostIndex(db);
    },
  },
  {
    // 2026-12-11 无用功能整删（William 批准）：DROP news_items（快讯 #37）、
    // DROP exam_follows（考试关注 #34）、删除 exam-sprint 种子合集。
    // 2026-12-14 守卫：表里有行且无导出记录/显式开关时跳过删表并
    // deferred（台账不记账），部署不再被删表决策阻塞、数据不无声消失
    //（见 drop-useless-20261211.ts 头注与 docs/DEPLOYMENT-RUNBOOK.md）。
    version: "20261211_drop_useless_features",
    checksum: "v1_drop_useless_features",
    name: "无用功能整删：删 news_items / exam_follows 表与 exam-sprint 合集",
    up: async (db: Db) => {
      const result = await dropUseless20261211(db);
      return { deferred: result.dropDeferred };
    },
  },
  {
    // 2026-12-14 安全残留（A 线 P1-2 尾巴）：存量 expires_at=NULL 的永久
    // 令牌回填宽限期过期（默认迁移时点 +90 天，NAVHUB_LEGACY_TOKEN_GRACE_DAYS
    // 可调 [7,365]）。#654 只堵新建；本迁移堵存量。只动未吊销 NULL 行，幂等。
    // 回滚说明见 legacy-token-expiry.ts 头注（只写 expires_at 一列）。
    version: "20261214_legacy_token_expiry_backfill",
    name: "存量永久令牌回填宽限期过期（expires_at NULL → +90 天）",
    up: async (db: Db) => {
      await migrateLegacyTokenExpiry(db);
    },
    checksum: "v1_legacy_token_expiry_backfill",
  },
  {
    // F1-2 补登记（2026-12-14）：category-tree 第 3 步（47 叶搬移，
    // 2026-12-07）追加进已记账的 20261202 版本，已记账库永远跑不到。
    // 单独新版本重跑整个 restructure（双守卫幂等，已搬移零改动）。
    // 取代旧 PR #527 的同目的补丁（基于过期 main）。
    version: "20261214_category_tree_leaf_moves_rerun",
    checksum: "v1_category_tree_leaf_moves_rerun",
    name: "分类树 47 叶搬移补跑（追加进已记账版本的历史欠账）",
    up: async (db: Db) => {
      await migrateCategoryTreeRestructure(db);
    },
  },
  {
    // F1-2 补登记：migrateSiteIndexes 语句袋历年追加了
    // notification_outbox/auth_tokens/submission_owners/
    // user_workspace_blobs 等建表与唯一索引，挂在最老 20261015
    // 版本；追加前已记账的库永久缺表且 parity 门禁证明不了。
    // 新版本幂等重跑整个语句袋（IF NOT EXISTS）补齐存量库。
    version: "20261214_site_indexes_appended_rerun",
    checksum: "v1_site_indexes_appended_rerun",
    name: "site_indexes 语句袋追加建表/索引存量库补跑",
    up: async (db: Db) => {
      await migrateSiteIndexes(db);
    },
  },
  {
    // F1-3：PG 侧 10 个 epoch-ms 列误用 INTEGER(int4)，写
    // Date.now() 必溢出（watch_entries 4 / drama_check_states 3 /
    // video_categories 2 / plugin_reviews.author_replied_at）。
    // DDL_PG 已改 BIGINT（新库），本版本给存量 PG 库 ALTER；
    // SQLite INTEGER 本就是 64 位，no-op。只改仍为 integer 的列。
    version: "20261214_pg_epoch_ms_bigint",
    checksum: "v1_pg_epoch_ms_bigint",
    name: "PG epoch-ms 列 INTEGER→BIGINT（10 列防溢出）",
    up: async (db: Db) => {
      if (db.dialect !== "pg" || !db.pg) return;
      const targets: Array<[string, string]> = [
        ["watch_entries", "last_progress_at"],
        ["watch_entries", "created_at"],
        ["watch_entries", "updated_at"],
        ["watch_entries", "deleted_at"],
        ["drama_check_states", "last_checked_at"],
        ["drama_check_states", "created_at"],
        ["drama_check_states", "updated_at"],
        ["video_categories", "created_at"],
        ["video_categories", "updated_at"],
        ["plugin_reviews", "author_replied_at"],
      ];
      for (const [table, column] of targets) {
        const res = await db.pg.query(
          "SELECT data_type FROM information_schema.columns " +
            "WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2",
          [table, column],
        );
        const row = (res.rows as DbRow[])[0];
        if (row && String(row.data_type) === "integer") {
          await db.pg.query(
            `ALTER TABLE "${table}" ALTER COLUMN "${column}" TYPE BIGINT`,
          );
        }
      }
    },
  },
  {
    // S1（William 拍板 2026-12-18）：lang→language 归一。
    // 规格 deliverables/product/facet-labels.md §4/§5：生产 lang.zh 2956 行/生效 2915 站，
    // language.zh=0、同站双键冲突 0；把扩展组 lang 归一到 core 受控 key language。
    // 幂等（重跑 0 行）；双键冲突 fail-closed；回滚仅 facet_value='zh'（见 MIGRATION_ROLLBACKS）。
    version: "20261218_lang_to_language",
    checksum: "v1_lang_to_language",
    name: "S1 lang→language 分面归一（幂等，回滚限 zh）",
    up: async (db: Db) => {
      await migrateLangToLanguage(db);
    },
  },
];

/**
 * 执行所有尚未运行的版本化迁移。
 *
 * 治理口径（F1-5/F1-9/F1-12）：
 * - 先校验台账 checksum：已记账版本被原地改过 → 拒绝启动并报明细
 *   （force 模式跳过校验，供人工修复窗口使用）；
 * - 逐版本事务：每版独立加锁+事务+记账，一版失败只回滚该版，
 *   已成功版本不陪绑重跑（此前全部待跑迁移一个大事务长锁）；
 * - 每版在锁内重查 applied，防并发进程重复执行破坏性迁移。
 */
export async function runVersionedMigrations(
  db: Db,
  options?: { force?: boolean; migrations?: RegisteredMigration[] }
): Promise<{ applied: string[]; skipped: string[]; deferred: string[] }> {
  assertDbHandle(db);
  await initSchemaMigrationsTable(db);
  const force = options?.force === true;
  const migrationsToRun = options?.migrations ?? BUILTIN_MIGRATIONS;

  if (!force) {
    const mismatches = await verifyMigrationLedger(db, migrationsToRun);
    if (mismatches.length > 0) {
      const detail = mismatches
        .map((m) => `${m.version}（台账 ${m.stored} ≠ 代码 ${m.expected}）`)
        .join("；");
      throw new Error(
        `迁移台账 checksum 不一致，已发布迁移被原地修改，拒绝启动：${detail}。` +
          "请把改动拆成新版本迁移；人工修复窗口可用 force 跳过校验。",
      );
    }
    // 历史内容哈希只豁免一次——锁内升级为静态期望串，同一事务提交；
    // 旧静态串若等于 expected 会直接通过，不作为独立白名单。
    const preliminaryLedger = await getMigrationLedger(db);
    const needsLegacyUpgrade = preliminaryLedger.some((row) => {
      const migration = migrationsToRun.find((m) => m.version === row.version);
      const historicalHash = migration !== undefined && isLegacyMigrationContentChecksum(migration, row.checksum);
      return Boolean(migration && historicalHash && row.checksum !== expectedMigrationChecksum(migration));
    });
    if (needsLegacyUpgrade) {
      await withMigrationTransaction(db, async (txDb) => {
        const tx = txDb as Db;
        const ledger = await getMigrationLedger(tx);
        for (const row of ledger) {
          const migration = migrationsToRun.find((m) => m.version === row.version);
          const historicalHash = migration !== undefined && isLegacyMigrationContentChecksum(migration, row.checksum);
          if (!migration || !historicalHash) continue;
          const expected = expectedMigrationChecksum(migration);
          if (row.checksum === expected) continue;
          if (tx.dialect === "pg" && tx.pg) {
            await tx.pg.query(
              "UPDATE _schema_migrations SET checksum = $1 WHERE version = $2 AND checksum = $3",
              [expected, row.version, row.checksum],
            );
          } else if (tx.sqlite) {
            tx.sqlite.prepare(
              "UPDATE _schema_migrations SET checksum = ? WHERE version = ? AND checksum = ?",
            ).run(expected, row.version, row.checksum);
          }
        }
      });
    }
  }

  const applied: string[] = [];
  const skipped: string[] = [];
  const deferred: string[] = [];
  for (const m of migrationsToRun) {
    let currentMigration: RegisteredMigration | undefined;
    try {
      const didApply = await withMigrationTransaction(db, async (txDb) => {
        const tx = txDb as Db;
        if (!force) {
          const appliedSet = await getAppliedMigrations(tx);
          if (appliedSet.has(m.version)) return "skipped" as const;
        }
        currentMigration = m;
        const outcome = await m.up(tx);
        if (outcome?.deferred) {
          // 主动跳过（如删表守卫）：不记账，下次启动带放行条件重试。
          currentMigration = undefined;
          return "deferred" as const;
        }
        // 台账与迁移同事务：up 抛错时 COMMIT 不会发生，INSERT 也不执行。
        await recordMigration(tx, {
          version: m.version,
          name: m.name,
          checksum: expectedMigrationChecksum(m),
        });
        currentMigration = undefined;
        return "applied" as const;
      });
      if (didApply === "applied") applied.push(m.version);
      else if (didApply === "deferred") deferred.push(m.version);
      else skipped.push(m.version);
    } catch (err) {
      // 失败台账写在回滚后的连接上；只是诊断记录，绝不冒充 applied。
      if (currentMigration) {
        await recordMigrationFailure(db, currentMigration.version, err);
      }
      throw err;
    }
  }
  return { applied, skipped, deferred };
}

/**
 * 可回滚的迁移登记（DS-06）。
 *
 * 之前两个回滚函数只有定义、没有任何 runner / CLI / 管理端入口调用——
 * “可回滚”只是注释里的说法，真实回滚路径只有整库快照替换。这里登记后，
 * `scripts/migrate-rollback.mts <version> --confirm` 即是可用入口。
 * 只有已证明回滚后不会丢失迁移后新增数据的版本才能登记；纯建表类迁移不需要（DROP 表即可，
 * 且不在此表里——不要为凑数登记半吊子回滚）。Better Auth 账号回填会在迁移后承载新会话/账号状态，
 * 现有回滚函数会删除回填用户行，尚不具备无损逆迁移条件，因此不开放 CLI 回滚。
 */
export const MIGRATION_ROLLBACKS: Record<
  string,
  { rollback: (db: Db) => Promise<unknown>; note: string }
> = {
  "20261202_category_tree_restructure": {
    rollback: rollbackCategoryTreeRestructure,
    note: "反向迁移站点、47 叶搬回原根、删空新叶、补回 5 根行",
  },
  "20261218_lang_to_language": {
    rollback: rollbackLangToLanguage,
    note: "S1 归一回滚：仅把 facet_value='zh' 的 language 行改回 lang，不动 en/multilingual 等来源",
  },
};

/**
 * 执行一次回滚并注销该版本的台账行（DS-06）。
 *
 * 注销台账是回滚语义的一部分：下次 openDb 会重新执行该版本的前向迁移，
 * 否则库会永久停在“迁移未记账、数据却是回滚后状态”的中间态。调用方须是
 * 显式运维操作（CLI 要求 --confirm），绝不在启动路径里调用。
 * @returns 回滚函数的原样返回值（各版本自行定义，如清掉的行数）
 */
export async function rollbackMigration(db: Db, version: string): Promise<unknown> {
  const entry = MIGRATION_ROLLBACKS[version];
  if (!entry) {
    throw new Error(
      `版本 ${version} 没有登记的回滚函数（可用：${Object.keys(MIGRATION_ROLLBACKS).join(", ") || "无"}）；不要手工改库或改台账`,
    );
  }
  // 回滚与台账注销必须共用迁移锁和同一事务：否则进程崩溃会留下
  // 「数据已回滚、台账仍 applied」的半状态，或与另一个实例的启动迁移并发。
  return withMigrationTransaction(db, async (txDb) => {
    const tx = txDb as Db;
    const applied = await getAppliedMigrations(tx);
    if (!applied.has(version)) {
      throw new Error(`版本 ${version} 尚未应用，拒绝执行回滚`);
    }
    const result = await entry.rollback(tx);
    if (tx.dialect === "pg" && tx.pg) {
      await tx.pg.query("DELETE FROM _schema_migrations WHERE version = $1", [version]);
    } else if (tx.sqlite) {
      tx.sqlite.prepare("DELETE FROM _schema_migrations WHERE version = ?").run(version);
    }
    return result;
  });
}
