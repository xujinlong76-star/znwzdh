/**
 * normalize-tags.mjs 参数 fail-closed 守卫：
 * 未知参数/缺值/模式冲突/非法 --top 必须抛错，绝不静默回落默认库
 * （否则 `--apply --db` 缺值或 `--apply --db=/tmp/test.db` 等号形式被忽略时，
 * 会对默认 data/navhub.db 真合并/删除标签）。
 */
import { describe, expect, it } from "vitest";
import { parseArgs } from "../normalize-tags.mjs";

describe("normalize-tags parseArgs", () => {
  it("默认 dry-run、top 30、默认库", () => {
    const args = parseArgs([]);
    expect(args.dryRun).toBe(true);
    expect(args.apply).toBe(false);
    expect(args.check).toBe(false);
    expect(args.top).toBe(30);
    expect(args.db).toMatch(/data\/navhub\.db$/);
    expect(args.jsonReport).toBeNull();
  });

  it("合法参数（含 --flag=value 形式）", () => {
    const args = parseArgs(["--apply", "--db=/tmp/test.db", "--top=5", "--json-report", "/tmp/r.json"]);
    expect(args.apply).toBe(true);
    expect(args.dryRun).toBe(false);
    expect(args.db).toBe("/tmp/test.db");
    expect(args.top).toBe(5);
    expect(args.jsonReport).toBe("/tmp/r.json");
  });

  it("--check 与 --help", () => {
    expect(parseArgs(["--check"]).check).toBe(true);
    expect(parseArgs(["--help"]).help).toBe(true);
  });

  it.each([
    ["--apply", "--db"],
    ["--apply", "--db="],
    ["--apply", "--db", "--check"],
    ["--chek"],
    ["--apply=true"],
    ["--apply", "--check"],
    ["--apply", "--dry-run"],
    ["--top", "0"],
    ["--top", "-5"],
    ["--top", "abc"],
    ["--top", "2.5"],
    ["--json-report"],
    ["positional"],
    ["--db"],
  ])("非法参数抛错: %j", (...argv) => {
    expect(() => parseArgs(argv)).toThrow();
  });
});
