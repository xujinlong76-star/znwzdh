import { describe, expect, it } from "vitest";
import { parseSelfHealingArgs } from "./self-healing-agent-args.mjs";

/**
 * self-healing-agent 参数 fail-closed 守卫。
 * 背景：旧 parseArgs 无 else 分支，未知参数静默忽略——拼错 --dryrun
 * 会落入 Live 模式直接 UPDATE data/navhub.db；--batch=abc 静默回落 20。
 * 以下用例锁定：任何拼错/重复/非法值都抛错，绝不回落写库模式。
 */
describe("parseSelfHealingArgs", () => {
  it("无参为默认 Live 参数（与 package.json site:heal 一致）", () => {
    expect(parseSelfHealingArgs([])).toEqual({
      batch: 20,
      dryRun: false,
      timeoutMs: 5000,
    });
  });

  it("--dry-run 只读试跑（与 site:heal:check 一致）", () => {
    expect(parseSelfHealingArgs(["--dry-run"]).dryRun).toBe(true);
  });

  it("--batch=N / --timeout=N 正整数生效", () => {
    expect(
      parseSelfHealingArgs(["--batch=5", "--timeout=9000", "--dry-run"]),
    ).toEqual({ batch: 5, dryRun: true, timeoutMs: 9000 });
  });

  it("拼错 --dryrun 抛错，不再静默落入 Live 写库", () => {
    expect(() => parseSelfHealingArgs(["--dryrun"])).toThrow(/未知参数/);
    expect(() => parseSelfHealingArgs(["--dry-run=true"])).toThrow(
      /不接受值/,
    );
  });

  it("非法数值抛错，不再静默回落默认", () => {
    expect(() => parseSelfHealingArgs(["--batch=abc"])).toThrow(/正整数/);
    expect(() => parseSelfHealingArgs(["--batch=-5"])).toThrow(/正整数/);
    expect(() => parseSelfHealingArgs(["--batch=0"])).toThrow(/正整数/);
    expect(() => parseSelfHealingArgs(["--batch"])).toThrow(/正整数/);
    expect(() => parseSelfHealingArgs(["--timeout=1.5"])).toThrow(/正整数/);
  });

  it("重复参数抛错", () => {
    expect(() =>
      parseSelfHealingArgs(["--batch=1", "--batch=2"]),
    ).toThrow(/重复/);
    expect(() =>
      parseSelfHealingArgs(["--dry-run", "--dry-run"]),
    ).toThrow(/重复/);
  });
});
