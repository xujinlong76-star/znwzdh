/**
 * `verify.mjs --changed` 的改动文件清单。
 *
 * 旧实现在 verify.mjs 内联：`git diff --name-only <base>` 失败时 catch 返回
 * `[]`，与「真的没改文件」不可区分——VERIFY_BASE 写错、浅克隆缺对象、git
 * 不在 PATH 时，全部条件门禁被 skip 且退出码仍为 0，验证工具在自己失效时
 * 报告「一切正常」。且 `git diff` 不含未跟踪文件：新建路由/覆盖层文件还没
 * `git add` 时不触发任何对应门禁，恰是最需要门禁的时刻漏检。
 *
 * 口径：清单 = 已跟踪改动（diff）∪ 未跟踪文件（ls-files --others
 * --exclude-standard），去重保序；任一 git 调用失败返回 `null`（未知），
 * 调用方必须按「跑全部条件门禁」处理，绝不按空清单 skip。
 *
 * @param {(args: string[]) => string} exec 同步执行 git 并返回 stdout，失败抛错
 * @param {string} base diff 基准（VERIFY_BASE，默认 HEAD）
 * @returns {string[] | null} 改动文件清单；git 失败时 null（未知，非空）
 */
export function collectChangedFiles(exec, base) {
  try {
    const tracked = exec(["diff", "--name-only", base]);
    const untracked = exec(["ls-files", "--others", "--exclude-standard"]);
    const seen = new Set();
    const files = [];
    for (const line of `${tracked}\n${untracked}`.split("\n")) {
      const file = line.trim();
      if (file && !seen.has(file)) {
        seen.add(file);
        files.push(file);
      }
    }
    return files;
  } catch {
    return null;
  }
}
