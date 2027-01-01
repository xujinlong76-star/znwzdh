#!/usr/bin/env node
/**
 * 任务类型 × 手动触发入口 × 调度档位 对照表的单一事实源生成器（零依赖，Node >= 20）。
 *
 * 事实源（全部读工作树中与 HEAD 一致的源码，不抄回执、不猜）：
 *   - apps/api/src/jobs.ts + apps/api/src/jobs/schedules.ts（常量拆分后两处合并解析）
 *       JOB_KINDS / DEFAULT_CRON_SCHEDULES / DEFAULT_SCHEDULES / MANUAL_ONLY_KINDS
 *   - apps/web-overlay/src/app/admin/jobs/page.tsx
 *       KIND_CONFIG 的键（真实可触发 kind）；STATUS_MAP 的 7 个键是状态名，必须排除。
 *
 * 用法：
 *   node scripts/gen-job-kind-matrix.mjs            # 把生成的节写回 docs/wiki/09-run-and-test.md
 *   node scripts/gen-job-kind-matrix.mjs --check    # 只校验文档中的节与代码一致（exit 0/1）
 *
 * 写回范围仅限 docs/wiki/09-run-and-test.md 中 BEGIN/END 标记之间的一节。
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { parseGenJobKindMatrixArgs } from "./gen-job-kind-matrix-args.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const JOBS_TS = join(ROOT, "apps", "api", "src", "jobs.ts");
const SCHEDULES_TS = join(ROOT, "apps", "api", "src", "jobs", "schedules.ts");
const PAGE_TSX = join(ROOT, "apps", "web-overlay", "src", "app", "admin", "jobs", "page.tsx");
const DOC = join(ROOT, "docs", "wiki", "09-run-and-test.md");
const BEGIN = "<!-- BEGIN JOB KIND MATRIX -->";
const END = "<!-- END JOB KIND MATRIX -->";
let checkOnly;
try {
  checkOnly = parseGenJobKindMatrixArgs(process.argv.slice(2)).check;
} catch (err) {
  console.error(`[job-kind-matrix] ❌ ${err.message}`);
  process.exit(2);
}

// 读文件全文
function read(p) {
  return readFileSync(p, "utf8");
}

/** 取 `export const NAME ... = [ ... ];` 里的字符串数组元素。 */
function parseStringArray(src, name) {
  const start = src.indexOf(`export const ${name}`);
  if (start < 0) throw new Error(`未找到 export const ${name}`);
  const eq = src.indexOf("=", start);
  const open = src.indexOf("[", eq);
  const close = src.indexOf("]", open);
  const body = src.slice(open + 1, close);
  return [...body.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
}

/** 取 DEFAULT_CRON_SCHEDULES 的 { kind, intervalMs } 行。 */
function parseCronSchedules(src) {
  const start = src.indexOf("export const DEFAULT_CRON_SCHEDULES");
  const end = src.indexOf("];", start);
  const body = src.slice(start, end);
  const out = new Map();
  for (const m of body.matchAll(/\{\s*kind:\s*"([a-z_]+)",\s*intervalMs:\s*([^,}\n]+)/g)) {
    const expr = m[2].trim().replace(/_/g, "");
    if (!/^[\d\s*+]+$/.test(expr)) throw new Error(`intervalMs 表达式无法安全求值: ${m[2]}`);
    out.set(m[1], Function(`return (${expr})`)());
  }
  return out;
}

/** 取 DEFAULT_SCHEDULES 的 { kind: { cron, timeoutMs, ... } } 行。 */
function parseSchedulePolicies(src) {
  const start = src.indexOf("export const DEFAULT_SCHEDULES");
  const end = src.indexOf("\n};", start);
  const body = src.slice(start, end);
  const out = new Map();
  for (const m of body.matchAll(/^\s{2}([a-z_]+):\s*\{\s*cron:\s*"([A-Z0-9_]+)"/gm)) {
    out.set(m[1], m[2]);
  }
  return out;
}

/** 取 admin/jobs 页面 KIND_CONFIG 的键（只取到 STATUS_MAP 之前）。 */
function parseUiKinds(src) {
  const start = src.indexOf("const KIND_CONFIG");
  const stop = src.indexOf("const STATUS_MAP");
  if (start < 0 || stop < 0) throw new Error("未找到 KIND_CONFIG / STATUS_MAP 边界");
  const body = src.slice(start, stop);
  return [...body.matchAll(/^\s{2}([a-z_]+):\s*\{/gm)].map((m) => m[1]);
}

// 毫秒间隔转人类可读：整周/整天/整小时用天/小时，否则显示 ms；null 显示「不排期」
function humanMs(ms) {
  if (ms == null) return "不排期";
  if (ms % (7 * 86_400_000) === 0) return `${ms / 86_400_000} 天`;
  if (ms % 86_400_000 === 0) return `${ms / 86_400_000} 天`;
  if (ms % 3_600_000 === 0) return `${ms / 3_600_000} 小时`;
  return `${ms} ms`;
}

// jobs 常量已拆分到 jobs/schedules.ts（JOB_KINDS / DEFAULT_SCHEDULES），其余仍在 jobs.ts；
// 两处源码合并解析，按 export const 定位与文件归属无关。
const jobsSrc = read(JOBS_TS) + (existsSync(SCHEDULES_TS) ? "\n" + read(SCHEDULES_TS) : "");
const pageSrc = read(PAGE_TSX);
const jobKinds = parseStringArray(jobsSrc, "JOB_KINDS");
const manualOnly = new Set(parseStringArray(jobsSrc, "MANUAL_ONLY_KINDS"));
const cronSchedules = parseCronSchedules(jobsSrc);
const policies = parseSchedulePolicies(jobsSrc);
const uiKinds = parseUiKinds(pageSrc);
const missing = jobKinds.filter((k) => !uiKinds.includes(k));

let head = "UNKNOWN";
try {
  head = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
} catch {
  // 非 git 环境也能生成，只是不写 sha
}

const rows = jobKinds.map((kind, i) => {
  const hasUi = uiKinds.includes(kind);
  const entry = hasUi ? "✅ admin/jobs 按钮" : "❌ 无 UI 入口";
  const path = hasUi
    ? "admin/jobs 触发 → `POST /api/hub/jobs` → `POST /api/jobs`；亦可 MCP `run_job`（admin）"
    : manualOnly.has(kind)
      ? "仅 `POST /api/jobs` 或 MCP `run_job`（admin）；`MANUAL_ONLY_KINDS` 禁止自动排期"
      : "仅 `POST /api/jobs` 或 MCP `run_job`（admin）";
  const cron = policies.get(kind) ?? "—";
  const interval = cronSchedules.has(kind) ? humanMs(cronSchedules.get(kind)) : "不进 DEFAULT_CRON_SCHEDULES";
  return `| ${i + 1} | \`${kind}\` | ${entry} | ${path} | \`${cron}\` / ${interval} |`;
});

const block = [
  BEGIN,
  `## 10. 任务类型 × 手动触发入口 × 调度档位`,
  ``,
  `> 本节由 \`node scripts/gen-job-kind-matrix.mjs\` 从代码生成，勿手写；校验 \`node scripts/gen-job-kind-matrix.mjs --check\`。`,
  `> 事实源：\`apps/api/src/jobs.ts\`（JOB_KINDS / DEFAULT_CRON_SCHEDULES / DEFAULT_SCHEDULES / MANUAL_ONLY_KINDS）与 \`apps/web-overlay/src/app/admin/jobs/page.tsx\`（KIND_CONFIG）。`,
  `> 生成时点 HEAD \`${head}\`：JOB_KINDS **${jobKinds.length}** 项；KIND_CONFIG 真实 kind **${uiKinds.length}** 项（STATUS_MAP 的 7 个状态名已排除）；无 UI 入口 **${missing.length}** 项。`,
  `> \`POST /api/jobs\` 的入队 scope 见 \`apps/api/src/jobs.ts\` 的 \`jobEnqueueScope()\`（backup_restore / purge_trash 为 admin，data_retention apply:true 提级 admin，其余 write）；MCP \`run_job\` 一律 admin。`,
  ``,
  `| # | kind | 手动触发入口 | 触发路径 | 调度档位（cron / intervalMs） |`,
  `| --- | --- | --- | --- | --- |`,
  ...rows,
  ``,
  `无 UI 入口的 ${missing.length} 项（由代码比对得出，不是手写清单）：${missing.map((k) => `\`${k}\``).join("、")}。`,
  END,
].join("\n");

const doc = read(DOC);
const bIdx = doc.indexOf(BEGIN);
const eIdx = doc.indexOf(END);
const current = bIdx >= 0 && eIdx > bIdx ? doc.slice(bIdx, eIdx + END.length) : null;

/**
 * --check 比对前归一化"生成时点 HEAD `xxxxxxx`"这一处 sha。
 *
 * 为什么必须归一化：HEAD 每次 commit 都变，但对照表的语义内容（kind 数 / UI 数 /
 * 缺失项 / 表格行 / 触发路径 / 调度档位）与那个 sha 无关。若连 sha 一起全等比对，
 * 把本脚本接进 verify 后会"每次 commit 必红"——那不是抓漂移，是假门禁。
 *
 * 只抹这一处反引号内容，其余任何字符变化仍然判红；块的完整性、BEGIN/END、
 * 表格结构、计数全部照比。生成时（非 --check）仍写真实 sha，文档可读性不变。
 * `[^`]+` 同时覆盖 sha 与非 git 环境下的 UNKNOWN。
 */
function normalizeForCompare(text) {
  return text.replace(/生成时点 HEAD `[^`]+`/g, "生成时点 HEAD `<sha>`");
}

if (checkOnly) {
  if (current === null) {
    console.error(`[job-kind-matrix] ✗ 文档中缺少 ${BEGIN} / ${END} 标记：${DOC}`);
    process.exit(1);
  }
  if (normalizeForCompare(current) !== normalizeForCompare(block)) {
    console.error("[job-kind-matrix] ✗ 文档中的对照表与代码不一致，请重跑 node scripts/gen-job-kind-matrix.mjs");
    process.exit(1);
  }
  console.log(`[job-kind-matrix] ✅ 对照表与代码一致：${jobKinds.length} kind / ${uiKinds.length} UI / ${missing.length} 缺失`);
  process.exit(0);
}

let next;
if (current !== null) {
  next = doc.slice(0, bIdx) + block + doc.slice(eIdx + END.length);
} else {
  const anchor = "## 9. 相关文档";
  const at = doc.indexOf(anchor);
  if (at < 0) throw new Error(`未找到插入锚点「${anchor}」`);
  next = doc.slice(0, at) + block + "\n\n" + doc.slice(at);
}
writeFileSync(DOC, next, "utf8");
console.log(`[job-kind-matrix] 已写入 ${DOC}`);
console.log(`[job-kind-matrix] JOB_KINDS=${jobKinds.length} KIND_CONFIG=${uiKinds.length} 缺失=${missing.length}`);
console.log(`[job-kind-matrix] 缺失项：${missing.join(", ")}`);
