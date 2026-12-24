/**
 * 投稿驳回原因码列（2026-12-24 投稿闭环 A+B，156 订正 A）。
 *
 * submission_reviews.reason_code：驳回必选枚举码落库（契约在
 * @navhub/core SubmissionReasonCode），approve 写 NULL。
 * 新版本迁移追加在 20261224_hover_seo_fields 之后（表尾），禁止把列
 * 追加进已记账的旧版本语句表（存量库永远不会重跑，见 migrate.ts
 * SITE_REPORTS_AND_REVIEWS_DDL 注释的实证坑）。
 * 幂等：tableColumns 判列存在才 ALTER，重复跑/竞态补列均安全；
 * COLUMN_ALTERS 亦登记同列（启动期无条件补齐的第二道保险）。
 * 回滚只清本列值、保留列（旧代码忽略该列可运行）。
 */
import { migrateSiteReportsAndReviews, tableColumns, type MigrationDb } from "../migrate.ts";
import { toPgSql } from "../repository/dialect.ts";

export const SUBMISSION_REASON_CODE_VERSION = "20261224_submission_reason_code";

async function exec(db: MigrationDb, sql: string): Promise<void> {
  if (db.dialect !== "pg" && db.sqlite) {
    const raw: unknown = db.sqlite.exec(sql);
    if (raw && typeof (raw as Promise<unknown>).then === "function") await raw;
    return;
  }
  if (!db.pg) throw new Error("数据迁移需要可用的 SQLite 或 PostgreSQL 连接");
  await db.pg.query(toPgSql(sql), []);
}

/** 补 submission_reviews.reason_code 列（存量库与 fresh 库同路径，幂等）。 */
export async function migrateSubmissionReasonCode(db: MigrationDb): Promise<void> {
  // 表可能尚不存在（极旧库跳过建表版本）：先补建再补列，顺序不可反。
  await migrateSiteReportsAndReviews(db);
  const columns = await tableColumns(db, "submission_reviews");
  if (!columns) throw new Error("submission_reviews 表不存在，无法补充 reason_code 列");
  if (!columns.has("reason_code")) {
    await exec(db, "ALTER TABLE submission_reviews ADD COLUMN reason_code TEXT");
  }
}

/** 回滚：只清原因码值、保留列；台账注销由 rollbackMigration 统一处理。 */
export async function rollbackSubmissionReasonCode(db: MigrationDb): Promise<void> {
  const columns = await tableColumns(db, "submission_reviews");
  if (columns?.has("reason_code")) {
    await exec(db, "UPDATE submission_reviews SET reason_code = NULL WHERE reason_code IS NOT NULL");
  }
}
