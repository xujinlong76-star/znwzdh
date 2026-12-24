/**
 * 场景展示元数据守卫（2026-12-03 场景包增强）。
 *
 * 索引页的分类 Tab、成本/门槛标签、默认排序，以及详情页的每步贴士，全部依赖
 * 中枢 SCENE_META。这里锁四件事：
 *  1. 每个场景都有元数据——新增场景忘了登记，页面会掉进「生活娱乐」兜底，这里直接红；
 *  2. 元数据的取值在枚举内（拼错 "a1" 这种不会静默通过类型断言）；
 *  3. stepTips 要么不写，要么与 steps 一一对齐（错位会把贴士挂到别的步骤上）；
 *  4. 反向不留孤儿：SCENE_META 不许出现 SCENE_PACKS 里不存在的 id。
 */
import { describe, expect, it } from "vitest";

import { SCENE_GROUPS, SCENE_META, SCENE_PACKS, sceneMetaOf } from "../src/ai-finder.ts";

const GROUPS = ["ai", "office", "media", "study", "life"] as const;
const COSTS = ["free", "mixed", "paid"] as const;
const LEVELS = ["starter", "quick", "pro"] as const;

describe("场景展示元数据", () => {
  it("每个场景都登记了分类/成本/门槛/权重", () => {
    for (const pack of SCENE_PACKS) {
      const meta = SCENE_META[pack.id];
      expect(meta, `场景 ${pack.id} 缺少 SCENE_META`).toBeTruthy();
      expect(GROUPS).toContain(meta.group);
      expect(COSTS).toContain(meta.cost);
      expect(LEVELS).toContain(meta.level);
      expect(Number.isFinite(meta.weight)).toBe(true);
    }
  });

  it("SCENE_META 里没有不存在的场景 id（防止改名/删场景后留孤儿）", () => {
    const ids = new Set(SCENE_PACKS.map((p) => p.id));
    for (const id of Object.keys(SCENE_META)) {
      expect(ids.has(id), `SCENE_META 多了不存在的场景：${id}`).toBe(true);
    }
  });

  it("stepTips 与步骤数对齐（错位会把贴士挂到别的步骤上）", () => {
    for (const pack of SCENE_PACKS) {
      const tips = SCENE_META[pack.id]?.stepTips;
      if (!tips) continue;
      expect(tips.length, `场景 ${pack.id} 的 stepTips 长度与 steps 不一致`).toBe(pack.steps.length);
    }
  });

  it("每个分类 Tab 至少有一个场景（空 Tab 会被用户当成坏页面）", () => {
    for (const group of SCENE_GROUPS) {
      const n = SCENE_PACKS.filter((p) => sceneMetaOf(p.id).group === group.id).length;
      expect(n, `分类「${group.title}」下没有场景`).toBeGreaterThan(0);
    }
  });

  it("轻教程实验场景每步都有贴士（轮次5：做 PPT/做表格/做简历）", () => {
    for (const id of ["make-ppt", "data-sheets", "make-resume"]) {
      const pack = SCENE_PACKS.find((p) => p.id === id);
      const tips = SCENE_META[id]?.stepTips;
      expect(pack, `场景 ${id} 不存在`).toBeTruthy();
      expect(tips?.length, `场景 ${id} 的 stepTips 长度与 steps 不一致`).toBe(pack!.steps.length);
      for (const tip of tips ?? []) {
        expect(tip?.trim().length, `场景 ${id} 有空贴士`).toBeGreaterThan(0);
      }
    }
  });

  it("未登记的 id 走中性兜底，不抛错", () => {
    const meta = sceneMetaOf("not-a-scene");
    expect(meta.group).toBe("life");
    expect(meta.weight).toBe(0);
  });
});
