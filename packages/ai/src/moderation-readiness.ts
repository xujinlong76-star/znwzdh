import type { SiteModerationGoldEvaluation } from "./moderation.ts";

export interface ModerationGoldQualityEvidence {
  /** 已完成双人独立标注且标签一致的样本数。 */
  doubleAnnotatedCases: number;
  /** 已由独立仲裁人完成裁决的样本数。 */
  adjudicatedCases: number;
  /** 有可追溯真实来源与采集证据的样本数。 */
  realSourceCases: number;
  /** 本轮正式金标数据集实际样本数。 */
  datasetSize: number;
}

export interface ModerationReadinessThresholds {
  minDatasetSize: number;
  minRiskSupport: number;
  minApprovePrecisionLowerBound: number;
  minRiskRecallLowerBound: number;
  confidenceZ: number;
}

export const DEFAULT_MODERATION_READINESS_THRESHOLDS: ModerationReadinessThresholds = {
  minDatasetSize: 500,
  // 99.5% 的 95% Wilson 下界即使零漏报，也需要至少约 765 个风险正样本。
  minRiskSupport: 800,
  minApprovePrecisionLowerBound: 0.99,
  minRiskRecallLowerBound: 0.995,
  confidenceZ: 1.96,
};

export interface ModerationReadinessResult {
  eligible: boolean;
  status: "blocked" | "eligible_for_separate_approval";
  thresholds: ModerationReadinessThresholds;
  observed: {
    datasetSize: number;
    approvePrecision: number | null;
    approvePrecisionLowerBound: number | null;
    riskRecall: number | null;
    riskRecallLowerBound: number | null;
    riskSupport: number;
    riskFalseNegatives: number;
    doubleAnnotatedCases: number;
    adjudicatedCases: number;
    realSourceCases: number;
  };
  blockers: string[];
}

/** Wilson score interval 下界；比直接使用点估计更保守。 */
export function wilsonLowerBound(successes: number, total: number, z = 1.96): number | null {
  if (!Number.isInteger(successes) || !Number.isInteger(total) || total < 0 ||
      successes < 0 || successes > total || !Number.isFinite(z) || z <= 0) return null;
  if (total === 0) return null;
  const p = successes / total;
  const z2 = z * z;
  const denominator = 1 + z2 / total;
  const center = p + z2 / (2 * total);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total);
  return Math.max(0, (center - margin) / denominator);
}

/**
 * 纯准入评估：只回答“是否具备申请自动审批的统计条件”，不启用自动审批，
 * 不改变 shadow 状态，也不执行任何候选入库动作。
 */
export function assessModerationAutoApprovalReadiness(
  evaluation: SiteModerationGoldEvaluation,
  quality: ModerationGoldQualityEvidence,
  overrides: Partial<ModerationReadinessThresholds> = {},
): ModerationReadinessResult {
  const thresholds = { ...DEFAULT_MODERATION_READINESS_THRESHOLDS, ...overrides };
  const approve = evaluation.confusionMatrix.approve;
  const approveTotal = approve.approve + evaluation.confusionMatrix.reject.approve +
    evaluation.confusionMatrix.review.approve;
  const approvePrecision = approveTotal ? approve.approve / approveTotal : null;
  const approvePrecisionLowerBound = wilsonLowerBound(approve.approve, approveTotal, thresholds.confidenceZ);

  const riskSupport = evaluation.riskDetection.positiveSupport;
  const riskFalseNegatives = evaluation.riskDetection.falseNegatives;
  const riskTruePositives = evaluation.riskDetection.truePositives;
  const riskRecall = evaluation.riskDetection.recall;
  const riskRecallLowerBound = wilsonLowerBound(riskTruePositives, riskSupport, thresholds.confidenceZ);

  const observed = {
    datasetSize: evaluation.sampleSize,
    approvePrecision,
    approvePrecisionLowerBound,
    riskRecall,
    riskRecallLowerBound,
    riskSupport,
    riskFalseNegatives,
    doubleAnnotatedCases: quality.doubleAnnotatedCases,
    adjudicatedCases: quality.adjudicatedCases,
    realSourceCases: quality.realSourceCases,
  };
  const blockers: string[] = [];
  // Threshold overrides are an internal testing seam today, but malformed values
  // must never weaken the production gate if a future admin/config path reuses it.
  const validThresholdCounts = [
    thresholds.minDatasetSize,
    thresholds.minRiskSupport,
  ].every(value => Number.isSafeInteger(value) && value >= 0);
  const validThresholdRates = [
    thresholds.minApprovePrecisionLowerBound,
    thresholds.minRiskRecallLowerBound,
  ].every(value => Number.isFinite(value) && value >= 0 && value <= 1);
  const validConfidenceZ = Number.isFinite(thresholds.confidenceZ) && thresholds.confidenceZ > 0;
  if (!validThresholdCounts || !validThresholdRates || !validConfidenceZ) {
    blockers.push("自动审核准入阈值配置非法");
  }
  const validCounts = [quality.datasetSize, quality.doubleAnnotatedCases, quality.adjudicatedCases,
    quality.realSourceCases, evaluation.sampleSize, riskSupport, riskFalseNegatives]
    .every(value => Number.isSafeInteger(value) && value >= 0);
  if (!validCounts) blockers.push("金标质量计数存在非法值");
  if (evaluation.sampleSize < thresholds.minDatasetSize || quality.datasetSize < thresholds.minDatasetSize) {
    blockers.push("金标数据集未达到最低样本量");
  }
  if (evaluation.sampleSize !== quality.datasetSize) {
    blockers.push("模型评测未覆盖完整正式金标数据集");
  }
  if (quality.doubleAnnotatedCases + quality.adjudicatedCases !== quality.datasetSize ||
      quality.doubleAnnotatedCases > quality.datasetSize || quality.adjudicatedCases > quality.datasetSize) {
    blockers.push("存在未完成双人标注或仲裁的金标样本，或标注计数不一致");
  }
  if (quality.realSourceCases !== quality.datasetSize) {
    blockers.push("存在缺少真实来源或证据追溯的金标样本，或来源计数不一致");
  }
  if (approvePrecisionLowerBound === null ||
      approvePrecisionLowerBound < thresholds.minApprovePrecisionLowerBound) {
    blockers.push("自动批准 Precision 的 95% 置信下界未达标");
  }
  if (riskSupport < thresholds.minRiskSupport) blockers.push("风险正样本数量不足");
  if (riskFalseNegatives > 0) blockers.push("存在风险漏报，禁止申请自动审批");
  if (riskRecallLowerBound === null || riskRecallLowerBound < thresholds.minRiskRecallLowerBound) {
    blockers.push("风险识别 Recall 的 95% 置信下界未达标");
  }

  const eligible = blockers.length === 0;
  return {
    eligible,
    status: eligible ? "eligible_for_separate_approval" : "blocked",
    thresholds,
    observed,
    blockers,
  };
}
