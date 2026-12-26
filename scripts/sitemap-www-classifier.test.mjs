/**
 * sitemap www 确认门分类器回归测试（线7368，照7356修订规格）。
 *
 * 钉住口径：27 fixture 向量全对（core 11/11，过门仅 F1.1/F1.2/F2.1）、
 * fixture 完整性确切集合、inaccessible 通道桩 3/3、证伪变体 7/7 被判
 * 失败、CLI 输入通道（stdin/--absent/误用退出码 3/非法 UTF-8）与
 * stdout 字节等值契约。完整自证（含隔离双环境证与哈希登记）跑
 * scripts/sitemap-www-classifier-selftest.mjs。
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { classify, classifyFromChannel, gateOf } from "./lib/sitemap-www-classifier.mjs";
import {
  checkFixtureIntegrity,
  evaluateChannelStubs,
  evaluateClassifier,
  evaluateVariants,
} from "./lib/sitemap-www-selftest.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = JSON.parse(
  readFileSync(join(here, "sitemap-www-classifier.fixtures.json"), "utf8"),
);

describe("fixture 完整性（7356 §2.2 确切集合）", () => {
  it("完整性清单零失败", () => {
    expect(checkFixtureIntegrity(fixtures)).toEqual([]);
  });
  it("换掉 F4.4 的漂移被集合等值拦截", () => {
    const drifted = fixtures.map((f) => (f.id === "F4.4" ? { ...f, id: "F4.9" } : f));
    expect(checkFixtureIntegrity(drifted).length).toBeGreaterThan(0);
  });
});

describe("27 向量分类（函数形态）", () => {
  it("27/27 全对且门判一致", () => {
    const result = evaluateClassifier(fixtures);
    expect(result.failures).toEqual([]);
    expect(result.passed).toBe(27);
  });
  it("expect_one_of 实际类别登记：F5.5/F6.3 均停", () => {
    expect(classify("https://www.58q8.com:443")).toBe("www-with-port-or-path");
    expect(classify("https://WWW.58Q8.COM")).toBe("other-host");
    expect(gateOf(classify("https://www.58q8.com:443"))).toBe("stop");
  });
  it("classify 永不返回 inaccessible，absent 与空串同类别", () => {
    expect(classify(null)).toBe("empty-or-missing");
    expect(classify("")).toBe("empty-or-missing");
    for (const f of fixtures) {
      expect(classify(f.presence === "absent" ? null : f.input)).not.toBe("inaccessible");
    }
  });
});

describe("inaccessible 通道桩与证伪变体", () => {
  it("通道桩 3/3：取数失败 inaccessible+退出码2，absent 不误报", () => {
    expect(evaluateChannelStubs().passed).toBe(3);
    expect(classifyFromChannel(() => null)).toEqual({ category: "empty-or-missing", exitCode: 0 });
  });
  it("证伪变体 7/7 全部被判失败", () => {
    const variants = evaluateVariants(fixtures);
    expect(variants).toHaveLength(7);
    expect(variants.every((v) => v.rejected)).toBe(true);
  });
});

describe("CLI 输入通道与 I/O 字节契约", () => {
  const cliPath = join(here, "sitemap-www-classifier.mjs");
  const runCli = (input, args = []) =>
    spawnSync(process.execPath, [cliPath, ...args], { input });

  it("stdin 恰喂字节：stdout 恰类别名+单个 LF，stderr 0 字节，退出码 0", () => {
    const r = runCli(Buffer.from("https://www.58q8.com", "utf8"));
    expect(r.status).toBe(0);
    expect(r.stdout.equals(Buffer.from("www-canonical\n"))).toBe(true);
    expect(r.stderr.length).toBe(0);
  });
  it("空串 present 与 --absent 通道可区分、类别同为 empty-or-missing", () => {
    expect(runCli(Buffer.alloc(0)).stdout.toString()).toBe("empty-or-missing\n");
    expect(runCli(Buffer.alloc(0), ["--absent"]).stdout.toString()).toBe("empty-or-missing\n");
  });
  it("--absent+stdin 非空/未知开关/重复 --absent 误用退出码 3 双流 0 字节", () => {
    for (const [input, args] of [
      [Buffer.from("x"), ["--absent"]],
      [Buffer.alloc(0), ["--bogus"]],
      [Buffer.alloc(0), ["--absent", "--absent"]],
    ]) {
      const r = runCli(input, args);
      expect(r.status).toBe(3);
      expect(r.stdout.length).toBe(0);
      expect(r.stderr.length).toBe(0);
    }
  });
  it("stdin 非法 UTF-8 字节归 unparseable 退出码 0", () => {
    const r = runCli(Buffer.from([0xff, 0xfe]));
    expect(r.status).toBe(0);
    expect(r.stdout.toString()).toBe("unparseable\n");
  });
});
