import { describe, expect, it } from "vitest";
import { parseNormalizeTagsArgs } from "./normalize-tags.mjs";

/**
 * normalize-tags 参数 fail-closed 守卫。
 * 背景：旧 parseArgs 无 else 分支，未知参数静默忽略、--db=<path> 等号形式
 * 不识别、--db 缺值回落默认库 data/navhub.db；--apply 时会对默认库执行
 * 标签合并/删除。以下用例锁定：任何拼错/缺值/互斥都抛错，绝不回落默认库。
 */
describe("parseNormalizeTagsArgs", () => {
  it("默认 dry-run + 默认库", () => {
    const args = parseNormalizeTagsArgs([], "/repo");
    expect(args.apply).toBe(false);
    expect(args.dryRun).toBe(true);
    expect(args.check).toBe(false);
    expect(args.db.endsWith("data/navhub.db")).toBe(true);
    expect(args.top).toBe(30);
  });

  it("--db 空格形式与等号形式都指向指定库", () => {
    expect(parseNormalizeTagsArgs(["--apply", "--db", "/tmp/copy.db"], "/repo").db)
      .toBe("/tmp/copy.db");
    expect(parseNormalizeTagsArgs(["--apply", "--db=/tmp/copy.db"], "/repo").db)
      .toBe("/tmp/copy.db");
    expect(parseNormalizeTagsArgs(["--db", "rel.db"], "/repo").db).toBe("/repo/rel.db");
  });

  it("--db 缺值抛错，不回落默认库", () => {
    expect(() => parseNormalizeTagsArgs(["--apply", "--db"], "/repo")).toThrow(/--db 缺少值/);
    expect(() => parseNormalizeTagsArgs(["--apply", "--db="], "/repo")).toThrow(/--db 缺少值/);
    expect(() => parseNormalizeTagsArgs(["--db", "--apply"], "/repo")).toThrow(/--db 缺少值/);
  });

  it("未知参数抛错（拼错 --chek 不再静默落入写盘模式）", () => {
    expect(() => parseNormalizeTagsArgs(["--chek"], "/repo")).toThrow(/未知参数/);
    expect(() => parseNormalizeTagsArgs(["--apply", "--force"], "/repo")).toThrow(/未知参数/);
    expect(() => parseNormalizeTagsArgs(["extra"], "/repo")).toThrow(/未知参数/);
  });

  it("模式互斥：--apply --check 抛错，不再假报 APPLY 实走 check", () => {
    expect(() => parseNormalizeTagsArgs(["--apply", "--check"], "/repo")).toThrow(/模式互斥/);
    expect(() => parseNormalizeTagsArgs(["--dry-run", "--apply"], "/repo")).toThrow(/模式互斥/);
  });

  it("--top 须为正整数，非法值不回落 30", () => {
    expect(parseNormalizeTagsArgs(["--top", "5"], "/repo").top).toBe(5);
    expect(parseNormalizeTagsArgs(["--top=5"], "/repo").top).toBe(5);
    for (const bad of ["abc", "0", "-1", "1.5", "1e3", ""]) {
      expect(() => parseNormalizeTagsArgs([`--top=${bad}`], "/repo")).toThrow(/--top/);
    }
    expect(() => parseNormalizeTagsArgs(["--top"], "/repo")).toThrow(/--top 缺少值/);
  });

  it("--json-report 等号形式与缺值", () => {
    expect(parseNormalizeTagsArgs(["--json-report=/tmp/r.json"], "/repo").jsonReport)
      .toBe("/tmp/r.json");
    expect(() => parseNormalizeTagsArgs(["--json-report"], "/repo"))
      .toThrow(/--json-report 缺少值/);
  });

  it("重复参数与带值模式参数抛错", () => {
    expect(() => parseNormalizeTagsArgs(["--db", "/a.db", "--db=/b.db"], "/repo"))
      .toThrow(/参数重复/);
    expect(() => parseNormalizeTagsArgs(["--apply=true"], "/repo")).toThrow(/不接受值/);
  });

  it("--help 只置标志不退出进程", () => {
    expect(parseNormalizeTagsArgs(["--help"], "/repo").help).toBe(true);
  });
});
