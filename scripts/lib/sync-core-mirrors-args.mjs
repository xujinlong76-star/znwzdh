/**
 * sync-core-mirrors 参数解析（fail-closed）。
 *
 * 为什么单独抽出来：原实现 `new Set(process.argv.slice(2))` 只认
 * --check / --list，未知参数被静默忽略——`--chek` 拼错一位就落入
 * 默认写盘模式，CI 里本想只校验却把镜像写进工作区且退出 0；
 * --check 与 --list 同给时 list 抢先退出 0，校验根本没跑。
 * 参数错必须当场报错退出，绝不猜测意图。
 */

const KNOWN = new Set(["--check", "--list"]);

/**
 * 解析 argv（不含 node 与脚本名）。
 * 返回 { mode: "write" | "check" | "list" }；未知参数、重复参数、
 * --check 与 --list 冲突一律抛错，由调用方以退出码 2 终止。
 */
export function parseSyncCoreMirrorsArgs(argv) {
  const seen = new Set();
  for (const arg of argv) {
    if (!KNOWN.has(arg)) {
      throw new Error(
        `未知参数: ${arg}（只接受 --check / --list，无参数为写盘同步）`
      );
    }
    if (seen.has(arg)) {
      throw new Error(`参数重复: ${arg}`);
    }
    seen.add(arg);
  }
  if (seen.has("--check") && seen.has("--list")) {
    throw new Error("--check 与 --list 不能同时使用");
  }
  if (seen.has("--check")) return { mode: "check" };
  if (seen.has("--list")) return { mode: "list" };
  return { mode: "write" };
}
