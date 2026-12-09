/**
 * 分类展开态渐进渲染（深度研究前端 P1-3，2026-12-04）。
 *
 * 真实缺陷（改动前）：「展开全部」一次渲染整组卡片，大组数百张卡在
 * 同一帧挂载，长任务直接打在点击的 INP 上；DOM 膨胀也没有门禁盯。
 *
 * 这里锁四件事：
 *   1. 露出计划的形状：首帧 = max(预览, 一片)，之后每帧加一片，终点 = 总数；
 *   2. 每帧新增恒为列数整倍数（渐进中途也不产生孤儿行）；
 *   3. 单帧新增有上限（旧实现 [预览, 总数] 的单帧增量必须被判超）；
 *   4. 组件接线：分类区展开路径必须走这套纯逻辑，且减弱动态效果时直达全量。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  PROGRESSIVE_CHUNK_CARDS,
  initialRevealCount,
  maxFrameCards,
  nextRevealCount,
  progressiveChunkSize,
  revealPlan,
} from "../src/lib/progressive-reveal";

const HERE = dirname(fileURLToPath(import.meta.url));

/** 定位并读取 overlay 里的文件；镜像副本（apps/web/test）不会被误当成源 */
function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel + "（候选：" + candidates.join(" | ") + "）");
  return readFileSync(hit, "utf8");
}

describe("progressiveChunkSize：一片必须凑满整行", () => {
  it("列数整除目标时不放大", () => {
    expect(progressiveChunkSize(4)).toBe(24);
    expect(progressiveChunkSize(3)).toBe(24);
    expect(progressiveChunkSize(6)).toBe(24);
  });

  it("列数不整除时向上取整到整行（5 列 → 25，不留孤儿行）", () => {
    expect(progressiveChunkSize(5)).toBe(25);
    expect(progressiveChunkSize(7)).toBe(28);
  });

  it("列数未知（0 / NaN）退回目标值，不抛错", () => {
    expect(progressiveChunkSize(0)).toBe(PROGRESSIVE_CHUNK_CARDS);
    expect(progressiveChunkSize(Number.NaN)).toBe(PROGRESSIVE_CHUNK_CARDS);
  });
});

describe("revealPlan：首帧有增量、每帧有上限、终点是全量", () => {
  it("大组（240 站、预览 8、4 列）：首帧 24，之后每帧 +24，终点 240", () => {
    const plan = revealPlan(240, 8, 4);
    expect(plan[0]).toBe(24);
    expect(plan[plan.length - 1]).toBe(240);
    for (let i = 1; i < plan.length; i += 1) {
      expect(plan[i] - plan[i - 1]).toBe(24);
    }
  });

  it("预览比一片大时首帧 = 预览（点开不回缩、不闪退）", () => {
    expect(initialRevealCount(240, 32, 4)).toBe(32);
    expect(revealPlan(240, 32, 4)[0]).toBe(32);
  });

  it("小组（总数 ≤ 一片）一帧全量，不做无谓分帧", () => {
    expect(revealPlan(10, 8, 4)).toEqual([10]);
    expect(revealPlan(0, 8, 4)).toEqual([0]);
  });

  it("计划单调不减且每帧新增恒为列数整倍数（中途无孤儿行）", () => {
    for (const cols of [1, 2, 3, 4, 5, 6]) {
      const plan = revealPlan(237, cols * 2, cols);
      let prev = cols * 2;
      for (const count of plan) {
        expect(count).toBeGreaterThanOrEqual(prev);
        if (count < 237) expect((count - prev) % cols).toBe(0);
        prev = count;
      }
      expect(plan[plan.length - 1]).toBe(237);
    }
  });

  it("nextRevealCount 封顶总数、已达总数原样返回", () => {
    expect(nextRevealCount(230, 240, 4)).toBe(240);
    expect(nextRevealCount(240, 240, 4)).toBe(240);
    expect(nextRevealCount(0, 0, 4)).toBe(0);
  });
});

describe("maxFrameCards：旧实现的一次全量必须判超（R7 回放）", () => {
  it("旧实现计划 [预览 8 → 全量 240] 单帧新增 232，远超一片上限", () => {
    const oldPlan = [240];
    expect(maxFrameCards(oldPlan, 8)).toBe(232);
    expect(maxFrameCards(oldPlan, 8)).toBeGreaterThan(progressiveChunkSize(4));
  });

  it("新计划单帧新增恒 ≤ 一片（首帧相对预览的增量也算）", () => {
    const plan = revealPlan(240, 8, 4);
    expect(maxFrameCards(plan, 8)).toBeLessThanOrEqual(progressiveChunkSize(4));
  });
});

describe("源码守卫：展开路径必须走渐进逻辑，减弱动态效果直达全量", () => {
  it("分类区引用 progressive-reveal 且不再一次全量切片", () => {
    const src = overlaySource("src/components/navigation-category-section.tsx");
    expect(src).toContain("progressive-reveal");
    expect(src).toContain("initialRevealCount");
    expect(src).toContain("nextRevealCount");
    // 旧实现的两处「expanded ? all : slice」一次全量形态不得回来
    expect(src).not.toContain("expanded || all.length <= limit ? all : all.slice(0, limit)");
  });

  it("减弱动态效果时不做分帧（prefersReducedMotion 直达全量）", () => {
    const src = overlaySource("src/components/navigation-category-section.tsx");
    expect(src).toContain("prefersReducedMotion()");
  });

  it("网格带露出进度标记，供 DOM 预算门禁与探针读数", () => {
    const src = overlaySource("src/components/navigation-category-section.tsx");
    expect(src).toContain("data-reveal-count");
    expect(src).toContain("data-reveal-total");
  });

  it("gridColumnRef 必须恒定身份（React #185，2026-12-07）：useCallback 包裹，禁止裸函数", () => {
    const src = overlaySource("src/components/navigation-category-section.tsx");
    // 裸函数每渲染新建身份，React 19 每轮都调旧回调(null)+新回调(el)，
    // 每次都 dispatch setGridEl；露出 transition 未落盘时 eager bailout 被跳过，
    // 每次 dispatch 都成同步更新，渲染循环直至 #185（本地复现回调 88 次）。
    expect(src).toContain("const gridColumnRef = useCallback((el: HTMLDivElement | null) => {");
    expect(src).not.toContain("const gridColumnRef = (el: HTMLDivElement | null) => {");
    // gridColumnRef 附近不得再以“Compiler 会 memo 化”为由删掉手写版（实测编译产物无 compiler-runtime）
    const at = src.indexOf("const gridColumnRef = useCallback");
    expect(src.slice(Math.max(0, at - 600), at)).not.toContain("故删除手写版");
  });

  it("露出 updater 无进展时返回同一引用（bail out），陈旧 targets 不得每帧产新对象", () => {
    const src = overlaySource("src/components/navigation-category-section.tsx");
    expect(src).toContain("return changed ? next : prev");
  });
});
