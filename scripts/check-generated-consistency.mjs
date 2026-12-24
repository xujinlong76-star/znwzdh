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
 *   5. 迁移源码闭包 manifest（P0-14）：从 schema-migrations.ts 出发
 *      收集相对 import 闭包 + 守卫文件，SHA-256 与
 *      packages/store/migration-source-manifest.json 逐项比对；
 *      路径安全（P0-34-A）：规范化后必须落在仓库根目录内，拒绝
 *      ../ 穿越、绝对路径、文件/目录符号链接（含指向仓库外部者），
 *      并以 realpath 复核真实路径边界；边界判断走 path.relative，
 *      相似根目录前缀（如 /repo-evil 对 /repo）不误判为内部。
 *
 * 用法：node scripts/check-generated-consistency.mjs
 *       node scripts/check-generated-consistency.mjs --write-migration-manifest
 *       node scripts/check-generated-consistency.mjs --source-only
 *         只查不依赖三件套的源侧一致性（迁移 manifest + check 脚本登记
 *         vs scripts/ 实物），供 PR 阶段用：方案 B2 下 PR 禁带三件套、
 *         三件套 --check 豁免，但 manifest/登记漂移必须在 PR 阶段判红，
 *         否则合并后 regen job 才爆（2026-12-22 #1019 合入后实测：
 *         ci.yml 守卫哈希漂移 + 新 check 脚本未登记，regen 两轮重生成
 *         后 consistency 仍红、回推未执行）。
 *       node scripts/check-generated-consistency.mjs --generated-only
 *         只查三件套交叉口径（docsMd/testFiles/check 数/FILE_INDEX
 *         合计），跳过源侧（manifest + 登记），供 regen job 回推
 *         门槛用：源侧漂移由 PR 侧 --source-only 与 main CI 全量
 *         判红 + regen 告警，不再连带堵死三件套重出（2026-12-25：
 *         manifest 漂移致 regen 连败、生成物滞后 7.5h 且不自愈，
 *         bot 只许提交三件套、结构上无权修源侧）。
 *       --source-only 与 --generated-only 互斥；--generated-only 与
 *       --write-migration-manifest 互斥（写 manifest 是源侧动作，
 *       generated-only 跳过源侧会静默不写，故直接报错）。
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  ftruncateSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TEST_FILE_RE = /\.(test|spec)\.(ts|tsx|mjs)$/;

const MIGRATION_ENTRY = "packages/store/src/migrations/schema-migrations.ts";
const MIGRATION_MANIFEST = "packages/store/migration-source-manifest.json";
const MIGRATION_GUARD_FILES = [
  ".github/workflows/ci.yml",
  "packages/store/test/schema-migrations.test.ts",
  "scripts/check-generated-consistency.mjs",
  "package.json",
  "pnpm-lock.yaml",
];

/**
 * 候选路径是否落在根目录内。用 path.relative 判断而非字符串前缀：
 * /repo-evil 对根 /repo 的 relative 是 ../repo-evil，不会因共享
 * 字符串前缀被误判为内部。root 与 candidate 均应先 realpath/resolve。
 */
export function isPathInsideRoot(root, candidate) {
  const rel = relative(root, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel));
}

function assertNoSymlinkComponents(rootReal, absolute) {
  const rel = relative(rootReal, absolute);
  if (rel === "") return;
  let current = rootReal;
  for (const segment of rel.split(sep)) {
    current = join(current, segment);
    const stat = lstatSync(current);
    if (stat.isSymbolicLink()) {
      throw new Error("拒绝符号链接路径（文件或目录链接均不允许）：" + relative(rootReal, current).split(sep).join("/"));
    }
  }
}

/**
 * 把仓库相对路径解析为可安全读取的绝对路径：
 * 拒绝绝对路径与 .. 段，规范化后查根目录边界，逐段拒绝符号链接，
 * 最后以 realpath 复核真实路径仍在根内。
 */
export function resolveRepoFile(root, relPath) {
  if (typeof relPath !== "string" || relPath.length === 0) {
    throw new Error("仓库相对路径为空");
  }
  if (isAbsolute(relPath) || /^[a-zA-Z]:[\\/]/.test(relPath) || relPath.startsWith("\\\\")) {
    throw new Error("拒绝绝对路径：" + relPath);
  }
  const segments = relPath.split(/[\\/]+/).filter((s) => s !== "" && s !== ".");
  if (segments.includes("..")) {
    throw new Error("拒绝路径穿越（.. 段）：" + relPath);
  }
  const rootReal = realpathSync(root);
  const absolute = resolve(rootReal, ...segments);
  if (!isPathInsideRoot(rootReal, absolute) || absolute === rootReal) {
    throw new Error("路径超出仓库根目录边界：" + relPath);
  }
  assertNoSymlinkComponents(rootReal, absolute);
  const real = realpathSync(absolute);
  if (!isPathInsideRoot(rootReal, real)) {
    throw new Error("真实路径超出仓库根目录边界：" + relPath);
  }
  return real;
}

/**
 * 安全读取仓库内文件：先 resolveRepoFile 做边界/symlink/realpath 检查，
 * 再以 O_NOFOLLOW 打开文件描述符读取，关掉检查与读取之间被 symlink
 * 替换的 TOCTOU 窗口；打开后再经 /proc/self/fd 复核真实路径边界
 * （Linux；无 /proc 时跳过此复核，O_NOFOLLOW 仍生效）。
 */
/**
 * 打开后复核 fd 实际指向：普通文件 + （Linux）/proc/self/fd 真实路径
 * 仍在仓库根内。非 Linux 无 /proc 时无法做打开后复核——此时只有
 * 打开前检查与 O_NOFOLLOW（只护最终组件），不宣称完整 TOCTOU 防护；
 * 本脚本的 CI 与生产环境均为 Linux。
 */
function assertFdInsideRoot(
  fd,
  root,
  relPath,
  { procFdDir = "/proc/self/fd", failClosed = false, realpath = realpathSync } = {},
) {
  if (!fstatSync(fd).isFile()) throw new Error("不是普通文件：" + relPath);
  let fdReal;
  try {
    fdReal = realpath(procFdDir + "/" + fd);
  } catch (error) {
    if (failClosed) {
      throw new Error("无法复核打开后的文件描述符真实路径，拒绝写入（失败关闭）：" + relPath, { cause: error });
    }
    return; // 读取端非 Linux 兼容策略；写入端必须 failClosed
  }
  if (!isPathInsideRoot(realpath(root), fdReal)) {
    throw new Error("真实路径超出仓库根目录边界：" + relPath);
  }
}

export function readRepoFileSync(root, relPath) {
  const absolute = resolveRepoFile(root, relPath);
  const fd = openSync(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    assertFdInsideRoot(fd, root, relPath);
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * 安全写入仓库内文件（manifest 写入端与读取端对称，失败关闭）：
 * 1) 打开前逐段拒绝 symlink；
 * 2) 打开父目录描述符并经 /proc/self/fd 复核其真实路径在仓库内，
 *    之后经目录 fd 定位最终文件，不再依赖可被替换的目录路径；
 * 3) O_NOFOLLOW 打开最终文件（不带 O_TRUNC），fstat + /proc/self/fd
 *    复核通过后才 ftruncate 并写入——任何检查失败都不会先截断目标。
 * 非 Linux（无 /proc/self/fd）无法提供等价保障：写入失败关闭，
 * 不降级为只依赖 O_NOFOLLOW。options 仅供竞态回归测试注入。
 */
export function writeRepoFileSync(root, relPath, content, options = {}) {
  const procFdDir = options.procFdDir ?? "/proc/self/fd";
  if (!existsSync(procFdDir)) {
    throw new Error("无 /proc/self/fd，无法安全验证写入目标，拒绝写入（失败关闭）：" + relPath);
  }
  const realpath = options.realpathSync ?? realpathSync;
  const rootReal = realpath(root);
  if (isAbsolute(relPath) || /^[a-zA-Z]:[\\/]/.test(relPath) || relPath.startsWith("\\\\")) {
    throw new Error("拒绝绝对路径：" + relPath);
  }
  const segments = relPath.split(/[\\/]+/).filter((seg) => seg !== "" && seg !== ".");
  if (segments.includes("..")) throw new Error("拒绝路径穿越（.. 段）：" + relPath);
  const absolute = resolve(rootReal, ...segments);
  if (!isPathInsideRoot(rootReal, absolute) || absolute === rootReal) {
    throw new Error("路径超出仓库根目录边界：" + relPath);
  }
  if (existsSync(absolute)) {
    assertNoSymlinkComponents(rootReal, absolute);
  } else {
    assertNoSymlinkComponents(rootReal, dirname(absolute));
  }
  options.beforeOpen?.();
  let dirFd;
  try {
    dirFd = openSync(
      dirname(absolute),
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0),
    );
  } catch {
    throw new Error("父目录无法安全打开（符号链接或非目录）：" + relPath);
  }
  try {
    let dirReal;
    try {
      dirReal = realpath(procFdDir + "/" + dirFd);
    } catch (error) {
      throw new Error("无法复核父目录描述符真实路径，拒绝写入（失败关闭）：" + relPath, { cause: error });
    }
    if (!isPathInsideRoot(rootReal, dirReal) || dirReal !== dirname(absolute)) {
      throw new Error("父目录真实路径超出仓库根目录边界：" + relPath);
    }
    let fd;
    try {
      fd = openSync(
        procFdDir + "/" + dirFd + "/" + segments[segments.length - 1],
        constants.O_WRONLY | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0),
        0o644,
      );
    } catch (error) {
      throw new Error("无法经目录描述符安全打开目标文件，拒绝写入（失败关闭）：" + relPath, { cause: error });
    }
    try {
      assertFdInsideRoot(fd, root, relPath, {
        procFdDir,
        failClosed: true,
        realpath,
      });
      ftruncateSync(fd, 0);
      writeFileSync(fd, content, "utf8");
    } finally {
      closeSync(fd);
    }
  } finally {
    closeSync(dirFd);
  }
}

function migrationModuleSpecifiers(source) {
  const found = [];
  const staticImport = /^\s*(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s*)?["']([^"']+)["']/gm;
  const dynamicImport = /\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g;
  for (const match of source.matchAll(staticImport)) found.push(match[1]);
  for (const match of source.matchAll(dynamicImport)) found.push(match[1]);
  return [...new Set(found)];
}

export function resolveMigrationImport(importer, specifier, root = ROOT) {
  if (isAbsolute(specifier) || /^[a-zA-Z]:[\\/]/.test(specifier) || specifier.startsWith("\\\\")) {
    throw new Error("拒绝绝对路径 import：" + importer + " -> " + specifier);
  }
  if (!specifier.startsWith(".")) return null;
  const rootReal = realpathSync(root);
  // importer 本身必须是仓库内真实文件（拒绝经符号链接的 importer）
  resolveRepoFile(root, importer);
  const base = resolve(rootReal, dirname(importer), specifier);
  if (!isPathInsideRoot(rootReal, base)) {
    throw new Error("拒绝路径穿越 import（超出仓库根目录）：" + importer + " -> " + specifier);
  }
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
  for (const candidate of candidates) {
    if (!isPathInsideRoot(rootReal, candidate)) {
      throw new Error("拒绝路径穿越 import（超出仓库根目录）：" + importer + " -> " + specifier);
    }
    let stat;
    try {
      stat = lstatSync(candidate);
    } catch {
      continue;
    }
    // 候选存在即须过符号链接与真实路径检查：链接（无论指向内外）一律拒绝，
    // 不能因候选是链接就跳到下一个候选掩盖问题。
    assertNoSymlinkComponents(rootReal, candidate);
    if (!stat.isFile()) continue;
    const real = realpathSync(candidate);
    if (!isPathInsideRoot(rootReal, real)) {
      throw new Error("拒绝指向仓库外部的链接 import：" + importer + " -> " + specifier);
    }
    return relative(rootReal, real).split(sep).join("/");
  }
  throw new Error("迁移源码依赖无法解析：" + importer + " -> " + specifier);
}

export function collectMigrationSourceFiles(root = ROOT, entry = MIGRATION_ENTRY) {
  const pending = [entry];
  const visited = new Set();
  while (pending.length > 0) {
    const path = pending.pop();
    if (visited.has(path)) continue;
    resolveRepoFile(root, path);
    visited.add(path);
    const source = readRepoFileSync(root, path).toString("utf8");
    for (const specifier of migrationModuleSpecifiers(source)) {
      const resolved = resolveMigrationImport(path, specifier, root);
      if (resolved && !visited.has(resolved)) pending.push(resolved);
    }
  }
  return [...visited].sort();
}

function collectBuiltinMigrationVersions(root = ROOT) {
  const source = readRepoFileSync(root, MIGRATION_ENTRY).toString("utf8");
  const start = source.indexOf("export const BUILTIN_MIGRATIONS");
  if (start < 0) throw new Error("未找到 BUILTIN_MIGRATIONS 声明");
  const assignment = source.indexOf("= [", start);
  const open = assignment < 0 ? -1 : assignment + 2;
  const close = source.indexOf("\n];", open);
  if (open < 0 || close < 0) throw new Error("BUILTIN_MIGRATIONS 数组边界无法解析");
  const body = source.slice(open + 1, close);
  const versions = [...body.matchAll(/^\s+version:\s*"([^"]+)"\s*,?\s*$/gm)].map((match) => match[1]);
  if (versions.length === 0 || new Set(versions).size !== versions.length) {
    throw new Error("内置迁移版本为空或重复：" + versions.length);
  }
  return versions;
}

export function hashManifestFiles(paths, root = ROOT) {
  return Object.fromEntries(paths.map((path) => {
    const content = readRepoFileSync(root, path);
    return [path, createHash("sha256").update(content).digest("hex")];
  }));
}

function checkMigrationSourceManifest(problems) {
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
  const rootReal = realpathSync(ROOT);
  const manifestAbsolute = resolve(rootReal, MIGRATION_MANIFEST);
  if (!isPathInsideRoot(rootReal, manifestAbsolute)) {
    throw new Error("manifest 路径超出仓库根目录边界：" + MIGRATION_MANIFEST);
  }
  if (existsSync(manifestAbsolute)) {
    // 已存在的 manifest 若是符号链接，读写都拒绝（防写穿到仓库外）
    assertNoSymlinkComponents(rootReal, manifestAbsolute);
  } else {
    assertNoSymlinkComponents(rootReal, dirname(manifestAbsolute));
  }
  if (process.argv.includes("--write-migration-manifest")) {
    writeRepoFileSync(ROOT, MIGRATION_MANIFEST, expected);
    console.log("[generated-consistency] 已写入迁移源码 manifest：" + sourceFiles.length + " 个依赖文件 / " + manifest.migrationVersions.length + " 条迁移");
    return;
  }
  if (!existsSync(manifestAbsolute) || readRepoFileSync(ROOT, MIGRATION_MANIFEST).toString("utf8") !== expected) {
    const message = "数据库迁移源码闭包 manifest 漂移：迁移实现、依赖文件、版本清单或守卫文件已变化；先审阅变更，再运行 node scripts/check-generated-consistency.mjs --write-migration-manifest 更新。";
    console.error("[generated-consistency] ✗ " + message);
    problems.push(message);
    return;
  }
  console.log("[generated-consistency] ✓ migration source manifest：" + sourceFiles.length + " 个依赖文件 / " + manifest.migrationVersions.length + " 条迁移");
}

/**
 * check 脚本登记 vs 实物（源侧，不依赖三件套）：gen-docs-index.mjs 的
 * CHECK_SCRIPTS 清单必须与 scripts/ 下 check-*.mjs 实物逐一对应。
 * 此前 gen-docs-index --check 对此只告警不判红，PR 阶段又豁免三件套
 * 检查，新增 check 脚本漏登记要等合并后 regen 才以 69 vs 68 爆出。
 */
export function checkScriptRegistry(problems, root = ROOT) {
  const indexSource = readFileSync(join(root, "scripts", "gen-docs-index.mjs"), "utf8");
  const registered = [...indexSource.matchAll(/^\s*\["(check-[^"]+\.mjs)",/gm)].map((m) => m[1]);
  const live = readdirSync(join(root, "scripts"))
    .filter((n) => n.startsWith("check-") && n.endsWith(".mjs"))
    .sort();
  const regSet = new Set(registered);
  const liveSet = new Set(live);
  const unregistered = live.filter((n) => !regSet.has(n));
  const missing = registered.filter((n) => !liveSet.has(n));
  const dupes = registered.filter((n, i) => registered.indexOf(n) !== i);
  if (unregistered.length === 0 && missing.length === 0 && dupes.length === 0) {
    console.log("[generated-consistency] ✓ check 脚本登记 == scripts/ 实物：" + live.length);
    return;
  }
  const parts = [];
  if (unregistered.length) parts.push("未登记：" + unregistered.join(", "));
  if (missing.length) parts.push("登记但实物缺失：" + missing.join(", "));
  if (dupes.length) parts.push("重复登记：" + [...new Set(dupes)].join(", "));
  const message = "check 脚本登记与实物不一致（登记 " + registered.length + " / 实物 " + live.length + "）：" + parts.join("；") + "。把缺的补进 scripts/gen-docs-index.mjs 的 CHECK_SCRIPTS（写真实用途）。";
  console.error("[generated-consistency] ✗ " + message);
  problems.push(message);
}

/**
 * 模式解析（守卫单测覆盖）：full = 源侧 + 三件套交叉全量；
 * source-only = 只查源侧（PR 阶段）；generated-only = 只查三件套
 * 交叉（regen 回推门槛）。互斥组合抛错，不静默取一。
 */
export function parseConsistencyMode(argv) {
  const source = argv.includes("--source-only");
  const generated = argv.includes("--generated-only");
  if (source && generated) {
    throw new Error("--source-only 与 --generated-only 互斥：一次只能查一侧，全量请不带 flag");
  }
  if (generated && argv.includes("--write-migration-manifest")) {
    throw new Error(
      "--generated-only 与 --write-migration-manifest 互斥：写 manifest 是源侧动作，generated-only 跳过源侧会静默不写；更新 manifest 请单独跑 --write-migration-manifest（可带 --source-only）",
    );
  }
  return source ? "source-only" : generated ? "generated-only" : "full";
}

function main() {
  const problems = [];
  const notes = [];
  let mode;
  try {
    mode = parseConsistencyMode(process.argv);
  } catch (error) {
    console.error("[generated-consistency] ❌ " + (error instanceof Error ? error.message : String(error)));
    process.exit(1);
  }
  const sourceOnly = mode === "source-only";

  if (mode !== "generated-only") {
    try {
      checkMigrationSourceManifest(problems);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error("[generated-consistency] ✗ migration source manifest 生成失败：" + message);
      problems.push(message);
    }

    try {
      checkScriptRegistry(problems);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error("[generated-consistency] ✗ check 脚本登记校验失败：" + message);
      problems.push(message);
    }
  }

  if (sourceOnly) {
    if (problems.length) {
      console.error("[generated-consistency] ❌ 源侧一致性未通过（--source-only，PR 阶段口径）：");
      for (const p of problems) console.error(`  - ${p}`);
      process.exit(1);
    }
    console.log("[generated-consistency] ✅ 源侧一致性通过（--source-only：manifest + check 脚本登记；三件套口径合并后由 regen 统一重出）。");
    return;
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
  if (mode === "generated-only") {
    console.log("[generated-consistency] ✅ 三份生成物公共口径一致（--generated-only：未查源侧 manifest/登记，源侧由 PR 侧 --source-only 与 main CI 全量判红）。");
  } else {
    console.log("[generated-consistency] ✅ 三份生成物公共口径一致。");
  }
}

const isMain =
  process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) main();
