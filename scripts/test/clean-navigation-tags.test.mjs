/**
 * clean-navigation-tags.mjs 参数 fail-closed 守卫：
 * 未知参数/缺值/非法 --limit 必须抛错，绝不静默回落默认 navigation.json
 * （否则 `--write --file` 缺值会直接改写默认文件）。
 */
import { describe, expect, it } from "vitest";
import { parseArgs } from "../clean-navigation-tags.mjs";

describe("clean-navigation-tags parseArgs", () => {
  it("默认 dry-run、limit 25", () => {
    const args = parseArgs([]);
    expect(args.write).toBe(false);
    expect(args.dryRun).toBe(true);
    expect(args.limit).toBe(25);
    expect(args.jsonReport).toBeNull();
  });

  it("合法参数（含 --flag=value 形式）", () => {
    const args = parseArgs(["--write", "--file=/tmp/nav.json", "--limit", "0", "--no-extract-orthogonal"]);
    expect(args.write).toBe(true);
    expect(args.file).toBe("/tmp/nav.json");
    expect(args.limit).toBe(0);
    expect(args.extractOrthogonal).toBe(false);
  });

  it.each([
    ["--wriet"],
    ["--write", "--file"],
    ["--write", "--file="],
    ["--write", "--file", "--dry-run"],
    ["--json-report"],
    ["--limit"],
    ["--limit", "abc"],
    ["--limit", "-5"],
    ["--limit", "2.5"],
    ["--write=true"],
    ["positional"],
  ])("非法参数抛错: %j", (...argv) => {
    expect(() => parseArgs(argv)).toThrow();
  });

  it("--help 只置 help 标志", () => {
    expect(parseArgs(["--help"]).help).toBe(true);
  });
});
