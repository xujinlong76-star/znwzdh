import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import {
  claimCrawlModerationGoldCase,
  createCrawlModerationGoldCase,
  annotateCrawlModerationGoldCase,
  getCrawlModerationGoldCase,
  adjudicateCrawlModerationGoldCase,
} from "../src/repository/crawl-ai-moderation.ts";

/**
 * P1-2 线B 守卫：金标 claim 领取接线。
 * 证伪基线（修复前）：claimCrawlModerationGoldCase 不存在、assignments 零 INSERT，
 * annotations 恒 409 not_claimed，双标流程不可达。
 */
describe("金标 claim 领取", () => {
  let db: Db;
  let repo: Repository;
  const NOW = 1_700_000_000_000;
  beforeEach(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
    await createCrawlModerationGoldCase(repo, {
      id: "case-1", sourceFingerprint: "a".repeat(64), title: "样本", createdBy: "admin", createdAt: NOW,
    });
  });
  afterEach(async () => { await db.close(); });

  it("首位领取 slot 1、lease 30 分钟；同人重领幂等返回同一 assignment", async () => {
    const first = await claimCrawlModerationGoldCase(repo, { id: "as-1", caseId: "case-1", annotatorId: "alice", now: NOW });
    expect(first.kind).toBe("ok");
    if (first.kind !== "ok") throw new Error("unreachable");
    expect(first.assignment.slot).toBe(1);
    expect(first.assignment.leaseExpiresAt).toBe(NOW + 30 * 60_000);
    const again = await claimCrawlModerationGoldCase(repo, { id: "as-2", caseId: "case-1", annotatorId: "alice", now: NOW + 1000 });
    expect(again.kind).toBe("already_claimed");
    if (again.kind !== "already_claimed") throw new Error("unreachable");
    expect(again.assignment.id).toBe("as-1");
  });

  it("第二人领取 slot 2；第三人无空位 409 full", async () => {
    await claimCrawlModerationGoldCase(repo, { id: "as-1", caseId: "case-1", annotatorId: "alice", now: NOW });
    const second = await claimCrawlModerationGoldCase(repo, { id: "as-2", caseId: "case-1", annotatorId: "bob", now: NOW });
    expect(second.kind).toBe("ok");
    if (second.kind !== "ok") throw new Error("unreachable");
    expect(second.assignment.slot).toBe(2);
    const third = await claimCrawlModerationGoldCase(repo, { id: "as-3", caseId: "case-1", annotatorId: "carol", now: NOW });
    expect(third.kind).toBe("full");
  });

  it("lease 过期后槽位可重领，过期 assignment 被回收为 expired", async () => {
    await claimCrawlModerationGoldCase(repo, { id: "as-1", caseId: "case-1", annotatorId: "alice", now: NOW });
    await claimCrawlModerationGoldCase(repo, { id: "as-2", caseId: "case-1", annotatorId: "bob", now: NOW });
    const later = NOW + 31 * 60_000;
    const reclaim = await claimCrawlModerationGoldCase(repo, { id: "as-3", caseId: "case-1", annotatorId: "carol", now: later });
    expect(reclaim.kind).toBe("ok");
    const rows = await repo.raw("SELECT id,status FROM crawl_moderation_gold_assignments ORDER BY id");
    expect(rows.map(r => String(r.status))).toEqual(["expired", "expired", "claimed"]);
  });

  it("已标注者不可再领（duplicate）；样本不存在 missing；双标完成 closed", async () => {
    expect((await claimCrawlModerationGoldCase(repo, { id: "x", caseId: "nope", annotatorId: "alice", now: NOW })).kind).toBe("missing");
    await claimCrawlModerationGoldCase(repo, { id: "as-1", caseId: "case-1", annotatorId: "alice", now: NOW });
    await annotateCrawlModerationGoldCase(repo, { id: "ann-1", caseId: "case-1", annotatorId: "alice", label: "approve", risk: false, evidence: "证据充分可收录", createdAt: NOW });
    await repo.run("UPDATE crawl_moderation_gold_assignments SET status='completed',completed_at=? WHERE id='as-1'", [NOW]);
    expect((await claimCrawlModerationGoldCase(repo, { id: "as-9", caseId: "case-1", annotatorId: "alice", now: NOW })).kind).toBe("duplicate");
    // bob 完成第二标且一致 → gold_ready，此后 claim closed
    await claimCrawlModerationGoldCase(repo, { id: "as-2", caseId: "case-1", annotatorId: "bob", now: NOW });
    const status = await annotateCrawlModerationGoldCase(repo, { id: "ann-2", caseId: "case-1", annotatorId: "bob", label: "approve", risk: false, evidence: "同意收录无风险", createdAt: NOW });
    expect(status).toBe("gold_ready");
    expect((await getCrawlModerationGoldCase(repo, "case-1"))!.status).toBe("gold_ready");
    expect((await claimCrawlModerationGoldCase(repo, { id: "as-3", caseId: "case-1", annotatorId: "carol", now: NOW })).kind).toBe("closed");
  });


  it("领取与严格审计必须原子提交：审计失败不留下 assignment", async () => {
    const internals = repo as unknown as { run: (sql: string, params: unknown[]) => Promise<void> };
    const originalRun = internals.run.bind(repo);
    internals.run = async (sql: string, params: unknown[]) => {
      if (sql.includes("audit_logs")) throw new Error("gold audit unavailable");
      return originalRun(sql, params);
    };
    await expect(claimCrawlModerationGoldCase(repo, {
      id: "as-audit", caseId: "case-1", annotatorId: "alice", now: NOW,
      audit: { actor: "alice", actorKind: "session" },
    })).rejects.toThrow("gold audit unavailable");
    const assignments = await repo.raw("SELECT id FROM crawl_moderation_gold_assignments WHERE case_id=?", ["case-1"]);
    expect(assignments).toHaveLength(0);
    internals.run = originalRun;
  });

  it("并发仲裁采用 CAS：同一待仲裁样本只能有一个裁决成功", async () => {
    await repo.run("UPDATE crawl_moderation_gold_cases SET status='needs_adjudication' WHERE id='case-1'");
    const results = await Promise.all([
      adjudicateCrawlModerationGoldCase(repo, { caseId: "case-1", adjudicatorId: "judge-a", label: "approve", risk: false, reason: "复核两份独立标注证据后作出裁决" }),
      adjudicateCrawlModerationGoldCase(repo, { caseId: "case-1", adjudicatorId: "judge-b", label: "reject", risk: true, reason: "复核两份独立标注证据后作出裁决" }),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    const row = await getCrawlModerationGoldCase(repo, "case-1");
    expect(row?.status).toBe("gold_ready");
    expect(["judge-a", "judge-b"]).toContain(row?.adjudicator_id);
  });

  it("标注占用的 slot 不被回收：alice 标完后 carol 只能领 slot 2", async () => {
    await claimCrawlModerationGoldCase(repo, { id: "as-1", caseId: "case-1", annotatorId: "alice", now: NOW });
    await annotateCrawlModerationGoldCase(repo, { id: "ann-1", caseId: "case-1", annotatorId: "alice", label: "reject", risk: true, evidence: "存在诈骗风险证据", createdAt: NOW });
    await repo.run("UPDATE crawl_moderation_gold_assignments SET status='completed',completed_at=? WHERE id='as-1'", [NOW]);
    const carol = await claimCrawlModerationGoldCase(repo, { id: "as-3", caseId: "case-1", annotatorId: "carol", now: NOW + 60 * 60_000 });
    expect(carol.kind).toBe("ok");
    if (carol.kind !== "ok") throw new Error("unreachable");
    expect(carol.assignment.slot).toBe(2);
  });
});
