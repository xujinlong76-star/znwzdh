/**
 * `scripts/flaky-summary.mjs` 的测试（2026-12-14 成熟度线 6）。
 *
 * 背景：CI retries=1 转绿的 flaky 用例此前不进任何清单，flake 家族
 * 只能人工认。这份账的职责是把转绿用例名搬进 Step Summary + warning
 * 注解。测试钉三件事：
 *  · 识别口径认真实产物形态（转绿 = passed + test-failed 附件痕迹；
 *    真失败/跳过/干净通过都不误报）；
 *  · 渲染不打散 markdown 表格；
 *  · 产物缺失显式失败；ci.yml 真接线（脚本存在但没被跑等于没有账）。
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parseFlaky, renderFlakySummary } from "./flaky-summary.mjs";

const SCRIPT = "scripts/flaky-summary.mjs";
const DIRS: string[] = [];

function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "navhub-flaky-summary-"));
  DIRS.push(d);
  return d;
}

/**
 * 跑 CLI 子进程。必须剥掉 GITHUB_STEP_SUMMARY：CI 里它恒存在，脚本会把
 * 表格追加进 summary 文件而不是 stdout，断言 stdout 表格内容的用例在 CI
 * 必红、本地必绿（2026-12-17 #837 分片 1/3 实测）。显式要测 summary
 * 分流的用例通过 extraEnv 注入临时路径。
 */
function runCli(args: string[], extraEnv: Record<string, string> = {}) {
  const env = { ...process.env };
  delete env.GITHUB_STEP_SUMMARY;
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8",
    env: { ...env, ...extraEnv },
  });
}

afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

/** 与 CI run 49179947466 junit-e2e-2 同构：转绿/真失败/跳过/干净通过各一 */
const REAL_SHAPE = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites>
<testsuite name="toolbar-360-overflow.spec.ts" tests="4" failures="0" errors="1" skipped="1">
<testcase name="工具栏 › 360px：多选按钮收进探索菜单" classname="toolbar-360-overflow.spec.ts" time="77.2">
<system-out><![CDATA[
[[ATTACHMENT|test-results/toolbar-360-overflow-工具栏-desktop-chrome/test-failed-1.png]]
[[ATTACHMENT|test-results/toolbar-360-overflow-工具栏-desktop-chrome-retry1/trace.zip]]
]]></system-out>
</testcase>
<testcase name="真失败用例" classname="diy-phase1-upgrade.spec.ts" time="60">
<error message="Test timeout">stack</error>
<system-out><![CDATA[[[ATTACHMENT|test-results/x/test-failed-1.png]]]]></system-out>
</testcase>
<testcase name="跳过用例" classname="a.spec.ts" time="0"><skipped /></testcase>
<testcase name="干净通过" classname="b.spec.ts" time="1.2">
<system-out><![CDATA[[toolbar360] ok]]></system-out>
</testcase>
</testsuite>
</testsuites>
`;

describe("flaky 识别口径", () => {
  it("只认 retries 转绿：passed + 首跑失败附件痕迹", () => {
    expect(parseFlaky(REAL_SHAPE)).toEqual([
      {
        classname: "toolbar-360-overflow.spec.ts",
        name: "工具栏 › 360px：多选按钮收进探索菜单",
        retries: 1,
        tracePaths: ["test-results/toolbar-360-overflow-工具栏-desktop-chrome-retry1/trace.zip"],
        project: "desktop-chrome",
      },
    ]);
  });

  it("无 flaky 时空清单，渲染明说首跑全绿", () => {
    expect(parseFlaky("<testsuites></testsuites>")).toEqual([]);
    expect(renderFlakySummary([], "junit-e2e-1.xml")).toContain("无 flaky");
  });

  it("渲染转义竖线不打散表格", () => {
    const md = renderFlakySummary([{ classname: "a|b.spec.ts", name: "x|y" }], "junit.xml");
    expect(md).toContain("a\\|b.spec.ts");
    const md2 = renderFlakySummary([{ classname: "a\\b|c.spec.ts", name: "x" }], "junit.xml");
    expect(md2).toContain("a\\\\b\\|c.spec.ts");
    expect(md).toContain("1 条");
  });
});

describe("CLI 与 CI 接线", () => {
  it("产物缺失显式失败（遥测链路断了必须看得见）", () => {
    const res = runCli([join(tempDir(), "missing.xml")]);
    expect(res.status).toBe(2);
    expect(`${res.stdout}${res.stderr}`).toContain("产物缺失");
  });

  it("转绿用例进 warning 注解且退出码 0（可见性不判红）", () => {
    const file = join(tempDir(), "junit-e2e-2.xml");
    writeFileSync(file, REAL_SHAPE);
    const res = runCli([file]);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("::warning title=Flaky 转绿::toolbar-360-overflow.spec.ts");
    expect(res.stdout).toContain("scanned=4 flaky=1");
  });

  it("ci.yml E2E 作业真跑 flaky-summary（与 junit 同锚点条件）", () => {
    const ci = readFileSync(".github/workflows/ci.yml", "utf8");
    expect(ci).toContain("node scripts/flaky-summary.mjs junit-e2e-${{ matrix.shard }}.xml");
  });
});

describe("P0-34-A Agent 5：空扫描与转义", () => {
  it("0 testcase 不能宣称无 flaky：渲染明说 + CLI exit 2", () => {
    expect(renderFlakySummary([], "junit.xml", 0)).toContain("不能据此宣称无 flaky");
    expect(renderFlakySummary([], "junit.xml", 3)).toContain("扫描 3 个用例");
    const file = join(tempDir(), "empty.xml");
    writeFileSync(file, "<testsuites></testsuites>");
    const res = runCli([file]);
    expect(res.status).toBe(2);
  });

  it("用例名带 % 与竖线：warning 注解转义、表格不打散", () => {
    const xml = REAL_SHAPE.replace("工具栏 › 360px：多选按钮收进探索菜单", "100% 宽度 | 竖线");
    const file = join(tempDir(), "junit.xml");
    writeFileSync(file, xml);
    const res = runCli([file]);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("100%25 宽度");
    expect(res.stdout).toContain("100% 宽度 \\| 竖线");
  });

  it("GITHUB_STEP_SUMMARY 存在时表格进 summary 文件、warning 仍走 stdout", () => {
    const dir = tempDir();
    const file = join(dir, "junit.xml");
    const summary = join(dir, "summary.md");
    writeFileSync(file, REAL_SHAPE);
    const res = runCli([file], { GITHUB_STEP_SUMMARY: summary });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("::warning title=Flaky 转绿::");
    expect(readFileSync(summary, "utf8")).toContain("toolbar-360-overflow.spec.ts");
  });
});
