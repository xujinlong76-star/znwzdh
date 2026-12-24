#!/usr/bin/env node
/**
 * CSP 违规日志聚合（观察期分诊工具，docs/CSP-ROLLOUT.md §6.2 的可执行版）。
 *
 * 输入：应用日志文件（或 stdin），其中 /api/csp-report 以
 * `[csp-report] {json}` 行记录脱敏摘要（lib/csp-report.ts）。
 * 输出：按 violatedDirective + blockedUri 聚合计数，并给出 §6.2
 * 分诊指标（高危外部阻塞 / eval / 扩展噪声）供 enforce 判定。
 *
 * 用法：
 *   node scripts/csp-report-aggregate.mjs app.log [more.log ...]
 *   grep '\[csp-report\]' app.log | node scripts/csp-report-aggregate.mjs
 *   node scripts/csp-report-aggregate.mjs --json app.log   # 机器可读输出
 *
 * 退出码：0 = 聚合完成（指标只报告不判定，判定口径见 runbook §6.2）；
 *         2 = 输入不可读。
 */
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const jsonMode = args.includes("--json");
const files = args.filter((a) => a !== "--json");

function readInput() {
  if (files.length === 0) return readFileSync(0, "utf8");
  return files.map((f) => readFileSync(f, "utf8")).join("\n");
}

let text;
try {
  text = readInput();
} catch (err) {
  console.error(`[csp-aggregate] 输入不可读：${err.message}`);
  process.exit(2);
}

const reports = [];
let unparsed = 0;
for (const line of text.split("\n")) {
  const marker = "[csp-report] ";
  const idx = line.indexOf(marker);
  if (idx === -1) continue;
  const payload = line.slice(idx + marker.length).trim();
  if (!payload) continue;
  try {
    const r = JSON.parse(payload);
    if (r && typeof r === "object") reports.push(r);
    else unparsed++;
  } catch {
    unparsed++;
  }
}

const byKey = new Map();
for (const r of reports) {
  const key = `${r.violatedDirective || "(unknown)"} | ${r.blockedUri || "(empty)"}`;
  byKey.set(key, (byKey.get(key) ?? 0) + 1);
}
const sorted = [...byKey.entries()].sort((a, b) => b[1] - a[1]);

// §6.2 分诊指标
const HIGH_RISK_DIRECTIVES = new Set(["script-src", "script-src-elem", "connect-src", "frame-src"]);
const isExternalHttp = (uri) => /^https?:\/\//.test(uri || "");
const isExtensionNoise = (uri) => /^(chrome|moz|safari-web)-extension:\/\//.test(uri || "");
let highRiskExternal = 0;
let evalCount = 0;
let extensionNoise = 0;
const byDirective = new Map();
const byDocument = new Map();
for (const r of reports) {
  const d = r.violatedDirective || "(unknown)";
  byDirective.set(d, (byDirective.get(d) ?? 0) + 1);
  const doc = r.documentUri || "(empty)";
  byDocument.set(doc, (byDocument.get(doc) ?? 0) + 1);
  if (HIGH_RISK_DIRECTIVES.has(d) && isExternalHttp(r.blockedUri)) highRiskExternal++;
  if (r.blockedUri === "eval") evalCount++;
  if (isExtensionNoise(r.blockedUri) || isExtensionNoise(r.sourceFile)) extensionNoise++;
}

if (jsonMode) {
  console.log(
    JSON.stringify(
      {
        total: reports.length,
        unparsed,
        highRiskExternal,
        eval: evalCount,
        extensionNoise,
        byDirective: Object.fromEntries([...byDirective.entries()].sort((a, b) => b[1] - a[1])),
        byDocument: Object.fromEntries([...byDocument.entries()].sort((a, b) => b[1] - a[1])),
        byDirectiveBlocked: sorted.map(([key, count]) => ({ key, count })),
      },
      null,
      2,
    ),
  );
} else {
  console.log(`[csp-aggregate] 有效报告 ${reports.length} 条，未解析 ${unparsed} 行`);
  console.log(
    `[csp-aggregate] §6.2 指标：高危外部阻塞 ${highRiskExternal}，eval ${evalCount}，扩展噪声 ${extensionNoise}（噪声不加白名单）`,
  );
  console.log("[csp-aggregate] 按 violatedDirective + blockedUri 聚合：");
  for (const [key, count] of sorted) console.log(`  ${count}\t${key}`);
  console.log("[csp-aggregate] 按 documentUri 聚合（核心路径覆盖核对）：");
  for (const [doc, count] of [...byDocument.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${count}\t${doc}`);
  }
}
