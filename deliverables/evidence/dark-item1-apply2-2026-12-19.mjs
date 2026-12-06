// 项 1 正确方案：先在 @theme 补 --color-sidebar-* 映射（现有 --sidebar-* 变量 0 消费的根因）
// 再改侧栏根容器 bg-background → bg-sidebar-background。
// 顺序不可反：先改类名会得到死类（无对应 CSS 规则），侧栏底色退化为透明。
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const CSS_TARGETS = ['apps/web-overlay/src/styles/globals.css', 'apps/web/src/styles/globals.css'];
const TSX_TARGETS = ['apps/web-overlay/src/components/sidebar.tsx', 'apps/web/src/components/sidebar.tsx'];
const sha = (b) => createHash('sha256').update(b).digest('hex');

// 1) @theme 里在 --color-background 之后插入 sidebar 映射
const ANCHOR = '  --color-foreground: hsl(var(--foreground));\n';
const ADD =
  '  --color-foreground: hsl(var(--foreground));\n' +
  '  /* 2026-12-05 暗色体系项1：--sidebar-* 六个变量自 369/457 定义以来零消费，\n' +
  '     根因是 @theme 里没有映射——bg-sidebar-background 这类类名编译不出规则。\n' +
  '     此处在 --color-background 之后补映射，使侧栏与画布形成两级明度。 */\n' +
  '  --color-sidebar-background: hsl(var(--sidebar-background));\n' +
  '  --color-sidebar-foreground: hsl(var(--sidebar-foreground));\n' +
  '  --color-sidebar-border: hsl(var(--sidebar-border));\n';

for (const p of CSS_TARGETS) {
  const before = readFileSync(p);
  const src = before.toString('utf8');
  if (src.includes('--color-sidebar-background')) {
    console.log(`${p}: 已存在映射，跳过`);
    continue;
  }
  const hits = src.split(ANCHOR).length - 1;
  if (hits !== 1) {
    console.error(`${p}: 锚点命中 ${hits} 处（期望 1），放弃`);
    process.exitCode = 2;
    continue;
  }
  const after = Buffer.from(src.replace(ANCHOR, ADD), 'utf8');
  writeFileSync(p, after);
  console.log(`${p}: +${after.length - before.length}B  ${sha(before).slice(0, 12)} → ${sha(after).slice(0, 12)}`);
}

// 2) 改侧栏类名
const OLD_CLS = 'bg-background border-r border-border/40 flex flex-col';
const NEW_CLS = 'bg-sidebar-background border-r border-sidebar-border/60 flex flex-col';
for (const p of TSX_TARGETS) {
  const before = readFileSync(p);
  const src = before.toString('utf8');
  const hits = src.split(OLD_CLS).length - 1;
  if (hits !== 1) {
    console.error(`${p}: 类名锚点命中 ${hits} 处（期望 1）`);
    process.exitCode = 2;
    continue;
  }
  const after = Buffer.from(src.replace(OLD_CLS, NEW_CLS), 'utf8');
  writeFileSync(p, after);
  console.log(`${p}: +${after.length - before.length}B`);
}
console.log('两树 CSS 一致:', readFileSync(CSS_TARGETS[0]).equals(readFileSync(CSS_TARGETS[1])));
console.log('两树 TSX 一致:', readFileSync(TSX_TARGETS[0]).equals(readFileSync(TSX_TARGETS[1])));
