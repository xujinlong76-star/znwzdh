#!/usr/bin/env node
/**
 * Playwright junit → flaky（retries 转绿）用例清单。
 *
 * 为什么需要（2026-12-14 成熟度评估线 C）：playwright.config CI retries=1，
 * 首跑失败、重试转绿的用例在 junit 里是普通 passed，list reporter 的
 * 「N flaky」小节只留在 job 日志里——flake 家族（toolbar-360 等）只能靠
 * 人工从红单里认，失败率无数据、清零无账。
 *
 * 识别口径（CI run 49179947466 junit-e2e-2 实证）：转绿用例的 testcase
 * 无 failure/error 子节点，但 system-out 里带首跑失败附件
 * （test-failed-1.png / -retry1/trace.zip）。真失败用例有 error/failure
 * 子节点，不在此列（红灯光谱 junit-summary 已覆盖）。
 *
 * 口径：只做可见性，不判红——flake 转绿不该把 PR 打红（那是 retries 的
 * 设计意图），但必须进 Step Summary + ::warning:: 注解，让每轮 flake
 * 可数、可认领。产物缺失则显式报错退出（遥测链路断了必须看得见，
 * 与 junit-summary 同口径）。
 *
 * 用法：node scripts/flaky-summary.mjs <junit.xml ...>
 *   GITHUB_STEP_SUMMARY 存在时追加进去，否则打印到 stdout。
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const P = "[flaky-summary] ";

/** XML 实体解码（&amp; 最后解，避免二次解码；与 junit-summary 同口径） */
export function decodeEntities(value) {
  return String(value)
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function parseAttrs(text) {
  const out = {};
  const re = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    out[m[1]] = decodeEntities(m[2] ?? m[3] ?? "");
  }
  return out;
}

/**
 * 解析一份 Playwright junit，返回 retries 转绿的 flaky 用例清单。
 * @returns {{classname:string,name:string}[]}
 */
export function parseFlaky(xml) {
  const text = String(xml).replace(/\r\n?/g, "\n");
  const flaky = [];
  for (const m of text.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const body = m[2] ?? "";
    // 真失败/跳过不算 flaky 转绿
    if (/<(failure|error|skipped)\b/.test(body)) continue;
    // 首跑失败附件是转绿的唯一痕迹：test-failed 截图或 retry trace
    if (!/test-failed-\d+\.png|-retry\d+\//.test(body)) continue;
    const a = parseAttrs(m[1]);
    flaky.push({ classname: a.classname ?? "", name: a.name ?? "" });
  }
  return flaky;
}

/** 渲染 Step Summary markdown（竖线转义防打散表格） */
export function renderFlakySummary(flaky, sourceLabel) {
  const esc = (s) => String(s).replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\n/g, " ");
  if (flaky.length === 0) {
    return `### Flaky（retries 转绿）· ${sourceLabel}\n\n无 flaky 用例（首跑全绿）。\n`;
  }
  const rows = flaky.map((f) => `| \`${esc(f.classname)}\` | ${esc(f.name)} |`).join("\n");
  return (
    `### ⚠️ Flaky（retries 转绿）· ${sourceLabel}：${flaky.length} 条\n\n` +
    `首跑失败、重试转绿——不判红，但必须认领根治（正向锚点），不许靠 retries 长期吸收。\n\n` +
    `| 文件 | 用例 |\n| :--- | :--- |\n${rows}\n`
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
      console.error(`${P}junit 产物缺失：${file}（遥测链路断了）`);
      return 1;
    }
    const flaky = parseFlaky(readFileSync(file, "utf8"));
    out += renderFlakySummary(flaky, file);
    for (const f of flaky) {
      console.log(`::warning title=Flaky 转绿::${f.classname} › ${f.name}`);
    }
    console.log(`${P}${file}: flaky=${flaky.length}`);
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
