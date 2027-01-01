/**
 * gen-job-kind-matrix 参数解析（fail-closed）。
 *
 * 背景：旧写法 `process.argv.includes("--check")` 无未知参数校验——
 * 拼错 --chek、写成 --check=true、--help 或任意位置参数都会静默落入
 * 写盘，改写 docs/wiki/09-run-and-test.md 的 BEGIN/END 节，且退出 0
 * 掩盖「漂移判定根本没执行」。本模块锁定合法形态只有两种（调用方
 * 已穷举：verify.mjs 传 --check，无 workflow/package.json 调用）：
 * 无参 = 写回生成节，单个 --check = 只校验；其余一律抛错，
 * 调用方在读源码/写盘前退出。
 */
export function parseGenJobKindMatrixArgs(args) {
  if (args.length === 0) return { check: false };
  if (args.length === 1 && args[0] === "--check") return { check: true };
  const bad = args.find((a) => a !== "--check") ?? args[1];
  if (args.filter((a) => a === "--check").length > 1) {
    throw new Error("参数重复：--check 只允许出现一次");
  }
  throw new Error(
    `未知参数：${bad}（只支持无参写回或单个 --check 只校验；拼错 --chek 不再静默落入写盘）`,
  );
}
