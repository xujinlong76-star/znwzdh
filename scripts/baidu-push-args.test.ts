/**
 * 百度推送入口参数 fail-closed 守卫（#844）。
 *
 * 钉住的口径：空格形式 `--urls-file urls.txt`、空值、未知参数、重复参数
 * 必须在取数/推送前报错，绝不静默回落全量 sitemap 烧百度配额；
 * 报错只报参数名，不回显值（防误传 token 进日志）。
 */
import { describe, expect, it } from "vitest";
// @ts-expect-error 纯 .mjs 库无类型声明，与 scripts/lib 其他守卫同口径
import { parseBaiduPushArgs } from "./lib/baidu-push-args.mjs";

describe("parseBaiduPushArgs", () => {
  it("合法组合：--push + 等号形式值参数", () => {
    expect(
      parseBaiduPushArgs(["--push", "--base=https://www.58q8.com", "--urls-file=urls.txt"]),
    ).toEqual({ push: true, base: "https://www.58q8.com", urlsFile: "urls.txt" });
  });

  it("无参数默认 dry-run、值为空", () => {
    expect(parseBaiduPushArgs([])).toEqual({ push: false, base: null, urlsFile: null });
  });

  it("空格形式 --urls-file 报错，不回落全量 sitemap", () => {
    expect(() => parseBaiduPushArgs(["--push", "--urls-file", "urls.txt"])).toThrow(/--urls-file/);
  });

  it("空格形式 --base 报错，不回落环境变量", () => {
    expect(() => parseBaiduPushArgs(["--base", "https://www.58q8.com"])).toThrow(/--base/);
  });

  it("空值 --urls-file= / --base= 报错", () => {
    expect(() => parseBaiduPushArgs(["--urls-file="])).toThrow(/--urls-file/);
    expect(() => parseBaiduPushArgs(["--base=  "])).toThrow(/--base/);
  });

  it("未知参数与位置参数报错，且不回显值", () => {
    expect(() => parseBaiduPushArgs(["--token=secret-token-123"])).toThrow(/--token/);
    try {
      parseBaiduPushArgs(["--token=secret-token-123"]);
    } catch (e) {
      expect(String(e)).not.toContain("secret-token-123");
    }
    expect(() => parseBaiduPushArgs(["urls.txt"])).toThrow();
    expect(() => parseBaiduPushArgs(["--"])).toThrow();
  });

  it("开关带值、重复参数报错", () => {
    expect(() => parseBaiduPushArgs(["--push=true"])).toThrow(/--push/);
    expect(() => parseBaiduPushArgs(["--push", "--push"])).toThrow(/--push/);
    expect(() => parseBaiduPushArgs(["--base=https://a.example", "--base=https://b.example"])).toThrow(
      /--base/,
    );
  });
});
