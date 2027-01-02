/**
 * `dedupe-sites.mjs` 参数解析（纯函数，独立成模块以便守卫测试）。
 *
 * 该脚本 --apply 时会合并删站并迁移全部外键，删错半径大，
 * 因此默认 dry-run：只有显式 `--apply` 才写库；
 * `--dry-run` 与 `--apply` 同现、未知/拼错参数、位置参数、
 * 布尔旗标带 `=值`、任一旗标重复、`--out` 缺值/空值/值位是旗标，
 * 一律抛错，调用方须在开库/写任何文件前退出，
 * 绝不静默忽略参数后照常删站（旧实现仅 args.has('--apply')，
 * `--dry-run --apply` 同传照样删站，`--out --apply` 还把
 * `--apply` 当输出路径）。
 */
const BOOLEAN_FLAGS = new Set(["--apply", "--dry-run", "--json", "--help", "-h"]);

export function parseDedupeSitesArgs(argv) {
  let apply = false;
  let dryRun = false;
  let json = false;
  let help = false;
  let outPath = null;
  const seen = new Set();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--out" || arg.startsWith("--out=")) {
      if (seen.has("--out")) throw new Error("参数 --out 重复");
      seen.add("--out");
      const value = arg === "--out" ? argv[++i] : arg.slice("--out=".length);
      if (!value || value.startsWith("-")) {
        throw new Error("参数 --out 缺少输出路径");
      }
      outPath = value;
      continue;
    }
    if (!BOOLEAN_FLAGS.has(arg)) {
      throw new Error(
        `未知参数: ${arg}（只接受 --dry-run / --apply / --json / --out <路径> / --help）`,
      );
    }
    const flag = arg === "-h" ? "--help" : arg;
    if (seen.has(flag)) throw new Error(`参数 ${flag} 重复`);
    seen.add(flag);
    if (flag === "--apply") apply = true;
    else if (flag === "--dry-run") dryRun = true;
    else if (flag === "--json") json = true;
    else help = true;
  }
  if (apply && dryRun) throw new Error("--apply 与 --dry-run 不能同时使用");
  if (help && (apply || dryRun || json || outPath)) {
    throw new Error("--help 不能与其它参数同时使用");
  }
  return { apply, json, outPath, help };
}
