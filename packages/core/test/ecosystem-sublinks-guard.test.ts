/**
 * 子站入库校验器守卫（线 5575 接线，规格 5528 §3 / 备稿 5536）。
 *
 * 先红设计（R7）：fixture T-01–T-15 绑定真实旧错结构（2665/2827/2888/2966/
 * 2973/2990/3549/3679/3684/2292，脱敏不改结构），断言校验器 exit=1 且命中
 * 期望码——守卫先在真实旧错上证红；T-16 为字段齐全正例，断言 exit=0 转绿。
 * 守卫断言只可按新行为改写并在注释写明原因，绝不删除（R7/R13）。
 *
 * 注意：校验器全绿 ≠ 可入库。platform-store 族与 2827/3549/3679/3684 整批
 * 仍 INCONCLUSIVE 禁入库（5528 §4），验活/图标/规格点选门齐备才可上卡。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { validateSublinks } from "../src/sublinks-validator.ts";
import type { SublinksValidatorInput } from "../src/sublinks-validator.ts";

const EXPECT: Record<string, string[]> = {
  "T-01": ["C-01"],
  "T-02": ["C-02"],
  "T-03": ["C-03"],
  "T-04": ["C-04"],
  "T-05": ["C-06"],
  "T-06": ["C-07"],
  "T-07": ["C-07"],
  "T-08": ["C-08"],
  "T-09": ["C-10"],
  "T-10": ["C-18"],
  "T-11": ["C-20"],
  "T-12": ["C-13"],
  "T-13": ["C-17"],
  "T-14": ["C-05", "C-07"],
  "T-15": ["ISO"],
  "T-16": [],
};

function loadFixture(name: string): SublinksValidatorInput {
  return JSON.parse(
    readFileSync(new URL(`./fixtures/sublinks/${name}.json`, import.meta.url), "utf8"),
  ) as SublinksValidatorInput;
}

describe("sublinks validator guard (5528 §3 T-01–T-16)", () => {
  for (const [name, codes] of Object.entries(EXPECT)) {
    if (codes.length === 0) {
      it(`${name} 正例转绿 exit=0`, () => {
        const result = validateSublinks(loadFixture(name));
        expect(result.fails).toEqual([]);
        expect(result.exit).toBe(0);
      });
    } else {
      it(`${name} 真实旧错先红 exit=1 命中 ${codes.join("/")}`, () => {
        const result = validateSublinks(loadFixture(name));
        expect(result.exit).toBe(1);
        const got = new Set(result.fails.map((f) => f.code));
        for (const code of codes) expect(got.has(code)).toBe(true);
      });
    }
  }

  it("输入格式错 exit=2（不冒充通过）", () => {
    const result = validateSublinks({} as SublinksValidatorInput);
    expect(result.exit).toBe(2);
  });
});
