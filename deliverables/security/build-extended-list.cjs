// 构造「HEAD 已跟踪 + 未跟踪源码」的扩展扫描清单，用于补门禁 1 的覆盖缺口
// （check-import-boundaries.mjs 只扫 git ls-tree HEAD，未跟踪新文件天然逃逸）。
const fs = require("node:fs");
const path = require("node:path");

const OUT = path.join(process.cwd(), "deliverables", "security");
const tracked = fs.readFileSync(path.join(OUT, "tracked-files.z"), "utf8").split("\0").filter(Boolean);
const status = fs.readFileSync(path.join(OUT, "status-2026-12-08.txt"), "utf8").split("\n");
const SRC = /\.(ts|tsx|mts|cts|mjs|cjs|js|jsx)$/;
const EXCLUDE = /^(deliverables\/|\.pnpm-store\/|coverage\/|tmp\/|node_modules\/|\.tmp-)/;

const untracked = status
  .filter((l) => l.startsWith("?? "))
  .map((l) => l.slice(3).replace(/^"|"$/g, ""))
  .filter((f) => SRC.test(f) && !EXCLUDE.test(f));

const all = [...new Set([...tracked, ...untracked])];
fs.writeFileSync(path.join(OUT, "tracked-plus-untracked-2026-12-08.z"), all.join("\0") + "\0", "utf8");

console.log(
  JSON.stringify({
    tracked_total: tracked.length,
    untracked_sources: untracked.length,
    combined: all.length,
    untracked_list: untracked,
  })
);
