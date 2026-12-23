#!/usr/bin/env node
/**
 * 分批跑 vitest 单测：规避 Windows CreateProcess 命令行 8191 字符上限。
 *
 * ## 为什么需要它
 *
 * 直接把全量测试文件（绝对路径）拼成一条 `vitest run <files...>` 时，Windows
 * 的 CreateProcess 命令行上限是 8191 字符，长路径会直接把命令截断或让子进程
 * 起不来（报错形如 "The command line is too long" / exit 1 且零用例执行）。
 * 本脚本把测试文件转成**相对仓库根的路径**并按累计字符长度自适应分批，
 * 每批一次独立的 vitest 调用，单批命令行远低于上限。
 *
 * ## 口径不变（与 `pnpm test` / CI 分片一致）
 *
 * - 只枚举 vitest 实际收集的文件（vitest.config.ts 的 include/exclude 口径），
 *   不额外按目录/词根过滤，不漏测、不重复测；
 * - 每批仍是 `vitest run <文件列表> --reporter=default ...`，即同一 run 模式、
 *   同一 reporter，与直接跑全量的语义一致；
 * - `pnpm test` 的 junit reporter 通过 `--reporter` 透传参数保留（见 `--` 之后）。
 *
 * ## 用法
 *
 *   node scripts/test-batched.mjs                       # 默认自动分批（每批上限 6000 字符）
 *   node scripts/test-batched.mjs --max-chars 4000      # 更保守（命令行余量更大）
 *   node scripts/test-batched.mjs --dry-run             # 只打印分批计划，不跑测试
 *   node scripts/test-batched.mjs --limit-batches 1     # 只跑前 N 批（本地自测用，默认全量）
 *   node scripts/test-batched.mjs -- --reporter=default # 透传额外参数给 vitest
 *
 * 退出码：0 = 全部批次通过；1 = 有批次失败；2 = 用法错误/无测试文件。
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const VITEST = resolve(ROOT, "node_modules/vitest/vitest.mjs");
const P = "[test-batched] ";

// Windows CreateProcess 上限 8191；6000 给 node 可执行路径/reporter 参数留余量。
// 参数可下调（--max-chars），不接受超过 8000（会重新逼近系统上限）。
let maxChars = 6000;
let dryRun = false;
let limitBatches = 0;
const passthrough = [];
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--") {
    passthrough.push(...argv.slice(i + 1));
    break;
  }
  if (a === "--dry-run") {
    dryRun = true;
  } else if (a === "--limit-batches") {
    const n = Number(argv[++i]);
    if (!Number.isInteger(n) || n < 1) {
      console.error(P + "--limit-batches 必须是正整数");
      process.exit(2);
    }
    limitBatches = n;
  } else if (a === "--max-chars") {
    const n = Number(argv[++i]);
    if (!Number.isInteger(n) || n < 1000 || n > 8000) {
      console.error(P + "--max-chars 必须是 1000..8000 的整数");
      process.exit(2);
    }
    maxChars = n;
  } else {
    console.error(P + "未知参数：" + a + "（透传参数请放在 -- 之后）");
    process.exit(2);
  }
}

if (!existsSync(VITEST)) {
  console.error(P + "找不到 vitest：" + VITEST + "（先 pnpm install）");
  process.exit(2);
}

// 用 vitest 自己的 list 能力枚举"实际会被收集"的文件，保证口径与 pnpm test 一致，
// 不用自己实现 glob（避免与 vitest.config.ts 的 include/exclude 漂移）。
const list = spawnSync(
  process.execPath,
  [VITEST, "list"],
  { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
);
if (list.error || list.status !== 0) {
  console.error(P + "vitest list 失败（exit " + list.status + "）：" + (list.stderr || "").slice(-2000));
  process.exit(2);
}
let files = [];
try {
  const parsed = JSON.parse(list.stdout.trim());
  const collect = (node) => {
    if (Array.isArray(node)) return node.forEach(collect);
    if (!node || typeof node !== "object") return;
    if (typeof node.file === "string") files.push(node.file);
    if (Array.isArray(node.tasks)) node.tasks.forEach(collect);
    if (Array.isArray(node.testResults)) node.testResults.forEach(collect);
  };
  collect(parsed);
} catch {
  // vitest 5.x 的 `list` 默认输出是逐测试用例的纯文本：
  //   <文件> > <套件> > <用例名>
  // 文件名取第一个 " > " 之前的部分；重复文件稍后去重。
  for (const line of list.stdout.split(/\r?\n/)) {
    const file = line.split(" > ")[0].trim();
    if (file && /\.test\.[cm]?[jt]sx?$/.test(file)) files.push(file);
  }
}
// 去重 + 相对路径（关键：不把绝对路径拼进命令行）
files = [...new Set(files)]
  .map((f) => relative(ROOT, resolve(f)).split(sep).join("/"))
  .filter((f) => f && !f.startsWith(".."))
  .sort();
if (files.length === 0) {
  console.error(P + "vitest list 未返回任何测试文件（收集口径为空）");
  process.exit(2);
}

// 按累计字符长度自适应分批：每批命令行 = 文件参数总长 + 空格分隔 + reporter 余量。
const batches = [];
let current = [];
let currentLen = 0;
for (const f of files) {
  const add = f.length + 1; // 1 = 参数间空格
  if (current.length > 0 && currentLen + add > maxChars) {
    batches.push(current);
    current = [];
    currentLen = 0;
  }
  current.push(f);
  currentLen += add;
}
if (current.length) batches.push(current);

console.log(P + files.length + " 个测试文件 / " + batches.length + " 批（每批命令行上限 " + maxChars + " 字符，相对路径）");
batches.forEach((b, i) => {
  console.log(P + "第 " + (i + 1) + "/" + batches.length + " 批：" + b.length + " 文件，" + b.join(" ").length + " 字符");
});
if (dryRun) {
  console.log(P + "--dry-run：不执行测试");
  process.exit(0);
}

const runBatches = limitBatches > 0 ? batches.slice(0, limitBatches) : batches;
if (limitBatches > 0) console.log(P + "--limit-batches=" + limitBatches + "：只跑前 " + runBatches.length + " 批");

let failed = 0;
for (let i = 0; i < runBatches.length; i++) {
  const args = [VITEST, "run", ...runBatches[i], ...passthrough];
  console.log("\n" + P + "=== 第 " + (i + 1) + "/" + runBatches.length + " 批 ===");
  const r = spawnSync(process.execPath, args, { cwd: ROOT, stdio: "inherit" });
  if (r.error || r.status !== 0) {
    failed++;
    console.error(P + "第 " + (i + 1) + " 批失败（exit " + r.status + "）");
  }
}
console.log("\n" + P + "完成：" + (runBatches.length - failed) + "/" + runBatches.length + " 批通过");
process.exit(failed > 0 ? 1 : 0);
