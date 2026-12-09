import { describe, expect, it } from "vitest";

import { cosineSimilarity as coreCosine } from "../src/client-vector-search.ts";
import { cosineSimilarity as apiCosine } from "../../../apps/api/src/ask-retrieval.ts";
import { cosineSimilarity as mcpCosine } from "../../mcp/src/handlers/favorites-retrieval.ts";
import { cosineSimilarity as videoCosine } from "../../../apps/web-overlay/src/lib/video-local-rag-search.ts";

/**
 * cosineSimilarity 一致性守卫（2026-12-03 深度研究 P0-1）：
 * 四份实现曾语义分叉——视频 RAG 版不算范数、直接 clamp 点积到 [0,1]，
 * api/mcp 版对不等长向量截断计算，core 版不等长返回 0。
 * 收敛后四处必须对同一输入给出同一结果（以 core 版语义为准）。
 */
const CASES: Array<{ name: string; a: number[]; b: number[]; expected: number }> = [
  { name: "同向归一化", a: [1, 0], b: [1, 0], expected: 1 },
  { name: "正交", a: [1, 0], b: [0, 1], expected: 0 },
  { name: "未归一化同向缩放", a: [3, 4], b: [6, 8], expected: 1 },
  // 旧视频版：点积 2 被 clamp 成 1；真余弦 0.7071
  { name: "未归一化部分重叠", a: [2, 0], b: [1, 1], expected: Math.SQRT1_2 },
  // 旧视频版：负相似被 clamp 成 0；真余弦 -1
  { name: "反向", a: [1, 0], b: [-1, 0], expected: -1 },
  // 旧 api/mcp 版：截断到 min 长度算出 1；core 版不等长返回 0
  { name: "不等长", a: [1, 0, 0], b: [1, 0], expected: 0 },
  { name: "零向量", a: [0, 0], b: [1, 1], expected: 0 },
  { name: "归一化部分重叠", a: [0.6, 0.8], b: [1, 0], expected: 0.6 },
  { name: "空向量", a: [], b: [], expected: 0 },
];

describe("cosineSimilarity 四处实现一致性", () => {
  for (const c of CASES) {
    it(`${c.name}：core/api/mcp/video 同一结果`, () => {
      const f32a = new Float32Array(c.a);
      const f32b = new Float32Array(c.b);
      expect(coreCosine(c.a, c.b)).toBeCloseTo(c.expected, 6);
      expect(apiCosine(f32a, f32b)).toBeCloseTo(c.expected, 6);
      expect(mcpCosine(f32a, f32b)).toBeCloseTo(c.expected, 6);
      expect(videoCosine(c.a, c.b)).toBeCloseTo(c.expected, 6);
    });
  }
});
