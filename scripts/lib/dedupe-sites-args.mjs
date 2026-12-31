/**
 * dedupe-sites.mjs 命令行参数严格解析（fail-closed）。
 *
 * 为什么单独成 lib：dedupe-sites.mjs 已在文件行数棘轮基线（1021 行）内，
 * 参数守卫不能让它回增；且纯函数可被 scripts/test 直接守卫。
 *
 * 本脚本 --apply 会事务内合并并删除副记录，参数被静默忽略代价太高：
 * 旧解析用 Set + indexOf('--out')，未知参数一律忽略——`--out --apply`
 *（--out 缺值）把 --apply 当文件名且同时触发真合并；`--dry-run --apply`
 * 同现也照样 apply；`--apply --db <copy>` 的 --db 被忽略后仍合并默认库。
 * 未知参数/缺值/模式冲突一律抛错，宁可 exit 2 也不猜意图。
 */
export function parseArgs(argv) {
  const parsed = { apply: false, dryRun: false, json: false, out: null, help: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--apply') parsed.apply = true
    else if (a === '--dry-run') parsed.dryRun = true
    else if (a === '--json') parsed.json = true
    else if (a === '--help' || a === '-h') parsed.help = true
    else if (a === '--out' || a.startsWith('--out=')) {
      if (parsed.out !== null) throw new Error('--out 重复传入')
      const value = a === '--out' ? argv[++i] : a.slice('--out='.length)
      if (!value || value.startsWith('--')) throw new Error('--out 缺少报告路径')
      parsed.out = value
    } else {
      throw new Error(`未知参数: ${a}`)
    }
  }
  if (parsed.apply && parsed.dryRun) throw new Error('--apply 与 --dry-run 不能同时传入')
  parsed.dryRun = !parsed.apply
  return parsed
}

/** CLI 入口包装：参数错误 exit 2、--help 打印用法 exit 0，均不碰数据库。 */
export function parseArgsOrExit(argv) {
  let parsed
  try {
    parsed = parseArgs(argv)
  } catch (err) {
    console.error(`[dedupe-sites] 参数错误: ${err instanceof Error ? err.message : err}（--help 查看用法）`)
    process.exit(2)
  }
  if (parsed.help) {
    console.log('用法: node scripts/dedupe-sites.mjs [--dry-run] [--json] [--out <report.json>] | --apply')
    process.exit(0)
  }
  return parsed
}
