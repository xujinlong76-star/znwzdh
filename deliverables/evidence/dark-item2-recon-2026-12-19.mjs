// 项 2 前置勘察：侧栏里文字与分隔线当前到底用哪个 token
// 判据前置：先看清现状，再决定改哪里，不凭想象。
import { readFileSync } from 'node:fs';

const SRC = 'apps/web-overlay/src/components/sidebar.tsx';
const src = readFileSync(SRC, 'utf8').split(/\r?\n/);

console.log('=== 侧栏文件里出现的颜色类名统计 ===');
const cls = [
  'text-foreground', 'text-muted-foreground', 'text-sidebar-foreground',
  'border-border', 'border-sidebar-border', 'border-sidebar',
  'bg-sidebar-background', 'bg-background', 'bg-muted', 'bg-sidebar-accent',
  'text-foreground/80', 'text-foreground/70', 'text-foreground/60',
];
for (const c of cls) {
  const hits = src.filter((l) => l.includes(c));
  if (hits.length) console.log(`  ${c}: ${hits.length} 行`);
}

console.log('\n=== 含 text-foreground / text-muted 的行（前 25） ===');
let n = 0;
src.forEach((l, i) => {
  if (/text-(foreground|muted-foreground)(\/\d+)?\b/.test(l) && n < 25) {
    n++;
    console.log(`${i + 1}: ${l.trim().slice(0, 150)}`);
  }
});

console.log('\n=== 含 border-border 的行（前 15） ===');
n = 0;
src.forEach((l, i) => {
  if (/border-border/.test(l) && n < 15) {
    n++;
    console.log(`${i + 1}: ${l.trim().slice(0, 150)}`);
  }
});
