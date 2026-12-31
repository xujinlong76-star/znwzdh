/**
 * `scripts/clean-taxonomy-args.mjs` 参数门守卫。
 *
 * 清洗脚本会合并删站且无备份：`--dry-run` 若被静默忽略、
 * 未知参数若不报错，运维以为在预览、实际已对默认库删站。
 * 口径：默认 dry-run，只有显式 --apply 才写；其余一律抛错。
 */
import { describe, expect, it } from "vitest";
// @ts-expect-error 纯 JS 模块无类型声明
import { parseCleanTaxonomyArgs } from "./clean-taxonomy-args.mjs";

describe("默认 dry-run，只有 --apply 才写", () => {
  it.each([[[], false], [["--dry-run"], false], [["--apply"], true]])(
    "%j -> apply=%s",
    (argv, apply) => {
      expect(parseCleanTaxonomyArgs(argv)).toEqual({ apply });
    },
  );
});

describe("未知/重复/冲突参数 fail-closed", () => {
  it.each([
    [["--db=/tmp/copy.db"]],
    [["--force"]],
    [["apply"]],
    [["--apply", "--apply"]],
    [["--dry-run", "--dry-run"]],
    [["--apply", "--dry-run"]],
  ])("%j 抛错", (argv) => {
    expect(() => parseCleanTaxonomyArgs(argv)).toThrow();
  });
});
