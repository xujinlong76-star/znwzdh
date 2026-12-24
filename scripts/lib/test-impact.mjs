/**
 * 测试影响面：改动文件 → 会被它影响到的测试（模块图倒排）。
 *
 * 为什么需要：pre-commit 的选测此前只有「词根匹配」——改动文件的名字出现在测试
 * 文件名/内容里才算相关。它有两个盲区，且**都不报错**：
 *   1. 漏选：改 `packages/core/src/x.ts` 时，名字里没有 x 的测试其实全都依赖它
 *      （经 `@navhub/core` 或 overlay 的再导出模块）。
 *   2. 误选：改 `scripts/check-foo.mjs` 时，词根 check 把同前缀族整族拖进来。
 * 模块图直接回答「谁（传递地）引用了它」，两个方向都能修。
 *
 * 三条边，缺一不可：
 *   - **import 边**：静态说明符（import / export … from / require / import()），
 *     由 scripts/lib/source-refs.mjs 解析（含 `@/`、`@navhub/<pkg>` 别名与扩展名回退）。
 *   - **路径字面量边**：守卫型测试不 import 源码，而是 readFileSync / spawn 它。
 *     真实例子：`apps/web/test/restore-page-guard.test.ts` 里 `"src/app/…/page.tsx"`
 *     （相对 overlay 根）、`scripts/check-bundle-budget.test.ts` 里 spawn 的脚本路径、
 *     `scripts/check-ci-gate.test.ts` 里读的 `.github/workflows/ci.yml`（非代码文件也是节点）。
 *     只从测试文件里抽（源码里的路径字符串多半是文案，抽了全是噪声）。
 *   - **镜像边**：`scripts/core-mirrors.json` 登记的 core ↔ overlay 逐字节镜像。
 *     两侧是同一份实现的两个落点，改任一侧，消费另一侧的测试都会受影响。
 *
 * 口径（保守优先，漏跑由 CI 全量兜底，误跑只浪费本机时间）：
 *   - `apps/web/src/**` 视为 `apps/web-overlay/src/**` 的同一节点（vendored 镜像，
 *     gitignore 生成物）；否则本地有没有 vendor 会改变选测结果。
 *   - `apps/web-overlay/test/**` 不是可运行测试（没有自己的 node_modules，见
 *     vitest.config.ts），不进结果；改动 overlay 测试由选测器映射到 apps/web/test 镜像。
 *   - 解析不了/读不了的文件跳过，不抛错——选测器必须永远能给出一个结果。
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  dirnameOf,
  escapeRegExp,
  extractSpecifiers,
  extractSpecifiersFromCode,
  isRepoRelativePath,
  joinedPathLiterals,
  normalizePath,
  REPO_RELATIVE_PREFIXES,
  resolveSpecifier,
  stripComments,
  WORKSPACE_ALIAS_ROOTS,
} from "./source-refs.mjs";

export const TEST_FILE_RE = /\.(test|spec)\.(ts|tsx|mts|cts)$/;
const SOURCE_RE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const SKIP_DIRS = new Set(["node_modules", ".next", "dist", "coverage", ".git", "tmp", "deliverables", "public", "out", ".turbo"]);

/** 扫描目录：够得着测试的源码树。apps/web/src 不扫——它是 overlay 的镜像，统一按 overlay 记账 */
const BASE_SCAN_DIRS = [
  "apps/api/src",
  "apps/api/test",
  "apps/web-overlay/src",
  "apps/web-overlay/test",
  "apps/web-overlay/scripts",
  "apps/web/test",
  "scripts",
  "types",
  "e2e",
];

/**
 * 能出现在选测结果里的测试根（= vitest.config.ts 的 include，去掉不可运行的 overlay/test）。
 * `packages/*\/test` 也在其中：CI 的 `vitest run --shard` 会跑它们。漏在图外时，改 core
 * 源码只能靠词根兜底选 core 自己的测试——兜底不报错，也不保证覆盖。
 */
const RESULT_TEST_ROOTS = ["apps/api/test/", "apps/web/test/", "apps/web-overlay/scripts/", "scripts/"];
const PACKAGES_TEST_RE = /^packages\/[^/]+\/test\//;

// 判断文件是否为结果测试文件：匹配测试文件名且位于结果测试根目录下
function isResultTestFile(file) {
  if (!TEST_FILE_RE.test(file)) return false;
  return PACKAGES_TEST_RE.test(file) || RESULT_TEST_ROOTS.some((prefix) => file.startsWith(prefix));
}

const ALIAS_ROOTS = {
  "@/": "apps/web-overlay/src",
  ...WORKSPACE_ALIAS_ROOTS,
};

/**
 * 路径字面量：测试里 readFileSync / spawn 的目标。
 * 两种写法都要认：
 *   - 仓库相对（`scripts/check-x.mjs`、`packages/core/src/x.ts`、`.github/workflows/ci.yml`）；
 *   - overlay 相对（`src/app/.../page.tsx`）——守卫型测试普遍用 `join(overlayRoot, "src/…")`。
 *
 * 仓库根前缀表在 scripts/lib/source-refs.mjs（`REPO_RELATIVE_PREFIXES`）：那三类非代码目录
 * （`.github/`、`docker/`、`docs/`）是 2026-10-29 补的盲区，选测与提交原子性两道门禁共用同一张表。
 */
const OVERLAY_RELATIVE_PREFIXES = ["src", "app"];
const escapeRe = escapeRegExp;
const PATH_LITERAL_RE = new RegExp(
  `["'\`]((?:${[...REPO_RELATIVE_PREFIXES, ...OVERLAY_RELATIVE_PREFIXES]
    .map(escapeRe)
    .join("|")})/[A-Za-z0-9_@./[\\]-]+)["'\`]`,
  "g",
);
const FILE_LIKE_RE = /\.(tsx?|mts|cts|mjs|cjs|jsx?|json|md|ya?ml|xml|css|txt)$/;

const isRepoRelative = isRepoRelativePath;

/**
 * 一笔提交里「图可能有节点」的那些路径 = 回放的可见集。
 *
 * 与前缀表同源，所以 `--diff` 不再按代码后缀筛：只改 `.github/workflows/ci.yml`
 * 或 `docker/Dockerfile.api` 的提交此前在回放里等于没改（2026-10-29 实测：
 * 一笔 ci.yml-only 提交把「--diff HEAD~1 该给出图命中数」打红）。
 * 一张表三处用（抽取正则 / 仓库相对判定 / 回放可见集）——分处写迟早只加一半。
 */
export function graphVisibleFiles(files) {
  return files.filter((f) => isRepoRelative(String(f).replace(/\\/g, "/")));
}

/**
 * 分段拼接路径的抽取口径与提交原子性共用一份（`source-refs.joinedPathLiterals`）。
 * 图侧不需要「这次是读还是写」，所以把 before 丢掉只留路径。
 */
function joinedLiteralDeps(text) {
  // 图侧不用 before（读/写判定是提交原子性的事），跳过每命中一份的前缀拷贝
  return new Set(joinedPathLiterals(text, { withBefore: false }).map(({ path }) => path));
}

/** apps/web/src ↔ apps/web-overlay/src 视为同一节点（镜像） */
export function canonicalPath(p) {
  const norm = normalizePath(String(p ?? ""));
  if (norm === "apps/web/src") return "apps/web-overlay/src";
  if (norm.startsWith("apps/web/src/")) return "apps/web-overlay/src/" + norm.slice("apps/web/src/".length);
  return norm;
}

// 取文件的所有祖先目录（自底向上）
function ancestorDirs(file) {
  const out = [];
  let cur = dirnameOf(file);
  while (cur && cur !== "." && cur !== "/") {
    out.push(cur);
    const next = dirnameOf(cur);
    if (next === cur) break;
    cur = next;
  }
  return out;
}

/** 目录 / 文件大小写不敏感的实际存在性（Windows 上 statSync 本身不敏感，这里只做归一） */
function isFile(root, rel) {
  try {
    return statSync(join(root, rel)).isFile();
  } catch {
    return false;
  }
}

// 递归遍历目录，收集源码文件（跳过排除目录）
function walk(root, relDir, out) {
  const abs = join(root, relDir);
  let entries;
  try {
    entries = readdirSync(abs, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(root, relDir + "/" + entry.name, out);
    } else if (entry.isFile() && SOURCE_RE.test(entry.name)) {
      out.push(relDir + "/" + entry.name);
    }
  }
}

// 取要扫描的源码目录：基础目录 + packages 下各包的 src/test
function scanDirs(root) {
  const dirs = BASE_SCAN_DIRS.slice();
  try {
    for (const name of readdirSync(join(root, "packages"))) {
      for (const sub of ["src", "test"]) {
        const rel = `packages/${name}/${sub}`;
        if (existsSync(join(root, rel))) dirs.push(rel);
      }
    }
  } catch {
    // 没有 packages/ 也不影响其它树
  }
  if (existsSync(join(root, "packages/core/src"))) dirs.push("packages/core/src");
  return [...new Set(dirs.filter((d) => existsSync(join(root, d))))];
}

/** core ↔ overlay 镜像对（来自登记清单；目录型的 source 记成目录边） */
export function mirrorPairs(root) {
  const pairs = [];
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(root, "scripts/core-mirrors.json"), "utf8"));
  } catch {
    return pairs;
  }
  for (const group of ["verbatim", "adapter", "external"]) {
    for (const entry of manifest[group] ?? []) {
      if (!entry?.name) continue;
      const source = normalizePath(entry.source ?? `packages/core/src/${entry.name}.ts`);
      const target = normalizePath(entry.target ?? `apps/web-overlay/src/lib/${entry.name}.ts`);
      pairs.push([source, target]);
    }
  }
  return pairs;
}

/** 测试里出现的路径字面量 → 依赖（文件或目录） */
export function pathLiteralDeps(text) {
  const deps = new Set();
  for (const m of String(text).matchAll(PATH_LITERAL_RE)) {
    const lit = m[1].replace(/\/+$/, "");
    if (!lit) continue;
    // overlay 相对写法（"src/app/…"）只在裸 src/ 开头时成立；仓库相对写法原样使用
    if (!isRepoRelative(lit)) {
      deps.add("apps/web-overlay/" + lit);
      continue;
    }
    deps.add(lit);
  }
  for (const dep of joinedLiteralDeps(text)) deps.add(dep);
  return deps;
}

/**
 * 图的磁盘缓存：同一棵树在同一台机器上会被反复建图——CI 覆盖率作业里
 * 测试进程内建一次、CLI 子进程再建三次（2026-12-11 #591：满载时第一次
 * 子进程建图撞过 120 秒超时被杀，阈值本身是过的、红在这一条）。
 *
 * 键 = 扫描文件清单的 (路径, 大小, mtimeMs) 哈希 + 本库两份源码的哈希：
 * 任一文件被改（大小或 mtime 变）或建图口径改了，键就变、自动重建。
 * 缓存只是加速：读不到/解析不了/键对不上一律当没缓存重建，绝不抛错——
 * 选测器必须永远能给出结果（与本文件头「解析不了的文件跳过」同一口径）。
 * 只对「root 就是当前仓库根」的调用启用：夹具仓库（临时目录）不写缓存，
 * 免得测试之间串味；测试要验缓存本身时显式传 cache:true。
 */
const CACHE_VERSION = 1;

function cacheKeyFor(root, files) {
  const hash = createHash("sha1");
  hash.update(`v${CACHE_VERSION}\n`);
  for (const lib of ["scripts/lib/test-impact.mjs", "scripts/lib/source-refs.mjs"]) {
    try {
      hash.update(readFileSync(join(root, lib)));
    } catch {
      hash.update(lib);
    }
    hash.update("\n");
  }
  for (const file of files) {
    let meta = "?";
    try {
      const st = statSync(join(root, file));
      meta = `${st.size}:${st.mtimeMs}`;
    } catch {
      // stat 不到的文件建图时也会被跳过，键里记 ? 即可（它出现/消失会改变清单本身）
    }
    hash.update(`${file}\0${meta}\n`);
  }
  return hash.digest("hex");
}

function cacheFileFor(root, cacheDir) {
  const dir = cacheDir ?? join(tmpdir(), "navhub-test-impact-cache");
  const name = createHash("sha1").update(root).digest("hex") + ".json";
  return join(dir, name);
}

function readCachedGraph(root, files, cacheDir) {
  try {
    const raw = readFileSync(cacheFileFor(root, cacheDir), "utf8");
    if (raw.length > 64 * 1024 * 1024) return null;
    const data = JSON.parse(raw);
    if (data?.v !== CACHE_VERSION || data.key !== cacheKeyFor(root, files)) return null;
    const reverse = new Map();
    for (const [node, deps] of data.reverse ?? []) reverse.set(node, new Set(deps));
    return {
      root,
      testFiles: new Set(data.testFiles ?? []),
      reverse,
      stats: { scanned: data.stats?.scanned ?? files.length, testFiles: (data.testFiles ?? []).length, edges: data.stats?.edges ?? 0, cached: true },
    };
  } catch {
    return null;
  }
}

function writeCachedGraph(root, files, graph, cacheDir) {
  try {
    const file = cacheFileFor(root, cacheDir);
    mkdirSync(join(file, ".."), { recursive: true });
    const payload = JSON.stringify({
      v: CACHE_VERSION,
      key: cacheKeyFor(root, files),
      testFiles: [...graph.testFiles],
      reverse: [...graph.reverse.entries()].map(([node, deps]) => [node, [...deps]]),
      stats: { scanned: graph.stats.scanned, edges: graph.stats.edges },
    });
    // 先写临时名再 rename：并行 worker 同时写也不会读到半截文件
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, payload, "utf8");
    renameSync(tmp, file);
  } catch {
    // 缓存写失败不影响建图结果
  }
}

/**
 * 建图。成本在「读一遍源码树 + 正则抽说明符」；调用方应按 root 缓存。
 * @returns {{root:string, testFiles:Set<string>, reverse:Map<string,Set<string>>, stats:object}}
 */
export function buildGraph({ root = process.cwd(), cache, cacheDir } = {}) {
  const dirs = scanDirs(root);
  const files = [];
  for (const dir of dirs) walk(root, dir, files);

  const useCache = cache ?? root === process.cwd();
  if (useCache) {
    const hit = readCachedGraph(root, files, cacheDir);
    if (hit) return hit;
  }

  /**
   * 存在性判定走内存索引 + 记忆化 stat，不逐次 statSync。
   *
   * resolveSpecifier 对每个说明符最多探 15 个候选（8 个扩展名 + 7 个 index），
   * 旧写法每个候选一次 statSync、无缓存：同一目标被上千个文件引用就探上千遍。
   * 实测（2026-12-11 #591 覆盖率作业）：建图 CPU 只要约 5 秒，墙钟却被这些
   * stat 拖到分钟级，CLI 子进程撞上测试的 120 秒超时被杀（status -1），
   * 覆盖率阈值本身是过的、红在这一条。扫描集内的文件 walk 时已经确认存在，
   * 直接查 Set；扫描集外的候选（.json 等 walk 不收的后缀、未扫描目录）
   * stat 一次并记住结果——判定结果与逐次 stat 完全一致，只是少跑系统调用。
   */
  const fileSet = new Set(files.map(canonicalPath));
  const statCache = new Map();
  const existsFile = (rel) => {
    const canon = canonicalPath(rel);
    if (fileSet.has(canon)) return true;
    let known = statCache.get(canon);
    if (known === undefined) {
      known = isFile(root, canon);
      statCache.set(canon, known);
    }
    return known;
  };

  const testFiles = new Set();
  const reverse = new Map();
  let edges = 0;
  // 加一条反向依赖边（去重计数）
  const addEdge = (from, to) => {
    const canon = canonicalPath(to);
    let set = reverse.get(canon);
    if (!set) {
      set = new Set();
      reverse.set(canon, set);
    }
    if (!set.has(from)) {
      set.add(from);
      edges += 1;
    }
  };

  for (const file of files) {
    const canon = canonicalPath(file);
    if (isResultTestFile(file)) testFiles.add(canon);

    let text;
    try {
      text = readFileSync(join(root, file), "utf8");
    } catch {
      continue;
    }

    // 测试文件剥一次注释两处用（说明符 + 路径字面量）；非测试只抽说明符，
    // extractSpecifiers 内部自己剥。旧写法测试文件剥两遍，纯浪费。
    const isTest = TEST_FILE_RE.test(file);
    const stripped = isTest ? stripComments(text) : null;

    const deps = new Set();
    for (const { spec } of isTest ? extractSpecifiersFromCode(stripped) : extractSpecifiers(text)) {
      const resolved = resolveSpecifier(canon, spec, {
        aliasRoots: ALIAS_ROOTS,
        // 判断规范化后的路径是否为文件（内存索引 + 记忆化 stat，见上方 existsFile）
        exists: existsFile,
      });
      if (resolved) deps.add(canonicalPath(resolved));
    }

    // 路径字面量只从测试里抽，且先剥注释：
    //   - 源码里的路径字符串多是文案/示例（客户端图门禁踩过同类坑）；
    //   - 注释里「与 check-x 同一套环境变量」这类提及是弱证据，按它选测试会把
    //     无关文件拖进来（实测：改 install-git-hooks.mjs 时 4 个 web 测试仅因注释提及入选）。
    if (isTest) {
      for (const dep of pathLiteralDeps(stripped)) {
        const canon = canonicalPath(dep);
        // 有没有后缀不能用来判「文件还是目录」：`docker/Dockerfile.api` 没有后缀，
        // 落到 dir: 分支后这条边永远匹配不上（改动文件只会以自身路径命中文件节点）。
        // 用真实存在性兜底——存在就是文件，不存在才按「测试扫这个目录」记账。
        if (FILE_LIKE_RE.test(canon) || existsFile(canon)) deps.add(canon);
        else deps.add("dir:" + canon);
      }
    }

    for (const dep of deps) addEdge(canon, dep);
  }

  // 镜像边：双向（两侧同源，改哪侧都影响消费另一侧的测试）
  for (const [source, target] of mirrorPairs(root)) {
    if (!existsFile(source)) {
      // 目录型 source（如 diy-layout/）：消费方依赖「这个目录」
      if (source.endsWith("/")) addEdge(canonicalPath(target), "dir:" + source.replace(/\/+$/, ""));
      continue;
    }
    if (!existsFile(target)) continue;
    addEdge(canonicalPath(source), canonicalPath(target));
    addEdge(canonicalPath(target), canonicalPath(source));
  }

  const graph = { root, testFiles, reverse, stats: { scanned: files.length, testFiles: testFiles.size, edges, cached: false } };
  if (useCache) writeCachedGraph(root, files, graph, cacheDir);
  return graph;
}

let cached = null;
/** 进程内缓存（选测器一次提交只建一次图） */
export function graphFor(root = process.cwd()) {
  if (cached && cached.root === root) return cached;
  cached = buildGraph({ root });
  return cached;
}

/**
 * 哪些测试（传递地）依赖 changedFiles，以及「为什么」。
 *
 * 纯反向 BFS：从改动文件出发，沿「谁引用了我」走到底。BFS 先到先得 ⇒ 父指针给出的
 * 是一条**边数最短**的依赖链（链首是改动文件，链尾是测试）。目录依赖的父指针指向
 * 触发它的那个真实改动文件，否则链会以 `dir:apps/api/test` 这种合成节点开头，
 * 「为什么选这条」就没法读了。
 *
 * @returns {{tests:string[], paths:Map<string,string[]>}}
 */
export function impactedWithPaths(graph, changedFiles) {
  const start = [...new Set((changedFiles ?? []).map(canonicalPath).filter(Boolean))];
  const visited = new Set(start);
  const parent = new Map();
  const queue = start.slice();
  const hits = new Set();

  /**
   * 目录依赖只对**起点**生效，不参与传递。
   *
   * 语义：「这个测试会扫描某个目录」。它成立的条件是**改动的文件**落在该目录里，
   * 而不是「某个被连累的中间文件」落在里面。不这么切会传染：
   * 改 apps/api/src/routes/backup.ts → 命中整批 api 测试 → 它们的祖先目录
   * apps/api/test 连带命中「扫 apps/api/test 目录」的 mock-hygiene →
   * 一个 api 源码改动把 web 测试也拖进来（实测就是这么串味的）。
   */
  for (const file of start) {
    for (const dir of ancestorDirs(file)) {
      for (const dep of graph.reverse.get("dir:" + dir) ?? []) {
        if (visited.has(dep)) continue;
        visited.add(dep);
        parent.set(dep, file);
        queue.push(dep);
      }
    }
  }

  while (queue.length > 0) {
    const node = queue.shift();
    if (graph.testFiles.has(node)) hits.add(node);
    for (const dep of graph.reverse.get(node) ?? []) {
      if (visited.has(dep)) continue;
      visited.add(dep);
      parent.set(dep, node);
      queue.push(dep);
    }
  }

  const tests = [...hits].sort();
  const paths = new Map();
  for (const test of tests) {
    const chain = [];
    const guard = new Set();
    let cur = test;
    while (cur !== undefined && !guard.has(cur)) {
      guard.add(cur);
      chain.push(cur);
      cur = parent.get(cur);
    }
    paths.set(test, chain.reverse());
  }
  return { tests, paths };
}

/**
 * 哪些测试（传递地）依赖 changedFiles。
 * @returns {string[]} 仓库相对、posix、排好序
 */
export function impactedTests(graph, changedFiles) {
  return impactedWithPaths(graph, changedFiles).tests;
}
