import { randomUUID } from "node:crypto";
import type { DbRow } from "../driver.ts";
import type { Repository } from "../repository.ts";

/**
 * 死链修复提案仓储（P1-2 线C）。
 *
 * 提案是有状态的实体（见 migrations/site-healing-proposals.ts 的表注释）：
 * 生成侧只写 pending（每站至多一条，部分唯一索引兜底），运营裁决与站点
 * 恢复分别把它推进到 adopted / dismissed / expired。证据 JSON 的形状由
 * 生成侧（apps/api/src/healing-proposals.ts）定义，仓储只透传不解释，
 * 唯一例外是 sweep 的「已驳回不再生」判定要读 evidence.siteUrl。
 */

export type HealingProposalKind = "wayback" | "replacement" | "archive";
export type HealingProposalStatus = "pending" | "adopted" | "dismissed" | "expired";

export interface HealingProposal {
  id: string;
  siteId: string;
  kind: HealingProposalKind;
  targetUrl: string | null;
  targetTitle: string | null;
  evidence: Record<string, unknown>;
  status: HealingProposalStatus;
  createdAt: number;
  updatedAt: number;
  resolvedAt: number | null;
  resolvedBy: string | null;
}

function rowToProposal(row: DbRow): HealingProposal {
  let evidence: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(String(row.evidence_json ?? "{}"));
    if (parsed && typeof parsed === "object") evidence = parsed as Record<string, unknown>;
  } catch {
    // 证据 JSON 损坏时按空证据返回：提案行本身仍可裁决，生成侧下轮 sweep 会刷新
  }
  return {
    id: String(row.id),
    siteId: String(row.site_id),
    kind: row.kind as HealingProposalKind,
    targetUrl: row.target_url === null || row.target_url === undefined ? null : String(row.target_url),
    targetTitle: row.target_title === null || row.target_title === undefined ? null : String(row.target_title),
    evidence,
    status: row.status as HealingProposalStatus,
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
    resolvedAt: row.resolved_at === null || row.resolved_at === undefined ? null : Number(row.resolved_at),
    resolvedBy: row.resolved_by === null || row.resolved_by === undefined ? null : String(row.resolved_by),
  };
}

const PROPOSAL_COLUMNS =
  "id, site_id, kind, target_url, target_title, evidence_json, status, created_at, updated_at, resolved_at, resolved_by";

/**
 * 写入（或刷新）某站的活跃提案：已有 pending 则原地更新证据与目标，
 * 没有则新建。部分唯一索引保证并发下至多一条 pending；撞索引时退回更新。
 * @returns 活跃提案行（新建或刷新后）
 */
export async function upsertHealingProposal(
  repo: Repository,
  input: {
    siteId: string;
    kind: HealingProposalKind;
    targetUrl: string | null;
    targetTitle?: string | null;
    evidence: Record<string, unknown>;
  },
): Promise<HealingProposal> {
  const now = Date.now();
  const evidenceJson = JSON.stringify(input.evidence);
  return repo.withTransaction(async () => {
    const existing = await repo.raw(
      `SELECT ${PROPOSAL_COLUMNS} FROM site_healing_proposals WHERE site_id = ? AND status = 'pending' LIMIT 1`,
      [input.siteId],
    );
    if (existing[0]) {
      await repo.run(
        "UPDATE site_healing_proposals SET kind = ?, target_url = ?, target_title = ?, evidence_json = ?, updated_at = ? WHERE id = ?",
        [input.kind, input.targetUrl, input.targetTitle ?? null, evidenceJson, now, String(existing[0].id)],
      );
      return rowToProposal({
        ...existing[0],
        kind: input.kind,
        target_url: input.targetUrl,
        target_title: input.targetTitle ?? null,
        evidence_json: evidenceJson,
        updated_at: now,
      });
    }
    const id = randomUUID();
    await repo.run(
      `INSERT INTO site_healing_proposals (${PROPOSAL_COLUMNS}) VALUES (?,?,?,?,?,?, 'pending', ?, ?, NULL, NULL)`,
      [id, input.siteId, input.kind, input.targetUrl, input.targetTitle ?? null, evidenceJson, now, now],
    );
    return {
      id,
      siteId: input.siteId,
      kind: input.kind,
      targetUrl: input.targetUrl,
      targetTitle: input.targetTitle ?? null,
      evidence: input.evidence,
      status: "pending" as const,
      createdAt: now,
      updatedAt: now,
      resolvedAt: null,
      resolvedBy: null,
    };
  });
}

/** 某站的活跃（pending）提案；没有返回 null。 */
export async function getActiveHealingProposal(repo: Repository, siteId: string): Promise<HealingProposal | null> {
  const rows = await repo.raw(
    `SELECT ${PROPOSAL_COLUMNS} FROM site_healing_proposals WHERE site_id = ? AND status = 'pending' LIMIT 1`,
    [siteId],
  );
  return rows[0] ? rowToProposal(rows[0]) : null;
}

/** 按 id 取提案（任意状态）。 */
export async function getHealingProposal(repo: Repository, id: string): Promise<HealingProposal | null> {
  const rows = await repo.raw(
    `SELECT ${PROPOSAL_COLUMNS} FROM site_healing_proposals WHERE id = ? LIMIT 1`,
    [id],
  );
  return rows[0] ? rowToProposal(rows[0]) : null;
}

/**
 * 按状态分页列提案（新→旧），带总数。运营清单读 pending；
 * limit 钳在 1..1000，调用方用 total 判断是否还有下一页，不静默截断。
 */
export async function listHealingProposals(
  repo: Repository,
  filter: { status?: HealingProposalStatus; limit?: number; offset?: number } = {},
): Promise<{ items: HealingProposal[]; total: number }> {
  const status = filter.status ?? "pending";
  const limit = Math.min(Math.max(Math.floor(filter.limit ?? 200) || 200, 1), 1000);
  const offset = Math.max(0, Math.floor(filter.offset ?? 0) || 0);
  const countRows = await repo.raw(
    "SELECT COUNT(*) AS n FROM site_healing_proposals WHERE status = ?",
    [status],
  );
  const rows = await repo.raw(
    `SELECT ${PROPOSAL_COLUMNS} FROM site_healing_proposals WHERE status = ? ORDER BY created_at DESC, id ASC LIMIT ? OFFSET ?`,
    [status, limit, offset],
  );
  return { items: rows.map(rowToProposal), total: Number(countRows[0]?.n ?? 0) };
}

/**
 * 裁决提案：把 pending 推进到 adopted / dismissed / expired。
 * 按 id 或 siteId 定位（id 优先）；已裁决的提案不重复推进（返回 null）。
 * @returns 推进后的提案行；没有可推进的 pending 时返回 null
 */
export async function resolveHealingProposal(
  repo: Repository,
  input: { id?: string; siteId: string; status: Exclude<HealingProposalStatus, "pending">; actor?: string | null },
): Promise<HealingProposal | null> {
  const now = Date.now();
  const target = input.id
    ? await getHealingProposal(repo, input.id)
    : await getActiveHealingProposal(repo, input.siteId);
  if (!target || target.status !== "pending" || target.siteId !== input.siteId) return null;
  await repo.run(
    "UPDATE site_healing_proposals SET status = ?, updated_at = ?, resolved_at = ?, resolved_by = ? WHERE id = ? AND status = 'pending'",
    [input.status, now, now, input.actor ?? null, target.id],
  );
  return { ...target, status: input.status, updatedAt: now, resolvedAt: now, resolvedBy: input.actor ?? null };
}

/** 站点恢复（或证据失效）时把活跃提案置 expired；返回推进条数。 */
export async function expireHealingProposalsForSite(repo: Repository, siteId: string): Promise<number> {
  const now = Date.now();
  return repo.runCount(
    "UPDATE site_healing_proposals SET status = 'expired', updated_at = ?, resolved_at = ?, resolved_by = 'system:recovered' WHERE site_id = ? AND status = 'pending'",
    [now, now, siteId],
  );
}

/**
 * sweep 候选：broken 且没有活跃提案、且运营没有刚驳回过同一 URL 的站点。
 *
 * 「已驳回不再生」：dismissed 提案的 evidence.siteUrl 与站点现 URL 相同 =
 * 运营已对这个死链形态裁决过，sweep 不得立刻把同一提案再生出来；
 * URL 变了（运营改过地址又死）则视为新形态，允许重新生成。
 * broken 总量有界（百级），按页取 broken 站 + 批量查提案状态在 JS 里过滤，
 * 避免跨方言 JSON 提取的差异。
 */
export async function listBrokenSitesWithoutProposal(
  repo: Repository,
  limit = 200,
): Promise<Array<{ id: string; url: string }>> {
  const cap = Math.min(Math.max(Math.floor(limit) || 200, 1), 1000);
  const out: Array<{ id: string; url: string }> = [];
  const PAGE = 500;
  for (let offset = 0; out.length < cap; offset += PAGE) {
    const broken = await repo.raw(
      "SELECT id, url FROM sites WHERE deleted_at IS NULL AND status = 'broken' ORDER BY last_checked_at ASC, id ASC LIMIT ? OFFSET ?",
      [PAGE, offset],
    );
    if (broken.length === 0) break;
    const ids = broken.map((r) => String(r.id));
    const placeholders = ids.map(() => "?").join(", ");
    const proposals = await repo.raw(
      `SELECT site_id, status, evidence_json FROM site_healing_proposals WHERE site_id IN (${placeholders}) AND status IN ('pending', 'dismissed')`,
      ids,
    );
    const pendingSites = new Set<string>();
    const dismissedUrlBySite = new Map<string, string>();
    for (const p of proposals) {
      const siteId = String(p.site_id);
      if (p.status === "pending") pendingSites.add(siteId);
      else {
        try {
          const ev = JSON.parse(String(p.evidence_json ?? "{}")) as Record<string, unknown>;
          if (typeof ev.siteUrl === "string") dismissedUrlBySite.set(siteId, ev.siteUrl);
        } catch {
          // 证据损坏的 dismissed 不构成「已裁决」屏障，允许再生
        }
      }
    }
    for (const row of broken) {
      const id = String(row.id);
      const url = String(row.url);
      if (pendingSites.has(id)) continue;
      if (dismissedUrlBySite.get(id) === url) continue;
      out.push({ id, url });
      if (out.length >= cap) break;
    }
    if (broken.length < PAGE) break;
  }
  return out;
}
