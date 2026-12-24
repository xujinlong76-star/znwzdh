import { readFileSync } from "node:fs";
const raw = JSON.parse(readFileSync("apps/api/test/fixtures/hotlist/github.json", "utf8"));
console.log("total_count=" + raw.total_count + " items=" + raw.items.length);
for (const it of raw.items.slice(0, 8)) {
  console.log(`${it.name}|${it.html_url}|stars=${it.stargazers_count}|desc=${String(it.description ?? "").slice(0, 40)}`);
}
