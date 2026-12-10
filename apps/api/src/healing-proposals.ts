/**
 * 死链修复提案生成服务（P1-2 线C）。
 *
 * 旧自愈只有纯函数现算（runAutonomousHealing）：waybackFallbackUrl 是无
 * timestamp 时拼出的通配链接，零 Availability API 实查；peers 不探活；
 * 提案不落库，运营 dismiss 只能靠 archive 站点消掉条目。
 *
 * 本服务把提案生成做实并落库（site_healing_proposals）：
 *  1. 真查 Wayback Availability → resolveWaybackHealTarget 判定（复用
 *     p0a-r 的 P0-4 口径：真快照才算证据，通配 URL 永不进证据）；
 *  2. 无真快照时，同分类活跃 peers 按「同分类 + 标签重叠」打分、逐个
 *     probeCandidateUrl 实测——只有 verified 能当提案目标，blocked 标注
 *     保留在证据的 alternatives 里供运营裁量；
 *  3. 两者皆无 → archive 提案（附 saveUrl 存档建议）；
 *  4. 证据带 consecutiveFailures 快照与诊断，采纳侧 apply 仍走写前验证
 *     双保险（提案证据与 apply 实查不一致时以实查为准）。
 *
 * 自动只到「生成提案 + 运营可见」；写 sites 永远走 audit/apply。
 */
import {
  buildWaybackSaveUrl,
  diagnoseBrokenCause,
  normalizeTargetUrl,
  parseWaybackAvailabilityResponse,
  resolveWaybackHealTarget,
  type BrokenDiagnosis,
  type Site,
  type WaybackSnapshotInfo,
} from "@navhub/core";
import { guardedFetch } from "@navhub/ai";
import type { HealingProposal } from "@navhub/store";
import type { AppContext } from "./context.ts";
import { probeCandidateUrl } from "./candidate-probe.ts";

/** 提案证据（落 evidence_json；形状由本服务定义，仓储只透传）。 */
export interface HealingProposalEvidence {
  /** 生成时站点 URL：dismissed 提案的「已裁决」屏障按此比对（URL 变了才再生） */
  siteUrl: string;
  /** 生成时持久连续失败计数快照 */
  consecutiveFailures: number;
  diagnosis: BrokenDiagnosis;
  generatedAt: number;
  /** wayback 形态：真快照证据 */
  snapshotTimestamp?: string;
  snapshotStatus?: string;
  snapshotUrl?: string;
  /** replacement 形态：目标探活结论 */
  probeGrade?: string;
  probeStatus?: number;
  probeReason?: string;
  /** 已探活的平替候选（含 blocked 标注；dead/unverified 亦如实列出） */
  alternatives?: Array<{
    id: string;
    title: string;
    url: string;
    reason: string;
    matchScore: number;
    grade: string;
    probeReason?: string;
  }>;
  /** archive 形态：建议先去 Wayback 存档的入口 */
  saveUrl?: string;
}

const PEER_FETCH_LIMIT = 20;
const PEER_PROBE_LIMIT = 5;

/** 实查 Wayback Availability（与 audit/apply 同一口径：查不到按无快照处理）。 */
async function fetchWaybackSnapshot(siteUrl: string): Promise<WaybackSnapshotInfo> {
  const cleanUrl = normalizeTargetUrl(siteUrl);
  if (!cleanUrl) return { available: false };
  try {
    const res = await guardedFetch(
      `https://archive.org/wayback/available?url=${encodeURIComponent(cleanUrl)}`,
      { timeoutMs: 3000 },
    );
    if (res.status === 200) {
      return parseWaybackAvailabilityResponse(JSON.parse(res.body));
    }
  } catch {
    // 查不到快照按无快照处理：提案降级为平替/归档，不臆造证据
  }
  return { available: false };
}

/**
 * 同分类 peers 打分（与 core runAutonomousHealing 同一口径：同分类 0.5、
 * 标签重叠每项 0.15 上限 0.45、≥0.3 入选）。区别只在后续：入选者逐个实测，
 * 不再把未探活的候选直接当提案。
 */
function scorePeers(
  site: Site,
  peers: Site[],
): Array<{ id: string; title: string; url: string; reason: string; matchScore: number }> {
  const tagSet = new Set((site.tags ?? []).map((t) => t.toLowerCase()));
  const scored: Array<{ id: string; title: string; url: string; reason: string; matchScore: number }> = [];
  for (const peer of peers) {
    if (peer.id === site.id || peer.url === site.url) continue;
    let score = 0;
    const reasons: string[] = [];
    if (peer.categoryId === site.categoryId) {
      score += 0.5;
      reasons.push("同属分类");
    }
    const overlap = (peer.tags ?? []).filter((t) => tagSet.has(t.toLowerCase())).length;
    if (overlap > 0) {
      score += Math.min(0.45, overlap * 0.15);
      reasons.push(`匹配 ${overlap} 个共有标签`);
    }
    if (score >= 0.3) {
      scored.push({
        id: peer.id,
        title: peer.title,
        url: peer.url,
        reason: reasons.join("，") || "同生态推荐",
        matchScore: Math.round(score * 100) / 100,
      });
    }
  }
  scored.sort((a, b) => b.matchScore - a.matchScore);
  return scored;
}

/**
 * 为一个 broken 站点生成（或刷新）修复提案并落库。
 * 调用方保证站点当前为 broken；非 broken 时返回 null（由调用方走 expired 路径）。
 */
export async function generateHealingProposal(ctx: AppContext, site: Site): Promise<HealingProposal | null> {
  if (site.status !== "broken") return null;
  const consecutiveFailures = await ctx.repo.getConsecutiveFailures(site.id).catch(() => {
    // 可选读取：读不到按缺省值处理，调用方已处理空值。
    return 0;
  });
  const diagnosis = diagnoseBrokenCause(site.health?.httpStatus, site.health?.error ?? undefined);
  const baseEvidence: HealingProposalEvidence = {
    siteUrl: site.url,
    consecutiveFailures,
    diagnosis,
    generatedAt: Date.now(),
  };

  // 1) 真快照优先：有可用快照 → wayback 提案（目标 = 带 timestamp 的快照地址）
  const snapshot = await fetchWaybackSnapshot(site.url);
  const healTarget = resolveWaybackHealTarget(snapshot, normalizeTargetUrl(site.url));
  if (healTarget.healed) {
    return ctx.repo.upsertHealingProposal({
      siteId: site.id,
      kind: "wayback",
      targetUrl: healTarget.recoveryUrl,
      targetTitle: null,
      evidence: {
        ...baseEvidence,
        snapshotTimestamp: snapshot.timestamp,
        snapshotStatus: snapshot.status,
        snapshotUrl: healTarget.recoveryUrl,
      },
    });
  }

  // 2) 平替：同分类 peers 打分后逐个实测，只有 verified 能当目标
  const peers = await ctx.repo.listSites({ categoryId: site.categoryId, status: "active", limit: PEER_FETCH_LIMIT });
  const scored = scorePeers(site, peers).slice(0, PEER_PROBE_LIMIT);
  const alternatives: NonNullable<HealingProposalEvidence["alternatives"]> = [];
  let bestVerified: (typeof scored)[number] | null = null;
  let bestVerifiedProbe: { grade: string; status?: number; reason?: string } | null = null;
  for (const candidate of scored) {
    const probe = await probeCandidateUrl(candidate.url);
    alternatives.push({ ...candidate, grade: probe.grade, probeReason: probe.reason });
    if (probe.grade === "verified" && !bestVerified) {
      bestVerified = candidate;
      bestVerifiedProbe = probe;
    }
  }
  if (bestVerified && bestVerifiedProbe) {
    return ctx.repo.upsertHealingProposal({
      siteId: site.id,
      kind: "replacement",
      targetUrl: bestVerified.url,
      targetTitle: bestVerified.title,
      evidence: {
        ...baseEvidence,
        probeGrade: bestVerifiedProbe.grade,
        probeStatus: bestVerifiedProbe.status,
        probeReason: bestVerifiedProbe.reason,
        alternatives,
      },
    });
  }

  // 3) 无真快照无 verified 平替 → archive 提案（blocked 候选标注保留在证据里）
  return ctx.repo.upsertHealingProposal({
    siteId: site.id,
    kind: "archive",
    targetUrl: null,
    targetTitle: null,
    evidence: {
      ...baseEvidence,
      saveUrl: buildWaybackSaveUrl(site.url),
      ...(alternatives.length > 0 ? { alternatives } : {}),
    },
  });
}

/**
 * sweep：给「broken 且无活跃提案」的站点补生成入口（防转态入队丢失）。
 * mode=enqueue 时逐站入队 site_self_healing（每日排期走这条，每站独立预算）；
 * mode=inline 时当场生成（手动 scan 走这条，运营点了就该看到结果）。
 * 已被运营驳回同一 URL 的站点由仓储层过滤，不再生。
 */
export async function sweepHealingProposals(
  ctx: AppContext,
  options: { mode: "enqueue" | "inline"; limit?: number; shouldStop?: () => boolean },
): Promise<{ candidates: number; enqueued: number; generated: number }> {
  const candidates = await ctx.repo.listBrokenSitesWithoutProposal(options.limit ?? 200);
  let enqueued = 0;
  let generated = 0;
  for (const candidate of candidates) {
    if (options.shouldStop?.()) break;
    if (options.mode === "enqueue") {
      await ctx.repo.enqueueJob("site_self_healing", { siteId: candidate.id });
      enqueued++;
    } else {
      const site = await ctx.repo.getSite(candidate.id);
      if (!site) continue;
      const proposal = await generateHealingProposal(ctx, site);
      if (proposal) generated++;
    }
  }
  return { candidates: candidates.length, enqueued, generated };
}
