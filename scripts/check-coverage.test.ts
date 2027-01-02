/**
 * 覆盖率棘轮判定者（scripts/check-coverage.mjs）的坏夹具自测。
 *
 * 这道门禁的判定逻辑若有 bug，可静默放行——它自己此前没有任何自测
 * （2026-12-03 深度研究 §2.3 点名）。每个判红方向都要用派生夹具证明会红：
 *   A. 全局低于 floor → 红；B. 分区域低于 floor → 红（高覆盖区域不许掩盖）；
 *   C. criticalFiles 逐文件低于 floor / 文件不在产物里 → 红；
 *   D. patch 覆盖低于阈值 → 红；新增零覆盖文件 → 红；排除清单内新文件 → 绿；
 *   产物缺失 → exit 2（不把「读不到」当「达标」）；全绿夹具 → 绿。
 * 夹具经 --coverage-dir / --patch-diff 注入，不碰真实 coverage/ 产物。
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(REPO_ROOT, "scripts/check-coverage.mjs");

let dir: string;

function run(covDir: string, thresholds: string, diff?: string) {
  const args = [SCRIPT, "--coverage-dir", covDir, "--thresholds", thresholds];
  if (diff) args.push("--patch-diff", diff);
  try {
    const out = execFileSync(process.execPath, args, { cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { status: 0, out };
  } catch (error) {
    const e = error as { status?: number; stdout?: string; stderr?: string };
    return { status: e.status ?? -1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

type Metric = { total: number; covered: number; skipped: number; pct: number };
const metric = (covered: number, total: number): Metric => ({ total, covered, skipped: 0, pct: total ? (covered / total) * 100 : 100 });
const fileEntry = (lines: [number, number], functions: [number, number], branches: [number, number]) => ({
  lines: metric(lines[0], lines[1]),
  statements: metric(lines[0], lines[1]),
  functions: metric(functions[0], functions[1]),
  branches: metric(branches[0], branches[1]),
});

/** 逐行明细：lines 1..n 各一条语句，hits[i] 为第 i+1 行的命中数 */
function finalEntry(hits: number[]) {
  const statementMap: Record<string, unknown> = {};
  const s: Record<string, number> = {};
  hits.forEach((h, i) => {
    statementMap[String(i)] = { start: { line: i + 1, column: 0 }, end: { line: i + 1, column: 10 } };
    s[String(i)] = h;
  });
  const covered = hits.filter((h) => h > 0).length;
  return { statementMap, s, lines: metric(covered, hits.length) };
}

const AUTH = "/repo/apps/api/src/auth.ts";
const CORE = "/repo/packages/core/src/util.ts";
const WEB = "/repo/apps/web/src/app/page.tsx";

function fixture(
  name: string,
  opts: {
    summary?: Record<string, unknown>;
    final?: Record<string, unknown>;
    thresholds: object;
    diff?: string;
  },
) {
  const root = join(dir, name);
  const covDir = join(root, "coverage");
  mkdirSync(covDir, { recursive: true });
  if (opts.summary) writeFileSync(join(covDir, "coverage-summary.json"), JSON.stringify(opts.summary), "utf8");
  if (opts.final) writeFileSync(join(covDir, "coverage-final.json"), JSON.stringify(opts.final), "utf8");
  const thresholds = join(root, "thresholds.json");
  writeFileSync(thresholds, JSON.stringify(opts.thresholds), "utf8");
  let diff: string | undefined;
  if (opts.diff !== undefined) {
    diff = join(root, "patch.diff");
    writeFileSync(diff, opts.diff, "utf8");
  }
  return { covDir, thresholds, diff };
}

const GREEN_SUMMARY = {
  total: fileEntry([190, 200], [95, 100], [80, 100]),
  [AUTH]: fileEntry([90, 100], [45, 50], [40, 50]),
  [CORE]: fileEntry([100, 100], [50, 50], [40, 50]),
  [WEB]: fileEntry([50, 100], [25, 50], [20, 50]),
};
const GREEN_THRESHOLDS = {
  stage: "TEST",
  global: { lines: 90, functions: 90, branches: 75 },
  areas: {
    "apps/api": { lines: 85 },
    "packages/core": { lines: 95 },
    "apps/web": { lines: 45 },
  },
  criticalFiles: {
    enforced: true,
    paths: ["apps/api/src/auth.ts"],
    floors: { "apps/api/src/auth.ts": { lines: 90, functions: 90, branches: 80 } },
  },
  patch: { enabled: false, minPatchLines: 70 },
  requireCoveredNew: { enabled: false, exclude: [] },
};

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "check-coverage-"));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("check-coverage 坏夹具自测", () => {
  it("全绿夹具 → 绿", () => {
    const f = fixture("green", { summary: GREEN_SUMMARY, thresholds: GREEN_THRESHOLDS });
    expect(run(f.covDir, f.thresholds).status).toBe(0);
  });

  it("全局低于 floor → 红", () => {
    const t = structuredClone(GREEN_THRESHOLDS);
    t.global.lines = 99;
    const f = fixture("global-red", { summary: GREEN_SUMMARY, thresholds: t });
    const r = run(f.covDir, f.thresholds);
    expect(r.status).toBe(1);
    expect(r.out).toContain("全局 lines");
  });

  it("分区域低于 floor → 红（web 区域独立判定）", () => {
    const t = structuredClone(GREEN_THRESHOLDS);
    t.areas["apps/web"].lines = 60;
    const f = fixture("area-red", { summary: GREEN_SUMMARY, thresholds: t });
    const r = run(f.covDir, f.thresholds);
    expect(r.status).toBe(1);
    expect(r.out).toContain("区域 apps/web lines");
  });

  it("criticalFiles 逐文件低于 floor → 红", () => {
    const t = structuredClone(GREEN_THRESHOLDS);
    t.criticalFiles.floors["apps/api/src/auth.ts"].branches = 95;
    const f = fixture("critical-red", { summary: GREEN_SUMMARY, thresholds: t });
    const r = run(f.covDir, f.thresholds);
    expect(r.status).toBe(1);
    expect(r.out).toContain("criticalFiles apps/api/src/auth.ts branches");
  });

  it("criticalFiles 文件不在产物里 → 红（判定失效不许静默）", () => {
    const summary = { ...GREEN_SUMMARY };
    delete (summary as Record<string, unknown>)[AUTH];
    const f = fixture("critical-missing", { summary, thresholds: GREEN_THRESHOLDS });
    const r = run(f.covDir, f.thresholds);
    expect(r.status).toBe(1);
    expect(r.out).toContain("覆盖率产物里没有该文件");
  });

  it("产物缺失 → exit 2", () => {
    const f = fixture("no-summary", { thresholds: GREEN_THRESHOLDS });
    expect(run(f.covDir, f.thresholds).status).toBe(2);
  });

  const PATCH_THRESHOLDS = {
    ...GREEN_THRESHOLDS,
    patch: { enabled: true, minPatchLines: 70, minCoverableLines: 10, exclude: ["apps/api/src/routes.generated.ts"] },
    requireCoveredNew: { enabled: true, minNewFileLines: 50, exclude: ["apps/api/src/routes.generated.ts"] },
  };
  // auth.ts 12 行奇数命中偶数未命中；core util.ts 12 行全命中。
  // DIFF_UNCOVERED 新增 auth 1-12 行 → 6/12=50% <70% 红（分母 12 ≥10 不跳过）；
  // DIFF_COVERED 新增 auth 奇数行 6 + core 1-6 行 → 12/12=100% 绿；
  // DIFF_SMALL 只新增 2 行 → 分母 <10 按 §3.4 跳过判定，绿。
  const PATCH_FINAL = { [AUTH]: finalEntry([1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0]), [CORE]: finalEntry([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]) };
  const DIFF_UNCOVERED = [
    "diff --git a/apps/api/src/auth.ts b/apps/api/src/auth.ts",
    "--- a/apps/api/src/auth.ts",
    "+++ b/apps/api/src/auth.ts",
    "@@ -0,0 +1,12 @@",
    "+l1", "+l2", "+l3", "+l4", "+l5", "+l6", "+l7", "+l8", "+l9", "+l10", "+l11", "+l12",
    "",
  ].join("\n");
  const DIFF_COVERED = [
    "diff --git a/apps/api/src/auth.ts b/apps/api/src/auth.ts",
    "--- a/apps/api/src/auth.ts",
    "+++ b/apps/api/src/auth.ts",
    "@@ -0,0 +1,1 @@", "+l1",
    "@@ -2,0 +3,1 @@", "+l3",
    "@@ -4,0 +5,1 @@", "+l5",
    "@@ -6,0 +7,1 @@", "+l7",
    "@@ -8,0 +9,1 @@", "+l9",
    "@@ -10,0 +11,1 @@", "+l11",
    "diff --git a/packages/core/src/util.ts b/packages/core/src/util.ts",
    "--- a/packages/core/src/util.ts",
    "+++ b/packages/core/src/util.ts",
    "@@ -0,0 +1,6 @@",
    "+u1", "+u2", "+u3", "+u4", "+u5", "+u6",
    "",
  ].join("\n");
  // 分母 <10 行跳过判定（§3.4）：只新增 2 行未覆盖 → 不判 patch，绿
  const DIFF_SMALL = [
    "diff --git a/apps/api/src/auth.ts b/apps/api/src/auth.ts",
    "--- a/apps/api/src/auth.ts",
    "+++ b/apps/api/src/auth.ts",
    "@@ -1,0 +2,2 @@",
    "+l2", "+l4",
    "",
  ].join("\n");

  it("patch 覆盖低于阈值 → 红", () => {
    const f = fixture("patch-red", { summary: GREEN_SUMMARY, final: PATCH_FINAL, thresholds: PATCH_THRESHOLDS, diff: DIFF_UNCOVERED });
    const r = run(f.covDir, f.thresholds, f.diff);
    expect(r.status).toBe(1);
    expect(r.out).toContain("patch 覆盖");
  });

  it("patch 覆盖达标 → 绿", () => {
    const f = fixture("patch-green", { summary: GREEN_SUMMARY, final: PATCH_FINAL, thresholds: PATCH_THRESHOLDS, diff: DIFF_COVERED });
    const r = run(f.covDir, f.thresholds, f.diff);
    expect(r.status).toBe(0);
    expect(r.out).toContain("patch 覆盖：12/12");
  });

  it("patch 分母 <10 行 → 跳过判定（§3.4）", () => {
    const f = fixture("patch-small", { summary: GREEN_SUMMARY, final: PATCH_FINAL, thresholds: PATCH_THRESHOLDS, diff: DIFF_SMALL });
    const r = run(f.covDir, f.thresholds, f.diff);
    expect(r.status).toBe(0);
    expect(r.out).toContain("跳过 patch 判定");
  });

  it("新增零覆盖文件 → 红", () => {
    const NEW = "/repo/apps/api/src/new-feature.ts";
    const summary = { ...GREEN_SUMMARY, [NEW]: fileEntry([0, 10], [0, 2], [0, 2]) };
    const final = { ...PATCH_FINAL, [NEW]: finalEntry([0, 0, 0]) };
    const diff = [
      "diff --git a/apps/api/src/new-feature.ts b/apps/api/src/new-feature.ts",
      "--- /dev/null",
      "+++ b/apps/api/src/new-feature.ts",
      "@@ -0,0 +1,3 @@",
      "+export const x = 1;",
      "+export const y = 2;",
      "+export const z = 3;",
      "",
    ].join("\n");
    const f = fixture("new-zero", { summary, final, thresholds: PATCH_THRESHOLDS, diff });
    const r = run(f.covDir, f.thresholds, f.diff);
    expect(r.status).toBe(1);
    expect(r.out).toContain("新增文件覆盖不足");
  });

  it("新增文件覆盖 30%（<50%）→ 红", () => {
    const NEW = "/repo/apps/api/src/half-feature.ts";
    const summary = { ...GREEN_SUMMARY, [NEW]: fileEntry([3, 10], [1, 2], [1, 2]) };
    const final = { ...PATCH_FINAL, [NEW]: finalEntry([1, 1, 1, 0, 0, 0, 0, 0, 0, 0]) };
    const diff = [
      "diff --git a/apps/api/src/half-feature.ts b/apps/api/src/half-feature.ts",
      "--- /dev/null",
      "+++ b/apps/api/src/half-feature.ts",
      "@@ -0,0 +1,10 @@",
      "+a", "+b", "+c", "+d", "+e", "+f", "+g", "+h", "+i", "+j",
      "",
    ].join("\n");
    const f = fixture("new-half", { summary, final, thresholds: PATCH_THRESHOLDS, diff });
    const r = run(f.covDir, f.thresholds, f.diff);
    expect(r.status).toBe(1);
    expect(r.out).toContain("新增文件覆盖不足");
  });

  it("新增文件在排除清单内（generated）→ 不拦", () => {
    const GEN = "/repo/apps/api/src/routes.generated.ts";
    const summary = { ...GREEN_SUMMARY, [GEN]: fileEntry([0, 10], [0, 2], [0, 2]) };
    const final = { ...PATCH_FINAL, [GEN]: finalEntry([0, 0, 0]) };
    const diff = [
      "diff --git a/apps/api/src/routes.generated.ts b/apps/api/src/routes.generated.ts",
      "--- /dev/null",
      "+++ b/apps/api/src/routes.generated.ts",
      "@@ -0,0 +1,1 @@",
      "+export const routes = [];",
      "",
    ].join("\n");
    // 排除清单内的生成文件：新增行不进 patch 分母（分母 0 → 通过）、不触发
    // 新增文件拦截。api 区域 floor 降到 80 只为隔离区域层（GEN 的 0/10 行
    // 会拉低区域均值；真实仓库生成文件同样进区域统计，靠区域 floor 容差吸收）。
    const t = { ...PATCH_THRESHOLDS, areas: { ...PATCH_THRESHOLDS.areas, "apps/api": { lines: 80 } } };
    const f = fixture("new-generated", { summary, final, thresholds: t, diff });
    expect(run(f.covDir, f.thresholds, f.diff).status).toBe(0);
  });
});

/** 只解析助手本身。语法节点排除注释和字符串，按声明区分 Map.get(key) 和路由注册。 */
function checkRouteHelpers(helpers: string[]) {
  const program = ts.createProgram(helpers.map((f) => join(REPO_ROOT, f)), { noResolve: true, noLib: true, types: [] });
  const checker = program.getTypeChecker();
  const methods = new Set([
    "get", "post", "put", "patch", "delete", "options", "head", "all", "on", "use", "route", "mount", "register",
  ]);
  function isMap(receiver: ts.Expression) {
    const decl = checker.getSymbolAtLocation(receiver)?.valueDeclaration;
    const init = decl && ts.isVariableDeclaration(decl) && decl.initializer;
    return init && ts.isNewExpression(init) && ts.isIdentifier(init.expression) && init.expression.text === "Map";
  }
  const violations: string[] = [];
  for (const file of helpers) {
    const source = program.getSourceFile(join(REPO_ROOT, file));
    if (!source) throw new Error(`无法读取路由助手：${file}`);
    expect(program.getSyntacticDiagnostics(source), `${file} 无法解析`).toHaveLength(0);
    function visit(node: ts.Node) {
      if (ts.isNewExpression(node) || ts.isCallExpression(node)) {
        const expr = node.expression;
        const name = ts.isPropertyAccessExpression(expr) ? expr.name
          : ts.isElementAccessExpression(expr) ? expr.argumentExpression : expr;
        const key = ts.isIdentifier(name) || ts.isStringLiteralLike(name) ? name.text : "";
        if (ts.isNewExpression(node)) {
          const alias = checker.getSymbolAtLocation(expr)?.declarations?.some((d) =>
            ts.isImportSpecifier(d) && d.propertyName?.text === "Hono",
          );
          if (key === "Hono" || alias) violations.push(`${file}: new ${expr.getText(source)}`);
        } else if ((ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) && methods.has(key)) {
          const receiver = expr.expression;
          const mapAccess = (key === "get" || key === "delete") && node.arguments.length === 1 && isMap(receiver);
          const promiseAll = key === "all" && ts.isIdentifier(receiver) && receiver.text === "Promise";
          if (!mapAccess && !promiseAll) violations.push(`${file}: ${expr.getText(source)}`);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  expect(violations, "*-helpers.ts 不得定义或挂载 HTTP 路由").toEqual([]);
}

describe("criticalFiles 登记完整性（真实仓库）", () => {
  it("apps/api/src/routes 下每个路由文件都已登记 criticalFiles", () => {
    // 2026-12-13 实测：9 个后增路由未登记，逐文件 floor 对它们完全
    // 失效（scene-reviews 覆盖仅 30% 无人知）。新路由必须同 PR 登记
    // paths + 实测 floor，否则本用例红。
    const thresholds = JSON.parse(readFileSync(join(REPO_ROOT, "coverage-thresholds.json"), "utf8"));
    const registered = new Set<string>(thresholds.criticalFiles.paths);
    const routesDir = join(REPO_ROOT, "apps/api/src/routes");
    const routeFiles = readdirSync(routesDir, { recursive: true })
      .map(String)
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.endsWith(".d.ts"))
      .map((f) => `apps/api/src/routes/${f.split("\\").join("/")}`);
    const helpers = routeFiles.filter((f) => f.endsWith("-helpers.ts"));
    checkRouteHelpers(helpers);
    const missing = routeFiles.filter((f) => !helpers.includes(f) && !registered.has(f));
    expect(missing, `未登记 criticalFiles 的路由文件: ${missing.join(", ")}`).toEqual([]);
  });
});
