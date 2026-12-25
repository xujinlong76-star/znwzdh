/**
 * 分面组合爆炸守卫（W887 → W899）：
 *
 * 背景：W887 复核旧树 `clampFacetFilter` 无键白名单，20 键 × 200 值 × 100 字符
 * （≈412KB/请求）可全部进入 `filterSiteIdsByFacets` / `siteIdsWithFacets`，
 * 放大成 20 条并发分面 SQL、4020 个绑定参数（100 并发 = 402,000 参数）。
 *
 * main 已由「分面爬取防御小步 5」落地从 CONTROLLED_FACETS 单一源派生的
 * 查询白名单 + 预算先于白名单（见 facet-filter.test.ts）。本守卫把「机器人
 * 组合爆炸不得穿透」与「7 个受控键（含 access/feature）兼容」钉成回归契约，
 * 防止后续放宽预算或误删白名单时悄悄退化。
 */
import { describe, expect, it } from "vitest";
import {
  CONTROLLED_FACETS,
  FACET_MAX_JSON_LENGTH,
  FACET_MAX_KEYS,
  FACET_MAX_KEY_LENGTH,
  FACET_MAX_VALUE_LENGTH,
  FACET_MAX_VALUES_PER_KEY,
  clampFacetFilter,
} from "../src/facets.ts";

/** 20 键 × 200 个互异 100 字符值：预算内最坏机器人组合（≈412KB）。 */
function worstCaseCombination(): Record<string, string[]> {
  const values = Array.from({ length: FACET_MAX_VALUES_PER_KEY }, (_, j) =>
    "a".repeat(90) + String(j).padStart(10, "0"),
  );
  return Object.fromEntries(
    Array.from({ length: FACET_MAX_KEYS }, (_, i) => [`bot_axis_${i}`, values]),
  );
}

describe("分面组合爆炸守卫：预算先于白名单", () => {
  it("20×200 最坏组合（对象形态，预算内）被白名单整体折叠为空，不进入检索", () => {
    const result = clampFacetFilter(worstCaseCombination());
    expect(result.error).toBeUndefined();
    expect(result.facets).toEqual({});
  });

  it("20×200 最坏组合（JSON 字符串形态，≈412KB < 500KB）同样折叠为空", () => {
    const json = JSON.stringify(worstCaseCombination());
    expect(json.length).toBeLessThan(FACET_MAX_JSON_LENGTH);
    expect(json.length).toBeGreaterThan(400_000);
    const result = clampFacetFilter(json);
    expect(result.error).toBeUndefined();
    expect(result.facets).toEqual({});
  });

  it("21 键 / 201 值 / 超长键 / 超长值在白名单丢弃之前一律 400 级 error", () => {
    const tooManyKeys = Object.fromEntries(
      Array.from({ length: FACET_MAX_KEYS + 1 }, (_, i) => [`bot_${i}`, ["x"]]),
    );
    expect(clampFacetFilter(tooManyKeys).error).toContain(String(FACET_MAX_KEYS));
    expect(clampFacetFilter({ pricing: ["x".repeat(FACET_MAX_VALUE_LENGTH + 1)] }).error).toContain(
      String(FACET_MAX_VALUE_LENGTH),
    );
    expect(clampFacetFilter({ ["k".repeat(FACET_MAX_KEY_LENGTH + 1)]: ["x"] }).error).toContain(
      String(FACET_MAX_KEY_LENGTH),
    );
  });
});

describe("分面组合爆炸守卫：公开检索白名单阻断任意轴", () => {
  it("预算内 20 个恶意轴（含原型名 own 键）折叠为空过滤，不污染 Object.prototype", () => {
    const payload: Record<string, string[]> = {};
    for (let i = 0; i < FACET_MAX_KEYS - 2; i++) payload[`bot_axis_${i}`] = [`v${i}`];
    payload.constructor = ["polluted"];
    // 普通赋值 __proto__ 只触发原型 setter，需 defineProperty 才能构造 own 键
    Object.defineProperty(payload, "__proto__", {
      value: ["polluted"], enumerable: true, writable: true, configurable: true,
    });
    const result = clampFacetFilter(payload);
    expect(result.error).toBeUndefined();
    expect(result.facets).toEqual({});
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("单键 200 个捏造值折叠为空过滤，不放大成绑定参数", () => {
    const values = Array.from({ length: FACET_MAX_VALUES_PER_KEY }, (_, i) => `forged_${i}`);
    expect(clampFacetFilter({ pricing: values }).facets).toEqual({});
    expect(clampFacetFilter('{"pricing":["forged_0","forged_1"]}').facets).toEqual({});
  });

  it("合法受控键混捏造值：仅保留受控值，有效值总数远小于请求值数", () => {
    const forged = Array.from({ length: FACET_MAX_VALUES_PER_KEY - 1 }, (_, i) => `forged_${i}`);
    const result = clampFacetFilter({ pricing: ["free", ...forged], bot_axis: ["x"] });
    expect(result.error).toBeUndefined();
    expect(result.facets).toEqual({ pricing: ["free"] });
    expect(Object.values(result.facets ?? {}).reduce((n, list) => n + list.length, 0)).toBe(1);
  });

  it("白名单有效值上界封闭：由 CONTROLLED_FACETS 派生，不随请求规模增长", () => {
    const maxControlledValues = CONTROLLED_FACETS.reduce(
      (sum, def) => sum + def.options.length + 2 /* __missing + unknown */,
      0,
    );
    expect(CONTROLLED_FACETS.map((d) => d.key)).toEqual([
      "pricing", "platform", "form", "language", "scene", "feature", "access",
    ]);
    // 7 轴受控值合计（含各轴未标注桶 + scene 历史 watch-drama）远小于 20×200=4000：
    expect(maxControlledValues + 1).toBeLessThan(60);
  });

  it("allowUncontrolled 不默认开启：只有显式传入才透出动态轴", () => {
    const uncontrolled = { custom_axis: ["anything"] };
    expect(clampFacetFilter(uncontrolled).facets).toEqual({});
    expect(clampFacetFilter(uncontrolled, { allowUncontrolled: true }).facets).toEqual(uncontrolled);
  });
});
