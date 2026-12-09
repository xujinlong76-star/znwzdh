#!/usr/bin/env node
/**
 * 覆盖率取数与棘轮判定脚本（零依赖，只读 vitest 产出的 JSON，自己不跑测试）。
 *
 * 定位：覆盖率棘轮的判定者。阈值单一事实源为仓库根 coverage-thresholds.json
 * （docs/TESTING-STRATEGY.md §3.2）。2026-12-03 棘轮重启（W3/W5 逾期补课）后
 * 判定面共四层，任一层低于阈值即 exit 1 并逐条打 ::error::：
 * 另：A/B/C 层余量 <1pp 的项打 ::warning:: 近线预警（只打印不 fail，N3）：
 *   A. 全局 floor（api+packages 口径，与 W1 基线可比）；
 *   B. 分区域 floor（api/core/store/ai/mcp + web=overlay 自研前端）；
 *   C. criticalFiles 逐文件 floor（安全/数据边界文件，enforced 后单独设防）；
 *   D. patch 覆盖（本次 diff 的可覆盖行覆盖率）+ 新增零覆盖文件拦截。
 * D 层堵的是「存量不动、新增裸奔」：全局 floor 再高，新代码零测试合入也
 * 只会稀释 0.01pp，A/B 层看不见；D 层直接看这次改动本身。
 *
 * 口径（必须与 vitest.config.ts 的 coverage 段保持一致）：
 *   - provider v8，include = apps/api/src + packages 各包 src + overlay
 *     自研前端在镜像中的文件集（apps/web/src/<overlay 相对路径>，配置
 *     加载时枚举）；apps/web 上游底座文件不进 include。
 *   - all 开启（vitest 默认），没被任何测试 import 到的文件以 0% 计入。
 *   - 全局口径只算 api+packages（web 有独立区域 floor）：把 web 并进全局
 *     会让前端覆盖率稀释后端信号，且与 W1 基线不可比。
 *
 * 用法：
 *   node node_modules/vitest/vitest.mjs run --coverage   # 先产出 coverage/
 *   node scripts/check-coverage.mjs                      # 只打印，不 fail
 *   node scripts/check-coverage.mjs --thresholds coverage-thresholds.json --max-age 60
 *   node scripts/check-coverage.mjs --thresholds coverage-thresholds.json --patch-base <ref>
 *   node scripts/check-coverage.mjs --json               # 机器可读（含零覆盖清单）
 *   node scripts/check-coverage.mjs --zero 20            # 列出最差的 N 个零覆盖文件
 *
 * patch 层参数：
 *   --patch-base <ref>   diff 基线（CI 传 PR base sha / push 的 before）；
 *                        缺省取 merge-base(HEAD, origin/main)，HEAD 即该
 *                        merge-base 时退到 HEAD~1。
 *   --patch-diff <file>  注入预计算的 unified diff 文本（自测用，跳过 git）。
 *   --coverage-dir <dir> 注入覆盖率产物目录（自测用，缺省 ./coverage）。
 *
 * 退出码：0 = 通过（或本轮无阈值）；1 = 未达阈值；2 = 找不到产物/判定输入非法。
 */
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync, statSync, readdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// ---------------------------------------------------------------------------
// 唯一的路径常量：必须与 vitest.config.ts 的 coverage.reportsDirectory 一致。
// 改这里或改 config 时，两边要一起改，否则本脚本会误报「找不到产物」。
// ---------------------------------------------------------------------------
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** 覆盖率归属分组：按源码路径前缀切分，顺序即打印顺序。web = overlay 自研前端镜像集 */
const AREAS = [
  { name: "apps/api", prefix: "apps/api/src/" },
  { name: "packages/core", prefix: "packages/core/src/" },
  { name: "packages/store", prefix: "packages/store/src/" },
  { name: "packages/ai", prefix: "packages/ai/src/" },
  { name: "packages/mcp", prefix: "packages/mcp/src/" },
  { name: "apps/web", prefix: "apps/web/src/" },
];
/** 全局口径的区域（与 W1 基线可比；web 单独设 floor，不并入全局） */
const GLOBAL_AREAS = new Set(["apps/api", "packages/core", "packages/store", "packages/ai", "packages/mcp"]);

const args = process.argv.slice(2);
const flag = (name) => {
  const eq = args.find((a) => a.startsWith(`${name}=`));
  if (eq) return eq.slice(name.length + 1);
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};
const has = (name) => args.includes(name);

const COVERAGE_DIR = resolve(REPO_ROOT, flag("--coverage-dir") ?? "coverage");
const SUMMARY_FILE = resolve(COVERAGE_DIR, "coverage-summary.json");
const FINAL_FILE = resolve(COVERAGE_DIR, "coverage-final.json");

const maxLines = flag("--max-lines") === undefined ? null : Number(flag("--max-lines"));
const maxFunctions = flag("--max-functions") === undefined ? null : Number(flag("--max-functions"));
const zeroLimit = flag("--zero") === undefined ? 0 : Number(flag("--zero"));
const thresholdsPath = flag("--thresholds");
const maxAgeMin = flag("--max-age") === undefined ? null : Number(flag("--max-age"));

if (!existsSync(SUMMARY_FILE)) {
  console.error(`[coverage] 找不到覆盖率产物：${SUMMARY_FILE}`);
  console.error("[coverage] 先跑：node node_modules/vitest/vitest.mjs run --coverage");
  // 诊断提示（纯日志，不影响退出码仍为 2）：无产物最常见的原因是测试步先失败
  // ——vitest 默认 reportOnFailure:false 时失败即不写产物。本仓库 vitest.config.ts
  // 已设 reportOnFailure:true，若仍无产物，请先看测试步日志（被整体中断/超时
  // 也会无产物），而不是只看本脚本的 exit 2。
  console.error("[coverage] 提示：若 CI 里测试步先失败，请先修测试失败本身；无产物时阈值无法判定（见 vitest.config.ts coverage.reportOnFailure 注释）。");
  process.exit(2);
}

// 产物新鲜度：vitest.config.ts 设了 clean:false，coverage/ 里的上一轮残留会一直在。
// 不判 mtime 就会拿三天前的 coverage-summary.json 判这次改动「达标」——典型假绿。
if (maxAgeMin !== null) {
  if (!Number.isFinite(maxAgeMin) || maxAgeMin <= 0) {
    console.error(`[coverage] --max-age 需要正数分钟，收到：${flag("--max-age")}`);
    process.exit(2);
  }
  const ageMin = (Date.now() - statSync(SUMMARY_FILE).mtimeMs) / 60_000;
  if (ageMin > maxAgeMin) {
    console.error(`[coverage] 覆盖率产物已过期：${ageMin.toFixed(1)} 分钟前生成（上限 ${maxAgeMin} 分钟）。先跑 vitest run --coverage`);
    process.exit(2);
  }
}

const summary = JSON.parse(readFileSync(SUMMARY_FILE, "utf8"));

/** summary 的 key 是绝对路径（Windows 上可能是反斜杠），统一成仓库相对正斜杠路径 */
const norm = (p) => p.replace(/\\/g, "/");
const rel = (p) => {
  const n = norm(p);
  for (const marker of ["/apps/api/", "/apps/web/", "/apps/web-overlay/", "/packages/"]) {
    const at = n.indexOf(marker);
    if (at >= 0) return n.slice(at + 1);
  }
  return n;
};

const pct = (n) => `${n.toFixed(2)}%`;
const empty = () => ({ lines: { total: 0, covered: 0 }, functions: { total: 0, covered: 0 }, branches: { total: 0, covered: 0 }, files: 0, zeroFiles: [] });

const buckets = new Map(AREAS.map((a) => [a.name, empty()]));
const other = empty();
const zeros = [];
const perFile = new Map(); // rel 路径 -> summary 条目（criticalFiles 逐文件判定用）

for (const [file, data] of Object.entries(summary)) {
  // istanbul 的 summary 会额外带一个 "total" 键（全局合计），它不是文件，必须跳过，
  // 否则会被当成「未归类文件」污染分组。
  if (file === "total") continue;
  const r = rel(file);
  perFile.set(r, data);
  const bucket = AREAS.find((a) => r.startsWith(a.prefix));
  const target = bucket ? buckets.get(bucket.name) : other;

  for (const kind of ["lines", "functions", "branches"]) {
    const t = data[kind];
    if (!t) continue;
    target[kind].total += t.total;
    target[kind].covered += t.covered;
  }
  target.files += 1;
  const covered = data.lines?.covered ?? 0;
  if (covered === 0) {
    target.zeroFiles.push(r);
    zeros.push({ file: r, lines: data.lines?.total ?? 0 });
  }
}

const ratio = (c) => (c.total === 0 ? 100 : (c.covered / c.total) * 100);
const rows = [
  ...AREAS.map((a) => ({ area: a.name, ...buckets.get(a.name) })),
  ...(other.files > 0 ? [{ area: "(其他)", ...other }] : []),
];
/** 全局口径合计：只算 GLOBAL_AREAS（api+packages），与 W1 基线可比 */
const globalOf = (k) => ({
  total: rows.filter((r) => GLOBAL_AREAS.has(r.area)).reduce((s, r) => s + r[k].total, 0),
  covered: rows.filter((r) => GLOBAL_AREAS.has(r.area)).reduce((s, r) => s + r[k].covered, 0),
});

// criticalFiles 候选集（--json 模式打印逐文件实测用；判定本身以 thresholds
// 文件为准，这里只是打印口径——清单增删时两边一起改）。
const CRITICAL_CANDIDATES = new Set([
  "packages/store/src/repository.ts",
  "apps/api/src/server.ts",
  "apps/api/src/auth.ts",
  "apps/api/src/config.ts",
  "packages/ai/src/ssrf.ts",
]);

const jsonMode = has("--json");
if (jsonMode) {
  console.log(
    JSON.stringify(
      {
        coverageDir: COVERAGE_DIR,
        totals: Object.fromEntries(
          ["lines", "functions", "branches"].map((k) => [
            k,
            {
              pct: Number(ratio(globalOf(k)).toFixed(2)),
              total: globalOf(k).total,
              covered: globalOf(k).covered,
            },
          ]),
        ),
        areas: rows.map((r) => ({
          area: r.area,
          files: r.files,
          zeroFiles: r.zeroFiles.length,
          linesPct: Number(ratio(r.lines).toFixed(2)),
          functionsPct: Number(ratio(r.functions).toFixed(2)),
          branchesPct: Number(ratio(r.branches).toFixed(2)),
        })),
        // 零覆盖文件常驻清单（深度研究 T10）：盲区从「猜测」变「清单」，
        // 每轮覆盖率产物都带全量名单，新增零覆盖文件在 diff 里直接可见。
        zeroFiles: zeros.map((z) => z.file).sort(),
        criticalFiles: Object.fromEntries(
          [...perFile.entries()]
            .filter(([p]) => CRITICAL_CANDIDATES.has(p))
            .map(([p, d]) => [p, {
              lines: Number(ratio(d.lines ?? { total: 0, covered: 0 }).toFixed(2)),
              functions: Number(ratio(d.functions ?? { total: 0, covered: 0 }).toFixed(2)),
              branches: Number(ratio(d.branches ?? { total: 0, covered: 0 }).toFixed(2)),
            }]),
        ),
      },
      null,
      2,
    ),
  );
} else {
  console.log(`[coverage] 产物目录：${COVERAGE_DIR}`);
  console.log("[coverage] 口径：apps/api/src + packages/*/src + overlay 自研前端（apps/web/src 镜像集）；全局只算 api+packages\n");
  console.log("  区域                 文件数   零覆盖   lines      functions  branches");
  for (const r of rows) {
    console.log(
      `  ${r.area.padEnd(18)} ${String(r.files).padStart(6)} ${String(r.zeroFiles.length).padStart(7)}   ` +
        `${pct(ratio(r.lines)).padStart(8)}   ${pct(ratio(r.functions)).padStart(8)}   ${pct(ratio(r.branches)).padStart(8)}`,
    );
  }
  const L = globalOf("lines");
  const F = globalOf("functions");
  const B = globalOf("branches");
  const globalFiles = rows.filter((r) => GLOBAL_AREAS.has(r.area)).reduce((s, r) => s + r.files, 0);
  const globalZeros = rows.filter((r) => GLOBAL_AREAS.has(r.area)).reduce((s, r) => s + r.zeroFiles.length, 0);
  console.log(
    `\n  全局(api+packages)   ${String(globalFiles).padStart(6)} ${String(globalZeros).padStart(7)}   ${pct(ratio(L)).padStart(8)}   ${pct(ratio(F)).padStart(8)}   ${pct(ratio(B)).padStart(8)}`,
  );
  console.log(
    `  （明细：lines ${L.covered}/${L.total}，functions ${F.covered}/${F.total}，branches ${B.covered}/${B.total}）`,
  );

  if (zeroLimit > 0 && zeros.length > 0) {
    zeros.sort((a, b) => b.lines - a.lines);
    console.log(`\n  零覆盖文件 Top ${Math.min(zeroLimit, zeros.length)}（按行数降序，共 ${zeros.length} 个）：`);
    for (const z of zeros.slice(0, zeroLimit)) console.log(`    ${String(z.lines).padStart(5)} 行  ${z.file}`);
  }
}

// ---------------------------------------------------------------------------
// 阈值判定：A 全局 / B 分区域 / C criticalFiles / D patch + 新增零覆盖拦截。
// ---------------------------------------------------------------------------
const failures = [];
const check = (name, max, key) => {
  if (max === null) return;
  if (Number.isNaN(max)) {
    console.error(`[coverage] --max-${key} 需要一个数字，收到：${flag(`--max-${key}`)}`);
    process.exit(2);
  }
  const actual = ratio(globalOf(key === "lines" ? "lines" : "functions"));
  if (actual < max) failures.push(`${name} ${pct(actual)} < 阈值 ${pct(max)}`);
};
check("lines", maxLines, "lines");
check("functions", maxFunctions, "functions");

if (thresholdsPath) {
  const full = resolve(REPO_ROOT, thresholdsPath);
  if (!existsSync(full)) {
    console.error(`[coverage] 找不到阈值文件：${full}`);
    process.exit(2);
  }
  let t;
  try { t = JSON.parse(readFileSync(full, "utf8")); }
  catch (e) { console.error(`[coverage] 阈值文件解析失败：${e.message}`); process.exit(2); }
  const keymap = { lines: "lines", functions: "functions", branches: "branches", statements: "lines" };
  const fail = (name, actual, min) => failures.push(`${name} ${pct(actual)} < floor ${pct(min)}`);

  // 近线预警（N3/R3-31）：A/B/C 层余量 <1pp 的项只打印 ::warning::，绝不进
  // failures、绝不改判定。先跑 2 周观察噪音；scenes.ts 行 floor 100% 时任何
  // 新增未覆盖行即红，预警无缓冲，改动前请先看本行输出。
  const NEAR_PP = 1;
  const near = [];
  const nearCheck = (name, actual, min) => {
    const margin = actual - min;
    if (margin >= 0 && margin < NEAR_PP) near.push(`${name} ${pct(actual)} 距 floor ${pct(min)} 仅 ${margin.toFixed(2)}pp`);
  };

  // A. 全局 floor（api+packages 口径）
  if (t.global) {
    for (const [k, min] of Object.entries(t.global)) {
      if (typeof min !== "number" || !keymap[k]) continue;
      const actual = ratio(globalOf(keymap[k]));
      if (actual < min) fail(`全局 ${k}`, actual, min);
      else nearCheck(`全局 ${k}`, actual, min);
    }
  }
  // B. 分区域 floor
  if (t.areas) {
    for (const [area, limits] of Object.entries(t.areas)) {
      const row = rows.find((r) => r.area === area);
      if (!row) { failures.push(`分区域 ${area}：覆盖率产物里没有该区域`); continue; }
      for (const [k, min] of Object.entries(limits)) {
        if (typeof min !== "number" || !keymap[k]) continue;
        const actual = ratio(row[keymap[k]]);
        if (actual < min) fail(`区域 ${area} ${k}`, actual, min);
        else nearCheck(`区域 ${area} ${k}`, actual, min);
      }
    }
  }
  // C. criticalFiles 逐文件 floor（enforced 时才判；文件不在产物里 = 判定失效，必须红）
  const cf = t.criticalFiles;
  if (cf?.enforced) {
    for (const p of cf.paths ?? []) {
      const floors = cf.floors?.[p];
      if (!floors) { failures.push(`criticalFiles ${p}：enforced 但没有逐文件 floor`); continue; }
      const data = perFile.get(p);
      if (!data) { failures.push(`criticalFiles ${p}：覆盖率产物里没有该文件（include 漂移？）`); continue; }
      for (const [k, min] of Object.entries(floors)) {
        if (typeof min !== "number" || !keymap[k]) continue;
        const actual = ratio(data[keymap[k]] ?? { total: 0, covered: 0 });
        if (actual < min) fail(`criticalFiles ${p} ${k}`, actual, min);
        else nearCheck(`criticalFiles ${p} ${k}`, actual, min);
      }
    }
  }
  // D. patch 覆盖 + 新增零覆盖文件拦截
  if (t.patch?.enabled || t.requireCoveredNew?.enabled) {
    runPatchLayer(t, fail);
  }
  if (near.length > 0) {
    for (const w of near) console.log(`::warning::[coverage] 近线预警：${w}`);
    console.log(`[coverage] 近线预警 ${near.length} 项（余量 <${NEAR_PP}pp，只打印不 fail）`);
  }
  console.log(`[coverage] 阈值来源：${thresholdsPath}（stage=${t.stage ?? "未标注"}）`);
}

/** D 层：把 coverage-final.json 的逐行明细与 git diff 的新增行对齐判定 */
function runPatchLayer(t, fail) {
  if (!existsSync(FINAL_FILE)) {
    console.error(`[coverage] patch 层需要逐行明细：${FINAL_FILE} 不存在（vitest coverage reporter 须含 json）`);
    process.exit(2);
  }
  const final = JSON.parse(readFileSync(FINAL_FILE, "utf8"));
  // rel 路径 -> { lineCover: Map<行号, 是否覆盖>, linesCovered }
  const byFile = new Map();
  for (const [file, data] of Object.entries(final)) {
    const r = rel(file);
    const lineCover = new Map();
    const stmtMap = data.statementMap ?? {};
    const counts = data.s ?? {};
    for (const [id, loc] of Object.entries(stmtMap)) {
      const covered = (counts[id] ?? 0) > 0;
      const start = loc?.start?.line;
      const end = loc?.end?.line ?? start;
      if (typeof start !== "number") continue;
      for (let ln = start; ln <= end; ln++) {
        lineCover.set(ln, (lineCover.get(ln) ?? false) || covered);
      }
    }
    byFile.set(r, { lineCover, linesCovered: data.lines?.covered ?? 0, linesTotal: data.lines?.total ?? 0 });
  }

  const diffText = readPatchDiff();
  const { addedLines, addedFiles } = parseDiff(diffText);

  // 覆盖口径内的文件：产物里有，或路径落在任一区域前缀（web 区域还须在 overlay 集内）
  const overlaySet = overlayRelSet();
  const inScope = (p) => {
    if (byFile.has(p)) return true;
    if (AREAS.some((a) => a.name !== "apps/web" && p.startsWith(a.prefix))) return true;
    if (p.startsWith("apps/web/src/")) return overlaySet.has(p.slice("apps/web/src/".length));
    if (p.startsWith("apps/web-overlay/src/")) return true;
    return false;
  };
  const toCoveragePath = (p) => (p.startsWith("apps/web-overlay/src/") ? `apps/web/src/${p.slice("apps/web-overlay/src/".length)}` : p);
  // 排除清单（§3.4：纯 re-export / 类型 / 生成文件逐条登记，不许通配——
  // thresholds 里只写精确路径；脚本保留 glob 能力仅为兼容，评审应拦通配条目）。
  // 排除文件的新增行不进 patch 分母（生成文件重出时整片行变动，计入会误红），
  // 新增文件也不触发零覆盖拦截。
  const excludes = [...(t.patch?.exclude ?? []), ...(t.requireCoveredNew?.exclude ?? [])].map(globToRegExp);
  const isExcluded = (file, cp) => excludes.some((re) => re.test(file) || re.test(cp));

  // patch 覆盖：可覆盖行 = 产物 statementMap 覆盖到的行；无语句的行（注释/空行）不进分母
  let coverable = 0;
  let coveredLines = 0;
  const perFilePatch = [];
  for (const [file, lines] of addedLines) {
    const cp = toCoveragePath(file);
    if (!inScope(cp)) continue;
    if (isExcluded(file, cp)) continue;
    const cov = byFile.get(cp);
    if (!cov) continue; // 口径内但产物缺失：requireCoveredNew 层会点名（新文件），存量文件缺失属 include 漂移由 C 层/区域层兜
    let fc = 0;
    let fcov = 0;
    for (const ln of lines) {
      if (!cov.lineCover.has(ln)) continue;
      fc++;
      if (cov.lineCover.get(ln)) fcov++;
    }
    if (fc > 0) perFilePatch.push({ file, coverable: fc, covered: fcov, pct: (fcov / fc) * 100 });
    coverable += fc;
    coveredLines += fcov;
  }
  if (t.patch?.enabled) {
    const min = t.patch.minPatchLines;
    if (typeof min !== "number") { console.error("[coverage] patch.enabled 但 minPatchLines 不是数字"); process.exit(2); }
    const minCoverable = typeof t.patch.minCoverableLines === "number" ? t.patch.minCoverableLines : 10;
    if (coverable === 0) {
      console.log("[coverage] patch 层：本次 diff 无可覆盖行（纯文档/配置改动），patch 判定通过");
    } else if (coverable < minCoverable) {
      // §3.4：分母 <10 行跳过判定——小改动的百分比噪声太大，红绿都说明不了问题；
      // 改动行本身仍受 A/B/C 层与新增文件拦截约束，不是免检。
      console.log(`[coverage] patch 层：可覆盖行 ${coverable} < ${minCoverable}，按 §3.4 跳过 patch 判定（覆盖 ${coveredLines}/${coverable}）`);
    } else {
      const actual = (coveredLines / coverable) * 100;
      console.log(`[coverage] patch 覆盖：${coveredLines}/${coverable} 行 = ${pct(actual)}（阈值 ${pct(min)}）`);
      perFilePatch.sort((a, b) => a.pct - b.pct);
      for (const f of perFilePatch.slice(0, 15)) {
        console.log(`    ${pct(f.pct).padStart(8)}  ${f.covered}/${f.coverable}  ${f.file}`);
      }
      if (actual < min) fail("patch 覆盖", actual, min);
    }
  }

  // 新增文件拦截（§3.2 D 层）：新文件 lines 覆盖 <50% 直接 fail（0% 是其子集）；
  // 数据/生成文件走排除清单逐条登记。
  if (t.requireCoveredNew?.enabled) {
    const minNew = typeof t.requireCoveredNew.minNewFileLines === "number" ? t.requireCoveredNew.minNewFileLines : 50;
    for (const file of addedFiles) {
      const cp = toCoveragePath(file);
      if (!inScope(cp)) continue;
      if (isExcluded(file, cp)) continue;
      const cov = byFile.get(cp);
      if (!cov) {
        failures.push(`新增文件未进覆盖率统计：${file}（include 口径漂移？）`);
      } else if (cov.linesTotal > 0) {
        const actual = (cov.linesCovered / cov.linesTotal) * 100;
        if (actual < minNew) {
          failures.push(
            `新增文件覆盖不足：${file} lines ${pct(actual)} < ${pct(minNew)}（${cov.linesCovered}/${cov.linesTotal} 行）——补测试，或确属数据/生成文件时逐条登记进排除清单并写明理由`,
          );
        }
      }
    }
  }
}

/** overlay 自研文件相对路径集（web 区域口径，与 vitest.config.ts 同源枚举） */
function overlayRelSet() {
  const base = resolve(REPO_ROOT, "apps/web-overlay/src");
  const out = new Set();
  if (!existsSync(base)) return out;
  const walk = (dir, relPath) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const r = relPath ? `${relPath}/${e.name}` : e.name;
      if (e.isDirectory()) walk(resolve(dir, e.name), r);
      else if (/\.(ts|tsx)$/.test(e.name) && !e.name.endsWith(".d.ts") && !/\.test\.(ts|tsx)$/.test(e.name)) out.add(r);
    }
  };
  walk(base, "");
  return out;
}

/** 极简 glob：** 跨目录、* 目录内、? 单字符（排除清单口径够用，不引入依赖） */
function globToRegExp(glob) {
  const re = glob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*\//g, "\u0001")
    .replace(/\*\*/g, "\u0002")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]")
    .replace(/\u0001/g, "(?:.*/)?")
    .replace(/\u0002/g, ".*");
  return new RegExp(`^${re}$`);
}

function readPatchDiff() {
  const diffFile = flag("--patch-diff");
  if (diffFile) {
    const p = resolve(REPO_ROOT, diffFile);
    if (!existsSync(p)) { console.error(`[coverage] --patch-diff 文件不存在：${p}`); process.exit(2); }
    return readFileSync(p, "utf8");
  }
  let base = flag("--patch-base");
  const git = (gitArgs) => execFileSync("git", gitArgs, { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  try {
    if (!base) {
      base = git(["merge-base", "HEAD", "origin/main"]).trim();
      const head = git(["rev-parse", "HEAD"]).trim();
      if (base === head) base = "HEAD~1";
    }
    return git(["diff", "--unified=0", "--no-color", `${base}...HEAD`]);
  } catch (e) {
    console.error(`[coverage] patch 层取 diff 失败（base=${base ?? "未定"}）：${e.message}。CI 请显式传 --patch-base`);
    process.exit(2);
  }
}

/** 解析 unified diff：每文件的新增行号集 + 新增文件集（--- /dev/null） */
function parseDiff(text) {
  const addedLines = new Map();
  const addedFiles = new Set();
  let current = null;
  let newLine = 0;
  let isNewFile = false;
  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) {
      current = null;
      isNewFile = false;
    } else if (line.startsWith("--- ")) {
      isNewFile = line.slice(4).trim() === "/dev/null";
    } else if (line.startsWith("+++ ")) {
      const p = line.slice(4).trim().replace(/^b\//, "");
      current = p === "/dev/null" ? null : p;
      if (current && isNewFile) addedFiles.add(current);
      if (current && !addedLines.has(current)) addedLines.set(current, new Set());
    } else if (line.startsWith("@@")) {
      const m = line.match(/\+(\d+)(?:,(\d+))?/);
      newLine = m ? Number(m[1]) : 0;
    } else if (current) {
      if (line.startsWith("+")) {
        addedLines.get(current).add(newLine);
        newLine++;
      } else if (line.startsWith("-")) {
        // 删除行不占新文件行号
      } else if (line.startsWith("\\")) {
        // "\ No newline at end of file"
      } else {
        newLine++;
      }
    }
  }
  return { addedLines, addedFiles };
}

if (failures.length > 0) {
  // ::error:: 注解让 CI 的 PR 文件页能逐条看到失败项，而不是只在日志末尾一段。
  for (const f of failures) console.error(`::error::[coverage] ${f}`);
  console.error(`\n[coverage] 未达阈值：\n  - ${failures.join("\n  - ")}`);
  process.exit(1);
}
if (thresholdsPath) {
  console.log(`[coverage] ✅ 阈值达标（${thresholdsPath}）`);
} else if (!jsonMode && maxLines === null && maxFunctions === null) {
  console.log("\n[coverage] 本轮未传阈值 —— 只出数，不判定通过/失败。");
}
