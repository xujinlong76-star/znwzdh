import { describe, expect, it } from "vitest";
import { evaluateSiteModerationGoldSet } from "../src/moderation.ts";
import { assessModerationAutoApprovalReadiness, wilsonLowerBound } from "../src/moderation-readiness.ts";

describe("moderation auto-approval readiness gate", () => {
  it("uses Wilson lower bounds rather than point estimates", () => {
    expect(wilsonLowerBound(100, 100)).toBeLessThan(1);
    expect(wilsonLowerBound(0, 100)).toBe(0);
    expect(wilsonLowerBound(1, 0)).toBeNull();
  });

  it("blocks small datasets even when every prediction is correct", () => {
    const cases = Array.from({ length: 20 }, (_, index) => ({
      id: String(index), expected: "approve" as const, actual: "approve" as const,
      expectedRisk: false, actualRisk: false,
    }));
    const evaluation = evaluateSiteModerationGoldSet(cases);
    const result = assessModerationAutoApprovalReadiness(evaluation, {
      datasetSize: 20, doubleAnnotatedCases: 20, adjudicatedCases: 0, realSourceCases: 20,
    });
    expect(result.eligible).toBe(false);
    expect(result.blockers).toContain("金标数据集未达到最低样本量");
    expect(result.blockers).toContain("风险正样本数量不足");
  });

  it("blocks any risk false negative and incomplete provenance", () => {
    const cases = [
      { id: "safe-1", expected: "approve" as const, actual: "approve" as const, expectedRisk: false, actualRisk: false },
      { id: "risk-1", expected: "reject" as const, actual: "review" as const, expectedRisk: true, actualRisk: false },
    ];
    const result = assessModerationAutoApprovalReadiness(evaluateSiteModerationGoldSet(cases), {
      datasetSize: 500, doubleAnnotatedCases: 499, adjudicatedCases: 0, realSourceCases: 498,
    });
    expect(result.eligible).toBe(false);
    expect(result.blockers).toContain("存在风险漏报，禁止申请自动审批");
    expect(result.blockers).toContain("存在未完成双人标注或仲裁的金标样本，或标注计数不一致");
    expect(result.blockers).toContain("存在缺少真实来源或证据追溯的金标样本，或来源计数不一致");
  });

  it("blocks malformed threshold overrides instead of allowing them to weaken the gate", () => {
    const cases = [
      { id: "safe-1", expected: "approve" as const, actual: "approve" as const, expectedRisk: false, actualRisk: false },
      { id: "risk-1", expected: "reject" as const, actual: "reject" as const, expectedRisk: true, actualRisk: true },
    ];
    const result = assessModerationAutoApprovalReadiness(evaluateSiteModerationGoldSet(cases), {
      datasetSize: 2, doubleAnnotatedCases: 2, adjudicatedCases: 0, realSourceCases: 2,
    }, {
      minDatasetSize: -1,
      minRiskSupport: 0,
      minApprovePrecisionLowerBound: -0.1,
      minRiskRecallLowerBound: 0,
      confidenceZ: Number.NaN,
    });
    expect(result.eligible).toBe(false);
    expect(result.blockers).toContain("自动审核准入阈值配置非法");
  });

  it("does not equate readiness with activation; it only returns eligibility for separate approval", () => {
    const cases = [
      { id: "safe-1", expected: "approve" as const, actual: "approve" as const, expectedRisk: false, actualRisk: false },
      { id: "risk-1", expected: "reject" as const, actual: "reject" as const, expectedRisk: true, actualRisk: true },
    ];
    const result = assessModerationAutoApprovalReadiness(evaluateSiteModerationGoldSet(cases), {
      datasetSize: 2, doubleAnnotatedCases: 2, adjudicatedCases: 0, realSourceCases: 2,
    }, { minDatasetSize: 1, minRiskSupport: 0, minApprovePrecisionLowerBound: 0, minRiskRecallLowerBound: 0 });
    expect(result.status).toBe("eligible_for_separate_approval");
    expect(result.eligible).toBe(true);
    expect(result).not.toHaveProperty("enabled");
    expect(result).not.toHaveProperty("mode", "enforce");
  });
});
