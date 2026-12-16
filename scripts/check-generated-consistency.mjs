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
 * 用法：node scripts/check-generated-consistency.mjs
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TEST_FILE_RE = /\.(test|spec)\.(ts|tsx|mjs)$/;

const problems = [];
const notes = [];

const MIGRATION_ENTRY = "packages/store/src/migrations/schema-migrations.ts";
const MIGRATION_MANIFEST = "packages/store/migration-source-manifest.json";
const MIGRATION_GUARD_FILES = [
  ".github/workflows/ci.yml",
  "packages/store/test/schema-migrations.test.ts",
  "scripts/check-generated-consistency.mjs",
  "package.json",
  "pnpm-lock.yaml",
];

function migrationModuleSpecifiers(sourceFile) {
  const found = [];
  const add = (value) => {
    if (value && ts.isStringLiteralLike(value)) found.push(value.text);
  };
  const visit = (node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      add(node.moduleSpecifier);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      add(node.argument.literal);
    } else if (
      ts.isCallExpression(node) &&
      node.arguments.length > 0 &&
      ((node.expression.kind === ts.SyntaxKind.ImportKeyword) ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require"))
    ) {
      add(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return [...new Set(found)];
}

function resolveMigrationImport(importer, specifier) {
  if (!specifier.startsWith(".")) return null;
  const base = join(ROOT, dirname(importer), specifier);
  const candidates = /\.[cm]?[jt]sx?$|\.json$/i.test(base)
    ? [base]
    : [
        base + ".ts",
        base + ".tsx",
        base + ".mts",
        base + ".cts",
        base + ".js",
        base + ".mjs",
        base + ".json",
        join(base, "index.ts"),
        join(base, "index.tsx"),
      ];
  const resolved = candidates.find((candidate) => existsSync(candidate));
  if (!resolved) {
    throw new Error("迁移源码依赖无法解析：" + importer + " -> " + specifier);
  }
  return resolved.slice(ROOT.length + 1).split("\\").join("/");
}

function collectMigrationSourceFiles() {
  const pending = [MIGRATION_ENTRY];
  const visited = new Set();
  while (pending.length > 0) {
    const path = pending.pop();
    if (visited.has(path)) continue;
    const absolute = join(ROOT, path);
    if (!existsSync(absolute)) throw new Error("迁移源码文件不存在：" + path);
    visited.add(path);
    const source = readFileSync(absolute, "utf8");
    const kind = path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const ast = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, kind);
    for (const specifier of migrationModuleSpecifiers(ast)) {
      const resolved = resolveMigrationImport(path, specifier);
      if (resolved && !visited.has(resolved)) pending.push(resolved);
    }
  }
  return [...visited].sort();
}

function collectBuiltinMigrationVersions() {
  const path = join(ROOT, MIGRATION_ENTRY);
  const source = readFileSync(path, "utf8");
  const ast = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let migrationArray;
  const visit = (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "BUILTIN_MIGRATIONS" &&
      node.initializer &&
      ts.isArrayLiteralExpression(node.initializer)
    ) {
      migrationArray = node.initializer;
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  if (!migrationArray) throw new Error("未找到 BUILTIN_MIGRATIONS 数组");
  const versions = migrationArray.elements.map((element) => {
    if (!ts.isObjectLiteralExpression(element)) throw new Error("BUILTIN_MIGRATIONS 含非对象条目");
    const property = element.properties.find((item) =>
      ts.isPropertyAssignment(item) &&
      ((ts.isIdentifier(item.name) && item.name.text === "version") ||
        (ts.isStringLiteralLike(item.name) && item.name.text === "version")),
    );
    if (!property || !ts.isPropertyAssignment(property) || !ts.isStringLiteralLike(property.initializer)) {
      throw new Error("内置迁移缺少字面量 version");
    }
    return property.initializer.text;
  });
  if (versions.length === 0 || new Set(versions).size !== versions.length) {
    throw new Error("内置迁移版本为空或重复：" + versions.length);
  }
  return versions;
}

function hashManifestFiles(paths) {
  return Object.fromEntries(paths.map((path) => {
    const content = readFileSync(join(ROOT, path));
    return [path, createHash("sha256").update(content).digest("hex")];
  }));
}

function checkMigrationSourceManifest() {
  const sourceFiles = collectMigrationSourceFiles();
  const missingGuards = MIGRATION_GUARD_FILES.filter((path) => !existsSync(join(ROOT, path)));
  if (missingGuards.length) throw new Error("迁移 manifest 守卫文件缺失：" + missingGuards.join(", "));
  const manifest = {
    schemaVersion: 1,
    algorithm: "sha256",
    entrypoint: MIGRATION_ENTRY,
    migrationVersions: collectBuiltinMigrationVersions(),
    sourceFiles: hashManifestFiles(sourceFiles),
    guardFiles: hashManifestFiles([...MIGRATION_GUARD_FILES].sort()),
  };
  const expected = JSON.stringify(manifest, null, 2) + "\n";
  const path = join(ROOT, MIGRATION_MANIFEST);
  if (process.argv.includes("--write-migration-manifest")) {
    writeFileSync(path, expected, "utf8");
    console.log("[generated-consistency] 已写入迁移源码 manifest：" + sourceFiles.length + " 个依赖文件 / " + manifest.migrationVersions.length + " 条迁移");
    return;
  }
  if (!existsSync(path) || readFileSync(path, "utf8") !== expected) {
    const message = "数据库迁移源码闭包 manifest 漂移：迁移实现、依赖文件、版本清单或守卫文件已变化；先审阅变更，再运行 node scripts/check-generated-consistency.mjs --write-migration-manifest 更新。";
    console.error("[generated-consistency] ✗ " + message);
    problems.push(message);
    return;
  }
  console.log("[generated-consistency] ✓ migration source manifest：" + sourceFiles.length + " 个依赖文件 / " + manifest.migrationVersions.length + " 条迁移");
}

try {
  checkMigrationSourceManifest();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error("[generated-consistency] ✗ migration source manifest 生成失败：" + message);
  problems.push(message);
}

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
  try {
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
