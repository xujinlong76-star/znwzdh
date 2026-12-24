import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { aggregateLeaf, aggregateRoot, hysteresisOrder, parseRegistry } from "./build-category-order-proposal.mjs";

/**
 * 分类聚合序生成器单测（方案 A）：聚合抗极小类、L1 滞回（相邻+>20%）、
 * 短剧根恒定末位、注册表解析完整性（14 根、sort 恰 1–14）。
 */

describe("aggregateLeaf", () => {
  it("1 站叶凭单站高分越不过 10 站叶整体（抗极小类）", () => {
    const single = aggregateLeaf([95]);
    const broad = aggregateLeaf(Array(10).fill(40));
    expect(broad).toBeGreaterThan(single);
  });

  it("空叶为 0；同分多站随站数次线性增长", () => {
    expect(aggregateLeaf([])).toBe(0);
    const a5 = aggregateLeaf(Array(5).fill(50));
    const a10 = aggregateLeaf(Array(10).fill(50));
    expect(a10).toBeGreaterThan(a5);
    expect(a10).toBeLessThan(a5 * 2); // 对数阻尼：翻倍站数不翻倍聚合分
  });

  it("头部单站的边际被 log1p 压缩", () => {
    const gap = aggregateLeaf([82]) - aggregateLeaf([40]);
    expect(gap).toBeLessThan(82 - 40); // 远小于原始分差
    expect(gap).toBeGreaterThan(0);
  });
});

describe("aggregateRoot", () => {
  it("空根为 0；多叶根高于单叶根（同叶分）", () => {
    expect(aggregateRoot([])).toBe(0);
    expect(aggregateRoot([5, 5, 5])).toBeGreaterThan(aggregateRoot([5]));
  });
});

describe("hysteresisOrder", () => {
  it("分差 ≤20% 不动（滞回）", () => {
    const agg = new Map([["a", 100], ["b", 115], ["short-drama", 999]]);
    const { order, swaps } = hysteresisOrder(["a", "b", "short-drama"], agg);
    expect(order).toEqual(["a", "b", "short-drama"]);
    expect(swaps).toEqual([]);
  });

  it("分差 >20% 相邻交换，短剧恒定末位不参与", () => {
    const agg = new Map([["a", 100], ["b", 130], ["short-drama", 999]]);
    const { order, swaps } = hysteresisOrder(["a", "b", "short-drama"], agg);
    expect(order).toEqual(["b", "a", "short-drama"]);
    expect(swaps).toHaveLength(1);
  });

  it("单根位移上限 2：强根最多上移 2 位（裁决 2026-12-02）", () => {
    // e 分数碾压：无上限时会一路换到队首；上限 2 后只能到下标 2
    const agg = new Map([["a", 1], ["b", 1], ["c", 1], ["d", 1], ["e", 100], ["short-drama", 999]]);
    const { order } = hysteresisOrder(["a", "b", "c", "d", "e", "short-drama"], agg);
    expect(order).toEqual(["a", "b", "e", "c", "d", "short-drama"]);
    expect(Math.abs(order.indexOf("a") - 0)).toBeLessThanOrEqual(2);
  });

  it("只做相邻交换：远距离高分根逐格上移，每步都过 20% 门槛", () => {
    const agg = new Map([["a", 100], ["b", 110], ["c", 200], ["short-drama", 0]]);
    const { order, swaps } = hysteresisOrder(["a", "b", "c", "short-drama"], agg);
    expect(order).toEqual(["c", "a", "b", "short-drama"]);
    expect(swaps.every((s) => s.relativeGap > 0.2)).toBe(true);
  });
});

describe("parseRegistry", () => {
  it("解析出 14 根、sort 恰 1–14、每根有叶（含注释头的 short-drama）", () => {
    const text = readFileSync(new URL("../packages/core/src/category-registry.ts", import.meta.url), "utf8");
    const roots = parseRegistry(text);
    expect(roots).toHaveLength(14);
    expect(roots.map((r) => r.sort).sort((a, b) => a - b)).toEqual(Array.from({ length: 14 }, (_, i) => i + 1));
    expect(roots.every((r) => r.leaves.length > 0)).toBe(true);
    const drama = roots.find((r) => r.slug === "short-drama");
    expect(drama?.sort).toBe(14);
    expect(drama?.leaves).toContain("short-drama-free");
  });
});
