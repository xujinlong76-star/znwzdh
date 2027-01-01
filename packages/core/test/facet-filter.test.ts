/**
 * `clampFacetFilter`：分面条件的唯一预算实现（HTTP 与 MCP 共用）。
 *
 * 此前这条预算有三份不一致的副本：/api/sites 20 键 / 200 值、/api/search
 * 16 键 / 16 值 / 64 字符、MCP 无预算。后果是同一份条件在两个端点一过一拒，
 * 而机器面可以绕过全部限制直接把任意大的条件送进 `IN (...)` 查询。
 *
 * 这里钉的是纯函数语义（归一化、拒收、边界值），端点行为在
 * apps/api/test/facets-input-budget.test.ts 与 packages/mcp/test/tool-contract.test.ts。
 */
import { describe, expect, it } from "vitest";
import {
  clampFacetFilter,
  CONTROLLED_FACETS,
  FACET_MAX_JSON_LENGTH,
  FACET_MAX_KEYS,
  FACET_MAX_KEY_LENGTH,
  FACET_MAX_VALUES_PER_KEY,
  FACET_MAX_VALUE_LENGTH,
} from "../src/facets.ts";

describe("clampFacetFilter：归一化", () => {
  it("未传 / 空串 / 纯空白 = 不过滤，不报错", () => {
    for (const input of [undefined, null, "", "   "]) {
      const result = clampFacetFilter(input);
      expect(result.error, String(input)).toBeUndefined();
      expect(result.facets, String(input)).toBeUndefined();
    }
  });

  it("空对象 = 不过滤（store 对 {} 跳过 facets 查询）", () => {
    expect(clampFacetFilter({})).toEqual({ facets: {} });
    expect(clampFacetFilter("{}")).toEqual({ facets: {} });
  });

  it("键与值 trim + 小写 + 去重，空键忽略", () => {
    const result = clampFacetFilter({ " Pricing ": [" FREE ", "free", "Freemium"] });
    expect(result.error).toBeUndefined();
    expect(result.facets).toEqual({ pricing: ["free", "freemium"] });
  });

  it("逗号分隔字符串按 query string 习惯拆开", () => {
    expect(clampFacetFilter({ pricing: "free, freemium" }).facets).toEqual({
      pricing: ["free", "freemium"],
    });
    expect(clampFacetFilter('{"pricing":"free,freemium"}').facets).toEqual({
      pricing: ["free", "freemium"],
    });
  });

  it("接受纯量数字（转字符串后过白名单：非受控轴丢弃、不报错）", () => {
    // 小步 5 前 year 原样透传；数字形态仍被接受（不回类型错误），
    // 但 year 不是受控轴，白名单丢弃后折叠为不过滤。
    const result = clampFacetFilter({ year: [2026, 2025] });
    expect(result.error).toBeUndefined();
    expect(result.facets).toEqual({});
  });

  it("接受整段 JSON 字符串（GET query 的可移植写法）", () => {
    expect(clampFacetFilter('{"pricing":["free"],"platform":["web"]}').facets).toEqual({
      pricing: ["free"],
      platform: ["web"],
    });
  });
});

describe("clampFacetFilter：拒收（error 非空 ⇒ 调用方回 400 / 工具错误）", () => {
  it("非法 JSON 字符串", () => {
    for (const bad of ["{pricing:", "{pricing:['free']}", "not-json"]) {
      expect(clampFacetFilter(bad).error, bad).toContain("JSON");
    }
  });

  it("JSON 字面量不是对象（数组 / 数字 / 字符串 / null）", () => {
    for (const bad of ["[]", "123", '"free"', "null", [[["free"]]]]) {
      expect(clampFacetFilter(bad).error, JSON.stringify(bad)).toBeTruthy();
    }
  });

  it("键数超过预算", () => {
    const tooMany: Record<string, string[]> = {};
    for (let i = 0; i <= FACET_MAX_KEYS; i++) tooMany[`k${i}`] = ["v"];
    expect(clampFacetFilter(tooMany).error).toContain(String(FACET_MAX_KEYS));
    // 边界值本身合法
    const exact: Record<string, string[]> = {};
    for (let i = 0; i < FACET_MAX_KEYS; i++) exact[`k${i}`] = ["v"];
    expect(clampFacetFilter(exact).error).toBeUndefined();
    // 边界内不报错；k0..k19 非受控轴，白名单全丢弃（小步 5 前透传 20 键）
    expect(clampFacetFilter(exact).facets).toEqual({});
  });

  it("键名长度超过预算", () => {
    // 50 字符键预算内不报错（非受控轴随后被白名单丢弃）；51 字符仍回预算错误
    expect(clampFacetFilter({ ["k".repeat(FACET_MAX_KEY_LENGTH)]: ["v"] }).error).toBeUndefined();
    expect(clampFacetFilter({ ["k".repeat(FACET_MAX_KEY_LENGTH + 1)]: ["v"] }).error).toContain(
      String(FACET_MAX_KEY_LENGTH),
    );
  });

  it("单键值数超过预算（去重前计数）", () => {
    const values = Array.from({ length: FACET_MAX_VALUES_PER_KEY }, (_, i) => `v${i}`);
    // 200 值预算内不报错（非受控值随后被白名单丢弃）；201 值仍回预算错误
    expect(clampFacetFilter({ pricing: values }).error).toBeUndefined();
    expect(clampFacetFilter({ pricing: values }).facets).toEqual({});
    expect(clampFacetFilter({ pricing: [...values, "v0"] }).error).toContain(
      String(FACET_MAX_VALUES_PER_KEY),
    );
  });

  it("取值长度超过预算", () => {
    // 100 字符值预算内不报错（非受控值随后被白名单丢弃）；101 字符仍回预算错误
    expect(clampFacetFilter({ pricing: ["v".repeat(FACET_MAX_VALUE_LENGTH)] }).error).toBeUndefined();
    expect(clampFacetFilter({ pricing: ["v".repeat(FACET_MAX_VALUE_LENGTH + 1)] }).error).toContain(
      String(FACET_MAX_VALUE_LENGTH),
    );
  });

  it("JSON 字符串的整体长度上限只拦病态大小：合法满预算内容必须放行", () => {
    // 20 键 × 200 值 × 100 字符 ≈ 413KB —— 每一维都在预算内，
    // 字符串形态不能因为「整段太长」把它拒掉（否则又是一种形态歧视）。
    const full: Record<string, string[]> = {};
    for (let k = 0; k < FACET_MAX_KEYS; k++) {
      full[`k${k}`] = Array.from({ length: FACET_MAX_VALUES_PER_KEY }, (_, i) =>
        String(i).padStart(3, "0") + "v".repeat(FACET_MAX_VALUE_LENGTH - 3),
      );
    }
    const json = JSON.stringify(full);
    expect(json.length).toBeGreaterThan(400_000);
    const result = clampFacetFilter(json);
    expect(result.error).toBeUndefined();
    // 满预算内容不因整段长度被拒（本用例的判据）；k0..k19 非受控轴，
    // 白名单全丢弃（小步 5 前透传 20 键 × 200 值）
    expect(result.facets).toEqual({});

    const huge = "x".repeat(FACET_MAX_JSON_LENGTH + 1);
    expect(clampFacetFilter(huge).error).toContain(String(FACET_MAX_JSON_LENGTH));
  });

  it("某键取值全为空串 = 明确报错，不静默折叠成「没有过滤」", () => {
    // 这是修复前的真实缺陷：客户端以为在筛选，实际拿到未过滤的全量。
    for (const bad of [[""], ["  ", ""], ""]) {
      expect(clampFacetFilter({ pricing: bad }).error, JSON.stringify(bad)).toContain("pricing");
    }
  });

  it("非纯量取值（对象 / 数组 / null / 布尔）明确报错", () => {
    for (const bad of [null, { a: 1 }, ["free"], true]) {
      const result = clampFacetFilter({ pricing: [bad] });
      expect(result.error, JSON.stringify(bad)).toContain("pricing");
      expect(result.facets).toBeUndefined();
    }
  });
});

describe("clampFacetFilter：受控词表白名单（分面爬取防御小步 5，API 侧）", () => {
  it("未知轴 / 未知值 / 串轴值丢弃，合法受控组合原样保留", () => {
    const result = clampFacetFilter({
      xxx: ["yyy"],
      pricing: ["free", "not_a_price", "web"],
      platform: ["web", "carrier_pigeon"],
      scene: ["watch-drama", "dev"],
    });
    expect(result.error).toBeUndefined();
    expect(result.facets).toEqual({
      pricing: ["free"],
      platform: ["web"],
      scene: ["watch-drama", "dev"],
    });
  });

  it("全捏造条件折叠为空过滤（不报错、不进检索），JSON 字符串形态同口径", () => {
    expect(clampFacetFilter({ xxx: ["yyy"], pricing: ["nope"] })).toEqual({ facets: {} });
    expect(clampFacetFilter('{"xxx":["yyy"]}')).toEqual({ facets: {} });
  });

  it("7 轴受控全量值 + 各轴未标注桶 __missing/unknown 全部保留（单一源 CONTROLLED_FACETS）", () => {
    const input: Record<string, string[]> = {};
    const expected: Record<string, string[]> = {};
    for (const def of CONTROLLED_FACETS) {
      const values = def.options.map((o) => o.value);
      input[def.key] = [...values, "__missing"];
      expected[def.key] = [...new Set([...values, "__missing", "unknown"])];
      if (!values.includes("unknown")) input[def.key].push("unknown");
    }
    expect(clampFacetFilter(input).facets).toEqual(expected);
  });

  it("历史映射与小步 3 同口径：lang→language（与 language 合并去重）、scene efficiency→productivity，串轴不映射", () => {
    expect(
      clampFacetFilter({ lang: ["zh"], language: ["en", "zh"], scene: ["efficiency", "dev"] }).facets,
    ).toEqual({ language: ["zh", "en"], scene: ["productivity", "dev"] });
    // efficiency 只认 scene 轴、lang 的未知值仍丢弃
    expect(clampFacetFilter({ pricing: ["efficiency"], lang: ["klingon"] }).facets).toEqual({});
  });

  it("预算先于白名单：未知轴/值超预算仍报错，不因会被丢弃而放行放大输入", () => {
    const tooMany: Record<string, string[]> = {};
    for (let i = 0; i <= FACET_MAX_KEYS; i++) tooMany[`k${i}`] = ["v"];
    expect(clampFacetFilter(tooMany).error).toContain(String(FACET_MAX_KEYS));
    const values = Array.from({ length: FACET_MAX_VALUES_PER_KEY + 1 }, (_, i) => `v${i}`);
    expect(clampFacetFilter({ pricing: values }).error).toContain(String(FACET_MAX_VALUES_PER_KEY));
    expect(
      clampFacetFilter({ xxx: ["v".repeat(FACET_MAX_VALUE_LENGTH + 1)] }).error,
    ).toContain(String(FACET_MAX_VALUE_LENGTH));
  });

  it("allowUncontrolled（管理台治理入口）：动态轴/非受控值/旧轴名原样保留，只过预算", () => {
    const result = clampFacetFilter(
      { custom_axis: ["anything"], pricing: ["not_a_price"], lang: ["zh"] },
      { allowUncontrolled: true },
    );
    expect(result.error).toBeUndefined();
    expect(result.facets).toEqual({
      custom_axis: ["anything"],
      pricing: ["not_a_price"],
      lang: ["zh"],
    });
  });

  it("allowUncontrolled 同轴大小写/空白变体合并去重保序，lang/language 仍分开", () => {
    const result = clampFacetFilter(
      { Pricing: ["free", "paid"], " pricing ": ["paid", "trial"], lang: ["zh"], language: ["en"] },
      { allowUncontrolled: true },
    );
    expect(result.error).toBeUndefined();
    expect(result.facets).toEqual({ pricing: ["free", "paid", "trial"], lang: ["zh"], language: ["en"] });
    expect(
      clampFacetFilter({ Custom_Axis: ["a"], custom_axis: ["b"] }, { allowUncontrolled: true }).facets,
    ).toEqual({ custom_axis: ["a", "b"] });
  });

  it("allowUncontrolled 原型名轴不抛错、不污染原型，同轴变体合并", () => {
    const input = JSON.parse(
      '{"__proto__":["a"],"__PROTO__":["b"],"constructor":["c"],"Constructor":["d"]}',
    ) as Record<string, string[]>;
    const result = clampFacetFilter(input, { allowUncontrolled: true });
    expect(result.error).toBeUndefined();
    expect(Object.hasOwn(result.facets ?? {}, "__proto__")).toBe(true);
    expect(result.facets?.["__proto__"]).toEqual(["a", "b"]);
    expect(result.facets?.["constructor"]).toEqual(["c", "d"]);
    expect(({} as Record<string, unknown>)["a"]).toBeUndefined();
  });

  it("allowUncontrolled 同轴 raw 累计预算：拆分变体不能绕过 200 上限", () => {
    const mk = (n: number, p: string) => Array.from({ length: n }, (_, i) => `${p}${i}`);
    expect(
      clampFacetFilter({ Pricing: mk(101, "a"), pricing: mk(100, "b") }, { allowUncontrolled: true }).error,
    ).toContain(String(FACET_MAX_VALUES_PER_KEY));
    const ok = clampFacetFilter(
      { Pricing: mk(100, "a"), pricing: mk(100, "b") },
      { allowUncontrolled: true },
    );
    expect(ok.error).toBeUndefined();
    expect(ok.facets?.["pricing"]).toHaveLength(FACET_MAX_VALUES_PER_KEY);
    // raw 口径：含重复也计数，与单键去重前计数一致
    expect(
      clampFacetFilter(
        { Pricing: Array.from({ length: 150 }, () => "free"), pricing: mk(51, "b") },
        { allowUncontrolled: true },
      ).error,
    ).toContain(String(FACET_MAX_VALUES_PER_KEY));
  });
});
