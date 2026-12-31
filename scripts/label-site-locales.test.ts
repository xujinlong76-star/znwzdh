/**
 * label-site-locales CLI 参数 fail-closed 回归测试（#844）。
 *
 * 钉住的口径：拼错/缺值/重复/非法 limit/假日期一律抛错（入口 exit 2），
 * 绝不静默回落默认值——旧实现 `--limit abc` 会空 pilot 假成功、
 * `--out-dir` 缺值会不落盘却报成功。
 */
import { describe, expect, it } from "vitest";
// @ts-expect-error 纯 .mjs 库无类型声明，与 scripts/lib 其他守卫同口径
import { parseLabelSiteLocalesArgs } from "./lib/label-site-locales-args.mjs";

const TODAY = "2027-01-01";
const parse = (argv: string[]) => parseLabelSiteLocalesArgs(argv, TODAY);

describe("parseLabelSiteLocalesArgs", () => {
  it("无参数走既有默认值", () => {
    expect(parse([])).toEqual({
      inputPath: "apps/web-overlay/src/navsphere/content/navigation.json",
      existingPath: "",
      outDir: "",
      batchId: "pilot-1294",
      limit: 1294,
      checkedAt: TODAY,
    });
  });

  it("空格与等号两种形式都生效", () => {
    const r = parse(["--limit=5", "--out-dir", "/tmp/x", "--checked-at=2026-12-23"]);
    expect(r.limit).toBe(5);
    expect(r.outDir).toBe("/tmp/x");
    expect(r.checkedAt).toBe("2026-12-23");
  });

  it.each([
    ["--limit", "abc"],
    ["--limit", "-5"],
    ["--limit=0"],
    ["--limit", "1.5"],
    ["--limit", "99999999999999999999"],
  ])("非法 limit 抛错：%j", (...argv: string[]) => {
    expect(() => parse(argv)).toThrow(/--limit 必须是正整数/);
  });

  it.each([
    [["--out-dir"], /缺值/],
    [["--input", "--limit"], /缺值/],
    [["--limt", "5"], /未知参数/],
    [["positional"], /未知参数/],
    [["--limit", "5", "--limit=6"], /重复/],
    [["--batch="], /不能为空/],
    [["--checked-at", "2026-02-30"], /真实日期/],
    [["--checked-at=2026/01/01"], /真实日期/],
  ] as const)("非法参数抛错：%j", (argv, pattern) => {
    expect(() => parse([...argv])).toThrow(pattern);
  });
});
