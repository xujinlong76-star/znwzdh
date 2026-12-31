/**
 * 标签数据护栏（scripts/check-tag-data.mjs）fail-closed 回归测试。
 *
 * 锁住三类假绿：
 *   - --file 缺值/旗标值静默回落默认文件（检查了错误文件还报通过）；
 *   - 未知参数静默忽略（拼错 --strict 时 CI 门禁不判红）；
 *   - 空集/错形状文档扫描 0 站仍 strict 通过。
 */
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// @ts-expect-error —— .mjs 无类型声明
import { auditTags, parseCheckTagDataArgs } from "./check-tag-data.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts/check-tag-data.mjs");

function runCli(args: string[]) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
}

function withNavFile(doc: unknown, fn: (file: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "navhub-check-tag-data-"));
  try {
    const file = join(dir, "navigation.json");
    writeFileSync(file, JSON.stringify(doc));
    fn(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("parseCheckTagDataArgs", () => {
  it("正常参数解析", () => {
    const parsed = parseCheckTagDataArgs(["--strict", "--json", "--file", "a/b.json"]);
    expect(parsed.strict).toBe(true);
    expect(parsed.json).toBe(true);
    expect(parsed.file).toBe(resolve("a/b.json"));
  });

  it("--file 缺值/空值/旗标值抛错，不回落默认", () => {
    expect(() => parseCheckTagDataArgs(["--file"])).toThrow(/--file/);
    expect(() => parseCheckTagDataArgs(["--file", "  "])).toThrow(/--file/);
    expect(() => parseCheckTagDataArgs(["--file", "--strict"])).toThrow(/--file/);
  });

  it("未知参数（含拼错的 --stric）与重复参数抛错", () => {
    expect(() => parseCheckTagDataArgs(["--stric"])).toThrow(/未知参数/);
    expect(() => parseCheckTagDataArgs(["--strict", "--strict"])).toThrow(/重复/);
    expect(() => parseCheckTagDataArgs(["extra.json"])).toThrow(/未知参数/);
  });
});

describe("auditTags", () => {
  it("空白标签按零标签计，错形状文档不崩且 total=0", () => {
    const doc = {
      navigationItems: [{ title: "类", items: [{ title: "站", tags: ["  "] }] }],
    };
    const report = auditTags(doc);
    expect(report.total).toBe(1);
    expect(report.zeroTag).toHaveLength(1);
    expect(auditTags(null).total).toBe(0);
    expect(auditTags({ navigationItems: "nope" }).total).toBe(0);
    expect(
      auditTags({ navigationItems: [{ title: "类", subCategories: 42, items: [] }] }).total,
    ).toBe(0);
  });

  it("maxCjk 非正整数抛错，不静默关掉超长判据", () => {
    expect(() => auditTags({}, { maxCjk: Number.NaN })).toThrow(RangeError);
    expect(() => auditTags({}, { maxCjk: 0 })).toThrow(RangeError);
  });
});

describe("CLI", () => {
  it("空集 strict 判红退出 1", () => {
    withNavFile({ navigationItems: [] }, (file) => {
      const r = runCli(["--strict", "--file", file]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("扫描站点为 0");
    });
  });

  it("参数错误退出 2", () => {
    expect(runCli(["--stric"]).status).toBe(2);
    expect(runCli(["--strict", "--file"]).status).toBe(2);
  });

  it("健康文档 strict 通过退出 0", () => {
    const doc = {
      navigationItems: [
        { title: "类", items: [{ title: "站", tags: ["写作", "免费"] }] },
      ],
    };
    withNavFile(doc, (file) => {
      const r = runCli(["--strict", "--file", file]);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("扫描站点: 1");
    });
  });
});
