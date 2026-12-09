/**
 * vendor 残留文件登记守卫（DS1204-C1，2026-12-04 深扫）。
 *
 * 背景：ADR-0012 P3 把 next-auth 依赖三处全清后，vendor 树里仍有 3 个上游残留文件
 * import next-auth（[...nextauth]/auth.ts、config.ts、components/admin/user-nav.tsx）。
 * 它们没有 overlay 同名文件、没有任何引用方（死文件），但 tsconfig include 是
 * `**\/*.ts(x)` 全量，tsc 照样检查它们 → 前端类型门禁在 main 上恒红 11 错。
 *
 * 本模块的判定：vendor-only 文件（apps/web/src 下存在、apps/web-overlay/src 下
 * 无同路径文件）若 import 了一个**已不在 apps/web/package.json 依赖里**的裸包名，
 * 它必然让 tsc 判红（TS2307），必须登记进 overlay tsconfig 的 exclude，
 * 与 eslint 的 VENDOR_ONLY_FILES 同口径（vendor 文件不改、只登记）。
 *
 * 纯函数：输入全部由调用方传入（文件清单/内容/依赖集/exclude 清单），
 * 判定不依赖本机工作区状态，夹具可喂内存数据。
 */

const BUILTIN_PREFIX = "node:";

/** 从源码文本提取裸包名 import（相对路径与 @/ 别名不算）。 */
export function bareImportsOf(text) {
  const specs = new Set();
  const re = /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)["']([^"']+)["']/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const spec = m[1];
    if (spec.startsWith(".") || spec.startsWith("@/") || spec.startsWith(BUILTIN_PREFIX)) continue;
    // 裸包名：取包根（scope 包取前两段）
    const parts = spec.split("/");
    specs.add(spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]);
  }
  return [...specs];
}

/** tsconfig exclude 条目是否覆盖某相对路径（精确条目或目录前缀条目）。 */
export function isExcluded(relPath, excludeEntries) {
  const norm = (p) => p.replace(/\\/g, "/").replace(/^\.\//, "");
  const target = norm(relPath);
  return excludeEntries.some((raw) => {
    const e = norm(String(raw));
    if (e === target) return true;
    // 目录条目（以 / 或 /** 结尾）覆盖其下文件
    const dir = e.replace(/\/\*\*$/, "").replace(/\/$/, "");
    return dir !== e && (target === dir || target.startsWith(dir + "/"));
  });
}

/**
 * 找出「vendor-only 且 import 已移除依赖、却未登记 tsconfig exclude」的文件。
 *
 * @param {object} input
 * @param {Map<string,string>} input.mirrorFiles apps/web/src 相对路径 -> 内容
 * @param {Set<string>} input.overlayPaths apps/web-overlay/src 相对路径集
 * @param {Set<string>} input.declaredDeps apps/web/package.json 依赖名集
 * @param {string[]} input.tsconfigExclude overlay tsconfig exclude 条目（相对 apps/web）
 * @returns {{path:string, missing:string[]}[]}
 */
export function findUnexcludedVendorResidue({ mirrorFiles, overlayPaths, declaredDeps, tsconfigExclude }) {
  const hits = [];
  for (const [rel, text] of mirrorFiles) {
    if (overlayPaths.has(rel)) continue; // overlay 自有文件：tsc 红是真问题，不归本守卫
    const missing = bareImportsOf(text).filter((pkg) => !declaredDeps.has(pkg));
    if (missing.length === 0) continue;
    // tsconfig exclude 以 apps/web 为根：src/<rel>
    if (isExcluded(`src/${rel}`, tsconfigExclude)) continue;
    hits.push({ path: rel, missing });
  }
  return hits.sort((a, b) => a.path.localeCompare(b.path));
}
