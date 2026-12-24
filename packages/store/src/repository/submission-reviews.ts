/**
 * 投稿收录汇报（提交后网址收录情况）。
 *
 * 审核通过/未通过都写一条「状态 + 原因说明」，反馈目录按投稿人展示。
 * 每次审核覆盖写（site_id 一行）：复审（先拒后过）后最新结果即汇报内容，
 * 与通知流「每次审核各发一条」的语义区分——汇报要的是当前真相，不是历史流水。
 */
import { submissionReasonCodeLabel, type SubmissionReasonCode } from "@navhub/core";
import type { Repository } from "../repository.ts";
import { buildIndexFields } from "./dialect.ts";

export interface SubmissionReviewRecord {
  siteId: string;
  reviewStatus: "approved" | "rejected";
  /** 面向投稿人的原因说明（AI 生成；通过=亮点与收录理由，未通过=改进建议） */
  reason: string;
  /** 管理员原始备注（可空；reason 的生成素材之一） */
  reviewerNote: string | null;
  /** 驳回原因码（approve/旧行为 null） */
  reasonCode: SubmissionReasonCode | null;
  reviewedAt: number;
}

export interface SubmissionFeedbackItem {
  siteId: string;
  title: string;
  url: string;
  /** 提交时间（站点创建时间） */
  submittedAt: number;
  /** 汇报状态：审核中（无 review 记录）/ 已通过 / 未通过 */
  status: "pending" | "approved" | "rejected";
  /** 原因说明：审核中为空串 */
  reason: string;
  /** 驳回原因码：非驳回/旧行为 null */
  reasonCode: SubmissionReasonCode | null;
  /** 原因码中文文案（core 单一事实源派生）：无码为 null */
  reasonCodeLabel: string | null;
  /** 详情页路径：仅 approved 非空（/site/{slug ?? siteId}），其余 null */
  detailPath: string | null;
  /** 审核时间：审核中为 null */
  reviewedAt: number | null;
}

/**
 * 状态派生以 sites.status 为准、review 为辅（156 §4.4）：
 * archived 无 review 行（旧数据/复活清行后）不得显 pending；
 * pending 站点即使残留旧 review 行也显 pending（复活轮次）。
 */
function deriveStatus(siteStatus: unknown, reviewStatus: unknown): SubmissionFeedbackItem["status"] {
  if (siteStatus === "active") return "approved";
  if (siteStatus === "archived") return "rejected";
  // pending 以 review 为辅：复活已清 review 行故显 pending；直写汇报的
  // 存量/测试路径 pending+review 仍显审核结果，不被站点状态吞掉。
  return reviewStatus === "approved" ? "approved" : reviewStatus === "rejected" ? "rejected" : "pending";
}

function rowToItem(row: Record<string, unknown>): SubmissionFeedbackItem {
  const status = deriveStatus(row.site_status, row.review_status);
  const reasonCode = status === "rejected" && typeof row.reason_code === "string" && row.reason_code
    ? (row.reason_code as SubmissionReasonCode)
    : null;
  const slug = typeof row.slug === "string" && row.slug ? row.slug : null;
  return {
    siteId: String(row.site_id),
    title: String(row.title ?? ""),
    url: String(row.url ?? ""),
    submittedAt: Number(row.submitted_at ?? 0),
    status,
    reason: status === "pending" ? "" : String(row.reason ?? ""),
    reasonCode,
    reasonCodeLabel: submissionReasonCodeLabel(reasonCode),
    detailPath: status === "approved" ? `/site/${slug ?? String(row.site_id)}` : null,
    reviewedAt: status === "pending" || row.reviewed_at == null ? null : Number(row.reviewed_at),
  };
}

/** 写入/覆盖一条审核汇报（审核 PATCH 事务内调用） */
export async function recordSubmissionReview(
  repo: Repository,
  input: {
    siteId: string;
    reviewStatus: "approved" | "rejected";
    reason: string;
    reviewerNote?: string | null;
    /** 驳回原因码；approve 一律落 NULL（复审改判覆盖写） */
    reasonCode?: SubmissionReasonCode | null;
  },
): Promise<void> {
  const now = Date.now();
  const reasonCode = input.reviewStatus === "rejected" ? (input.reasonCode ?? null) : null;
  await repo.run(
    `INSERT INTO submission_reviews (site_id, review_status, reason, reviewer_note, reason_code, reviewed_at, created_at)
     VALUES (?,?,?,?,?,?,?)
     ON CONFLICT (site_id) DO UPDATE SET
       review_status = excluded.review_status,
       reason = excluded.reason,
       reviewer_note = excluded.reviewer_note,
       reason_code = excluded.reason_code,
       reviewed_at = excluded.reviewed_at`,
    [input.siteId, input.reviewStatus, input.reason, input.reviewerNote ?? null, reasonCode, now, now],
  );
}

/** 清除审核汇报行（archived 投稿复活重投时调用，回执回到 pending 真相）。 */
export async function clearSubmissionReview(repo: Repository, siteId: string): Promise<void> {
  await repo.run("DELETE FROM submission_reviews WHERE site_id = ?", [siteId]);
}

/**
 * 按投稿人查收录汇报列表（反馈目录数据源）。
 *
 * 只回本人投稿（submission_owners 归属）；站点被物理删除时（外键 CASCADE）
 * 汇报随之消失——投稿都没了，汇报也就没有可指的对象。
 * order：先「审核中」后「已审」，各自按提交时间倒序（最新提交/最新汇报在前）。
 */
/**
 * 凭回执查单条投稿状态（投稿回执闭环）。
 *
 * 回执凭据就是 siteId（UUID 不可猜）；只认 source=submission 的站点，
 * 普通站点与未知 id 一律返回 null，调用方统一 404 不外泄存在性。
 * 不查 submission_owners：匿名/无身份投稿者也能凭回执查状态。
 */
export async function getSubmissionReceipt(
  repo: Repository,
  siteId: string,
): Promise<SubmissionFeedbackItem | null> {
  const rows = await repo.raw(
    `SELECT s.id AS site_id, s.title AS title, s.url AS url, s.created_at AS submitted_at,
            s.status AS site_status, s.slug AS slug,
            r.review_status AS review_status, r.reason AS reason,
            r.reason_code AS reason_code, r.reviewed_at AS reviewed_at
       FROM sites s
       LEFT JOIN submission_reviews r ON r.site_id = s.id
      WHERE s.id = ? AND s.source = 'submission' AND s.deleted_at IS NULL
      LIMIT 1`,
    [siteId],
  );
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  return rowToItem(row);
}

export async function listSubmissionFeedback(
  repo: Repository,
  identity: string,
  limit = 100,
): Promise<SubmissionFeedbackItem[]> {
  const capped = Math.max(1, Math.min(200, Math.trunc(limit)));
  const rows = await repo.raw(
    `SELECT s.id AS site_id, s.title AS title, s.url AS url, s.created_at AS submitted_at,
            s.status AS site_status, s.slug AS slug,
            r.review_status AS review_status, r.reason AS reason,
            r.reason_code AS reason_code, r.reviewed_at AS reviewed_at
       FROM submission_owners o
       JOIN sites s ON s.id = o.site_id
       LEFT JOIN submission_reviews r ON r.site_id = s.id
      WHERE o.identity = ?
      ORDER BY
        CASE WHEN s.status = 'pending' THEN 0 ELSE 1 END,
        s.created_at DESC
      LIMIT ?`,
    [identity, capped],
  );
  return rows.map((row: Record<string, unknown>) => rowToItem(row));
}

/**
 * archived 投稿同 URL 重投复活原行（156 订正 C）：建新行必撞
 * sites_url_uniq_v2 与 assertSiteUrlKeyFree，放宽全局去重波及导入/合并
 * 全链不采纳。语义写死：同一 siteId（回执号不变）、status→pending、
 * title/description/category 按新投稿覆盖、created_at 更新为重投时刻
 * （FIFO 公平+回执 submittedAt 诚实）、slug 保留、清 submission_reviews
 * 行（否则回执仍显 rejected）；submission_owners 由路由追加新 owner、
 * 旧 owner 保留（feedback 两边可见）。仅 archived+source=submission
 * 可复活，其余返回 null（路由据此 409，不泄露普通下架站）。
 * 调用方须在事务内并先行锁/复查状态，防并发复活竞态。
 */
export async function reviveArchivedSubmission(
  repo: Repository,
  siteId: string,
  input: { title: string; description: string | null; categoryId: string; subCategoryId: string | null; url: string },
): Promise<import("@navhub/core").Site | null> {
  const current = await repo.getSite(siteId);
  if (!current || current.source !== "submission" || current.status !== "archived") return null;
  const now = Date.now();
  const index = buildIndexFields({ title: input.title, description: input.description, url: input.url, tags: current.tags });
  await repo.run(
    `UPDATE sites SET title = ?, description = ?, category_id = ?, sub_category_id = ?,
       status = 'pending', fts_tokens = ?, pinyin_full = ?, pinyin_initials = ?,
       created_at = ?, updated_at = ?
     WHERE id = ? AND source = 'submission' AND status = 'archived' AND deleted_at IS NULL`,
    [input.title, input.description, input.categoryId, input.subCategoryId,
     index.ftsTokens, index.pinyinFull, index.pinyinInitials, now, now, siteId],
  );
  await clearSubmissionReview(repo, siteId);
  const revived = await repo.getSite(siteId);
  return revived && revived.status === "pending" ? revived : null;
}
