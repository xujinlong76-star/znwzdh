#!/usr/bin/env node
/**
 * Playwright junit → flaky（retries 转绿）用例清单。
 *
 * 为什么需要（2026-12-14 成熟度评估线 C）：playwright.config CI retries=1，
 * 首跑失败、重试转绿的用例在 junit 里是普通 passed，list reporter 的
 * 「N flaky」小节只留在 job 日志里——flake 家族只能靠人工从红单里认，
 * 失败率无数据、清零无账。
 *
 * 识别口径与 test-telemetry 共用 scripts/lib/junit-flaky.mjs（唯一口径，
 * P0-34-A Agent 5）：转绿 = 无 failure/error/skipped + 首跑失败附件痕迹
 * （test-failed-N.png / -retryN/trace.zip），或 vitest 的 flakyFailure 节点。
 * 清单带重试次数 / trace 路径 / project，认领时能直接拿证据。
 *
 * 口径：只做可见性，不判红——flake 转绿不该把 PR 打红（那是 retries 的
 * 设计意图），但必须进 Step Summary + ::warning:: 注解。
 * 产物缺失或扫描到 0 个 testcase → exit 2：「无 flaky」只在 total>0 时成立，
 * 空 junit 不能宣称首跑全绿（遥测链路断了必须看得见）。
 *
 * 用法：node scripts/flaky-summary.mjs <junit.xml ...>
 *   GITHUB_STEP_SUMMARY 存在时追加进去，否则打印到 stdout。
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  decodeEntities,
  escapeMarkdownCell,
  escapeWorkflowCommandData,
  parseFlakyCases,
  parseJUnitCases,
} from "./lib/junit-flaky.mjs";

const P = "[flaky-summary] ";

export { decodeEntities };

/**
 * 解析一份 junit，返回 retries 转绿的 flaky 用例清单
 * （含重试次数 / trace 路径 / project）。
 */
export function parseFlaky(xml) {
  return parseFlakyCases(xml).map((c) => ({
    classname: c.classname,
    name: c.name,
    retries: c.retries,
    tracePaths: c.tracePaths,
    project: c.project,
  }));
}

/**
 * 渲染 Step Summary markdown（竖线/反斜杠转义防打散表格）。
 * total=0 时明说不能据此宣称无 flaky。
 */
export function renderFlakySummary(flaky, sourceLabel, total) {
  if (total === 0) {
    return `### ⚠️ Flaky（retries 转绿）· ${sourceLabel}\n\n扫描 0 个 testcase（JUnit 空）——不能据此宣称无 flaky，遥测链路可能已断。\n`;
  }
  const scanned = total === undefined ? "" : `（扫描 ${total} 个用例）`;
  if (flaky.length === 0) {
    return `### Flaky（retries 转绿）· ${sourceLabel}\n\n无 flaky 用例（首跑全绿）${scanned}。\n`;
  }
  const rows = flaky
    .map(
      (f) =>
        `| \`${escapeMarkdownCell(f.classname)}\` | ${escapeMarkdownCell(f.name)} | ${escapeMarkdownCell(f.project ?? "未知")} | ${f.retries ?? 1} | ${escapeMarkdownCell((f.tracePaths ?? []).join(" ") || "无 trace")} |`,
    )
    .join("\n");
  return (
    `### ⚠️ Flaky（retries 转绿）· ${sourceLabel}：${flaky.length} 条${scanned}\n\n` +
    `首跑失败、重试转绿——不判红，但必须认领根治（正向锚点），不许靠 retries 长期吸收。\n\n` +
    `| 文件 | 用例 | project | 重试 | trace |\n| :--- | :--- | :--- | :--- | :--- |\n${rows}\n`
  );
}

function main(argv) {
  const files = argv.filter((a) => !a.startsWith("--"));
  if (files.length === 0) {
    console.error(`${P}用法：node scripts/flaky-summary.mjs <junit.xml ...>`);
    return 2;
  }
  let out = "";
  for (const file of files) {
    if (!existsSync(file)) {
      console.error(`${P}junit 产物缺失：${file}（遥测链路断了，不吞）`);
      return 2;
    }
    const xml = readFileSync(file, "utf8");
    const total = parseJUnitCases(xml).length;
    const flaky = parseFlaky(xml);
    out += renderFlakySummary(flaky, file, total);
    if (total === 0) {
      console.error(`${P}${file}: 扫描 0 个 testcase，不能宣称无 flaky`);
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, out);
      else console.log(out);
      return 2;
    }
    for (const f of flaky) {
      console.log(
        `::warning title=Flaky 转绿::${escapeWorkflowCommandData(`${f.classname} › ${f.name}（project ${f.project ?? "未知"}，重试 ${f.retries} 次）`)}`,
      );
    }
    console.log(`${P}${file}: scanned=${total} flaky=${flaky.length}`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, out);
  } else {
    console.log(out);
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
