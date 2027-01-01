#!/usr/bin/env node
/**
 * 把文件行尾统一成 LF。
 *
 * 为什么需要它：`scripts/check-syntax.mjs` 会拒绝 CRLF 的 `.mjs`，而这类文件的
 * 报错形态极其误导——vite 报 `SyntaxError: Invalid or unexpected token` **不带行号**，
 * 指向 importer 而不是真凶，而 `node --check` 与 esbuild 都通过。
 * 手工转换容易只改一半（编辑器设置各异），所以给个机械工具。
 *
 * 用法：
 *   node scripts/fix-line-endings.mjs              # 修 scripts 下所有 CRLF 的 .mjs
 *   node scripts/fix-line-endings.mjs a.mjs b.ts   # 修指定文件
 *
 * 失败口径（fail-closed，不假成功）：未知选项、指定文件不存在/是目录/读写失败、
 * 无参模式下 scripts 目录不存在，处理完全部目标后退出码为 1；已是 LF 才算跳过。
 *
 * 注意：本文件自己也必须是 LF —— 否则它会拒绝自己（`check-syntax` 会先报它）。
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const SKIP_DIRS = new Set(["node_modules", "dist", ".next", ".turbo", "coverage", ".git"]);

// 递归收集目录下需统一行尾的文件（.mjs/.mts/.ts/.tsx/.json/.md），跳过指定目录
function walk(dir, out) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(join(dir, entry.name), out);
    } else if (entry.isFile() && /\.(mjs|mts|ts|tsx|json|md)$/.test(entry.name)) {
      out.push(join(dir, entry.name));
    }
  }
}

const args = process.argv.slice(2);
const unknown = args.filter((a) => a.startsWith("-"));
if (unknown.length > 0) {
  console.error(`[fix-line-endings] 未知参数：${unknown.join(" ")}（本脚本无选项，只接受文件路径）`);
  process.exit(1);
}

let targets;
if (args.length > 0) {
  targets = args;
} else if (!existsSync("scripts") || !statSync("scripts").isDirectory()) {
  console.error("[fix-line-endings] 无参模式需要 scripts 目录，当前目录下不存在（cwd 不对？）");
  process.exit(1);
} else {
  const out = [];
  walk("scripts", out);
  targets = out.filter((f) => /\.mjs$/.test(f));
}

let fixed = 0;
let skipped = 0;
let failed = 0;
for (const file of targets) {
  let stat;
  try {
    stat = statSync(file);
  } catch {
    console.error(`  失败（不存在）：${file}`);
    failed += 1;
    continue;
  }
  if (!stat.isFile()) {
    console.error(`  失败（不是文件）：${file}`);
    failed += 1;
    continue;
  }
  try {
    const raw = readFileSync(file, "utf8");
    if (!raw.includes("\r\n")) {
      skipped += 1;
      continue;
    }
    // 只动行尾，不碰内容；末尾换行保持原样（有就保留、没有也不擅自加）
    writeFileSync(file, raw.replace(/\r\n/g, "\n"), "utf8");
  } catch (error) {
    console.error(`  失败（读写错误）：${file}：${error.message}`);
    failed += 1;
    continue;
  }
  console.log(`  已转 LF：${relative(process.cwd(), file)}`);
  fixed += 1;
}

console.log(`[fix-line-endings] 转换 ${fixed} 个，跳过 ${skipped} 个（已是 LF），失败 ${failed} 个`);
if (failed > 0) process.exitCode = 1;
