#!/usr/bin/env node
/**
 * public/ 静态资源体积门禁（零依赖，Node >= 20）。
 *
 * 为什么需要它：public/ 下的巨型静态资源（图标 / 大 JSON / 未压缩脚本）拖慢首屏，
 * 且构建期没有任何告警。先例：曾入库的 260 KB cnki.svg（2026-11-29 的 aa7237b
 * 刚把它位图化为 4.4 KB cnki.png）——没有这道门禁，下一个 260 KB 图标仍会悄悄入库。
 *
 * 两种模式，对应 gates.json 登记的两枚门禁，共用同一份 LIMITS（两档判据分裂
 * 是这枚门禁最容易烂掉的地方，所以 LIMITS 只有一份、由测试钉住两档共用）：
 *   默认（CI 档，gates.json `public-asset-size`）：全量扫磁盘上的
 *     apps/web-overlay/public（事实源；test-web 尚未 vendor，故放在 build 之前）。
 *   --unpushed（pre-push 档，gates.json `public-asset-size-unpushed`）：只判未推送
 *     blob（`git rev-list --objects HEAD --not --remotes`，与 check-large-files.mjs
 *     同款取证）；别人未提交的资源不该挡住我的推送，已提交未推送的才判。
 *     大小读 git 对象本身（`git cat-file --batch-check`），不读工作区——要判的是
 *    「将要推出去的那个 blob」，工作区文件可能与提交内容不一致。
 *
 * LIMITS（1 KB = 1024 B，与 check-bundle-budget.mjs 的 kb() 同口径）：
 *   阈值出处是 ci.yml 里 web-public-asset-size 步骤的注释（379782c 写步骤时留下
 *   的设计）；每个阈值都卡在当前树的最大值之上（品牌图标 120 KB > 现存最大
 *   chinatax.png 98.8 KB，品牌 svg w3c.svg 42.4 KB 亦按 120 KB 判；JSON 250 KB >
 *   drama-media.json 211 KiB；SVG 50 KB > 品牌目录外的 logo.svg 1.6 KB），
 *   即这枚门禁在当前 main 上是绿的——红只会来自新增的巨型文件。
 *   - brand-icons/** 一律 120 KB（目录规则优先于扩展名规则：品牌 svg 也按 120 KB 判）
 *   - **\/*.svg（品牌目录之外）50 KB
 *   - **\/*.min.js：gzip 后 50 KB（量的是传输体积，不是磁盘体积）
 *   - **\/*.json 250 KB
 *   - 不在 LIMITS 里的类型（png / jpg / webp / 普通 .js 等）本次不判：扩口径时
 *     先补 LIMITS 与测试，不要悄悄加规则。注意 xiaomaomao.js（239 KB 磁盘 / 76 KB
 *     gzip）有意不在判据内——它是普通 .js 不是 .min.js，别把它误判进来。
 *
 * 退出码：0 通过；1 有违例；2 无法取证（参数错误 / 目录不存在 / 不在 git 仓库里跑
 * --unpushed / git 调用失败）。取证失败绝不退化成「通过」。
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const KB = 1024;

/** 事实源目录（仓库相对路径）；--unpushed 档也按这个前缀过滤 rev-list 输出。 */
export const PUBLIC_REL = "apps/web-overlay/public";

/**
 * 唯一的阈值表。目录规则在前：brand-icons/ 下的文件一律按品牌图标判，
 * 不再按扩展名走 SVG 规则。
 */
export const LIMITS = {
  brandIconsBytes: 120 * KB,
  svgBytes: 50 * KB,
  minJsGzipBytes: 50 * KB,
  jsonBytes: 250 * KB,
};

const USAGE =
  "用法：node scripts/check-public-asset-size.mjs [--root <dir>] [--unpushed]";

function parseArgs(argv) {
  const opts = { root: null, unpushed: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--unpushed") opts.unpushed = true;
    else if (arg === "--root") {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error("--root 需要一个目录作值");
      }
      opts.root = value;
      i += 1;
    } else if (arg === "--help" || arg === "-h") {
      console.log(USAGE);
      process.exit(0);
    } else {
      throw new Error(`未知参数：${arg}\n${USAGE}`);
    }
  }
  return opts;
}

function human(bytes) {
  if (bytes >= KB * KB) return (bytes / (KB * KB)).toFixed(1) + " MiB";
  return (bytes / KB).toFixed(1) + " KB";
}

/**
 * 某条仓库相对路径（posix 斜杠）适用哪条阈值；不在 LIMITS 内返回 null。
 * 返回的 measured 说明量的是磁盘/对象大小还是 gzip 后大小。
 */
export function limitFor(relPosix) {
  const rel = String(relPosix ?? "").replace(/\\/g, "/");
  if (rel.startsWith("brand-icons/")) {
    return { limitBytes: LIMITS.brandIconsBytes, rule: "品牌图标 120 KB", measured: "size" };
  }
  if (rel.endsWith(".min.js")) {
    return { limitBytes: LIMITS.minJsGzipBytes, rule: ".min.js gzip 50 KB", measured: "gzip" };
  }
  if (rel.endsWith(".svg")) {
    return { limitBytes: LIMITS.svgBytes, rule: "SVG 图标 50 KB", measured: "size" };
  }
  if (rel.endsWith(".json")) {
    return { limitBytes: LIMITS.jsonBytes, rule: "JSON 250 KB", measured: "size" };
  }
  return null;
}

/**
 * 纯函数：按 LIMITS 判一批条目。条目：{ path, sizeBytes, gzipBytes? }，
 * .min.js 条目必须带 gzipBytes（调用方负责算；缺了按无法取证处理，由调用方报 rc 2）。
 * 返回违例数组（按超标倍数从大到小排），不写任何输出、不读磁盘——可测。
 */
export function checkEntries(entries) {
  const violations = [];
  for (const entry of entries ?? []) {
    const limit = limitFor(entry.path);
    if (!limit) continue;
    const measured =
      limit.measured === "gzip" ? entry.gzipBytes : entry.sizeBytes;
    if (measured === undefined || measured === null || !Number.isFinite(measured)) {
      throw new Error(`无法取证：${entry.path} 缺少 ${limit.measured} 读数`);
    }
    if (measured > limit.limitBytes) {
      // 注意：limit 自带 measured 字段（"size" | "gzip"，说明量的是什么），
      // 不能直接 ...limit 展开——它会盖掉上面算好的数值 measured。数值放 measuredBytes。
      violations.push({ ...entry, measuredBytes: measured, limitBytes: limit.limitBytes, rule: limit.rule });
    }
  }
  violations.sort((a, b) => b.measuredBytes / b.limitBytes - a.measuredBytes / a.limitBytes);
  return violations;
}

function walkFiles(dir, base) {
  const out = [];
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, name.name);
    if (name.isDirectory()) out.push(...walkFiles(full, base));
    else if (name.isFile()) {
      const rel = relative(base, full).split(sep).join("/");
      out.push({ full, rel, sizeBytes: statSync(full).size });
    }
    // 符号链接与其它类型不在判据内：public/ 里没有，出现时也不静默按普通文件算。
  }
  return out;
}

function git(args, input) {
  return execFileSync("git", args, {
    encoding: "utf8",
    input,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

/**
 * --unpushed 取证：与 check-large-files.mjs 同款 plumbing。
 * `git rev-list --objects HEAD --not --remotes` 列出未推送对象（`<sha> [path]`），
 * 只保留 public/ 前缀的 blob；大小走 --batch-check，.min.js 的内容走 cat-file 取。
 */
function unpushedEntries() {
  const text = git(["rev-list", "--objects", "HEAD", "--not", "--remotes"]);
  const bySha = new Map();
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const space = trimmed.indexOf(" ");
    if (space < 0) continue;
    const sha = trimmed.slice(0, space);
    const path = trimmed.slice(space + 1);
    if (path.startsWith(PUBLIC_REL + "/")) bySha.set(sha, path);
  }
  const entries = [];
  if (bySha.size === 0) return entries;
  const sizes = new Map();
  const check = git(
    ["cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"],
    [...bySha.keys()].join("\n") + "\n",
  );
  for (const line of check.split(/\r?\n/)) {
    const [sha, type, size] = line.trim().split(" ");
    if (!sha || type !== "blob") continue;
    const n = Number(size);
    if (Number.isFinite(n)) sizes.set(sha, n);
  }
  for (const [sha, path] of bySha) {
    const sizeBytes = sizes.get(sha);
    if (sizeBytes === undefined) continue;
    const rel = path.slice(PUBLIC_REL.length + 1);
    const entry = { path: rel, sizeBytes, sha: sha.slice(0, 8) };
    if (limitFor(rel)?.measured === "gzip") {
      const content = execFileSync("git", ["cat-file", "blob", sha], {
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["pipe", "pipe", "pipe"],
      });
      entry.gzipBytes = gzipSync(content).length;
    }
    entries.push(entry);
  }
  return entries;
}

function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (error) {
    console.error(`[public-asset-size] ${error.message}`);
    return 2;
  }

  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  let entries;
  let scope;
  try {
    if (opts.unpushed) {
      git(["rev-parse", "--git-dir"]);
      entries = unpushedEntries();
      scope = "未推送 blob";
    } else {
      const root = resolve(opts.root ?? join(repoRoot, PUBLIC_REL));
      if (!existsSync(root) || !statSync(root).isDirectory()) {
        console.error(`[public-asset-size] 目录不存在：${root}（取证失败不等同于通过）`);
        return 2;
      }
      const files = walkFiles(root, root);
      scope = `磁盘 ${relative(repoRoot, root) || root}`;
      entries = files.map(({ rel, sizeBytes, full }) => {
        const entry = { path: rel, sizeBytes };
        if (limitFor(rel)?.measured === "gzip") {
          entry.gzipBytes = gzipSync(readFileSync(full)).length;
        }
        return entry;
      });
    }
  } catch (error) {
    console.error(
      `[public-asset-size] 无法取证（${opts.unpushed ? "--unpushed" : "磁盘扫描"}）：${
        error instanceof Error ? error.message.split("\n")[0] : String(error)
      }`,
    );
    console.error("[public-asset-size] 取证失败不等同于通过，按失败处理");
    return 2;
  }

  let violations;
  try {
    violations = checkEntries(entries);
  } catch (error) {
    console.error(`[public-asset-size] ${error.message}`);
    return 2;
  }
  const checked = entries.filter((e) => limitFor(e.path) !== null).length;

  if (violations.length > 0) {
    console.error(
      `[public-asset-size] ✖ ${scope}有 ${violations.length} 个文件超体积阈值：`,
    );
    for (const v of violations) {
      console.error(
        `  - ${human(v.measuredBytes).padStart(9)}（限 ${human(v.limitBytes)}，${v.rule}）  ${v.path}` +
          (v.sha ? `  (${v.sha})` : ""),
      );
    }
    console.error(
      "[public-asset-size] 处理方式（按文件性质选）：图标改位图/压缩后重传；" +
        "JSON 拆分或走接口下发；脚本上构建期压缩，不要直接放大文件入库。",
    );
    return 1;
  }

  console.log(
    `[public-asset-size] ✅ ${scope}：扫 ${entries.length} 个文件，` +
      `${checked} 个在 LIMITS 内，0 违例`,
  );
  return 0;
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  process.exit(main(process.argv.slice(2)));
}
