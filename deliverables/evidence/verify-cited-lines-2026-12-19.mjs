import { readFileSync } from 'node:fs';
const L = readFileSync('apps/web-overlay/src/styles/globals.css', 'utf8').split(/\r?\n/);
const checks = [
  [287, '--background: 0 0% 100%'],
  [375, '--sidebar-background: 0 0% 98%'],
  [424, '--background: 240 10% 3.9%'],
  [463, '--sidebar-background: 240 5.9% 10%'],
  [547, '--sidebar-border: 240 5% 55%'],
  [566, '--sidebar-border: 240 4% 46%'],
];
let fail = 0;
for (const [n, expect] of checks) {
  const line = (L[n - 1] ?? '').trim();
  const ok = line.includes(expect);
  if (!ok) fail++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} L${n} ${ok ? line : '实际: ' + line}`);
}
// 映射三行的实际位置
const mapLines = [];
L.forEach((l, i) => { if (l.includes('--color-sidebar-')) mapLines.push(`${i + 1}: ${l.trim()}`); });
console.log('\n映射实际行：\n' + mapLines.join('\n'));
process.exitCode = fail ? 2 : 0;
