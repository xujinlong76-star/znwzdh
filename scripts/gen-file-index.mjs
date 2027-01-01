#!/usr/bin/env node
/**
 * 生成 / 校验 docs/CODEBASE_FILE_INDEX.md —— 全量文件索引（生成物）。
 *
 * 背景（2026-12-03 深度研究 M-18）：旧索引手工维护 851 条，与实物差一个
 * 数量级（web-overlay 自述 202 个文件、实测已跟踪 9,112；apps/api 自述
 * 13 个测试文件、实测 264），且无门禁兜住漂移。改为生成物：
 *
 * 口径与 docs/metrics.json 一致（git ls-files 已跟踪文件，环境无关）：
 *   - 按顶层区域分组，逐条列路径与行数（文本文件实测行数）
 *   - 二进制资源（图片/字体/压缩包等）只计数、不逐条列出
 *   - --check 进 verify/CI：索引与已跟踪文件集漂移即红
 *
 * 用法：
 *   node scripts/gen-file-index.mjs            # 重新生成
 *   node scripts/gen-file-index.mjs --check    # 漂移即 exit 1
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseGenFileIndexArgs } from "./gen-file-index-args.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "docs", "CODEBASE_FILE_INDEX.md");
let check;
try {
  check = parseGenFileIndexArgs(process.argv.slice(2)).check;
} catch (err) {
  console.error(`[file-index] ❌ ${err.message}`);
  process.exit(2);
}

const BINARY_EXT = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".bmp", ".avif",
  ".woff", ".woff2", ".ttf", ".otf", ".eot",
  ".zip", ".gz", ".tar", ".7z", ".pdf", ".mp4", ".webm", ".mp3", ".wav",
  ".wasm", ".node", ".bin", ".db", ".sqlite",
]);

function sectionOf(p) {
  if (!p.includes("/")) return "根级文件";
  const [a, b] = p.split("/");
  if (a === "apps" || a === "packages") return `${a}/${b}`;
  return a;
}

function lineCount(p) {
  const ext = p.slice(p.lastIndexOf(".")).toLowerCase();
  if (BINARY_EXT.has(ext)) return null;
  try {
    const buf = readFileSync(join(ROOT, p));
    if (buf.includes(0)) return null;
    if (buf.length === 0) return 0;
    const s = buf.toString("utf8");
    return s.endsWith("\n") ? s.split("\n").length - 1 : s.split("\n").length;
  } catch {
    return null;
  }
}

function build() {
  // -z + quotepath=false：中文路径不被引号转义，否则区域分组与行数读取全错位。
  const files = execFileSync("git", ["-c", "core.quotepath=false", "ls-files", "-z"], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\0").filter(Boolean).sort();
  const sections = new Map();
  for (const f of files) {
    const s = sectionOf(f);
    if (!sections.has(s)) sections.set(s, []);
    sections.get(s).push(f);
  }
  const order = [...sections.keys()].sort((a, b) =>
    a === "根级文件" ? -1 : b === "根级文件" ? 1 : a.localeCompare(b));
  let listed = 0, binary = 0;
  const lines = [];
  lines.push("# 58q8 — 全量代码文件索引（生成物）");
  lines.push("");
  lines.push("> 本文件由 `node scripts/gen-file-index.mjs` 生成，**不要手改**；`--check` 已进 verify/CI，漂移即红。");
  lines.push("> 口径与 [`metrics.json`](./metrics.json) 一致：`git ls-files` 已跟踪文件。二进制资源（图片/字体等）只计数、不逐条列出；行数为文本文件实测行数。");
  lines.push("> 架构原理与模块协作见 [`CODEBASE_OVERVIEW.md`](./CODEBASE_OVERVIEW.md)；各文件职责以源码头注释为准，本索引只做「文件在哪」的全量登记。");
  lines.push(`> 生成时间：${new Date().toISOString()}（--check 比对时忽略本行）`);
  // 规模速览（B13 文档数字守卫）：三项数字生成时实测，docs-truth 测试钉死漂移。
  // 路由插件 = server.ts 内 `await app.register(<X>Routes, ...)` 的行数（不含 cors / rateLimit 横切插件）。
  const webPkg = JSON.parse(readFileSync(join(ROOT, "apps/web-overlay/package.json"), "utf8"));
  const nextMajor = String(webPkg.dependencies?.next ?? "").split(".")[0];
  const serverSrc = readFileSync(join(ROOT, "apps/api/src/server.ts"), "utf8");
  const routePlugins = [...serverSrc.matchAll(/^\s*await app\.register\(\w+Routes,/gm)].length;
  const metrics = JSON.parse(readFileSync(join(ROOT, "docs/metrics.json"), "utf8"));
  lines.push(`> 规模速览（生成时实测）：前端 Next.js ${nextMajor}（\`apps/web-overlay/package.json\`：next ${webPkg.dependencies?.next} / React ${webPkg.dependencies?.react}）；后端 \`apps/api/src/server.ts\` 注册 ${routePlugins} 个路由插件；数据 共 ${metrics.tables} 张表（口径见 \`docs/metrics.json\`）。`);
  lines.push("");
  lines.push("## 总览");
  lines.push("");
  lines.push("| 区域 | 已跟踪文件 | 逐条列出 | 二进制资源（仅计数） |");
  lines.push("| :--- | ---: | ---: | ---: |");
  const stats = [];
  for (const s of order) {
    const fs = sections.get(s);
    let bin = 0, rows = 0;
    for (const f of fs) {
      if (f === "docs/CODEBASE_FILE_INDEX.md") continue;
      if (lineCount(f) === null) bin++; else rows++;
    }
    stats.push({ s, total: fs.length, listed: rows, bin });
    listed += rows; binary += bin;
    lines.push(`| \`${s}\` | ${fs.length} | ${rows} | ${bin} |`);
  }
  lines.push(`| **合计** | **${files.length}** | **${listed}** | **${binary}** |`);
  lines.push("");
  for (const { s } of stats) {
    lines.push(`## \`${s}\``);
    lines.push("");
    lines.push("| 文件 | 行数 |");
    lines.push("| :--- | ---: |");
    for (const f of sections.get(s)) {
      // 索引文件自身不逐条列出：它的行数随生成内容变化，自引用会让 --check 永不稳定。
      if (f === "docs/CODEBASE_FILE_INDEX.md") continue;
      const n = lineCount(f);
      if (n === null) continue;
      lines.push(`| \`${f}\` | ${n} |`);
    }
    lines.push("");
  }
  return lines.join("\n") + "\n";
}

function normalize(s) {
  return s.replace(/^> 生成时间：.*$/m, "> 生成时间：<normalized>");
}

const generated = build();
if (check) {
  if (!existsSync(OUT)) {
    console.error("[file-index] ❌ docs/CODEBASE_FILE_INDEX.md 不存在，请先生成");
    process.exit(1);
  }
  const current = readFileSync(OUT, "utf8");
  if (normalize(current) === normalize(generated)) {
    console.log("[file-index] ✅ 索引与已跟踪文件集一致");
  } else {
    const currentLines = normalize(current).split("\n");
    const generatedLines = normalize(generated).split("\n");
    const maxLines = Math.max(currentLines.length, generatedLines.length);
    const firstDiff = Array.from({ length: maxLines }, (_, i) => i).find(
      (i) => currentLines[i] !== generatedLines[i],
    );
    console.error("[file-index] ❌ 索引漂移：PR 阶段勿带三件套（方案 B2，合并后由 regen job 统一重出）；main 上出现此红说明 regen 未落地，查 regen-generated-docs workflow");
    if (firstDiff !== undefined) {
      console.error(`[file-index] 首个差异行 ${firstDiff + 1}`);
      console.error(`[file-index] 当前：${JSON.stringify(currentLines[firstDiff] ?? "<missing>")}`);
      console.error(`[file-index] 生成：${JSON.stringify(generatedLines[firstDiff] ?? "<missing>")}`);
    }
    process.exit(1);
  }
} else {
  writeFileSync(OUT, generated);
  console.log(`[file-index] 已生成 ${OUT}`);
}
