/**
 * `scripts/test-telemetry.mjs` 的纯函数与 CLI 测试。
 *
 * 关键断言（P0-34-A Agent 5 根因 B 的反例钉子）：
 *   - Playwright flaky 认附件口径（test-failed/retry trace），不是
 *     vitest 的 `<flakyFailure>`——旧口径对 Playwright 永远报 0；
 *   - 同传 --junit + --quarantine-only 必须扫描（旧版提前 return
 *     打印「0 用例 ✅」，四分片 flaky 全漏报）；
 *   - junit 缺失 exit 2 不吞；0 testcase 不能宣称无 flaky；
 *   - 隔离台账读 e2e/QUARANTINE.md 单一事实源（旧 quarantine.json
 *     空占位已删）。
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
// @ts-expect-error 纯 JS 脚本，无类型声明
import { expandGlobs, expiredQuarantine, flakeRate, parseJUnit, updateHistory } from "./test-telemetry.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts/test-telemetry.mjs");
const dirs: string[] = [];

afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function tmp() {
  const dir = mkdtempSync(join(tmpdir(), "navhub-telemetry-"));
  dirs.push(dir);
  return dir;
}

/** 真实 Playwright junit 形态（CI run 49179947466 同构）：转绿/真失败/跳过/干净通过 */
const PW_XML = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites>
<testsuite name="toolbar-360-overflow.spec.ts" tests="4" failures="0" errors="1" skipped="1">
<testcase name="工具栏 › 360px：多选按钮收进探索菜单" classname="toolbar-360-overflow.spec.ts" time="77.2">
<system-out><![CDATA[
[[ATTACHMENT|test-results/toolbar-360-overflow-工具栏-desktop-chrome/test-failed-1.png]]
[[ATTACHMENT|test-results/toolbar-360-overflow-工具栏-desktop-chrome-retry1/trace.zip]]
]]></system-out>
</testcase>
<testcase name="真失败 &amp; 转义" classname="diy-phase1-upgrade.spec.ts" time="60">
<error message="Test timeout">stack</error>
<system-out><![CDATA[[[ATTACHMENT|test-results/x/test-failed-1.png]]]]></system-out>
</testcase>
<testcase name="跳过用例" classname="a.spec.ts" time="0"><skipped /></testcase>
<testcase name="干净通过" classname="b.spec.ts" time="1.2">
<system-out><![CDATA[[ok] done]]></system-out>
</testcase>
</testsuite>
</testsuites>`;

const LEDGER_HEAD =
  "| 唯一ID | 测试名 | 文件:行 | project | 首次 flake 日期 | 首败 run | 失败签名 | 分类 | 最终结果 | 证据 | 归属人 | 修复提交 | 回归 | 到期日 | 关闭依据 |";
const LEDGER_SEP = "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|";
function ledgerFile(dir: string, rows: string[]) {
  const p = join(dir, "QUARANTINE.md");
  writeFileSync(
    p,
    ["# 台账夹具", "<!-- QUARANTINE_TABLE_START -->", LEDGER_HEAD, LEDGER_SEP, ...rows, "<!-- QUARANTINE_TABLE_END -->"].join("\n"),
    "utf8",
  );
  return p;
}
const expiredRow =
  "| Q-20200101-01 | [quarantine] 旧用例 | e2e/old.spec.ts:1 | desktop-chrome | 2020-01-01 | 12345678901 | Timeout | C 环境资源竞争 | 待定 | junit-quarantine-1 | me | 待定 | 待定 | 2020-01-15 | 待定 |";

describe("parseJUnit（Playwright 附件口径）", () => {
  it("转绿认附件痕迹并带重试/trace/project；真失败不算 flaky；实体解码", () => {
    const parsed = parseJUnit(PW_XML);
    expect(parsed.total).toBe(4);
    expect(parsed.failed).toBe(1);
    expect(parsed.flaky).toEqual(["toolbar-360-overflow.spec.ts › 工具栏 › 360px：多选按钮收进探索菜单"]);
    expect(parsed.flakyCases[0]).toMatchObject({
      retries: 1,
      project: "desktop-chrome",
      tracePaths: ["test-results/toolbar-360-overflow-工具栏-desktop-chrome-retry1/trace.zip"],
    });
    const failed = parsed.cases.find((c: { status: string }) => c.status === "failed");
    expect(failed.id).toBe("diy-phase1-upgrade.spec.ts › 真失败 & 转义");
  });

  it("vitest flakyFailure 仍认；自闭合 testcase 可解析", () => {
    const parsed = parseJUnit(
      '<testsuite><testcase classname="x" name="y" time="0.5"/><testcase classname="b.test.ts" name="抖" time="0.03"><flakyFailure message="first">s</flakyFailure></testcase></testsuite>',
    );
    expect(parsed.total).toBe(2);
    expect(parsed.cases[0]).toMatchObject({ id: "x › y", status: "passed", timeMs: 500 });
    expect(parsed.flaky).toEqual(["b.test.ts › 抖"]);
  });
});

describe("updateHistory / flakeRate", () => {
  it("按用例累计 runs / fails / flakes，并按上限裁剪", () => {
    let history = { version: 1, runs: [], tests: {} };
    const run = (status: string) => ({ at: new Date().toISOString(), cases: [{ id: "t", status, timeMs: 1 }] });
    history = updateHistory(history, run("passed"), 2);
    history = updateHistory(history, run("flaky"), 2);
    history = updateHistory(history, run("failed"), 2);
    expect(history.runs).toHaveLength(2);
    expect(history.tests.t).toEqual({ runs: 3, fails: 1, flakes: 1, last: "failed" });
    expect(flakeRate(history, "t")).toBeCloseTo(1 / 3, 5);
    expect(flakeRate(history, "unknown")).toBe(0);
  });
});

describe("expiredQuarantine", () => {
  it("到期日当天仍有效，次日起失效", () => {
    const entries = [
      { id: "Q-1", testName: "old", expiresAt: "2026-10-01" },
      { id: "Q-2", testName: "today", expiresAt: "2026-10-27" },
      { id: "Q-3", testName: "future", expiresAt: "2026-12-31" },
    ];
    expect(expiredQuarantine(entries, "2026-10-27T10:00:00Z").map((e: { id: string }) => e.id)).toEqual(["Q-1"]);
  });
});

describe("CLI", () => {
  it("隔离过期（QUARANTINE.md 台账）时退出 1，并说明是哪个条目", () => {
    const dir = tmp();
    const q = ledgerFile(dir, [expiredRow]);
    const res = spawnSync(process.execPath, [SCRIPT, "--quarantine-only", `--quarantine=${q}`], { encoding: "utf8" });
    expect(res.status).toBe(1);
    expect(`${res.stdout}${res.stderr}`).toContain("隔离条目已过期");
    expect(`${res.stdout}${res.stderr}`).toContain("未扫描 JUnit");
  });

  it("同传 --junit + --quarantine-only 必须扫描：flaky 进读数（旧版漏报反例）", () => {
    const dir = tmp();
    const junit = join(dir, "junit-e2e-1.xml");
    writeFileSync(junit, PW_XML, "utf8");
    const q = ledgerFile(dir, []);
    const res = spawnSync(
      process.execPath,
      [SCRIPT, `--junit=${junit}`, "--quarantine-only", `--quarantine=${q}`, `--history=${join(dir, "h.json")}`],
      { encoding: "utf8" },
    );
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("扫描文件清单");
    expect(res.stdout).toContain("共 4 个用例");
    expect(res.stdout).toContain("1 靠重试通过");
    expect(res.stdout).toContain("trace.zip");
  });

  it("显式 junit 缺失 exit 2（不吞）；通配无命中同样 exit 2", () => {
    const dir = tmp();
    const q = ledgerFile(dir, []);
    const missing = spawnSync(process.execPath, [SCRIPT, `--junit=${join(dir, "nope.xml")}`, `--quarantine=${q}`], {
      encoding: "utf8",
    });
    expect(missing.status).toBe(2);
    expect(`${missing.stdout}${missing.stderr}`).toContain("JUnit 文件缺失");
    const glob = spawnSync(process.execPath, [SCRIPT, "--junit=/nonexistent/*.xml", `--quarantine=${q}`], {
      encoding: "utf8",
    });
    expect(glob.status).toBe(2);
  });

  it("0 testcase 不能宣称无 flaky（exit 1）；--expect-total=0 时合法空跑", () => {
    const dir = tmp();
    const junit = join(dir, "junit-quarantine.xml");
    writeFileSync(junit, "<testsuites></testsuites>", "utf8");
    const q = ledgerFile(dir, []);
    const bad = spawnSync(
      process.execPath,
      [SCRIPT, `--junit=${junit}`, `--quarantine=${q}`, `--history=${join(dir, "h.json")}`],
      { encoding: "utf8" },
    );
    expect(bad.status).toBe(1);
    expect(`${bad.stdout}${bad.stderr}`).toContain("不能宣称无 flaky");
    const ok = spawnSync(
      process.execPath,
      [SCRIPT, `--junit=${junit}`, `--quarantine=${q}`, "--expect-total=0", `--history=${join(dir, "h2.json")}`],
      { encoding: "utf8" },
    );
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain("隔离空跑声明");
  });

  it("--expect-total 条数不符判红（基础设施失败）", () => {
    const dir = tmp();
    const junit = join(dir, "junit-quarantine.xml");
    writeFileSync(junit, PW_XML, "utf8");
    const q = ledgerFile(dir, []);
    const res = spawnSync(
      process.execPath,
      [SCRIPT, `--junit=${junit}`, `--quarantine=${q}`, "--expect-total=2", `--history=${join(dir, "h.json")}`],
      { encoding: "utf8" },
    );
    expect(res.status).toBe(1);
    expect(`${res.stdout}${res.stderr}`).toContain("条数不符");
  });

  it("正常跑一轮：写入历史 JSON（含扫描清单与 flaky 明细）", () => {
    const dir = tmp();
    const junit = join(dir, "junit-1.xml");
    writeFileSync(junit, PW_XML, "utf8");
    const history = join(dir, "history.json");
    const q = ledgerFile(dir, []);
    execFileSync(process.execPath, [SCRIPT, `--junit=${junit}`, `--history=${history}`, `--quarantine=${q}`], {
      encoding: "utf8",
    });
    const saved = JSON.parse(readFileSync(history, "utf8"));
    expect(saved.runs).toHaveLength(1);
    expect(saved.runs[0].total).toBe(4);
    expect(saved.runs[0].flaky[0]).toMatchObject({ retries: 1, project: "desktop-chrome" });
    expect(saved.tests["toolbar-360-overflow.spec.ts › 工具栏 › 360px：多选按钮收进探索菜单"].flakes).toBe(1);
  });
});

describe("expandGlobs（通配转义，CodeQL #354/#355）", () => {
  it("文件名里的正则元字符按字面匹配，只有 * 是通配", () => {
    const dir = tmp();
    for (const name of ["a+b-1.xml", "ab-1.xml", "aab-1.xml", "x[1]-a.xml", "x1-a.xml", "junit-2.xml"]) {
      writeFileSync(join(dir, name), "<testsuites></testsuites>", "utf8");
    }
    // 旧版只转义 . 与 *：a+b-.* 会误命中 ab-/aab-，x[1]-.* 会误命中 x1-
    expect(expandGlobs([join(dir, "a+b-*.xml")]).files).toEqual([join(dir, "a+b-1.xml")]);
    expect(expandGlobs([join(dir, "x[1]-*.xml")]).files).toEqual([join(dir, "x[1]-a.xml")]);
    expect(expandGlobs([join(dir, "junit-*.xml")]).files).toEqual([join(dir, "junit-2.xml")]);
    expect(expandGlobs([join(dir, "nope-*.xml")]).missing).toEqual([join(dir, "nope-*.xml")]);
  });
});
