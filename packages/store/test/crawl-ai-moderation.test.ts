import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import {
  recordCrawlAiModerationDecision,
  listCrawlAiModerationDecisions,
  createCrawlModerationGoldCase,
  listCrawlModerationGoldCases,
  listAllCrawlModerationGoldCases,
  getCrawlModerationGoldCase,
  annotateCrawlModerationGoldCase,
  adjudicateCrawlModerationGoldCase,
  listCrawlModerationGoldAnnotations,
} from "../src/repository/crawl-ai-moderation.ts";

/** W331：crawl-ai-moderation.ts 覆盖清偿（3%→高），行为级断言全链路。 */
describe("crawl AI 审核账本与金标标注", () => {
  let db: Db;
  let repo: Repository;
  beforeEach(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
  });
  afterEach(async () => { await db.close(); });

  it("审核决策追加写入；列表按候选过滤、limit/offset 生效", async () => {
    await recordCrawlAiModerationDecision(repo, {
      id: "d1", candidateId: "cand-1", decisionSource: "ai", mode: "shadow",
      status: "completed", verdict: "approve", confidence: 0.9,
      risks: ["r1", "r2"], reasons: ["ok"], model: "m1", policyVersion: "p1", createdAt: 1000,
    });
    await recordCrawlAiModerationDecision(repo, {
      id: "d2", candidateId: "cand-2", decisionSource: "human", mode: "manual",
      status: "reviewed", verdict: "reject", createdAt: 2000,
    });
    const all = await listCrawlAiModerationDecisions(repo);
    expect(all).toHaveLength(2);
    expect(all[0]!.id).toBe("d2"); // created_at DESC
    const one = await listCrawlAiModerationDecisions(repo, { candidateId: "cand-1", limit: 10, offset: 0 });
    expect(one).toHaveLength(1);
    expect(JSON.parse(String(one[0]!.risks_json))).toEqual(["r1", "r2"]);
    expect(await listCrawlAiModerationDecisions(repo, { limit: 99999 })).toHaveLength(2); // 上限钳制不报错
  });

  it("完整金标列表会跨越 5000 条分页，不会静默截断", async () => {
    const offsets: number[] = [];
    const fakeRepo = {
      raw: async (_sql: string, params: unknown[]) => {
        const offset = Number(params[params.length - 1]);
        offsets.push(offset);
        const count = offset === 0 ? 5000 : 1;
        return Array.from({ length: count }, (_, index) => ({
          id: `gold-${offset + index + 1}`,
          status: "gold_ready",
        }));
      },
    } as unknown as Repository;
    const rows = await listAllCrawlModerationGoldCases(fakeRepo, { status: "gold_ready" });
    expect(rows).toHaveLength(5001);
    expect(rows[0]!.id).toBe("gold-1");
    expect(rows[5000]!.id).toBe("gold-5001");
    expect(offsets).toEqual([0, 5000]);
  });

  it("金标样本创建/读取/列表（status 过滤 + annotation_count）", async () => {
    await createCrawlModerationGoldCase(repo, {
      id: "gold-1", sourceFingerprint: "fp1", sourceCandidateId: "candidate-1", title: "T", createdBy: "u1", createdAt: 1000,
    });
    const got = await getCrawlModerationGoldCase(repo, "gold-1");
    expect(got).toMatchObject({ id: "gold-1", status: "pending", created_by: "u1", source_candidate_id: "candidate-1" });
    expect(await getCrawlModerationGoldCase(repo, "missing")).toBeNull();
    const list = await listCrawlModerationGoldCases(repo, { status: "pending" });
    expect(list).toHaveLength(1);
    expect(Number(list[0]!.annotation_count)).toBe(0);
    expect(await listCrawlModerationGoldCases(repo, { status: "gold_ready" })).toHaveLength(0);
  });

  it("单标注 → annotating；双人一致 → gold_ready（含 final_label）", async () => {
    await createCrawlModerationGoldCase(repo, { id: "gold-2", sourceFingerprint: "fp2", createdBy: "u" });
    const s1 = await annotateCrawlModerationGoldCase(repo, {
      id: "a1", caseId: "gold-2", annotatorId: "u1", label: "approve", risk: false, evidence: "e1",
    });
    expect(s1).toBe("annotating");
    expect((await getCrawlModerationGoldCase(repo, "gold-2"))!.status).toBe("annotating");
    const s2 = await annotateCrawlModerationGoldCase(repo, {
      id: "a2", caseId: "gold-2", annotatorId: "u2", label: "approve", risk: false, evidence: "e2".repeat(1200),
    });
    expect(s2).toBe("gold_ready");
    const final = (await getCrawlModerationGoldCase(repo, "gold-2"))!;
    expect(final.status).toBe("gold_ready");
    expect(final.final_label).toBe("approve");
    const anns = await listCrawlModerationGoldAnnotations(repo, "gold-2");
    expect(anns).toHaveLength(2);
    expect(String(anns[1]!.evidence).length).toBe(2000); // 截断上限
  });

  it("双人不一致 → needs_adjudication → adjudicate 回填 gold_ready", async () => {
    await createCrawlModerationGoldCase(repo, { id: "gold-3", sourceFingerprint: "fp3", createdBy: "u" });
    await annotateCrawlModerationGoldCase(repo, { id: "a3", caseId: "gold-3", annotatorId: "u1", label: "approve", risk: false, evidence: "e" });
    const s2 = await annotateCrawlModerationGoldCase(repo, { id: "a4", caseId: "gold-3", annotatorId: "u2", label: "reject", risk: true, evidence: "e" });
    expect(s2).toBe("needs_adjudication");
    expect(await adjudicateCrawlModerationGoldCase(repo, { caseId: "gold-3", adjudicatorId: "admin", label: "review", risk: true, reason: "r".repeat(3000) })).toBe(true);
    const final = (await getCrawlModerationGoldCase(repo, "gold-3"))!;
    expect(final.status).toBe("gold_ready");
    expect(final.final_label).toBe("review");
    expect(String(final.adjudication_reason).length).toBe(2000);
  });

  it("adjudicate 对非 needs_adjudication / 不存在样本返回 false；第三份标注抛错", async () => {
    expect(await adjudicateCrawlModerationGoldCase(repo, { caseId: "missing", adjudicatorId: "a", label: "approve", risk: false, reason: "" })).toBe(false);
    await createCrawlModerationGoldCase(repo, { id: "gold-4", sourceFingerprint: "fp4", createdBy: "u" });
    expect(await adjudicateCrawlModerationGoldCase(repo, { caseId: "gold-4", adjudicatorId: "a", label: "approve", risk: false, reason: "" })).toBe(false);
    await annotateCrawlModerationGoldCase(repo, { id: "a5", caseId: "gold-4", annotatorId: "u1", label: "approve", risk: false, evidence: "e" });
    await annotateCrawlModerationGoldCase(repo, { id: "a6", caseId: "gold-4", annotatorId: "u2", label: "approve", risk: false, evidence: "e" });
    await expect(annotateCrawlModerationGoldCase(repo, { id: "a7", caseId: "gold-4", annotatorId: "u3", label: "approve", risk: false, evidence: "e" })).rejects.toThrow("标注数量异常");
  });
});
