// 只读二次扫描：统计 .tmp-* 中鉴权/环境关键词出现次数，只输出计数，不输出内容。
const fs = require("node:fs");
const files = fs.readdirSync(".").filter((f) => f.startsWith(".tmp-")).sort();
const RX = [
  ["cookie", /cookie/gi],
  ["authorization", /authorization/gi],
  ["bearer", /bearer/gi],
  ["session", /session[_a-z]*\s*[=:]/gi],
  ["process.env", /process\.env/gi],
  ["JWT-like", /eyJ[A-Za-z0-9_-]{10,}/g],
  ["url", /https?:\/\/[^\s'"]+/gi],
  ["email", /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g],
];
for (const f of files) {
  const t = fs.readFileSync(f, "utf8");
  const hits = RX.map(([n, r]) => [n, (t.match(r) || []).length]).filter(([, c]) => c > 0);
  console.log(f + "\t" + (hits.map(([n, c]) => n + "=" + c).join(" ") || "-"));
}
