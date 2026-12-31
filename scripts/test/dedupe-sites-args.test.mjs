/**
 * dedupe-sites 参数 fail-closed 守卫：
 * 未知参数/缺值/模式冲突必须抛错，绝不静默忽略——否则 `--out --apply`
 * 会触发真合并删副记录，`--apply --db <copy>` 会合并默认库。
 */
import { describe, expect, it } from "vitest";
import { parseArgs } from "../lib/dedupe-sites-args.mjs";

describe("dedupe-sites parseArgs", () => {
  it("默认 dry-run", () => {
    expect(parseArgs([])).toEqual({ apply: false, dryRun: true, json: false, out: null, help: false });
  });

  it("合法参数（含 --out=value 形式）", () => {
    const args = parseArgs(["--dry-run", "--json", "--out=report.json"]);
    expect(args.json).toBe(true);
    expect(args.out).toBe("report.json");
    expect(parseArgs(["--apply"]).apply).toBe(true);
    expect(parseArgs(["--help"]).help).toBe(true);
  });

  it.each([
    ["--out", "--apply"],
    ["--out"],
    ["--out="],
    ["--dry-run", "--apply"],
    ["--apply", "--db", "/tmp/copy.db"],
    ["--aply"],
    ["--apply=true"],
    ["--json=true"],
    ["positional"],
    ["--out", "a.json", "--out", "b.json"],
  ])("非法参数抛错: %j", (...argv) => {
    expect(() => parseArgs(argv)).toThrow();
  });
});
