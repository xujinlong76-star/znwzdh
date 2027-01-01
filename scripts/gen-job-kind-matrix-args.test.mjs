import { describe, expect, it } from "vitest";
import { parseGenJobKindMatrixArgs } from "./gen-job-kind-matrix-args.mjs";

/**
 * gen-job-kind-matrix 参数 fail-closed 守卫。
 * 背景：旧 `argv.includes("--check")` 无校验，拼错 --chek / --help
 * 静默写盘 docs/wiki/09-run-and-test.md 且退出 0，漂移判定未执行
 * 也被掩盖。合法形态只有无参（写回）与单个 --check（verify.mjs）。
 */
describe("parseGenJobKindMatrixArgs", () => {
  it("无参为写回生成节", () => {
    expect(parseGenJobKindMatrixArgs([])).toEqual({ check: false });
  });

  it("单个 --check 为只校验（与 verify.mjs 一致）", () => {
    expect(parseGenJobKindMatrixArgs(["--check"])).toEqual({ check: true });
  });

  it("拼错 --chek 等抛错，不再静默落入写盘", () => {
    expect(() => parseGenJobKindMatrixArgs(["--chek"])).toThrow(/未知参数/);
    expect(() => parseGenJobKindMatrixArgs(["--check=true"])).toThrow(/未知参数/);
    expect(() => parseGenJobKindMatrixArgs(["check"])).toThrow(/未知参数/);
    expect(() => parseGenJobKindMatrixArgs(["--help"])).toThrow(/未知参数/);
  });

  it("位置参数与 --check 混传抛错", () => {
    expect(() => parseGenJobKindMatrixArgs(["--check", "extra"])).toThrow(/未知参数/);
    expect(() => parseGenJobKindMatrixArgs(["extra", "--check"])).toThrow(/未知参数/);
  });

  it("重复 --check 抛错", () => {
    expect(() => parseGenJobKindMatrixArgs(["--check", "--check"])).toThrow(/重复/);
  });
});
