/**
 * sync-core-mirrors 参数 fail-closed 单测。
 *
 * 钉住三类假成功：未知参数（--chek 拼错）落入写盘模式、
 * --check 与 --list 同给时校验被 list 抢先跳过、重复参数被 Set 吞掉。
 */
import { describe, expect, it } from "vitest";
import { parseSyncCoreMirrorsArgs } from "./lib/sync-core-mirrors-args.mjs";

describe("parseSyncCoreMirrorsArgs", () => {
  it("无参数为写盘模式", () => {
    expect(parseSyncCoreMirrorsArgs([])).toEqual({ mode: "write" });
  });

  it("--check / --list 各自成模式", () => {
    expect(parseSyncCoreMirrorsArgs(["--check"])).toEqual({ mode: "check" });
    expect(parseSyncCoreMirrorsArgs(["--list"])).toEqual({ mode: "list" });
  });

  it("未知参数抛错，不落入写盘模式（--chek 拼错形态）", () => {
    expect(() => parseSyncCoreMirrorsArgs(["--chek"])).toThrow("未知参数");
    expect(() => parseSyncCoreMirrorsArgs(["check"])).toThrow("未知参数");
    expect(() => parseSyncCoreMirrorsArgs(["--check=true"])).toThrow(
      "未知参数"
    );
  });

  it("--check 与 --list 同给抛错，校验不被 list 抢先跳过", () => {
    expect(() => parseSyncCoreMirrorsArgs(["--check", "--list"])).toThrow(
      "不能同时使用"
    );
    expect(() => parseSyncCoreMirrorsArgs(["--list", "--check"])).toThrow(
      "不能同时使用"
    );
  });

  it("重复参数抛错，不被 Set 静默吞掉", () => {
    expect(() => parseSyncCoreMirrorsArgs(["--check", "--check"])).toThrow(
      "参数重复"
    );
  });
});
