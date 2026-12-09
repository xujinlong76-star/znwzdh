#!/usr/bin/env node
/**
 * P0-5 公共静态资源单文件体积门禁。
 *
 * 防止再次引入 260 KB 级巨型 SVG 图标或未压缩大脚本拖慢首屏：
 *   - public/brand-icons/*.svg  ≤ 50 KB
 *   - public/brand-icons/*      ≤ 120 KB
 *   - public/screenshots/*      ≤ 120 KB（U-5：与截图上传验收同口径）
 *   - public/**\/*.min.js (gzip) ≤ 50 KB
 *   - public/**\/*.json          ≤ 250 KB
 *
 * 两种模式，对应两个不同的失败窗口（与 scripts/check-large-files.mjs 同族）：
 *
 *   缺省（无参数）  全量扫工作区 apps/web-overlay/public，供 CI 调用。
 *                   判的是「仓库里现在有什么」，包含并行会话尚未提交的文件。
 *
 *   --unpushed      供 pre-push 调用。只判**将要推出去的 blob**
 *                   （`git rev-list --objects HEAD --not --remotes`）。
 *                   为什么 pre-push 不能全量扫工作区：本仓长期多会话并行，
 *                   工作区里别人未提交的巨型资源会挡住我的推送，跑出来的红与本次
 *                   推送无关（同一条教训写在 scripts/prepush-gates.mjs:38-41）。
 *                   此模式也会看到「先提交、后删除」的超限文件——它仍会被推上去。
 *
 * `.min.js` 的 gzip 判据在两种模式下**都执行**（不沉默跳过）：
 *   unpushed 模式拿到的是 blob sha 与**未压缩**大小，gzip 阈值不能直接套用；
 *   但若在这里跳过 gzip 判据，`.min.js` 在推送前就完全没有体积守卫——正是本门禁
 *   要防的那类「看起来跑过、其实没判」。所以对**.min.js 这一小撮文件**额外
 *   `git cat-file blob <sha>` 取内容再 gzip（public/ 下 .min.js 只有个位数，
 *   未推送的更少，代价可忽略），其余扩展名只读元数据、绝不读内容。
 *
 * 两种模式共享同一份 LIMITS 与同一个判据函数 judge()：阈值只有一处事实源。
 *
 * 退出码：0 = 通过；1 = 有超限文件；2 = 无法取证（不在 git 仓库、git 不可用、
 *         参数错误、public/ 目录缺失于全量模式）。取证失败绝不退化成「通过」。
 *
 * 用法：
 *   node scripts/check-public-asset-size.mjs              # 全量扫工作区（CI）
 *   node scripts/check-public-asset-size.mjs --unpushed   # 未推送 blob（pre-push）
 *   node scripts/check-public-asset-size.mjs --help
 */

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

/** 工作区扫描根（相对 cwd）。只在全量模式使用。 */
const PUBLIC_REL = "apps/web-overlay/public";

/** git 里 public/ 的仓库路径前缀；--unpushed 用它过滤 rev-list 的路径字段。 */
const PUBLIC_PREFIX = PUBLIC_REL + "/";

const USAGE = `用法：node scripts/check-public-asset-size.mjs [--unpushed]`;

export const LIMITS = {
  brandIconSvgKb: 50,
  brandIconAnyKb: 120,
  // 站点截图（U-5）：运行时资产在数据目录、由上传端同口径验收；这里管的是
  // 万一有人把截图提交进 public/screenshots/ 时的同一道上限（120KB 与
  // apps/api/src/screenshots.ts 的 SCREENSHOT_MAX_BYTES 同值，两处同判）。
  screenshotKb: 120,
  minJsGzipKb: 50,
  jsonKb: 250,
};

/** 一位小数，与历史输出格式保持一致（260.1 KB / 49 KB 这类）。 */
function round1(bytes) {
  return Math.round((bytes / 1024) * 10) / 10;
}

/**
 * 唯一判据：给定「相对 public/ 的 POSIX 路径」+ 字节数（+ .min.js 的 gzip 后字节数），
 * 返回超限说明数组（空数组 = 合规）。两种模式都只走这一个函数，阈值不会分叉。
 *
 * 注意：下面四行比较被 scripts/check-public-asset-size.test.ts 的「源码级钉子」
 * 用正则锚住（`kb > LIMITS.brandIconSvgKb` 等），改写法要同步改测试。
 */
function judge(rel, size, gzSize) {
  const out = [];
  const kb = round1(size);
  const ext = extname(rel).toLowerCase();

  if (rel.startsWith("brand-icons/")) {
    if (ext === ".svg" && kb > LIMITS.brandIconSvgKb) {
      out.push(`${rel}: ${kb} KB > ${LIMITS.brandIconSvgKb} KB (SVG 图标上限)`);
    } else if (kb > LIMITS.brandIconAnyKb) {
      out.push(`${rel}: ${kb} KB > ${LIMITS.brandIconAnyKb} KB (品牌图标上限)`);
    }
  }

  if (rel.startsWith("screenshots/") && kb > LIMITS.screenshotKb) {
    out.push(`${rel}: ${kb} KB > ${LIMITS.screenshotKb} KB (截图上限)`);
  }

  if (rel.endsWith(".min.js")) {
    const gzKb = round1(gzSize);
    if (gzKb > LIMITS.minJsGzipKb) {
      out.push(`${rel}: ${gzKb} KB gzip > ${LIMITS.minJsGzipKb} KB (压缩脚本上限)`);
    }
  }

  if (ext === ".json" && kb > LIMITS.jsonKb) {
    out.push(`${rel}: ${kb} KB > ${LIMITS.jsonKb} KB (JSON 资源上限)`);
  }

  return out;
}

// —— 全量模式：扫工作区 ——

function scanWorktree() {
  const root = resolve(process.cwd(), PUBLIC_REL);
  if (!existsSync(root)) {
    console.error(`✖ 目录不存在: ${root}`);
    return { code: 1 };
  }

  const violations = [];
  let scanned = 0;

  // 递归扫描 public 目录：逐文件判体积，.min.js 额外算 gzip 体积
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      scanned += 1;
      const rel = relative(root, full).replace(/\\/g, "/");
      const size = statSync(full).size;
      // 只有 .min.js 需要内容来算 gzip；其余扩展名不读文件内容。
      const gzSize = rel.endsWith(".min.js") ? gzipSync(readFileSync(full)).length : 0;
      violations.push(...judge(rel, size, gzSize));
    }
  }

  walk(root);

  if (violations.length > 0) {
    console.error("✖ 公共静态资源体积门禁未通过：");
    for (const v of violations) console.error(`  - ${v}`);
    return { code: 1 };
  }

  console.log(`✓ 公共静态资源体积门禁通过（已扫描 ${scanned} 个文件，0 项超限）`);
  return { code: 0 };
}

// —— --unpushed 模式：只判未推送 blob ——

const MIB = 1024 * 1024;

/** 只取对象清单文本（不读 blob 内容），maxBuffer 给足。 */
function gitText(args, input) {
  return execFileSync("git", args, {
    encoding: "utf8",
    input,
    maxBuffer: 64 * MIB,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

/** blob 内容必须以二进制取，不能用 utf8（.min.js 之外这里不会走到）。 */
function gitBlob(sha) {
  return execFileSync("git", ["cat-file", "blob", sha], {
    maxBuffer: 256 * MIB,
    stdio: ["ignore", "pipe", "ignore"],
  });
}

// 取未推送对象里的 public/ 文件行（rev-list 输出按第一个空格切分 sha 与路径）
function unpushedPublicRows() {
  // rev-list 输出 `<sha> [path]`；path 可能含空格，只按第一个空格切分。
  // 提交对象没有 path 字段（或指向 commit），与 public/ 无关，直接跳过。
  const text = gitText(["rev-list", "--objects", "HEAD", "--not", "--remotes"]);
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const space = trimmed.indexOf(" ");
    if (space < 0) continue;
    const sha = trimmed.slice(0, space);
    const path = trimmed.slice(space + 1);
    if (!path.startsWith(PUBLIC_PREFIX)) continue;
    rows.push({ sha, path, rel: path.slice(PUBLIC_PREFIX.length) });
  }
  return rows;
}

/** 一次批量取**未压缩**大小：stdin 每行 `<sha> <path>`，%(rest) 把路径原样带回。 */
function unpushedSizes(rows) {
  const sizes = new Map();
  if (rows.length === 0) return sizes;
  const input = rows.map((r) => r.sha + " " + r.path).join("\n") + "\n";
  const text = gitText(
    ["cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize) %(rest)"],
    input,
  );
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [sha, type, size] = trimmed.split(" ");
    if (!sha || type !== "blob") continue;
    const n = Number(size);
    if (Number.isFinite(n)) sizes.set(sha, n);
  }
  return sizes;
}

// 检查未推送历史里的 public 文件体积：超限返回 1，取证失败返回 2
function scanUnpushed() {
  let rows;
  try {
    gitText(["rev-parse", "--git-dir"]);
    rows = unpushedPublicRows();
  } catch (err) {
    console.error(
      `✖ 无法取证（unpushed）：${err instanceof Error ? err.message.split("\n")[0] : String(err)}`,
    );
    console.error("✖ 取证失败不等同于通过，按失败处理");
    return { code: 2 };
  }

  const sizes = unpushedSizes(rows);
  const violations = [];
  for (const row of rows) {
    const size = sizes.get(row.sha);
    if (size === undefined) continue;
    // 与全量模式同一判据；.min.js 额外读内容算 gzip（理由见文件头注释）。
    const gzSize = row.rel.endsWith(".min.js") ? gzipSync(gitBlob(row.sha)).length : 0;
    violations.push(...judge(row.rel, size, gzSize));
  }

  if (violations.length > 0) {
    console.error("✖ 公共静态资源体积门禁未通过（未推送内容）：");
    for (const v of violations) console.error(`  - ${v}`);
    console.error("  这些文件还在本地历史里，撤销/换格式后重新提交即可（尚未推送，不用重写已发布历史）。");
    return { code: 1 };
  }

  console.log(
    `✓ 公共静态资源体积门禁通过（未推送内容中 ${rows.length} 个 public 文件，0 项超限）`,
  );
  return { code: 0 };
}

/**
 * 入口：检查公共静态资源体积；默认扫工作区，--unpushed 查未推送历史；返回退出码。
 * 只读检查，不改文件。
 */
function main(argv) {
  let mode = "worktree";
  for (const arg of argv) {
    if (arg === "--unpushed") mode = "unpushed";
    else if (arg === "--help" || arg === "-h") {
      console.log(USAGE);
      return 0;
    } else {
      console.error(`✖ 未知参数：${arg}\n${USAGE}`);
      return 2;
    }
  }
  return (mode === "unpushed" ? scanUnpushed() : scanWorktree()).code;
}

// 只在被直接执行时跑：被 import 时（测试或对账脚本）不留副作用、不 process.exit。
const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exit(main(process.argv.slice(2)));
