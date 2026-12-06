// 项 2 落地：侧栏顶部品牌标题与分类标题接 --sidebar-foreground
// 原则：只替换「侧栏专属」的语义位置，不动全局 text-foreground（那是全站口径）。
// 侧栏内 text-foreground 共 10 行，逐个判定：
//   589/593 品牌 h1/span  → 换 text-sidebar-foreground（侧栏专属标题）
//   711/712 分类行标题    → 保持 text-foreground（分类文字要与其他区域一致）
//   696 激活态           → 保持（有 bg-primary 底，换色会破坏对比）
//   其余 hover/focus 变体 → 保持
// 分隔线：542/616/834 的 border-border/40 是侧栏边界线 → border-sidebar-border
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const FILES = ['apps/web-overlay/src/components/sidebar.tsx', 'apps/web/src/components/sidebar.tsx'];
const sha = (b) => createHash('sha256').update(b).digest('hex');

// (行号, 期望包含, 替换前后)
const EDITS = [
  [589, 'text-sm font-bold leading-tight tracking-tight text-foreground', 'text-sm font-bold leading-tight tracking-tight text-sidebar-foreground'],
  [593, 'text-sm font-bold leading-tight tracking-tight text-foreground', 'text-sm font-bold leading-tight tracking-tight text-sidebar-foreground'],
  [542, 'border-b border-border/40', 'border-b border-sidebar-border/40'],
  [616, 'border-b border-border/40', 'border-b border-sidebar-border/40'],
  [834, 'border-t border-border/40', 'border-t border-sidebar-border/40'],
];

for (const p of FILES) {
  const before = readFileSync(p);
  const lines = before.toString('utf8').split('\n');
  let changed = 0;
  for (const [ln, from, to] of EDITS) {
    const idx = ln - 1;
    if (!lines[idx] || !lines[idx].includes(from)) {
      console.error(`${p}: L${ln} 未包含期望串，放弃整文件`);
      process.exitCode = 2;
      changed = -1;
      break;
    }
    lines[idx] = lines[idx].replace(from, to);
    changed++;
  }
  if (changed < 0) continue;
  const after = Buffer.from(lines.join('\n'), 'utf8');
  writeFileSync(p, after);
  console.log(`${p}: ${changed} 处  ${sha(before).slice(0, 12)} → ${sha(after).slice(0, 12)}  delta ${after.length - before.length}B`);
}
console.log('两树一致:', readFileSync(FILES[0]).equals(readFileSync(FILES[1])));
