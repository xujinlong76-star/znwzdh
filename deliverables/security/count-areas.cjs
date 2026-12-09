// 统计未提交改动按域分布（默认 porcelain 口径，与总管 119 处对齐）。
// 沙盒注意：spawn 走文件描述符，不用管道。
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const OUT = path.join(process.cwd(), "deliverables", "security");
const tmpFile = path.join(OUT, "status-default-2026-12-08.txt");
const fd = fs.openSync(tmpFile, "w");
try {
  spawnSync("git", ["status", "--porcelain=v1"], { cwd: process.cwd(), stdio: ["ignore", fd, fd] });
} finally {
  fs.closeSync(fd);
}

const lines = fs.readFileSync(tmpFile, "utf8").split("\n").filter(Boolean);
const buckets = new Map();
for (const l of lines) {
  const file = l.slice(3).replace(/^"|"$/g, "");
  let key;
  if (file.startsWith("apps/api/")) key = "apps/api";
  else if (file.startsWith("apps/web-overlay/")) key = "apps/web-overlay";
  else if (file.startsWith("apps/web/")) key = "apps/web";
  else if (file.startsWith("packages/store/")) key = "packages/store";
  else if (file.startsWith("packages/core/")) key = "packages/core";
  else if (file.startsWith("packages/ai/")) key = "packages/ai";
  else if (file.startsWith("docs/")) key = "docs";
  else if (file.startsWith("deliverables/")) key = "deliverables";
  else if (file.startsWith(".tmp-")) key = ".tmp-*";
  else if (file.startsWith(".pnpm-store/")) key = ".pnpm-store";
  else key = "其它(" + file.split("/")[0] + ")";
  buckets.set(key, [...(buckets.get(key) || []), file]);
}
console.log("TOTAL", lines.length);
for (const [k, v] of [...buckets.entries()].sort((a, b) => b[1].length - a[1].length)) {
  console.log(`${k}\t${v.length}`);
}
