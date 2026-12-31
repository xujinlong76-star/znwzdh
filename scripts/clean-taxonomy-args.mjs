/**
 * `clean-taxonomy-and-duplicates.mjs` 参数解析（纯函数，独立成模块以便守卫测试）。
 *
 * 该脚本会合并删站（无备份、无事务、清洗期间关外键），删错不可逆，
 * 因此默认 dry-run：只有显式 `--apply` 才打开数据库写入；
 * 未知参数、重复参数、`--apply` 与 `--dry-run` 同现一律抛错，
 * 调用方须在开库前退出，绝不静默忽略参数后照常删站。
 */
export function parseCleanTaxonomyArgs(argv) {
  let apply = false;
  let dryRun = false;
  for (const arg of argv) {
    if (arg === "--apply") {
      if (apply) throw new Error("参数 --apply 重复");
      apply = true;
    } else if (arg === "--dry-run") {
      if (dryRun) throw new Error("参数 --dry-run 重复");
      dryRun = true;
    } else {
      throw new Error(`未知参数: ${arg}（只接受 --apply / --dry-run）`);
    }
  }
  if (apply && dryRun) throw new Error("--apply 与 --dry-run 不能同时使用");
  return { apply };
}
