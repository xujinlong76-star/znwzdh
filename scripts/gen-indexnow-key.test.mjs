import { describe, expect, it } from "vitest";
import { parseArgs } from "./gen-indexnow-key.mjs";

/**
 * gen-indexnow-key CLI 契约守卫（fixall 2026-12-31 11:47 轮，#844）。
 *
 * 旧口径：未知参数/--help/位置参数一律被忽略并照样生成打印一枚新 key——
 * 打错 --json 也会把 key 打进终端/日志，且求助 --help 反而拿到一枚真 key。
 * 新口径：只接受无参 / 单个 --json / 单个 --help|-h，其余 error（exit 2，
 * 不生成 key）。导入本模块本身不得生成 key（主入口守卫），本测试能跑通
 * 且无 key 输出即为证。
 */
describe("parseArgs：gen-indexnow-key CLI 契约", () => {
  it("无参 = 人读模式，单个 --json = JSON 模式", () => {
    expect(parseArgs([])).toEqual({ help: false, json: false, error: null });
    expect(parseArgs(["--json"])).toEqual({ help: false, json: true, error: null });
  });

  it("--help / -h 单独出现 = 只打印用法，不生成 key", () => {
    expect(parseArgs(["--help"])).toEqual({ help: true, json: false, error: null });
    expect(parseArgs(["-h"])).toEqual({ help: true, json: false, error: null });
  });

  it("未知参数（含打错的 --jsn、位置参数）一律 error，不静默生成", () => {
    for (const argv of [["--jsn"], ["--json=1"], ["foo"], ["--out", "key.txt"]]) {
      const opts = parseArgs(argv);
      expect(opts.error).toContain("未知参数");
      expect(opts.help).toBe(false);
      expect(opts.json).toBe(false);
    }
  });

  it("重复或混用（--json --json / --help --json）一律 error", () => {
    for (const argv of [["--json", "--json"], ["--help", "--json"], ["-h", "--help"]]) {
      const opts = parseArgs(argv);
      expect(opts.error).toContain("不能重复或混用");
      expect(opts.help).toBe(false);
      expect(opts.json).toBe(false);
    }
  });
});
