import { describe, expect, it } from "vitest";
import type { AppContext } from "../src/context.ts";
import {
  buildModerationGoldDatasetVersion,
  loadModerationGoldDatasetSnapshots,
  type ModerationGoldDatasetSnapshot,
} from "../src/crawl-moderation-run.ts";

const snapshot = (overrides: Partial<ModerationGoldDatasetSnapshot["row"]> = {}): ModerationGoldDatasetSnapshot => ({
  row: {
    id: "gold-1",
    source_fingerprint: "candidate:abc",
    source_candidate_id: "candidate-1",
    title: "脱敏标题",
    description: "脱敏描述",
    category: "工具",
    sanitized_excerpt: "脱敏摘要",
    final_label: "approve",
    final_risk: false,
    adjudicator_id: null,
    adjudication_reason: null,
    ...overrides,
  },
  annotations: [
    { id: "ann-2", annotator_id: "reviewer-2", label: "approve", risk: false, evidence: "证据二", created_at: 20 },
    { id: "ann-1", annotator_id: "reviewer-1", label: "approve", risk: false, evidence: "证据一", created_at: 10 },
  ],
  assignments: [
    { annotator_id: "reviewer-1", slot: 1, status: "completed", created_at: 1, claimed_at: 2, completed_at: 3, lease_expires_at: 4 },
    { annotator_id: "reviewer-2", slot: 2, status: "completed", created_at: 5, claimed_at: 6, completed_at: 7, lease_expires_at: 8 },
  ],
  sourceCandidate: {
    id: "candidate-1",
    url: "https://candidate.example/",
    canonical_url: "https://candidate.example/",
    title: "脱敏标题",
    description: "脱敏描述",
    category_id: "tools",
    source: "crawl:source-1",
    evidence_json: JSON.stringify({
      sourceId: "source-1",
      sourceKind: "sitemap",
      sourceUrl: "https://source.example/sitemap.xml",
      discoveryFingerprint: "f".repeat(64),
      fetchedAt: 100,
    }),
  },
});

describe("moderation gold evidence snapshot loader", () => {
  it("按 50 条分块批量读取标注、任务和候选，避免逐样本 N+1 查询", async () => {
    const queries: string[] = [];
    const fakeRepo = {
      raw: async (sql: string, params: unknown[]) => {
        queries.push(sql);
        if (sql.includes("crawl_moderation_gold_annotations")) {
          return [{ case_id: "gold-1", id: "ann-1", annotator_id: "reviewer-1", label: "approve", risk: false, evidence: "evidence", created_at: 1 }];
        }
        if (sql.includes("crawl_moderation_gold_assignments")) {
          return [{ case_id: "gold-1", annotator_id: "reviewer-1", slot: 1, status: "completed", created_at: 1, claimed_at: 2, completed_at: 3, lease_expires_at: 4 }];
        }
        if (sql.includes("site_discovery_candidates")) {
          return params.map(id => ({ id, url: "https://candidate.example/", canonical_url: "https://candidate.example/", source: "crawl:source" }));
        }
        return [];
      },
    };
    const ctx = { repo: fakeRepo } as unknown as AppContext;
    const rows = Array.from({ length: 51 }, (_, index) => ({
      id: `gold-${index + 1}`,
      source_candidate_id: `candidate-${index + 1}`,
    }));
    const snapshots = await loadModerationGoldDatasetSnapshots(ctx, rows);
    expect(snapshots).toHaveLength(51);
    expect(snapshots[0]!.annotations).toHaveLength(1);
    expect(snapshots[0]!.assignments).toHaveLength(1);
    expect(snapshots[0]!.sourceCandidate?.id).toBe("candidate-1");
    expect(queries).toHaveLength(6);
    expect(queries.filter(sql => sql.includes("IN (")).length).toBe(6);
  });
});

describe("moderation gold dataset version", () => {
  it("相同内容不受样本输入顺序和标注记录顺序影响", () => {
    const first = snapshot();
    const second = snapshot({ id: "gold-2" });
    second.annotations.reverse();
    second.assignments.reverse();
    expect(buildModerationGoldDatasetVersion([first, second]))
      .toBe(buildModerationGoldDatasetVersion([second, first]));
  });

  it("金标标签、标注证据或来源快照变化时生成新版本", () => {
    const base = snapshot();
    const changedLabel = snapshot({ final_label: "reject" });
    const changedAnnotation = snapshot();
    changedAnnotation.annotations[0] = { ...changedAnnotation.annotations[0]!, evidence: "修订后的证据" };
    const changedSource = snapshot();
    changedSource.sourceCandidate = {
      ...changedSource.sourceCandidate!,
      evidence_json: JSON.stringify({ sourceId: "source-2", sourceKind: "rss", sourceUrl: "https://source.example/feed.xml", fetchedAt: 200 }),
    };
    const version = buildModerationGoldDatasetVersion([base]);
    expect(buildModerationGoldDatasetVersion([changedLabel])).not.toBe(version);
    expect(buildModerationGoldDatasetVersion([changedAnnotation])).not.toBe(version);
    expect(buildModerationGoldDatasetVersion([changedSource])).not.toBe(version);
    const changedAssignment = snapshot();
    changedAssignment.assignments[0] = { ...changedAssignment.assignments[0]!, status: "expired" };
    expect(buildModerationGoldDatasetVersion([changedAssignment])).not.toBe(version);
  });
});
