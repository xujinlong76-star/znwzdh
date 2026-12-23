import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  checkBaseMatch,
  normalizeBaseSha,
} from "./deploy-base-sha.mjs";

/**
 * 部署基底门禁短 SHA 归一化守卫（2026-12-24，Deploy #318 run
 * 51391771106 实错）：base_sha 入参短 SHA 4bfe8e98 与变量
 * DEPLOY_BASE_SHA 全 SHA 4bfe8e9872e6540de4f3a4114d2e88a77db0003d
 * 实为同一提交，旧内联 shell 字符串比对误阻断。归一化只放行
 * 「解析后同一提交」：异提交、非法形态、无法解析、歧义仍阻断，
 * 不放宽真门禁。
 */

const FULL_A = "4bfe8e9872e6540de4f3a4114d2e88a77db0003d";
const FULL_B = "b13b32533f92f6bca26ac548cc8cd39fff1cd115";

/** 假解析器：模拟 git rev-parse --verify <sha>^{commit} 的结果/失败。 */
function fakeResolve(map) {
  return (sha) => {
    if (Object.hasOwn(map, sha)) {
      const v = map[sha];
      if (v instanceof Error) throw v;
      return v;
    }
    throw new Error(`unknown revision ${sha}`);
  };
}

const resolveAB = fakeResolve({
  "4bfe8e9": FULL_A,
  "4bfe8e98": FULL_A,
  [FULL_A]: FULL_A,
  "b13b3253": FULL_B,
  [FULL_B]: FULL_B,
});

describe("normalizeBaseSha", () => {
  it("短 SHA（≥7 位十六进制）解析为全 SHA", () => {
    expect(normalizeBaseSha("4bfe8e98", resolveAB)).toBe(FULL_A);
    expect(normalizeBaseSha("4bfe8e9", resolveAB)).toBe(FULL_A);
  });

  it("全 SHA 原样通过，大写归一为小写", () => {
    expect(normalizeBaseSha(FULL_A, resolveAB)).toBe(FULL_A);
    expect(
      normalizeBaseSha(FULL_A.toUpperCase(), (s) =>
        resolveAB(s.toLowerCase()),
      ),
    ).toBe(FULL_A);
  });

  it("非法形态拒绝：过短、非十六进制、分支名、空值、带参数注入", () => {
    for (const bad of ["4bfe8e", "zzzzzzz", "main", "", "  ", "-rf", "4bfe8e98^{commit}", "4bfe8e98..HEAD"]) {
      expect(() => normalizeBaseSha(bad, resolveAB), bad).toThrow();
    }
  });

  it("无法解析与歧义短 SHA 拒绝（不猜测放行）", () => {
    expect(() => normalizeBaseSha("deadbee", resolveAB)).toThrow(/无法解析|unknown/);
    const ambiguous = fakeResolve({
      abcdef1: new Error("short object ID abcdef1 is ambiguous"),
    });
    expect(() => normalizeBaseSha("abcdef1", ambiguous)).toThrow(/歧义|ambiguous/);
  });

  it("解析结果不是入参前缀（剥离到别的提交）拒绝", () => {
    const peel = fakeResolve({ "4bfe8e98": FULL_B });
    expect(() => normalizeBaseSha("4bfe8e98", peel)).toThrow();
  });
});

describe("checkBaseMatch 基底门禁比对", () => {
  it("短 SHA 入参 vs 全 SHA 变量、同一提交：通过（Deploy #318 实错用例）", () => {
    expect(
      checkBaseMatch({ planBase: "4bfe8e98", varBase: FULL_A }, resolveAB),
    ).toEqual({ planBase: FULL_A, varBase: FULL_A });
  });

  it("全 SHA vs 全 SHA 同一提交通过；短 vs 短同一提交通过", () => {
    expect(
      checkBaseMatch({ planBase: FULL_A, varBase: FULL_A }, resolveAB),
    ).toEqual({ planBase: FULL_A, varBase: FULL_A });
    expect(
      checkBaseMatch({ planBase: "4bfe8e98", varBase: "4bfe8e98" }, resolveAB),
    ).toEqual({ planBase: FULL_A, varBase: FULL_A });
  });

  it("异提交阻断（短/全任一形态都不放行）", () => {
    expect(() =>
      checkBaseMatch({ planBase: "b13b3253", varBase: FULL_A }, resolveAB),
    ).toThrow(/不一致/);
    expect(() =>
      checkBaseMatch({ planBase: FULL_B, varBase: FULL_A }, resolveAB),
    ).toThrow(/不一致/);
  });

  it("变量未设/为空、入参非法或无法解析：阻断", () => {
    expect(() =>
      checkBaseMatch({ planBase: "4bfe8e98", varBase: "" }, resolveAB),
    ).toThrow();
    expect(() =>
      checkBaseMatch({ planBase: "main", varBase: FULL_A }, resolveAB),
    ).toThrow();
    expect(() =>
      checkBaseMatch({ planBase: "deadbee", varBase: FULL_A }, resolveAB),
    ).toThrow();
  });
});

describe("真实 git 解析（本仓库 HEAD）", () => {
  it("HEAD 短 SHA 经默认解析器归一为 HEAD 全 SHA", () => {
    const head = execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim();
    expect(normalizeBaseSha(head.slice(0, 8))).toBe(head);
    expect(normalizeBaseSha(head)).toBe(head);
    expect(
      checkBaseMatch({ planBase: head.slice(0, 8), varBase: head }),
    ).toEqual({ planBase: head, varBase: head });
  });
});

describe("deploy.yml 接线守卫", () => {
  const yml = readFileSync(
    new URL("../.github/workflows/deploy.yml", import.meta.url),
    "utf8",
  );

  it("plan 判定 base 后归一化为全 SHA 再输出（下游 manifest/现网比对同为全 SHA）", () => {
    expect(yml).toContain("deploy-base-sha.mjs --normalize");
  });

  it("基底门禁走脚本 --check 比对，不再裸字符串比对 PLAN_BASE/VAR_BASE", () => {
    expect(yml).toContain("deploy-base-sha.mjs --check");
    expect(yml).not.toContain('[ "$PLAN_BASE" != "$VAR_BASE" ]');
  });

  it("deploy job 先 checkout（全历史）再跑基底门禁，门禁才有仓库可解析短 SHA", () => {
    const deployJob = yml.slice(yml.indexOf("\n  deploy:"));
    const checkoutAt = deployJob.indexOf("actions/checkout@");
    const gateAt = deployJob.indexOf("基底与分支门禁");
    expect(checkoutAt).toBeGreaterThan(-1);
    expect(gateAt).toBeGreaterThan(checkoutAt);
    expect(deployJob.slice(checkoutAt, gateAt)).toContain("fetch-depth: 0");
  });
});
