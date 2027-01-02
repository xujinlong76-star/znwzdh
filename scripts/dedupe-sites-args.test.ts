/**
 * `scripts/dedupe-sites-args.mjs` 参数门守卫。
 *
 * 去重脚本 --apply 会合并删站并迁移全部外键：旧实现仅
 * args.has('--apply')，`--dry-run --apply` 同传照样删站，
 * 未知参数静默忽略，`--out --apply` 把 --apply 当输出路径。
 * 口径：默认 dry-run，只有显式 --apply 才写；其余一律抛错。
 */
import { describe, expect, it } from "vitest";
// @ts-expect-error 纯 JS 模块无类型声明
import { parseDedupeSitesArgs } from "./dedupe-sites-args.mjs";

describe("默认 dry-run，只有 --apply 才写", () => {
  it.each([
    [[], { apply: false, json: false, outPath: null, help: false }],
    [["--dry-run"], { apply: false, json: false, outPath: null, help: false }],
    [["--apply"], { apply: true, json: false, outPath: null, help: false }],
    [
      ["--dry-run", "--json", "--out", "r.json"],
      { apply: false, json: true, outPath: "r.json", help: false },
    ],
    [
      ["--out=r.json", "--apply"],
      { apply: true, json: false, outPath: "r.json", help: false },
    ],
    [["--help"], { apply: false, json: false, outPath: null, help: true }],
  ])("%j", (argv, expected) => {
    expect(parseDedupeSitesArgs(argv)).toEqual(expected);
  });
});

describe("未知/重复/冲突/缺值参数 fail-closed", () => {
  it.each([
    [["--dry-run", "--apply"]],
    [["--apply", "--dry-run"]],
    [["--aply"]],
    [["apply"]],
    [["--apply=true"]],
    [["--apply", "--apply"]],
    [["--json", "--json"]],
    [["--out"]],
    [["--out="]],
    [["--out", "--apply"]],
    [["--out", "a.json", "--out", "b.json"]],
    [["--help", "--apply"]],
  ])("%j 抛错", (argv) => {
    expect(() => parseDedupeSitesArgs(argv)).toThrow();
  });
});
