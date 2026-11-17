/**
 * Wave B ③：privatizeVector 输出必须落在特征定义域 [0,1] 内。
 *
 * 回归背景：Laplace 噪声无界，旧实现只做 val + sampleLaplace(scale) 再取两位
 * 小数，全程不钳制。修复前实测（原始向量 [0.9, 0.8, 0.3, 0.2, 0.7]，500 次抽样）：
 * ε=1.0 时 99.4% 的抽取至少一维越界（出现 -8.68、7.47 这类值），ε=0.2 时 100% 越界。
 * 修复：返回前每维钳制到 [0,1]（确定性后处理，不改变差分隐私保证）。
 * 本测试钉住：① 各 ε 下 200 次抽样全部落在 [0,1] 内；② 仍保留两位小数；
 * ③ 直方图侧 P(|噪声|>0.5) 与理论值 exp(-0.5ε) 的偏差在采样误差内；
 * ④ 加噪后的排序仍合理（降序、分数有限且在 [0,1] 内、是候选集的排列）。
 */
import { describe, expect, it } from "vitest";
import {
  privatizeVector,
  rankItemsWithPrivacy,
  sampleLaplace,
  type CandidateItem,
} from "../src/federated-recommendation.ts";

const VECTOR = [0.9, 0.8, 0.3, 0.2, 0.7];
const EPSILONS = [0.2, 0.5, 1, 2, 5] as const;
const DRAWS = 200;

const CANDIDATES: CandidateItem[] = [
  { id: "nextjs", name: "Next.js 15 (前端全栈)", featureVector: [0.95, 0.4, 0.3, 0.2, 0.8] },
  { id: "ollama", name: "Ollama / DeepSeek (本地 AI)", featureVector: [0.2, 0.98, 0.4, 0.1, 0.7] },
  { id: "k8s", name: "Kubernetes (云原生编排)", featureVector: [0.1, 0.2, 0.95, 0.4, 0.6] },
  { id: "pgvector", name: "PostgreSQL + pgvector (向量库)", featureVector: [0.2, 0.85, 0.5, 0.95, 0.5] },
  { id: "turborepo", name: "Turborepo (现代化Monorepo工具)", featureVector: [0.8, 0.3, 0.3, 0.1, 0.95] },
];
const GLOBAL_VECTOR = [0.7, 0.95, 0.6, 0.4, 0.8];

describe("privatizeVector 钳制到 [0,1]", () => {
  it.each(EPSILONS)("ε=%s 时 200 次抽样每维都在 [0,1] 内", (epsilon) => {
    for (let i = 0; i < DRAWS; i++) {
      const noisy = privatizeVector(VECTOR, epsilon);
      expect(noisy).toHaveLength(VECTOR.length);
      for (const value of noisy) {
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(1);
      }
    }
  });

  it("仍保留两位小数（不暴露浮点指纹）", () => {
    for (const epsilon of EPSILONS) {
      for (let i = 0; i < 50; i++) {
        for (const value of privatizeVector(VECTOR, epsilon)) {
          expect(value).toBe(Math.round(value * 100) / 100);
        }
      }
    }
  });

  it("ε<=0 仍抛错（边界不变）", () => {
    expect(() => privatizeVector(VECTOR, 0)).toThrow("Epsilon must be greater than 0");
    expect(() => privatizeVector(VECTOR, -1)).toThrow("Epsilon must be greater than 0");
  });

  it("空向量返回空数组", () => {
    expect(privatizeVector([], 1)).toEqual([]);
  });
});

describe("直方图 P(|噪声|>0.5) 与理论值 exp(-0.5ε) 一致", () => {
  it.each(EPSILONS)("ε=%s 时偏差在采样误差内", (epsilon) => {
    const n = 4000;
    const theory = Math.exp(-0.5 * epsilon);
    let beyond = 0;
    for (let i = 0; i < n; i++) {
      if (Math.abs(sampleLaplace(1 / epsilon)) > 0.5) beyond++;
    }
    const measured = beyond / n;
    const se = Math.sqrt((theory * (1 - theory)) / n);
    expect(Math.abs(measured - theory)).toBeLessThan(Math.max(0.05, 4 * se));
  });
});

describe("加噪后排序仍合理", () => {
  it("ε=1 时 20 次重排均为降序、分数有限且在 [0,1] 内、是候选集的排列", () => {
    const ids = CANDIDATES.map((c) => c.id).sort();
    for (let i = 0; i < 20; i++) {
      const noisy = privatizeVector(VECTOR, 1);
      const ranked = rankItemsWithPrivacy(noisy, GLOBAL_VECTOR, CANDIDATES, 0.6);
      expect(ranked.map((r) => r.itemId).sort()).toEqual(ids);
      for (let j = 0; j < ranked.length; j++) {
        const score = ranked[j]!.score;
        expect(Number.isFinite(score)).toBe(true);
        expect(score).toBeGreaterThanOrEqual(0);
        expect(score).toBeLessThanOrEqual(1);
        if (j > 0) expect(score).toBeLessThanOrEqual(ranked[j - 1]!.score);
      }
    }
  });

  it("原始向量排序首位仍是 Next.js（打分口径未被钳制改变）", () => {
    const base = rankItemsWithPrivacy(VECTOR, GLOBAL_VECTOR, CANDIDATES, 0.6);
    expect(base).toHaveLength(CANDIDATES.length);
    expect(base[0]!.itemId).toBe("nextjs");
  });
});
