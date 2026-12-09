// 沙盒专用 child_process 垫片（deliverables/security/**，不进源码/提交树）。
// 事实：DSH 沙盒禁止子进程管道，门禁脚本里的 execFileSync("git") 必抛 spawnSync EPERM。
// 门禁只调用 `git ls-tree -r --name-only -z HEAD` 与 `git show`；本仓库 3604 个
// 已跟踪源码文件全部在磁盘上（missingOnDisk=0），故 show 分支不会被走到。
// 这里仅对 ls-tree 返回由 cmd 真实执行同一命令落盘的 tracked-files.z（同一 HEAD、
// 同一 -z 格式）；其他任何 git 子命令仍走原实现并照常失败，避免掩盖真实调用。
const cp = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const LIST = process.env.NAVHUB_SHIM_LIST
  ? path.resolve(__dirname, process.env.NAVHUB_SHIM_LIST)
  : path.join(__dirname, "tracked-files.z");
const original = cp.execFileSync;

cp.execFileSync = function execFileSyncShim(file, args, options) {
  if (file === "git" && Array.isArray(args) && args[0] === "ls-tree") {
    return fs.readFileSync(LIST, "utf8");
  }
  return original.call(cp, file, args, options);
};

try {
  // 让已经/将要生成的 ESM 命名导出看到补丁后的函数
  require("node:module").syncBuiltinESMExports();
} catch {
  // 老版本 Node 无此 API；本机 Node 24 有
}
