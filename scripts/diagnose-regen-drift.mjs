#!/usr/bin/env node
/**
 * RegenGeneratedDocs 连环失败只读诊断（#W922）：一键打印「数据库迁移源码闭包 manifest」
 * 的具体漂移文件路径与 expected/actual SHA-256 哈希。
 *
 * 纯只读：不写任何文件、不调用生成器、不接受 --write-migration-manifest、
 * 不改 .github/workflows/*.yml、不碰生产。算法与
 * scripts/check-generated-consistency.mjs:71-79,145-180,254-387 逐项对齐。
 *
 * 用法：
 *   node scripts/diagnose-regen-drift.mjs                     # 诊断当前工作树
 *   node scripts/diagnose-regen-drift.mjs --ref=github/main   # 诊断 git ref（Windows 可用）
 *   node scripts/diagnose-regen-drift.mjs --ref=github/main --json
 *
 * 退出码：0 = CLEAN（无漂移）；1 = DRIFT（有漂移）；2 = 参数/读取错误。
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, existsSync, realpathSync, lstatSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION_ENTRY = "packages/store/src/migrations/schema-migrations.ts";
const MIGRATION_MANIFEST = "packages/store/migration-source-manifest.json";
const MIGRATION_GUARD_FILES = [
  ".github/workflows/ci.yml",
  "packages/store/test/schema-migrations.test.ts",
  "scripts/check-generated-consistency.mjs",
  "package.json",
  "pnpm-lock.yaml",
];
const CHECK_SCRIPT_INDEX = "scripts/gen-docs-index.mjs";

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--") && !a.includes("=")));
const valueOf = (name) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};
const ref = valueOf("ref") ?? "";
const jsonOut = flags.has("--json");

if (args.includes("--write-migration-manifest")) {
  console.error("✖ 本脚本纯只读，拒绝 --write-migration-manifest（请用官方生成器在获批后单独执行）");
  process.exit(2);
}

/** 统一读取源：--ref 走 git cat-file blob，否则读工作树文件。 */
function readSource(relPath) {
  if (ref) {
    return execFileSync("git", ["-C", ROOT, "cat-file", "blob", `${ref}:${relPath}`], {
      encoding: "buffer",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  }
  return readFileSync(resolve(ROOT, relPath));
}

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function isPathInsideRoot(root, candidate) {
  const rel = relative(root, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel));
}

function resolveRepoFile(rootReal, relPath) {
  if (isAbsolute(relPath) || /^[a-zA-Z]:[\\/]/.test(relPath) || relPath.startsWith("\\\\")) {
    throw new Error("拒绝绝对路径：" + relPath);
  }
  const segments = relPath.split(/[\\/]+/).filter((s) => s !== "" && s !== ".");
  if (segments.includes("..")) throw new Error("拒绝路径穿越：" + relPath);
  const absolute = resolve(rootReal, ...segments);
  if (!isPathInsideRoot(rootReal, absolute)) throw new Error("路径超出仓库根：" + relPath);
  if (ref) return absolute; // git ref 模式不做文件系统符号链接检查
  for (const segment of segments) {
    const cur = resolve(rootReal, ...segments.slice(0, segments.indexOf(segment) + 1));
    if (existsSync(cur) && realpathSync(cur) !== cur) {
      throw new Error("拒绝符号链接路径：" + relPath);
    }
  }
  return absolute;
}

function migrationModuleSpecifiers(source) {
  const found = [];
  const staticImport = /^\s*(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s*)?["']([^"']+)["']/gm;
  const dynamicImport = /\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g;
  for (const m of source.matchAll(staticImport)) found.push(m[1]);
  for (const m of source.matchAll(dynamicImport)) found.push(m[1]);
  return [...new Set(found)];
}

function resolveMigrationImport(importer, specifier, rootReal) {
  if (isAbsolute(specifier) || /^[a-zA-Z]:[\\/]/.test(specifier) || specifier.startsWith("\\\\")) {
    throw new Error("拒绝绝对路径 import：" + importer + " -> " + specifier);
  }
  if (!specifier.startsWith(".")) return null;
  resolveRepoFile(rootReal, importer);
  const base = resolve(rootReal, dirname(importer), specifier);
  if (!isPathInsideRoot(rootReal, base)) throw new Error("拒绝路径穿越 import：" + importer + " -> " + specifier);
  const candidates = /\.[cm]?[jt]sx?$|\.json$/i.test(base)
    ? [base]
    : [
        base + ".ts", base + ".tsx", base + ".mts", base + ".cts",
        base + ".js", base + ".mjs", base + ".json",
        join(base, "index.ts"), join(base, "index.tsx"),
      ];
  for (const candidate of candidates) {
    if (!isPathInsideRoot(rootReal, candidate)) throw new Error("拒绝路径穿越 import：" + importer + " -> " + specifier);
    if (ref) {
      const rel = relative(rootReal, candidate).split(sep).join("/");
      try { readSource(rel); return rel; } catch { continue; }
    }
    let stat;
    try { stat = lstatSync(candidate); } catch { continue; }
    if (stat.isSymbolicLink()) throw new Error("拒绝符号链接候选：" + candidate);
    if (!stat.isFile()) continue;
    const real = realpathSync(candidate);
    if (!isPathInsideRoot(rootReal, real)) throw new Error("拒绝仓库外链接：" + candidate);
    return relative(rootReal, real).split(sep).join("/");
  }
  throw new Error("迁移源码依赖无法解析：" + importer + " -> " + specifier);
}

function collectMigrationSourceFiles(rootReal) {
  const pending = [MIGRATION_ENTRY];
  const visited = new Set();
  while (pending.length > 0) {
    const path = pending.pop();
    if (visited.has(path)) continue;
    resolveRepoFile(rootReal, path);
    visited.add(path);
    const source = readSource(path).toString("utf8");
    for (const specifier of migrationModuleSpecifiers(source)) {
      const resolved = resolveMigrationImport(path, specifier, rootReal);
      if (resolved && !visited.has(resolved)) pending.push(resolved);
    }
  }
  return [...visited].sort();
}

function collectBuiltinMigrationVersions() {
  const source = readSource(MIGRATION_ENTRY).toString("utf8");
  const start = source.indexOf("export const BUILTIN_MIGRATIONS");
  if (start < 0) throw new Error("未找到 BUILTIN_MIGRATIONS 声明");
  const assignment = source.indexOf("= [", start);
  const open = assignment < 0 ? -1 : assignment + 2;
  const close = source.indexOf("\n];", open);
  if (open < 0 || close < 0) throw new Error("BUILTIN_MIGRATIONS 数组边界无法解析");
  const body = source.slice(open + 1, close);
  const versions = [...body.matchAll(/^\s+version:\s*"([^"]+)"\s*,?\s*$/gm)].map((m) => m[1]);
  if (versions.length === 0 || new Set(versions).size !== versions.length) {
    throw new Error("内置迁移版本为空或重复：" + versions.length);
  }
  return versions;
}

function checkScriptRegistry() {
  const indexSource = readSource(CHECK_SCRIPT_INDEX).toString("utf8");
  const registered = [...indexSource.matchAll(/^\s*\["(check-[^"]+\.mjs)",/gm)].map((m) => m[1]).sort();
  let live;
  if (ref) {
    const listing = execFileSync("git", ["-C", ROOT, "ls-tree", "--name-only", ref, "--", "scripts/"], { encoding: "utf8" });
    live = listing.split(/\r?\n/).map((s) => s.trim().replace(/^scripts\//, "")).filter((n) => n.startsWith("check-") && n.endsWith(".mjs")).sort();
  } else {
    live = readdirSync(resolve(ROOT, "scripts"))
      .filter((n) => n.startsWith("check-") && n.endsWith(".mjs")).sort();
  }
  return { registered, live, unregistered: live.filter((n) => !registered.includes(n)), missing: registered.filter((n) => !live.includes(n)) };
}

function main() {
  const rootReal = realpathSync(ROOT);
  const manifest = JSON.parse(readSource(MIGRATION_MANIFEST).toString("utf8"));
  const expectedSource = manifest.sourceFiles ?? {};
  const expectedGuards = manifest.guardFiles ?? {};
  const expectedVersions = manifest.migrationVersions ?? [];

  const sourceFiles = collectMigrationSourceFiles(rootReal);
  const guardFiles = [...MIGRATION_GUARD_FILES].sort();
  const actualSource = Object.fromEntries(sourceFiles.map((p) => [p, sha256(readSource(p))]));
  const actualGuards = Object.fromEntries(guardFiles.map((p) => [p, sha256(readSource(p))]));
  const actualVersions = collectBuiltinMigrationVersions();

  const diffs = [];
  for (const [label, expected, actual] of [["sourceFiles", expectedSource, actualSource], ["guardFiles", expectedGuards, actualGuards]]) {
    const keys = [...new Set([...Object.keys(expected), ...Object.keys(actual)])].sort();
    for (const key of keys) {
      if (!(key in expected)) diffs.push({ group: label, file: key, status: "ADDED", expected: null, actual: actual[key] });
      else if (!(key in actual)) diffs.push({ group: label, file: key, status: "REMOVED", expected: expected[key], actual: null });
      else if (expected[key] !== actual[key]) diffs.push({ group: label, file: key, status: "HASH_DIFF", expected: expected[key], actual: actual[key] });
    }
  }
  const versionsEqual = JSON.stringify(expectedVersions) === JSON.stringify(actualVersions);
  const expectedCanonical = JSON.stringify({
    schemaVersion: manifest.schemaVersion,
    algorithm: manifest.algorithm,
    entrypoint: manifest.entrypoint,
    migrationVersions: expectedVersions,
    sourceFiles: actualSource,
    guardFiles: actualGuards,
  }, null, 2) + "\n";
  const actualManifestText = readSource(MIGRATION_MANIFEST).toString("utf8");
  const fullManifestEqual = actualManifestText === expectedCanonical;
  const registry = checkScriptRegistry();
  const clean = diffs.length === 0 && versionsEqual && fullManifestEqual && registry.unregistered.length === 0 && registry.missing.length === 0;

  const report = {
    ref: ref || "WORKTREE",
    verdict: clean ? "CLEAN" : "DRIFT",
    entrypoint: MIGRATION_ENTRY,
    manifest: MIGRATION_MANIFEST,
    counts: {
      sourceFiles: sourceFiles.length,
      guardFiles: guardFiles.length,
      expectedVersions: expectedVersions.length,
      actualVersions: actualVersions.length,
      driftEntries: diffs.length,
    },
    diffs,
    migrationVersionsEqual: versionsEqual,
    fullManifestEqual,
    checkScriptRegistry: registry,
  };

  if (jsonOut) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`=== RegenGeneratedDocs 漂移诊断（ref=${report.ref}）===`);
    console.log(`入口 ${MIGRATION_ENTRY} | manifest ${MIGRATION_MANIFEST}`);
    console.log(`闭包 sourceFiles=${sourceFiles.length} guardFiles=${guardFiles.length} 迁移版本=${actualVersions.length}`);
    console.log(`=== DIFFS=${diffs.length} ===`);
    for (const d of diffs) {
      console.log(`  [${d.group}/${d.status}] ${d.file}`);
      console.log(`    expected=${d.expected ?? "<none>"}`);
      console.log(`    actual  =${d.actual ?? "<none>"}`);
    }
    console.log(`=== migrationVersions equal=${versionsEqual} (${expectedVersions.length}/${actualVersions.length}) ===`);
    console.log(`=== fullManifestEqual=${fullManifestEqual} ===`);
    console.log(`=== check脚本登记 registered=${registry.registered.length} live=${registry.live.length} 未登记=${registry.unregistered.length} 缺失=${registry.missing.length} ===`);
    for (const n of registry.unregistered) console.log(`  UNREGISTERED: ${n}`);
    for (const n of registry.missing) console.log(`  MISSING: ${n}`);
    console.log(`VERDICT=${report.verdict} EXIT=${clean ? 0 : 1}`);
  }
  process.exit(clean ? 0 : 1);
}

try {
  main();
} catch (err) {
  console.error(`✖ 诊断失败（只读，未改动任何文件）：${err?.message ?? err}`);
  process.exit(2);
}
