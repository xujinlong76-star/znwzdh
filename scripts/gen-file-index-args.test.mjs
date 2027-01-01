import { describe, expect, it } from "vitest";
import { parseGenFileIndexArgs } from "./gen-file-index-args.mjs";

/**
 * gen-file-index 参数 fail-closed 守卫。
 * 背景：旧 `argv.includes("--check")` 无校验，拼错 --chek 静默写盘
 * docs/CODEBASE_FILE_INDEX.md 且退出 0，漂移判定未执行也被掩盖。
 * 合法形态只有无参（regen workflow）与单个 --check（verify/CI/release-check）。
 */
describe("parseGenFileIndexArgs", () => {
  it("无参为重新生成（与 regen-generated-docs.yml 一致）", () => {
    expect(parseGenFileIndexArgs([])).toEqual({ check: false });
  });

  it("单个 --check 为只校验（与 verify/CI/release-check 一致）", () => {
    expect(parseGenFileIndexArgs(["--check"])).toEqual({ check: true });
  });

  it("拼错 --chek 抛错，不再静默落入写盘", () => {
    expect(() => parseGenFileIndexArgs(["--chek"])).toThrow(/未知参数/);
    expect(() => parseGenFileIndexArgs(["--check=true"])).toThrow(/未知参数/);
    expect(() => parseGenFileIndexArgs(["check"])).toThrow(/未知参数/);
  });

  it("位置参数与 --check 混传抛错", () => {
    expect(() => parseGenFileIndexArgs(["--check", "extra"])).toThrow(/未知参数/);
    expect(() => parseGenFileIndexArgs(["extra", "--check"])).toThrow(/未知参数/);
  });

  it("重复 --check 抛错", () => {
    expect(() => parseGenFileIndexArgs(["--check", "--check"])).toThrow(/重复/);
  });
});
