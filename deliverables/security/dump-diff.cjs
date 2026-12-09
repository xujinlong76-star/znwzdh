// 一次性证据落盘脚本（deliverables/security/**，不进源码/提交树）。
// 目的：把「未提交改动」的 diff 与新增文件以字节安全方式落盘，供 grep 工具扫描，
// 避免 PowerShell 文本往返造成 GBK 乱码。只读仓库内容，不写任何业务文件。
// 沙盒注意：DSH 沙盒禁子进程管道，故 spawn 用 stdio 直接指到文件描述符（无 pipe）。
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = process.cwd();
const OUT = path.join(ROOT, "deliverables", "security");

function gitToFile(args, outPath) {
  const fd = fs.openSync(outPath, "w");
  try {
    const r = spawnSync("git", args, { cwd: ROOT, stdio: ["ignore", fd, fd] });
    return r.status;
  } finally {
    fs.closeSync(fd);
  }
}

// 1) 已跟踪文件的 diff（含工作区）+ 未跟踪清单（展开目录到文件）
const a = gitToFile(["diff", "HEAD", "-U0", "--no-color", "--", "."], path.join(OUT, "diff-hunks-2026-12-08.patch"));
const b = gitToFile(["status", "--porcelain=v1", "--untracked-files=all"], path.join(OUT, "status-2026-12-08.txt"));

const status = fs.readFileSync(path.join(OUT, "status-2026-12-08.txt"), "utf8").split("\n");
const untracked = status.filter((l) => l.startsWith("?? ")).map((l) => l.slice(3).replace(/^"|"$/g, ""));
fs.writeFileSync(path.join(OUT, "untracked-files-2026-12-08.txt"), untracked.join("\n") + "\n", "utf8");

// 2) 未跟踪文件全文（供危险写法扫描）——只导文本类
const srcExt = /\.(ts|tsx|mts|cts|mjs|cjs|js|jsx|json|md|txt|log|c|patch)$/;
let bundle = "";
for (const f of untracked) {
  const abs = path.join(ROOT, f);
  if (!srcExt.test(f)) continue;
  try {
    const st = fs.statSync(abs);
    if (!st.isFile()) continue;
    bundle += `=== FILE ${f} (${st.size}B) ===\n` + fs.readFileSync(abs, "utf8") + "\n";
  } catch (e) {
    bundle += `=== FILE ${f} READ-ERR ${e.code} ===\n`;
  }
}
fs.writeFileSync(path.join(OUT, "untracked-sources-2026-12-08.txt"), bundle, "utf8");

const modified = status.filter((l) => /^ M /.test(l));
console.log(
  JSON.stringify({
    git_diff_exit: a,
    git_status_exit: b,
    status_lines: status.filter(Boolean).length,
    modified_tracked: modified.length,
    untracked_entries: untracked.length,
    untracked_sources_bytes: Buffer.byteLength(bundle),
    diff_bytes: fs.statSync(path.join(OUT, "diff-hunks-2026-12-08.patch")).size,
  })
);
