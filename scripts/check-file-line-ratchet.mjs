#!/usr/bin/env node
/**
 * 文件行数棘轮守卫（巨型模块止增殖 · 深度研究 P1-5 批一）
 *
 * 背景：2026-12-03 全站深度研究（part-maintainability M-07）实测出
 * navhub-api.ts 4,537 行、search-palette.tsx 3,711 行等一批巨型模块，
 * 职责混杂、并行改动冲突高。分批拆分需要数周，拆分期间不能让存量
 * 继续长、也不能再长出新的巨型文件——本守卫采用**按文件基线、只降不升**：
 *   - 阈值 1,000 行（实测分布：作用域内 1,720 个源码文件，>1,000 行者
 *     64 个、占 3.7%；阈值取 1,000 使登记面聚焦真巨石，又不放过新文件
 *     长到 1,400 行这类「准巨石」）；
 *   - 现存超阈值文件逐个登记在 scripts/file-line-ratchet-baseline.json
 *     （含拆分批次），实际行数 > 基线 → 失败（回增）；
 *   - 不在基线里的文件超过阈值 → 失败（新增巨石）；
 *   - 实际行数 < 基线 → 通过，并提示跑 --update-baseline 收紧（棘轮才不会松）；
 *   - 基线登记的文件不存在（已删除/改名）→ 失败，登记必须同批清理，
 *     防止登记表与实物脱节后守卫形同虚设。
 *
 * 作用域（只认源码事实源，生成物不算）：
 *   apps/{web-overlay,api,mcp}/src、packages/<pkg>/src、scripts/ 顶层、
 *   extensions/ 下的 .ts/.tsx/.mts/.mjs/.js/.cjs；
 *   排除 *.test.* / *.spec.*（测试文件合法地长）、*.generated.ts、
 *   *.d.ts、apps/web（vendor+镜像生成物，事实源是 overlay）。
 *
 * 行数口径与 wc -l 一致（数换行符；末行无换行也计一行）。
 * 文件枚举走 git ls-files（只认已跟踪文件，与仓库「已跟踪才算数」纪律一致）。
 *
 * 模式：
 *   默认            全量扫描与基线逐文件对照（CI / governance 用）。
 *   --update-baseline  只收紧：把已有基线条目下调到实际行数、移除已降到
 *                   阈值以下的条目。**拒绝**新增条目与抬高基线——新巨石
 *                   必须人工在基线里登记批次并在提交说明里给理由，
 *                   不许 --update-baseline 静默放行。
 *   --report-only   报告模式（R3-69/CQ-01 接线第一阶段）：违规逐条打
 *                   ::warning::，退出码恒为 0，绝不拦 PR。先跑 2 周观察
 *                   噪音，同步清零 32 项存量违规（排期见 PR 说明），排期
 *                   落地后再切强制；未清零前禁止把本档接进 CI 强制步。
 *   --json          机器可读输出。
 *
 * 退出码：0 通过；1 发现回增/新增巨石/登记脱节；2 无法取证
 * （基线缺失或坏、git 不可用、参数错误）。取证失败绝不退化成「通过」。
 *
 * R7 证伪：scripts/check-file-line-ratchet.test.mjs 回放「给基线文件加行」
 * 与「新文件超阈值」两类真实旧错形态，断言本守卫判红。
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const P = "[file-line-ratchet] ";
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASELINE_FILE = "scripts/file-line-ratchet-baseline.json";
export const DEFAULT_THRESHOLD = 1000;

const USAGE = `用法：node scripts/check-file-line-ratchet.mjs [--update-baseline] [--json] [--report-only]
            [--root=<dir>] [--baseline=<file>]`;

export function parseArgs(argv) {
  const opts = { update: false, json: false, reportOnly: false, root: REPO_ROOT, baseline: null };
  for (const arg of argv) {
    if (arg === "--update-baseline") opts.update = true;
    else if (arg === "--json") opts.json = true;
    else if (arg === "--report-only") opts.reportOnly = true;
    else if (arg.startsWith("--root=")) opts.root = resolve(arg.slice("--root=".length));
    else if (arg.startsWith("--baseline=")) opts.baseline = resolve(arg.slice("--baseline=".length));
    else if (arg === "--help" || arg === "-h") {
      console.log(USAGE);
      process.exit(0);
    } else {
      console.error(`${P}未知参数：${arg}\n${USAGE}`);
      process.exit(2);
    }
  }
  opts.baseline ??= resolve(opts.root, BASELINE_FILE);
  return opts;
}

/** 行数口径与 wc -l 一致：数换行；空文件 0 行；末行无换行也计一行。 */
export function countLines(text) {
  if (text === "") return 0;
  const parts = text.split("\n");
  return text.endsWith("\n") ? parts.length - 1 : parts.length;
}

const SOURCE_EXT_RE = /\.(ts|tsx|mts|mjs|js|cjs)$/;

/** 是否在棘轮作用域内（只认源码事实源，生成物与测试不算）。 */
export function inScope(relPath) {
  const p = relPath.replace(/\\/g, "/");
  if (!SOURCE_EXT_RE.test(p)) return false;
  if (/\.test\./.test(p) || /\.spec\./.test(p)) return false;
  if (p.endsWith(".generated.ts") || p.endsWith(".d.ts")) return false;
  if (p.startsWith("apps/web/")) return false;
  if (/^apps\/(web-overlay|api|mcp)\/src\//.test(p)) return true;
  if (/^packages\/[^/]+\/src\//.test(p)) return true;
  if (/^scripts\/[^/]+$/.test(p)) return true;
  if (p.startsWith("extensions/")) return true;
  return false;
}

/**
 * 棘轮判定（纯函数，供自测回放旧错）。
 * counts: Map<path, lines>（作用域内全部已跟踪文件的实际行数）
 * baseline: { threshold, files: { [path]: { lines, batch } } }
 * 返回 { violations, tighten, cleared }：
 *   violations: [{ file, kind: 'grew'|'new-oversized'|'missing', base?, count? }]
 *   tighten:    [{ file, base, count }]  已变短，可下调基线
 *   cleared:    [{ file, base, count }]  已降到阈值以下，可移出基线
 */
export function evaluate(counts, baseline) {
  const threshold = baseline.threshold ?? DEFAULT_THRESHOLD;
  const files = baseline.files ?? {};
  const violations = [];
  const tighten = [];
  const cleared = [];
  for (const [file, entry] of Object.entries(files)) {
    const base = entry?.lines;
    if (!counts.has(file)) {
      violations.push({ file, kind: "missing", base });
      continue;
    }
    const count = counts.get(file);
    if (count > base) violations.push({ file, kind: "grew", base, count });
    else if (count <= threshold) cleared.push({ file, base, count });
    else if (count < base) tighten.push({ file, base, count });
  }
  for (const [file, count] of counts.entries()) {
    if (file in files) continue;
    if (count > threshold) violations.push({ file, kind: "new-oversized", count });
  }
  const byFile = (a, b) => a.file.localeCompare(b.file);
  violations.sort(byFile);
  tighten.sort(byFile);
  cleared.sort(byFile);
  return { violations, tighten, cleared };
}

export function readBaseline(path) {
  if (!existsSync(path)) return { error: `基线文件不存在：${path}` };
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    return { error: `基线文件解析失败：${path}（${err instanceof Error ? err.message : String(err)}）` };
  }
  if (typeof parsed !== "object" || parsed === null || typeof parsed.files !== "object" || parsed.files === null) {
    return { error: `基线文件形状非法：${path}（须含 files 对象）` };
  }
  for (const [file, entry] of Object.entries(parsed.files)) {
    if (typeof entry?.lines !== "number" || !Number.isInteger(entry.lines) || entry.lines <= 0) {
      return { error: `基线条目非法：${file}（lines 须为正整数）` };
    }
    if (typeof entry?.batch !== "string" || entry.batch.trim() === "") {
      return { error: `基线条目非法：${file}（batch 须登记拆分批次）` };
    }
  }
  return { baseline: parsed };
}

/** 作用域内全部已跟踪文件的实际行数。git 不可用时抛错（取证失败）。 */
export function collectCounts(root) {
  const out = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const counts = new Map();
  for (const rel of out.split("\n").filter(Boolean)) {
    if (!inScope(rel)) continue;
    const abs = resolve(root, rel);
    if (!existsSync(abs)) continue;
    counts.set(rel, countLines(readFileSync(abs, "utf8")));
  }
  return counts;
}

/**
 * --update-baseline：只收紧。已有条目下调到实际行数；已降到阈值以下的
 * 条目移除；实际行数回增或出现新巨石时拒绝写入并报错（须人工登记）。
 */
export function tightenedBaseline(counts, baseline) {
  const threshold = baseline.threshold ?? DEFAULT_THRESHOLD;
  const { violations } = evaluate(counts, baseline);
  const blocking = violations.filter((v) => v.kind === "grew" || v.kind === "new-oversized");
  if (blocking.length > 0) return { error: blocking };
  const files = {};
  const removed = [];
  const lowered = [];
  for (const [file, entry] of Object.entries(baseline.files)) {
    const count = counts.get(file);
    if (count === undefined) {
      removed.push({ file, reason: "文件不存在（登记清理）" });
      continue;
    }
    if (count <= threshold) {
      removed.push({ file, reason: `已降到阈值以下（${count} ≤ ${threshold}）` });
      continue;
    }
    if (count < entry.lines) lowered.push({ file, base: entry.lines, count });
    files[file] = { lines: count, batch: entry.batch };
  }
  return { baseline: { threshold, files }, removed, lowered };
}

function main(argv) {
  const opts = parseArgs(argv);
  const { baseline, error } = readBaseline(opts.baseline);
  if (error) {
    console.error(`${P}❌ ${error}`);
    return 2;
  }
  let counts;
  try {
    counts = collectCounts(opts.root);
  } catch (err) {
    console.error(`${P}❌ 无法取证（git ls-files 失败）：${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }

  if (opts.update) {
    const result = tightenedBaseline(counts, baseline);
    if (result.error) {
      console.error(`${P}❌ --update-baseline 只收紧，以下回增/新巨石须人工处理（拆分，或在基线登记批次并在提交说明给理由）：`);
      for (const v of result.error) {
        console.error(v.kind === "grew" ? `    ${v.file}：基线 ${v.base} → 实际 ${v.count}` : `    ${v.file}：新文件 ${v.count} 行（阈值 ${baseline.threshold ?? DEFAULT_THRESHOLD}）`);
      }
      return 1;
    }
    writeFileSync(opts.baseline, JSON.stringify(result.baseline, null, 2) + "\n", "utf8");
    for (const l of result.lowered) console.log(`${P}↓ 基线下调：${l.file} ${l.base} → ${l.count}`);
    for (const r of result.removed) console.log(`${P}↓ 基线移除：${r.file}（${r.reason}）`);
    console.log(`${P}✅ 基线已收紧：${Object.keys(result.baseline.files).length} 条登记（阈值 ${result.baseline.threshold} 行）`);
    return 0;
  }

  const { violations, tighten, cleared } = evaluate(counts, baseline);
  if (opts.json) {
    console.log(JSON.stringify({ threshold: baseline.threshold ?? DEFAULT_THRESHOLD, scanned: counts.size, violations, tighten, cleared }, null, 2));
  }
  for (const t of tighten) console.log(`${P}↓ 已变短：${t.file} 基线 ${t.base} → 实际 ${t.count}（建议跑 --update-baseline 收紧）`);
  for (const c of cleared) console.log(`${P}↓ 已降到阈值以下：${c.file} 实际 ${c.count}（可跑 --update-baseline 移出基线）`);
  if (opts.reportOnly) {
    // 报告模式：只报警不拦（R3-69 第一阶段）。--json 已在上文打印机器可读
    // 结果；此处只补逐条 ::warning:: 与汇总行，退出码恒为 0。
    for (const v of violations) {
      if (v.kind === "grew") console.log(`::warning::[file-line-ratchet] 报告模式（不拦）：${v.file} 基线 ${v.base} 行 → 实际 ${v.count} 行`);
      else if (v.kind === "new-oversized") console.log(`::warning::[file-line-ratchet] 报告模式（不拦）：${v.file} ${v.count} 行超过阈值 ${baseline.threshold ?? DEFAULT_THRESHOLD} 且未登记基线`);
      else console.log(`::warning::[file-line-ratchet] 报告模式（不拦）：${v.file} 基线登记的文件不存在`);
    }
    console.log(`${P}报告模式：${violations.length} 项违规（只报警不拦，2 周观察期；清零排期见 PR 说明），扫描 ${counts.size} 个源码文件`);
    return 0;
  }
  if (violations.length > 0) {
    console.error(`${P}❌ ${violations.length} 项违规：`);
    for (const v of violations) {
      if (v.kind === "grew") console.error(`    ${v.file}：基线 ${v.base} 行 → 实际 ${v.count} 行（巨型文件只降不升，请拆分或把新增逻辑放进新模块）`);
      else if (v.kind === "new-oversized") console.error(`    ${v.file}：${v.count} 行超过阈值 ${baseline.threshold ?? DEFAULT_THRESHOLD} 且未登记基线（请拆分；确属合理须在基线登记批次并在提交说明给理由）`);
      else console.error(`    ${v.file}：基线登记的文件不存在（已删除/改名？请同批清理登记，改名则登记新路径）`);
    }
    return 1;
  }
  console.log(`${P}✅ 通过：扫描 ${counts.size} 个源码文件，${Object.keys(baseline.files).length} 条基线登记无回增、无新巨石（阈值 ${baseline.threshold ?? DEFAULT_THRESHOLD} 行）`);
  return 0;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) process.exit(main(process.argv.slice(2)));
