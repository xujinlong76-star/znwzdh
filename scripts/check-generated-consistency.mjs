#!/usr/bin/env node
/**
 * 跨生成物一致性校验（GOV-28 / R3-97）：只读比对三份生成物的公共口径。
 *
 * 背景：docs/metrics.json、docs/docs-index.json、docs/CODEBASE_FILE_INDEX.md
 * 各自的 --check 只拦单文件漂移，不管互相矛盾——2026-12-07 三份生成物
 * 生成时间相差 6 小时，metrics.json 写 docsMd 176 / testFiles 1492，
 * docs-index.json 写 docsMdDisk 177，磁盘实测 testFiles 已是 1515，
 * 三份文件各自 --check 全绿，交叉比对无人做（GOV-28）。
 *
 * 本脚本只读，不写任何文件；矛盾即 exit 1，全部一致 exit 0。
 * 接线：scripts/verify.mjs（“跨生成物一致性”）与 ci.yml verify-gates。
 *
 * 口径（全部取自三份生成物本身 + git ls-files，不估算）：
 *   1. docsMd：metrics.docsMd == docs-index.counts.docsMdDisk
 *      == docs-index.docs 条目数。
 *   2. testFiles：metrics.testFiles == FILE_INDEX 逐条列出中
 *      *.test.* / *.spec.* 的行数（与 gen-docs-metrics.mjs 的
 *      TEST_FILE_RE 同款正则；测试文件均为文本，全部在逐条列出中，
 *      FILE_INDEX 自身不是测试文件）。
 *   3. check 脚本数：metrics.scriptsIndex.topLevelCheckMjs
 *      == docs-index.counts.scriptsCheckMjs
 *      == docs-index.scripts.checkMjs 条目数。
 *   4. FILE_INDEX 合计自洽：合计 total == listed + binary + 1，
 *      且 listed == 逐条列出行数（不含总览表的区域行）；合计 total
 *      == git ls-files 计数（git 不可用时打印提示并跳过此项，
 *      不判红——无 git 环境不应假红，CI 有 git）。
 *      total 比 listed + binary 多的 1 是 FILE_INDEX 自身：
 *      gen-file-index.mjs 的 build() 在两个计数循环里都跳过
 *      docs/CODEBASE_FILE_INDEX.md（自引用会让 --check 永不稳定），
 *      但 section total 与合计 total 仍把它计入（git ls-files 有它）。
 *
 * 用法：node scripts/check-generated-consistency.mjs [--root <dir>]
 *   --root 仅供测试夹具只读驱动；生产/门禁不传，走仓库根。
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
// --root <dir>：只读校验指定夹具根目录（测试用）；默认仍为仓库根，CLI 行为不变。
const rootArg = process.argv.indexOf("--root");
const ROOT = rootArg >= 0 ? resolve(process.argv[rootArg + 1] ?? ".") : DEFAULT_ROOT;
const TEST_FILE_RE = /\.(test|spec)\.(ts|tsx|mjs)$/;

const problems = [];
const notes = [];

function check(label, values) {
  const uniq = [...new Set(values.map((v) => String(v)))];
  if (uniq.length === 1) {
    console.log(`[generated-consistency] ✓ ${label}: ${uniq[0]}`);
  } else {
    const msg = `${label} 不一致：${values.join(" vs ")}`;
    console.log(`[generated-consistency] ✗ ${msg}`);
    problems.push(msg);
  }
}

const metrics = JSON.parse(readFileSync(join(ROOT, "docs", "metrics.json"), "utf8"));
const docsIndex = JSON.parse(readFileSync(join(ROOT, "docs", "docs-index.json"), "utf8"));
const fileIndexText = readFileSync(join(ROOT, "docs", "CODEBASE_FILE_INDEX.md"), "utf8");

// FILE_INDEX 逐条列出行：只数总览表之后的 `## <区域>` 节里的行，
// 总览表的区域行（`根级文件`、`.github`、…）不是文件，不能计入。
const lines = fileIndexText.split(/\r?\n/);
const firstSection = lines.findIndex((l) => /^## `/.test(l));
const rowRe = /^\| `([^`]+)` \| (\d+) \|/;
const listed = [];
for (let i = Math.max(firstSection, 0); i < lines.length; i += 1) {
  const m = rowRe.exec(lines[i]);
  if (m) listed.push(m[1]);
}
const totalMatch = /\| \*\*合计\*\* \| \*\*(\d+)\*\* \| \*\*(\d+)\*\* \| \*\*(\d+)\*\* \|/.exec(fileIndexText);
if (!totalMatch) {
  problems.push("FILE_INDEX 未找到合计行（| **合计** | **total** | **listed** | **binary** |）");
} else {
  const [, total, listedN, binaryN] = totalMatch.map(Number);
  check("FILE_INDEX 合计 total == listed + binary + 1（+1 是 FILE_INDEX 自身，见头注释）", [total, listedN + binaryN + 1]);
  check("FILE_INDEX 合计 listed == 逐条列出行数", [listedN, listed.length]);
  // --root 夹具模式跳过 git 交叉比对（夹具无法造真实 tracked 文件；与无 git 环境同口径，不假红）。
  if (rootArg < 0) try {
    const tracked = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" })
      .split("\n")
      .filter(Boolean).length;
    check("FILE_INDEX 合计 total == git ls-files 计数", [total, tracked]);
  } catch {
    notes.push("git ls-files 不可用，跳过合计 total 与 git 计数的交叉比对（CI 有 git，会比对）");
  }
}

check("docsMd（metrics.docsMd / docs-index.counts.docsMdDisk / docs-index.docs 条目数）", [
  metrics.docsMd,
  docsIndex.counts.docsMdDisk,
  docsIndex.docs.length,
]);
check("testFiles（metrics.testFiles / FILE_INDEX 逐条列出的测试文件行数）", [
  metrics.testFiles,
  listed.filter((p) => TEST_FILE_RE.test(p)).length,
]);
check("check 脚本数（metrics.scriptsIndex.topLevelCheckMjs / docs-index.counts.scriptsCheckMjs / docs-index.scripts.checkMjs 条目数）", [
  metrics.scriptsIndex.topLevelCheckMjs,
  docsIndex.counts.scriptsCheckMjs,
  docsIndex.scripts.checkMjs.length,
]);

for (const n of notes) console.log(`[generated-consistency] 注：${n}`);
if (problems.length) {
  console.error("[generated-consistency] ❌ 跨生成物不一致（各自 --check 仍可能全绿）：");
  for (const p of problems) console.error(`  - ${p}`);
  console.error("  修法：重生成漂移的那份生成物（gen-docs-metrics / gen-docs-index / gen-file-index），不要只改数字。");
  process.exit(1);
}
console.log("[generated-consistency] ✅ 三份生成物公共口径一致。");
