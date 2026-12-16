import type { Repository } from "../repository.ts";

export type DiscoveryCandidateStatus = "pending" | "approved" | "rejected";

export interface SiteDiscoveryCandidate {
  id: string;
  url: string;
  canonicalUrl: string;
  title: string | null;
  description: string | null;
  categoryId: string | null;
  tags: string[];
  source: string;
  confidence: number | null;
  evidence: Record<string, unknown>;
  status: DiscoveryCandidateStatus;
  siteId: string | null;
  discoveredAt: number;
  lastSeenAt: number;
  reviewedAt: number | null;
  reviewedBy: string | null;
  rejectionReason: string | null;
  updatedAt: number;
}

export interface UpsertSiteDiscoveryCandidateInput {
  id: string;
  url: string;
  canonicalUrl: string;
  title?: string | null;
  description?: string | null;
  categoryId?: string | null;
  tags?: string[];
  source: string;
  confidence?: number | null;
  evidence?: Record<string, unknown>;
  now?: number;
}

/** 数据库行转采集候选记录：tags / evidence JSON 解析。 */
/** 坏 JSON 容错：脏行只丢证据、不炸整条队列（总览端已同口径 try/catch）。 */
function safeJsonObject(raw: unknown): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(String(raw ?? "{}"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function safeJsonArray(raw: unknown): string[] {
  try {
    const parsed: unknown = JSON.parse(String(raw ?? "[]"));
    return Array.isArray(parsed) ? (parsed as string[]) : [];
  } catch {
    return [];
  }
}

function rowToCandidate(row: Record<string, unknown>): SiteDiscoveryCandidate {
  return {
    id: String(row.id),
    url: String(row.url),
    canonicalUrl: String(row.canonical_url),
    title: row.title == null ? null : String(row.title),
    description: row.description == null ? null : String(row.description),
    categoryId: row.category_id == null ? null : String(row.category_id),
    tags: safeJsonArray(row.tags_json),
    source: String(row.source),
    confidence: row.confidence == null ? null : Number(row.confidence),
    evidence: safeJsonObject(row.evidence_json),
    status: String(row.status) as DiscoveryCandidateStatus,
    siteId: row.site_id == null ? null : String(row.site_id),
    discoveredAt: Number(row.discovered_at),
    lastSeenAt: Number(row.last_seen_at),
    reviewedAt: row.reviewed_at == null ? null : Number(row.reviewed_at),
    reviewedBy: row.reviewed_by == null ? null : String(row.reviewed_by),
    rejectionReason: row.rejection_reason == null ? null : String(row.rejection_reason),
    updatedAt: Number(row.updated_at),
  };
}

/**
 * URL 去重后进入待审核队列。已审核记录不会被新采集覆盖或重新打开；
 * pending 记录只更新最新证据与 last_seen_at，保留最初 discovered_at。
 */
export async function upsertSiteDiscoveryCandidate(
  repo: Repository,
  input: UpsertSiteDiscoveryCandidateInput,
): Promise<SiteDiscoveryCandidate> {
  const now = input.now ?? Date.now();
  await repo.run(
    `INSERT INTO site_discovery_candidates
      (id, url, canonical_url, title, description, category_id, tags_json, source,
       confidence, evidence_json, status, discovered_at, last_seen_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)
     ON CONFLICT(canonical_url) DO UPDATE SET
       last_seen_at = excluded.last_seen_at,
       updated_at = excluded.updated_at,
       evidence_json = CASE WHEN site_discovery_candidates.status = 'pending'
         THEN excluded.evidence_json ELSE site_discovery_candidates.evidence_json END,
       confidence = CASE WHEN site_discovery_candidates.status = 'pending'
         THEN excluded.confidence ELSE site_discovery_candidates.confidence END,
       title = CASE WHEN site_discovery_candidates.status = 'pending' AND
         (site_discovery_candidates.title IS NULL OR site_discovery_candidates.title = '')
         THEN excluded.title ELSE site_discovery_candidates.title END,
       description = CASE WHEN site_discovery_candidates.status = 'pending' AND
         (site_discovery_candidates.description IS NULL OR site_discovery_candidates.description = '')
         THEN excluded.description ELSE site_discovery_candidates.description END`,
    [
      input.id, input.url, input.canonicalUrl, input.title ?? null, input.description ?? null,
      input.categoryId ?? null, JSON.stringify(input.tags ?? []), input.source,
      input.confidence ?? null, JSON.stringify(input.evidence ?? {}), now, now, now,
    ],
  );
  const rows = await repo.raw(
    "SELECT * FROM site_discovery_candidates WHERE canonical_url = ? LIMIT 1",
    [input.canonicalUrl],
  );
  if (!rows[0]) throw new Error("采集候选写入后无法读取");
  return rowToCandidate(rows[0]);
}

/** 在事务内锁定候选行，防止多实例部署时并发审核同一条候选。 */
export async function getSiteDiscoveryCandidateForUpdate(
  repo: Repository,
  id: string,
): Promise<SiteDiscoveryCandidate | null> {
  const lockClause = repo.db.dialect === "pg" ? " FOR UPDATE" : "";
  const rows = await repo.raw(
    "SELECT * FROM site_discovery_candidates WHERE id = ? LIMIT 1" + lockClause,
    [id],
  );
  return rows[0] ? rowToCandidate(rows[0]) : null;
}

// 按 id 取采集候选；找不到返回 null
export async function getSiteDiscoveryCandidate(
  repo: Repository,
  id: string,
): Promise<SiteDiscoveryCandidate | null> {
  const rows = await repo.raw("SELECT * FROM site_discovery_candidates WHERE id = ? LIMIT 1", [id]);
  return rows[0] ? rowToCandidate(rows[0]) : null;
}

// 列采集候选：pending 优先、发现时间倒序；上限 100，默认 50
export async function listSiteDiscoveryCandidates(
  repo: Repository,
  options: { status?: DiscoveryCandidateStatus; limit?: number; offset?: number } = {},
): Promise<SiteDiscoveryCandidate[]> {
  const where = options.status ? "WHERE status = ?" : "";
  const params: unknown[] = options.status ? [options.status] : [];
  const limit = Math.min(100, Math.max(1, Math.floor(options.limit ?? 50)));
  const offset = Math.max(0, Math.floor(options.offset ?? 0));
  const rows = await repo.raw(
    `SELECT * FROM site_discovery_candidates ${where}
      ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END,
        discovered_at DESC, id ASC LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );
  return rows.map(rowToCandidate);
}

/** 采集候选 TTL（DS-14）：pending 超过阈值未审，自动归档为 rejected。 */
export const DISCOVERY_CANDIDATE_TTL_MS = 90 * 86_400_000;

/**
 * 归档过期未审的采集候选（DS-14）。
 *
 * 只动仍为 pending 且 last_seen_at 早于阈值的行：置 rejected、
 * rejection_reason=`expired-unreviewed`、reviewed_by=`system:ttl`。
 * 已审核的行不动（单次审核不变量）；pending 队列不再无限堆积。
 * 归档是可审计的（rejected 列表可见），不是物理删除。
 * 由每日 taxonomy_audit 在扫描前调用；也可手动调用。
 */
export async function expireStaleDiscoveryCandidates(
  repo: Repository,
  options: { olderThanMs?: number; now?: number } = {},
): Promise<number> {
  const now = options.now ?? Date.now();
  const cutoff = now - (options.olderThanMs ?? DISCOVERY_CANDIDATE_TTL_MS);
  // 单条条件 UPDATE：审核/重新发现可能与 TTL 扫描并发，不能先 SELECT 再按 id
  // 批量改状态，否则期间 last_seen_at 被刷新仍会被误归档，审核竞态也会造成
  // 返回计数虚高。WHERE 同时校验 pending + cutoff，RETURNING 只统计真正归档的行。
  const rows = await repo.raw(
    `UPDATE site_discovery_candidates
        SET status = 'rejected', reviewed_at = ?, reviewed_by = 'system:ttl',
            rejection_reason = 'expired-unreviewed', updated_at = ?
      WHERE status = 'pending' AND last_seen_at < ?
      RETURNING id`,
    [now, now, cutoff],
  );
  return rows.length;
}

// 采集候选总数（可按状态过滤）
export async function countSiteDiscoveryCandidates(
  repo: Repository,
  status?: DiscoveryCandidateStatus,
): Promise<number> {
  const rows = await repo.raw(
    "SELECT COUNT(*) AS total FROM site_discovery_candidates" + (status ? " WHERE status = ?" : ""),
    status ? [status] : [],
  );
  return Number(rows[0]?.total ?? 0);
}

/**
 * 回写候选的 AI 审核证据（evidence.aiModeration，shadow 标注面）。
 * 只合并 aiModeration 键、不动其余证据；候选已审核时不覆盖（人工结论后
 * AI 标注无意义且会污染已审证据）。返回是否实际写入。
 */
export async function setSiteDiscoveryCandidateAiModeration(
  repo: Repository,
  candidateId: string,
  aiModeration: Record<string, unknown>,
  now: number = Date.now(),
): Promise<boolean> {
  return repo.withTransaction(async () => {
    const current = await getSiteDiscoveryCandidateForUpdate(repo, candidateId);
    if (!current || current.status !== "pending") return false;
    const evidence = { ...current.evidence, aiModeration };
    await repo.run(
      "UPDATE site_discovery_candidates SET evidence_json=?, updated_at=? WHERE id=? AND status='pending'",
      [JSON.stringify(evidence), now, candidateId],
    );
    return true;
  });
}

/** 只允许 pending 记录完成一次审核；调用方随后回读以检测并发审核冲突。 */
export async function reviewSiteDiscoveryCandidate(
  repo: Repository,
  input: {
    id: string;
    status: "approved" | "rejected";
    reviewer: string;
    siteId?: string | null;
    rejectionReason?: string | null | undefined;
    now?: number;
  },
): Promise<SiteDiscoveryCandidate | null> {
  const now = input.now ?? Date.now();
  await repo.run(
    `UPDATE site_discovery_candidates
        SET status = ?, site_id = ?, reviewed_at = ?, reviewed_by = ?,
            rejection_reason = ?, updated_at = ?
      WHERE id = ? AND status = 'pending'`,
    [
      input.status, input.siteId ?? null, now, input.reviewer,
      input.rejectionReason ?? null, now, input.id,
    ],
  );
  return getSiteDiscoveryCandidate(repo, input.id);
}
