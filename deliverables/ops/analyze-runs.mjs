import { readFileSync } from "node:fs";
const d = JSON.parse(readFileSync(process.argv[2], "utf8").replace(/^\uFEFF/, ""));
const branch = {};
for (const r of d.runs) branch[r.branch] = (branch[r.branch] || 0) + 1;
console.log("=== runs by branch (last 50) ===");
console.log(JSON.stringify(branch, null, 2));
for (const b of ["live-sync-1204", "main", "master"]) {
  console.log(`\n=== ${b || "(none)"} runs ===`);
  const rows = d.runs.filter((x) => (x.branch || "(none)") === (b || "(none)"));
  if (rows.length === 0) console.log("(no runs)");
  for (const r of rows) console.log(`${r.id} ${r.name} [${r.branch}] ${r.sha} ${r.status}/${r.conclusion} ${r.createdAt}`);
}
