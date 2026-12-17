#!/usr/bin/env node
/**
 * 生成 / 校验 docs/metrics.json —— 文档数字的单一事实源。
 *
 * 背景（2026-11-06 深度扫描）：docs/CODEBASE_OVERVIEW.md 自述「778 文件 / 155,150 行 /
 * 117 端点 / 25 表」，与当前实测相差近一倍；ci.yml 头注释自称「654 个测试文件」，
 * 实测 641（vitest 收集）/ 936（全仓）。这些手写数字没有任何脚本核对，是系统性误导源。
 *
 * 口径全部来自「可复现的静态计数」，不读数据库、不跑构建：
 *   - sourceFiles/sourceLines：各源码目录的 .ts/.tsx/.mjs/.mts 文件与行数（排除 test/node_modules/.next）
 *   - restRoutes：apps/api/src/routes/*.ts 里 app.<verb>("...") 字面量注册数
 *   - bffRoutes / pages：apps/web-overlay/src/app 下 route.ts / page.tsx 数
 *   - testFiles：git 已跟踪 *.test.* / *.spec.*（含 e2e；index 口径，与 vendor 状态无关），另记 vitest 收集口径
 *   - tables：物理表数 = driver DDL（SQLite 与 PG 取并集）∪ 迁移建表
 *     （migrate.ts + migrations/*.ts + schema-migrations.ts 的 CREATE TABLE）。
 *     旧口径只数 drizzle 声明，比物理新鲜库少约 1/3，且 DDL 与 drizzle 互有
 *     独有表；旧口径另记为 tablesDrizzle 供对照（运行时动态枚举
 *     packages/store/src 全部 .ts 的 sqliteTable/pgTable 声明，不硬编码文件清单）。
 *     DS-07 另有一处纠正：DDL_PG 并不缺 user 表（双后端 DDL 各 74 张、集合
 *     相等），“73 张”是引号表名被旧计数漏掉的误数，见 ddl-parity.test.ts。
 *   - ciJobs / ciSteps：.github/workflows/ci.yml 的顶层作业与 - name:/- run: 步骤数
 *   - docsMd：docs/ 下 .md 数
 *
 * 用法：
 *   node scripts/gen-docs-metrics.mjs            # 重新生成 docs/metrics.json
 *   node scripts/gen-docs-metrics.mjs --check   # 与已提交文件比对，漂移即 exit 1（进 CI / verify）
 */
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "docs", "metrics.json");
const argv = process.argv.slice(2);

const SRC_EXT = new Set([".ts", ".tsx", ".mjs", ".mts", ".js"]);
const SKIP_DIRS = new Set(["node_modules", ".git", ".next", ".next-e2e", "dist", "coverage", "deliverables", "public", "data", "test", "tests", "e2e"]);

// 递归遍历目录，对每个文件调回调；读目录失败直接返回
function walk(dir, onFile) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name) || e.name.startsWith(".next")) continue;
      walk(join(dir, e.name), onFile);
    } else onFile(join(dir, e.name));
  }
}

// 数文件行数：按换行切分，末尾换行不计；读失败返回 0
function countLines(file) {
  try {
    const s = readFileSync(file, "utf8");
    return s.split(/\r?\n/).length - (s.endsWith("\n") ? 1 : 0);
  } catch { return 0; }
}

// 统计指定源码目录的文件数与行数（跳过 .d.ts）
function sourceStats(relDirs) {
  let files = 0, lines = 0;
  for (const d of relDirs) walk(join(ROOT, d), (f) => {
    const ext = f.slice(f.lastIndexOf("."));
    if (!SRC_EXT.has(ext) || f.endsWith(".d.ts")) return;
    files++; lines += countLines(f);
  });
  return { files, lines };
}

// 数指定文件里某正则的匹配次数；文件不存在返回 0
function countMatches(relPath, re) {
  const p = join(ROOT, relPath);
  if (!existsSync(p)) return 0;
  return (readFileSync(p, "utf8").match(re) || []).length;
}

/**
 * 动态枚举 packages/store/src 下全部 .ts 的 drizzle 表声明（sqliteTable / pgTable）。
 * 不再硬编码只扫 schema.ts + plugin-taps-table.ts：表定义搬到新文件（如 plugin_taps
 * 自 schema.ts 搬出那次）会静默漏数。
 */
function countDrizzleDeclarations() {
  let n = 0;
  walk(join(ROOT, "packages/store/src"), (f) => {
    if (!f.endsWith(".ts") || f.endsWith(".d.ts")) return;
    const s = readFileSync(f, "utf8");
    n += (s.match(/(?:sqliteTable|pgTable)\s*\(/g) || []).length;
  });
  return n;
}

// DS-07：物理表数 = driver DDL（双后端取并集，正常应相等）∪ 迁移建表。
// 扫描 CREATE TABLE IF NOT EXISTS 字面量（含引号表名，如 PG 的 "user"）；
// 文件缺失返回 0（夹具仓库无 driver 时 tables 即 0，见 gen-docs-metrics.test.ts）。
// 注意：sqlite_sequence 与向量/FTS 影子对象不在 CREATE TABLE 字面量里，不计。
function countPhysicalTables() {
  const names = new Set();
  const scan = (rel) => {
    const p = join(ROOT, rel);
    if (!existsSync(p)) return;
    const s = readFileSync(p, "utf8");
    for (const m of s.matchAll(/CREATE TABLE IF NOT EXISTS\s+"?([A-Za-z_][A-Za-z0-9_]*)"?/g)) names.add(m[1]);
  };
  scan("packages/store/src/driver.ts");
  // driver 的 DDL 由导入常量拼装：jobs / plugin_taps 两表定义在独立 schema
  // 文件，只扫 driver.ts 会漏数（2026-12-16 实测漏 1 张：plugin_taps；
  // jobs 恰被 migrate.ts 同名建表覆盖）。与 ddl-parity.test.ts 物理口径对齐。
  scan("packages/store/src/jobs-schema.ts");
  scan("packages/store/src/plugin-taps-schema.ts");
  scan("packages/store/src/migrate.ts");
  scan("packages/store/src/migrations/schema-migrations.ts");
  const migDir = join(ROOT, "packages/store/src/migrations");
  if (existsSync(migDir)) {
    for (const f of readdirSync(migDir)) if (f.endsWith(".ts")) scan(`packages/store/src/migrations/${f}`);
  }
  return names.size;
}

/** 只数**顶层**文件（不递归）：scripts/ 的 .mjs 与 check-* 计数属于这一类 */
function topLevelCount(dirRel, filter) {
  let n = 0;
  let es;
  try {
    es = readdirSync(join(ROOT, dirRel), { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of es) if (e.isFile() && filter(e.name)) n++;
  return n;
}

// 递归数指定目录下符合过滤条件的文件数；数测试文件时不跳过 test/ 目录本身
function countFilesIn(dirRel, filter, { includeTestDirs = false, includeDataDirs = false } = {}) {
  let n = 0;
  const d = join(ROOT, dirRel);
  // 递归数文件：跳过依赖与构建目录（数测试文件时保留 test/tests/e2e 目录）
  const rec = (dir) => {
    let es; try { es = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      if (e.isDirectory()) {
        // 数测试文件时不能跳过 test/ 目录本身（它们正是要数的对象）；
        // 但 node_modules/.git/.next 等仍必须跳过，否则会数出几万个假条目。
        const skip =
          SKIP_DIRS.has(e.name) &&
          !(includeTestDirs && (e.name === "test" || e.name === "tests" || e.name === "e2e")) &&
          !(includeDataDirs && e.name === "data");
        if (!skip) rec(join(dir, e.name));
      } else if (filter(e.name)) n++;
    }
  };
  rec(d);
  return n;
}

/**
 * git 已跟踪文件清单（index 口径：已跟踪 + 已暂存），与检出状态无关。
 *
 * 为什么 testFiles 必须走这个口径（2026-12-03 深研 M-15 实测）：旧实现按磁盘 walk
 * 计数，包含 apps/web/test——那是 vendor 生成的镜像目录，未 vendor 的干净检出只有
 * 5 个已跟踪文件，vendor 后有 700+ 镜像 + 上游自带测试。同一提交在两种检出状态下
 * 算出 1,345 vs 3,343，--check 的「>10% 回退」在干净检出必假红。git 口径在任何
 * 检出状态下结论一致；pre-commit 时 index 恰好是「本次提交的形状」，同样成立。
 * 无 git 的环境（导出包）回退磁盘 walk 并在 note 里标注，不静默冒充。
 */
function gitTrackedFiles() {
  try {
    const out = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    return out.split("\0").filter(Boolean);
  } catch {
    return null;
  }
}

function headCommitTime() {
  try {
    return execFileSync("git", ["log", "-1", "--format=%cI"], {
      cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    return "1970-01-01T00:00:00.000Z";
  }
}

const trackedFiles = gitTrackedFiles();
const TEST_FILE_RE = /\.(test|spec)\.(ts|tsx|mjs)$/;

function countTrackedTestFiles() {
  if (trackedFiles) return trackedFiles.filter((f) => TEST_FILE_RE.test(f)).length;
  return countFilesIn(".", (n) => TEST_FILE_RE.test(n), { includeTestDirs: true });
}

const metrics = {
  _note: "由 scripts/gen-docs-metrics.mjs 生成；--check 进 verify/CI 防漂移。文档引用数字请指向本文件，不要再手写。",
  generatedAt: headCommitTime(),
  source: {
    "apps/api/src": sourceStats(["apps/api/src"]),
    "apps/web-overlay/src": sourceStats(["apps/web-overlay/src"]),
    "packages/core/src": sourceStats(["packages/core/src"]),
    "packages/store/src": sourceStats(["packages/store/src"]),
    "packages/ai/src": sourceStats(["packages/ai/src"]),
    "packages/mcp/src": sourceStats(["packages/mcp/src"]),
    "scripts": sourceStats(["scripts"]),
  },
  /**
   * scripts/ 的细粒度计数：供 scripts/INDEX.md 等文档引用，替代手写数字。
   *
   * 为什么单列：INDEX.md 原写「113 个 .mjs / 30 个门禁」，与实物差了约 40% ——
   * 手写数字必然漂移。纳入生成物后由 `--check` 兜住，文档只引用字段名。
   */
  scriptsIndex: {
    files: sourceStats(["scripts"]).files,
    topLevelMjs: topLevelCount("scripts", (n) => n.endsWith(".mjs")),
    topLevelCheckMjs: topLevelCount("scripts", (n) => n.startsWith("check-") && n.endsWith(".mjs")),
  },
  // 数 API 路由注册数：扫描 routes 下 .ts 里的 app.get/post/put/patch/delete 调用
  restRoutes: (() => {
    let n = 0;
    const d = join(ROOT, "apps/api/src/routes");
    walk(d, (f) => { if (f.endsWith(".ts")) n += countMatches(relative(ROOT, f).replaceAll("\\", "/"), /app\.(?:get|post|put|patch|delete)\s*\(/g); });
    return n;
  })(),
  // GOV-26：名为 data 的目录是真实路由段（admin/data、admin/data/link-health、
  // admin/data/restore、me/data 共 4 页），不能按 SKIP_DIRS 一律跳过；只对
  // pages/bffRoutes 计数放行 data 目录，源码行数统计（sourceStats 的 walk）
  // 仍跳过 data（种子/数据目录不计入源码），其余计数不受影响。
  bffRoutes: countFilesIn("apps/web-overlay/src/app", (n) => n === "route.ts", { includeDataDirs: true }),
  pages: countFilesIn("apps/web-overlay/src/app", (n) => n === "page.tsx", { includeDataDirs: true }),
  testFiles: countTrackedTestFiles(),
  /**
   * MCP 工具数与 e2e spec 数：README 曾手写「44 个工具」「24 个 spec」，
   * 与实物（47 / 56）漂移且 README 内部自相矛盾（另一处写 47）。
   * 纳入生成物后由 --check 兜住，文档只引用字段名。
   * MCP 口径：packages/core/src/mcp-schemas.ts 的 MCP_TOOL_DEFS 中
   * scope: "read|write|admin" 计数（工具清单单一来源）。
   */
  mcpTools: (() => {
    const p = join(ROOT, "packages/core/src/mcp-schemas.ts");
    if (!existsSync(p)) return { total: 0, read: 0, write: 0, admin: 0 };
    const s = readFileSync(p, "utf8");
    const seg = s.slice(s.indexOf("MCP_TOOL_DEFS"));
    const c = { read: 0, write: 0, admin: 0 };
    for (const m of seg.matchAll(/scope:\s*"(read|write|admin)"/g)) c[m[1]]++;
    return { total: c.read + c.write + c.admin, ...c };
  })(),
  e2eSpecs: countFilesIn("e2e", (n) => n.endsWith(".spec.ts"), { includeTestDirs: true }),

  vitestCollected: null,
  tables: countPhysicalTables(),
  // 旧口径对照：drizzle 声明数（动态枚举 packages/store/src 全部 .ts，不含迁移建表与 DDL 独有表）。
  tablesDrizzle: countDrizzleDeclarations(),
  // 统计 CI 工作流：jobs 段下的作业数、步骤数与总行数（文件不存在全返回 0）
  ci: (() => {
    const p = join(ROOT, ".github/workflows/ci.yml");
    if (!existsSync(p)) return { jobs: 0, steps: 0, lines: 0 };
    const s = readFileSync(p, "utf8");
    // 只数 jobs: 段下的两空格缩进键（作业名）。旧正则在全文件范围匹配
    // /^  [A-Za-z0-9_-]+:\s*$/，把 on: 段下的 push / pull_request /
    // workflow_dispatch 三个触发键也算成作业，导致 ci.jobs=14（真实为 11）。
    // 结构性数字算错会让「文档数字别骗人」的闸门本身失去可信度。
    const jobs = (() => {
      const lines = s.split(/\r?\n/);
      const start = lines.findIndex((l) => /^jobs:\s*$/.test(l));
      if (start < 0) return 0;
      let n = 0;
      for (let i = start + 1; i < lines.length; i += 1) {
        const l = lines[i];
        if (/^[A-Za-z0-9_.-]+:/.test(l)) break; // 下一个顶层键：jobs 段结束
        if (/^  [A-Za-z0-9_-]+:\s*$/.test(l)) n += 1;
      }
      return n;
    })();
    const steps = (s.match(/^      - (?:name:|run:|uses:)/gm) || []).length;
    return { jobs, steps, lines: s.split(/\r?\n/).length };
  })(),
  docsMd: countFilesIn("docs", (n) => n.endsWith(".md")),
  node: process.version,
};

// 全仓测试文件数与 vitest 收集口径（vitest.config.ts 的 include）分开记，避免「654/641/936」混用。
// collectedApprox 是静态近似（2026-12-03 起实测，不再写死常量）：按 vitest include 的根目录
// 数 git 已跟踪 *.test.ts/*.test.mjs；apps/web/test 的执行面是 vendor 镜像，静态口径以其
// 镜像源 apps/web-overlay/test 的已跟踪数计（逐字节同步，check-web-overlay 保证）；
// 默认 exclude 的 video-live-harvest-check 不计。真收集数以 CI 的 vitest 输出为准。
metrics.vitestCollected = (() => {
  const cfg = existsSync(join(ROOT, "vitest.config.ts")) ? readFileSync(join(ROOT, "vitest.config.ts"), "utf8") : "";
  const hasOverlayExclude = /不收集 apps\/web-overlay\/test/.test(cfg);
  const inRoots = (f) =>
    /^packages\/[^/]+\/test\//.test(f) ||
    f.startsWith("apps/api/test/") ||
    f.startsWith("apps/web-overlay/test/") ||
    f.startsWith("apps/web-overlay/scripts/") ||
    f.startsWith("scripts/");
  const collectedApprox = trackedFiles
    ? trackedFiles.filter((f) => inRoots(f) && /\.test\.(ts|mjs)$/.test(f) && !f.endsWith("video-live-harvest-check.test.ts")).length
    : null;
  return {
    note: (hasOverlayExclude ? "apps/web-overlay/test 是镜像双份，vitest 只收集 apps/web/test；静态近似以镜像源已跟踪数计" : "见 vitest.config.ts include")
      + (trackedFiles ? "" : "；无 git 环境，collectedApprox 无法静态实测"),
    collectedApprox,
  };
})();

const text = JSON.stringify(metrics, null, 2) + "\n";
if (argv.includes("--check")) {
  if (!existsSync(OUT)) { console.error("[docs-metrics] 缺 docs/metrics.json，先跑生成"); process.exit(2); }
  const cur = JSON.parse(readFileSync(OUT, "utf8"));
  const live = JSON.parse(text);

  // 设计口径（2026-11-06 修订）：这是「文档数字别骗人」的闸门，不是「代码别增长」的闸门。
  // 并行会话每天加文件/加路由属正常演进，逐字段全等会让门禁天天红、随即被绕过，反而失效。
  // 因此：
  //   - 结构性数字（表数 / CI 作业数 / BFF 页数）任何变化都判红 —— 它们变了文档必须跟；
  //   - 规模数字（文件数 / 行数 / 路由数 / 测试数）允许增长，但**大幅回退 > 10%** 判红
  //     （删库/误删源码/生成器坏了才会出现），增长只打印提示；
  //   - 忽略 generatedAt（派生自 git HEAD 提交时刻，同 commit 恒等；仍不比对，避免
  //     产物在旧 commit 上生成时被误判漂移）。
  const structural = [
    ["tables", cur.tables, live.tables],
    ["tablesDrizzle", cur.tablesDrizzle, live.tablesDrizzle],
    ["ci.jobs", cur.ci.jobs, live.ci.jobs],
    ["pages", cur.pages, live.pages],
    ["bffRoutes", cur.bffRoutes, live.bffRoutes],
  ];
  const scale = [
    ["restRoutes", cur.restRoutes, live.restRoutes],
    ["testFiles", cur.testFiles, live.testFiles],
    ["docsMd", cur.docsMd, live.docsMd],
  ];
  for (const [area, s] of Object.entries(cur.source)) {
    scale.push([area + ".files", s.files, live.source[area]?.files ?? 0]);
    scale.push([area + ".lines", s.lines, live.source[area]?.lines ?? 0]);
  }
  const problems = [];
  for (const [k, a, b] of structural) if (a !== b) problems.push(`${k}: 结构性数字 ${a} → ${b}，文档必须同步`);
  for (const [k, a, b] of scale) {
    if (a > 0 && b < a * 0.9) problems.push(`${k}: 规模数字大幅回退 ${a} → ${b}（>10%），疑似误删或生成器坏了`);
  }
  if (problems.length) {
    console.error("[docs-metrics] ❌ 文档数字需同步：");
    for (const p of problems) console.error("  - " + p);
    console.error("  修法：node scripts/gen-docs-metrics.mjs（生成）后连同文档引用一起提交");
    process.exit(1);
  }
  const grew = scale.filter(([k, a, b]) => b > a).map(([k, a, b]) => `${k} ${a}→${b}`);
  console.log("[docs-metrics] ✅ 数字在容差内：" + live.source["apps/api/src"].lines + " 行 api / " + live.restRoutes + " 路由 / " + live.testFiles + " 测试文件");
  if (grew.length) console.log("[docs-metrics] 提示：以下计数较基线增长（正常演进，重跑生成即可刷新基线）：" + grew.join("、"));
  process.exit(0);
}
writeFileSync(OUT, text, "utf8");
console.log("[docs-metrics] 已生成 " + OUT);
console.log(JSON.stringify(metrics, null, 2));
