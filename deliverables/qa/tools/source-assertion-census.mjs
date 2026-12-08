#!/usr/bin/env node
/**
 * QA 自查工具（只读）：source-assertion 型测试普查。
 *
 * 不自己发明路径抽取：复用仓库既有的 scripts/lib/test-impact.mjs#pathLiteralDeps
 * （pre-commit 选测器同款口径，认 readFileSync / spawn 的字面量路径与分段拼接），
 * 把「读源码断言」与「读夹具数据」「spawn 脚本」分开计数。
 *
 * 分类：
 *  A 源码文本断言型：路径字面量命中 src/ 或门禁脚本（scripts/*.mjs|ts、.github/workflows/），
 *    且文件内有 toContain / toMatch / toMatchInlineSnapshot 文本断言。
 *  B 脚本执行型：有 execFileSync / execSync / spawnSync / spawn 调用（跑门禁脚本、断言 rc/输出）。
 *  C 数据/配置读取型：只有 test/、data/、fixtures/、*.json 之类夹具路径，没有 src 目标。
 *  D 普通 import 型：没有路径字面量读取。
 *  C 类不进 A/B；A 与 B 可重叠（同一文件既读源码又跑脚本）。
 *
 * 钉字面量（高风险子集）：toContain('...') 字符串 ≥30 字符，或 toMatch(/.../) 正则正文中
 * 连续非元字符文本 ≥30 字符。
 *
 * 用法：
 *   node deliverables/qa/tools/source-assertion-census.mjs <filelist.txt> [--json out.json] [--md out.md]
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { pathLiteralDeps } from "../../../scripts/lib/test-impact.mjs";

const listPath = process.argv[2];
const jsonIdx = process.argv.indexOf("--json");
const mdIdx = process.argv.indexOf("--md");
const jsonOut = jsonIdx > -1 ? resolve(process.argv[jsonIdx + 1]) : null;
const mdOut = mdIdx > -1 ? resolve(process.argv[mdIdx + 1]) : null;
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

const files = readFileSync(resolve(listPath), "utf8")
  .split(/\r?\n/)
  .map((s) => s.trim())
  .filter(Boolean);

const SPAWN_RE = /\b(?:execFileSync|execSync|spawnSync|execFile|spawn)\s*\(/;
const TEXT_ASSERT_RE = /\.(?:toContain|toMatch|toMatchInlineSnapshot|toContainEqual)\s*\(/;
const SRC_TARGET_RE = /^(?:apps\/(?:api|web|web-overlay)\/src|packages\/[^/]+\/src)\/|^scripts\/[^/]+\.(?:mjs|ts|mjs)$|^\.github\/workflows\//;
const DATA_TARGET_RE = /^(?:apps\/[^/]+\/test|packages\/[^/]+\/test|data|e2e|docs)\//;

function stringLiterals(text) {
  const out = [];
  const re = /\.(?:toContain|toEqual|toBe)\s*\(\s*(['"`])((?:\\.|(?!\1)[\s\S])*?)\1\s*\)/g;
  let m;
  while ((m = re.exec(text))) out.push(m[2]);
  return out;
}

function regexLiterals(text) {
  const out = [];
  const re = /\.toMatch\s*\(\s*\/((?:\\.|[^/\n])+)\/[gimsuy]*\s*\)/g;
  let m;
  while ((m = re.exec(text))) out.push(m[1]);
  return out;
}

function longestLiteralRunInRegex(body) {
  const stripped = body
    .replace(/\\./g, "x")
    .replace(/\[[^\]]*\]/g, "x")
    .replace(/[.*+?^${}()|[\]\\]/g, "x");
  return Math.max(0, ...stripped.split(/x+/).map((s) => s.trim().length));
}

const rows = [];
for (const rel of files) {
  const abs = resolve(ROOT, rel);
  if (!existsSync(abs)) continue;
  const text = readFileSync(abs, "utf8");
  const deps = [...pathLiteralDeps(text)];
  const srcDeps = deps.filter((d) => SRC_TARGET_RE.test(d));
  const dataDeps = deps.filter((d) => DATA_TARGET_RE.test(d));
  const spawns = SPAWN_RE.test(text);
  const textAssert = TEXT_ASSERT_RE.test(text);
  const isSourceAssertion = srcDeps.length > 0 && textAssert;
  const isScriptRunner = spawns;
  const isDataReader = !isSourceAssertion && dataDeps.length > 0;
  const lits = stringLiterals(text);
  const regs = regexLiterals(text);
  const longLits = lits.filter((s) => s.length >= 30);
  const longRegex = regs.filter((r) => longestLiteralRunInRegex(r) >= 30);
  const isPinned = isSourceAssertion && (longLits.length > 0 || longRegex.length > 0);
  rows.push({
    file: rel,
    srcDeps: srcDeps.slice(0, 5),
    dataDeps: dataDeps.slice(0, 3),
    isSourceAssertion,
    isScriptRunner,
    isDataReader,
    isPinned,
    longLiteralCount: longLits.length,
    longRegexCount: longRegex.length,
    maxLiteralLen: Math.max(0, ...lits.map((s) => s.length)),
    maxRegexRun: Math.max(0, ...regs.map(longestLiteralRunInRegex)),
    sample: longLits[0]?.slice(0, 100) ?? "",
  });
}

const byDir = {};
for (const r of rows) {
  const parts = r.file.split("/");
  const top = parts[0] === "packages" ? `packages/${parts[1]}` : parts[0] === "apps" ? `${parts[0]}/${parts[1]}` : parts[0];
  byDir[top] ??= { files: 0, sourceAssertion: 0, scriptRunner: 0, dataReader: 0, pinned: 0 };
  byDir[top].files += 1;
  if (r.isSourceAssertion) byDir[top].sourceAssertion += 1;
  if (r.isScriptRunner) byDir[top].scriptRunner += 1;
  if (r.isDataReader) byDir[top].dataReader += 1;
  if (r.isPinned) byDir[top].pinned += 1;
}

const stats = {
  scanned: rows.length,
  sourceAssertion: rows.filter((r) => r.isSourceAssertion).length,
  pinned: rows.filter((r) => r.isPinned).length,
  scriptRunner: rows.filter((r) => r.isScriptRunner).length,
  dataReader: rows.filter((r) => r.isDataReader).length,
  plainImport: rows.filter((r) => !r.isSourceAssertion && !r.isScriptRunner && !r.isDataReader).length,
  overlapSourceAndSpawn: rows.filter((r) => r.isSourceAssertion && r.isScriptRunner).length,
  byDir,
};

const pct = (n) => `${((n / stats.scanned) * 100).toFixed(1)}%`;
const md = [];
md.push("# source-assertion 型测试普查（自动生成）");
md.push("");
md.push(`- 扫描测试文件：${stats.scanned}`);
md.push(`- A 源码文本断言型：${stats.sourceAssertion}（${pct(stats.sourceAssertion)}）`);
md.push(`- A 中钉长字面量（≥30 字符）：${stats.pinned}（占 A 的 ${((stats.pinned / stats.sourceAssertion) * 100).toFixed(1)}%）`);
md.push(`- B 脚本执行型（spawn/exec）：${stats.scriptRunner}（${pct(stats.scriptRunner)}）`);
md.push(`- C 仅数据/夹具读取型：${stats.dataReader}（${pct(stats.dataReader)}）`);
md.push(`- D 普通 import 型：${stats.plainImport}（${pct(stats.plainImport)}）`);
md.push(`- A∩B（既读源码又跑脚本）：${stats.overlapSourceAndSpawn}`);
md.push("");
md.push("## 按目录");
md.push("");
md.push("| 目录 | 文件 | A 源码断言 | B 脚本执行 | C 数据读取 | A 中钉字面量 |");
md.push("| --- | --- | --- | --- | --- | --- |");
for (const [d, v] of Object.entries(byDir).sort((a, b) => b[1].sourceAssertion - a[1].sourceAssertion))
  md.push(`| ${d} | ${v.files} | ${v.sourceAssertion} | ${v.scriptRunner} | ${v.dataReader} | ${v.pinned} |`);
md.push("");
md.push("## A 类中钉长字面量最多的 40 个文件");
md.push("");
md.push("| 文件 | 长字符串字面量 | 长正则字面量 | 最长字面量 | 示例 |");
md.push("| --- | --- | --- | --- | --- |");
for (const r of rows.filter((x) => x.isPinned).sort((a, b) => b.longLiteralCount + b.longRegexCount - (a.longLiteralCount + a.longRegexCount)).slice(0, 40))
  md.push(`| ${r.file} | ${r.longLiteralCount} | ${r.longRegexCount} | ${Math.max(r.maxLiteralLen, r.maxRegexRun)} | ${r.sample.replace(/\|/g, "\\|")} |`);
md.push("");
md.push("## A 类全清单");
md.push("");
for (const r of rows.filter((x) => x.isSourceAssertion).sort((a, b) => a.file.localeCompare(b.file)))
  md.push(`- ${r.file}${r.isPinned ? " [钉]" : ""} → ${r.srcDeps.join(", ")}`);
md.push("");
md.push("## B 类全清单（脚本执行型）");
md.push("");
for (const r of rows.filter((x) => x.isScriptRunner).sort((a, b) => a.file.localeCompare(b.file))) md.push(`- ${r.file}`);

const mdText = md.join("\n");
if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ stats, rows }, null, 2), "utf8");
if (mdOut) writeFileSync(mdOut, mdText, "utf8");
console.log(mdText.slice(0, 3500));
console.log("\n[stats]", JSON.stringify(stats, null, 2).slice(0, 2500));
