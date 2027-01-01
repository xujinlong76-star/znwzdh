/**
 * gen-file-index 参数解析（fail-closed）。
 *
 * 背景：旧写法 `process.argv.includes("--check")` 无未知参数校验——
 * 拼错 --chek、写成 --check=true 或带任意位置参数都会静默落入写盘，
 * 改写 regen 统一管理的 docs/CODEBASE_FILE_INDEX.md，且退出 0 掩盖
 * 「漂移判定根本没执行」。本模块锁定合法形态只有两种（调用方已穷举：
 * verify.mjs / ci.yml / release-check.mjs 传 --check，
 * regen-generated-docs.yml 无参）：无参 = 重新生成，单个 --check = 只校验；
 * 其余一律抛错，调用方在 build()/写盘前退出。
 */
export function parseGenFileIndexArgs(args) {
  if (args.length === 0) return { check: false };
  if (args.length === 1 && args[0] === "--check") return { check: true };
  const bad = args.find((a) => a !== "--check") ?? args[1];
  if (args.filter((a) => a === "--check").length > 1) {
    throw new Error("参数重复：--check 只允许出现一次");
  }
  throw new Error(
    `未知参数：${bad}（只支持无参重新生成或单个 --check 只校验；拼错 --chek 不再静默落入写盘）`,
  );
}
