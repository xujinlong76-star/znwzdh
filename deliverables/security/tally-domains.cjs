// 按域拆分：已跟踪修改(M) vs 未跟踪(??)，与总管基线 24/28/8/6/4 对齐核对。
const fs = require("node:fs");
const path = require("node:path");

const OUT = path.join(process.cwd(), "deliverables", "security");
const all = fs.readFileSync(path.join(OUT, "status-2026-12-08.txt"), "utf8").split("\n").filter(Boolean); // -u all 口径
const def = fs.readFileSync(path.join(OUT, "status-default-2026-12-08.txt"), "utf8").split("\n").filter(Boolean);

function domain(f) {
  if (f.startsWith("apps/api/")) return "apps/api";
  if (f.startsWith("apps/web-overlay/")) return "apps/web-overlay";
  if (f.startsWith("apps/web/")) return "apps/web";
  if (f.startsWith("packages/store/")) return "packages/store";
  if (f.startsWith("packages/core/")) return "packages/core";
  if (f.startsWith("packages/ai/")) return "packages/ai";
  if (f.startsWith("docs/")) return "docs";
  if (f.startsWith("deliverables/")) return "deliverables";
  if (f.startsWith(".tmp-")) return ".tmp-*";
  if (f.startsWith(".pnpm-store/")) return ".pnpm-store";
  return "其它(" + f.split("/")[0] + ")";
}

function tally(lines) {
  const m = {}, u = {};
  for (const l of lines) {
    const file = l.slice(3).replace(/^"|"$/g, "");
    const d = domain(file);
    if (l.startsWith(" M ") || l.startsWith("M ")) m[d] = (m[d] || 0) + 1;
    else if (l.startsWith("?? ")) u[d] = (u[d] || 0) + 1;
  }
  return { m, u };
}

const a = tally(all);
const b = tally(def);
console.log("== -u all ==");
for (const d of new Set([...Object.keys(a.m), ...Object.keys(a.u)])) {
  console.log(`${d}\tM=${a.m[d] || 0}\t??=${a.u[d] || 0}`);
}
console.log("total", all.length, "M=", all.filter((l) => l.startsWith(" M ")).length, "??=", all.filter((l) => l.startsWith("?? ")).length);
console.log("== default ==");
console.log("total", def.length, "M=", def.filter((l) => l.startsWith(" M ")).length, "??=", def.filter((l) => l.startsWith("?? ")).length);
