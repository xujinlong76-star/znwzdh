#!/usr/bin/env node
/**
 * QA 自查工具（只读分析，不改任何业务/测试文件）：
 * 解析 vitest --reporter=json 的产物，把失败按「环境阻断」与「断言/业务失败」分类。
 *
 * 用法：
 *   node deliverables/qa/tools/analyze-vitest-json.mjs <jsonPath> [--md <out.md>]
 *
 * 分类口径（判据来自本次日志实测，不凭记忆）：
 *  - ENV-SPAWN    : EPERM / EACCES on spawn|execFileSync|execSync|spawnSync，或 rc 恒为 -1
 *  - ENV-NET      : ECONNREFUSED / ENOTFOUND / ECONNRESET / EAI_AGAIN / fetch failed / socket hang up
 *  - ENV-PIPE     : "Timeout terminating forks worker" / vitest-pool 相关 / worker 崩溃
 *  - ENV-OS       : EBUSY / EMFILE / ENOSPC / 0xC0000005 之类内存或文件锁
 *  - ASSERT       : AssertionError / expected ... to ... / Timeout waiting for element（Playwright 语义）
 *  - OTHER        : 其余，逐条保留原文摘要
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const jsonPath = resolve(process.argv[2] ?? "");
const mdArgIdx = process.argv.indexOf("--md");
const mdOut = mdArgIdx > -1 ? resolve(process.argv[mdArgIdx + 1]) : null;

const raw = JSON.parse(readFileSync(jsonPath, "utf8"));

const BUCKETS = [
  ["ENV-SPAWN", /(EPERM|EACCES)[\s\S]{0,80}?(spawn|exec|pipe)|spawn EPERM|execFileSync|Error: spawn/i],
  ["ENV-NET", /(ECONNREFUSED|ENOTFOUND|ECONNRESET|EAI_AGAIN|ETIMEDOUT.*socket|fetch failed|socket hang up|NetworkError)/i],
  ["ENV-POOL", /(Timeout terminating forks worker|vitest-pool|Worker exited unexpectedly|worker.*crash)/i],
  ["ENV-OS", /(EBUSY|EMFILE|ENOSPC|0xc0000005|out of memory|heap)/i],
  ["ASSERT", /(AssertionError|expected .* to |toBe|toContain|toMatch|Timed out .*waiting)/i],
];

function classify(messages) {
  const text = (messages ?? []).join("\n");
  for (const [name, re] of BUCKETS) if (re.test(text)) return name;
  return text ? "OTHER" : "NO-MESSAGE";
}

const files = raw.testResults ?? [];
const perFile = [];
const bucketCount = {};
let testsTotal = 0, testsPassed = 0, testsFailed = 0, testsPending = 0, testsTodo = 0;

for (const f of files) {
  const assertions = f.assertionResults ?? [];
  for (const a of assertions) {
    testsTotal += 1;
    if (a.status === "passed") testsPassed += 1;
    else if (a.status === "failed") testsFailed += 1;
    else if (a.status === "pending") testsPending += 1;
    else testsTodo += 1;
  }
  const failed = assertions.filter((a) => a.status === "failed");
  const bucket = failed.length ? classify(failed.map((a) => (a.failureMessages ?? []).join("\n"))) : null;
  if (bucket) bucketCount[bucket] = (bucketCount[bucket] ?? 0) + failed.length;
  if (failed.length) {
    perFile.push({
      file: f.name,
      total: assertions.length,
      failed: failed.length,
      bucket,
      titles: failed.map((a) => a.title || a.fullName),
      firstMessage: (failed[0].failureMessages ?? [""])[0].split("\n").slice(0, 6).join("\n"),
    });
  }
}

perFile.sort((a, b) => b.failed - a.failed);

const lines = [];
lines.push("# vitest 全量结果解析（工具自动生成）");
lines.push("");
lines.push(`- JSON 来源：\`${jsonPath}\``);
lines.push(`- Test Files: ${files.length} | 有失败的文件: ${perFile.length}`);
lines.push(`- Tests: total ${testsTotal} | passed ${testsPassed} | failed ${testsFailed} | pending ${testsPending} | todo ${testsTodo}`);
lines.push(`- 通过率: ${testsTotal ? ((testsPassed / testsTotal) * 100).toFixed(2) : "0.00"}%`);
lines.push("");
lines.push("## 失败按桶计数（按用例条数）");
lines.push("");
lines.push("| 桶 | 用例数 |");
lines.push("| --- | --- |");
for (const [k, v] of Object.entries(bucketCount).sort((a, b) => b[1] - a[1])) lines.push(`| ${k} | ${v} |`);
lines.push("");
lines.push("## 失败文件清单");
lines.push("");
lines.push("| 文件 | 文件内用例 | 失败数 | 归因桶 | 首条失败摘要 |");
lines.push("| --- | --- | --- | --- | --- |");
for (const p of perFile) {
  const msg = (p.firstMessage || "").replace(/\|/g, "\\|").replace(/\n/g, " ⏎ ").slice(0, 220);
  lines.push(`| ${p.file.replace(/^.*?源码镜像./, "")} | ${p.total} | ${p.failed} | ${p.bucket} | ${msg} |`);
}
lines.push("");
lines.push("## 失败用例标题（逐文件）");
lines.push("");
for (const p of perFile) {
  lines.push(`### ${p.file.replace(/^.*?源码镜像./, "")} — ${p.failed}/${p.total} [${p.bucket}]`);
  for (const t of p.titles) lines.push(`- ${t}`);
  lines.push("");
}

const md = lines.join("\n");
if (mdOut) writeFileSync(mdOut, md, "utf8");
console.log(md.slice(0, 6000));
console.log(`\n[slice-hint] total lines=${lines.length} full=${mdOut ?? "(stdout only)"}`);
console.log(JSON.stringify({ testsTotal, testsPassed, testsFailed, testsPending, testsTodo, files: files.length, filesWithFailures: perFile.length, bucketCount }, null, 2));
