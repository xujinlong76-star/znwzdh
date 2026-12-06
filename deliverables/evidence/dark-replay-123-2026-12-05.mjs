// 在新基 0f8669b11 上重放项 1/2/4（锚点替换，不用 patch）
// 每处锚点唯一命中校验；overlay 与 web 镜像同批同改。
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const log = [];

function apply(file, pairs) {
  let src = readFileSync(file, 'utf8');
  const before = Buffer.from(src, 'utf8');
  for (const [from, to, label] of pairs) {
    const n = src.split(from).length - 1;
    if (n !== 1) {
      log.push(`FAIL ${file} [${label}] 命中 ${n} 处（期望 1）`);
      return false;
    }
    src = src.replace(from, to);
    log.push(`OK   ${label}`);
  }
  const after = Buffer.from(src, 'utf8');
  writeFileSync(file, after);
  log.push(`     ${file} ${sha(before).slice(0, 12)} → ${sha(after).slice(0, 12)} (${after.length - before.length >= 0 ? '+' : ''}${after.length - before.length}B)`);
  return true;
}

// ---- 项 1：@theme 补 sidebar 映射 ----
const CSS_ANCHOR = '  --color-foreground: hsl(var(--foreground));\n';
const CSS_ADD =
  '  --color-foreground: hsl(var(--foreground));\n' +
  '  /* 2026-12-05 暗色体系项1：--sidebar-* 六个变量自 369/457 定义以来零消费，\n' +
  '     根因是 @theme 里没有映射——bg-sidebar-background 这类类名编译不出规则。\n' +
  '     此处在 --color-background 之后补映射，使侧栏与画布形成两级明度。 */\n' +
  '  --color-sidebar-background: hsl(var(--sidebar-background));\n' +
  '  --color-sidebar-foreground: hsl(var(--sidebar-foreground));\n' +
  '  --color-sidebar-border: hsl(var(--sidebar-border));\n';

for (const f of ['apps/web-overlay/src/styles/globals.css', 'apps/web/src/styles/globals.css']) {
  if (existsSync(f)) apply(f, [[CSS_ANCHOR, CSS_ADD, 'globals.css @theme 映射']]);
}

// ---- 项 1 + 项 2：sidebar.tsx 类名 ----
const SIDEBAR_EDITS = [
  ['bg-background border-r border-border/40 flex flex-col', 'bg-sidebar-background border-r border-sidebar-border/60 flex flex-col', '根容器底+右分隔线'],
  ['pt-[max(env(safe-area-inset-top,0px),0px)] border-b border-border/40', 'pt-[max(env(safe-area-inset-top,0px),0px)] border-b border-sidebar-border/40', '顶部分隔线'],
  ['px-3 py-2 border-b border-border/40', 'px-3 py-2 border-b border-sidebar-border/40', '工作区切换器分隔线'],
  ['pb-[max(env(safe-area-inset-bottom,0px),0.625rem)] border-t border-border/40', 'pb-[max(env(safe-area-inset-bottom,0px),0.625rem)] border-t border-sidebar-border/40', '底部分隔线'],
  ['truncate text-sm font-bold leading-tight tracking-tight text-foreground', 'truncate text-sm font-bold leading-tight tracking-tight text-sidebar-foreground', '品牌标题色(替换全部 2 处)'],
];
// 品牌标题有两处（h1/span），用 replaceAll
for (const f of ['apps/web-overlay/src/components/sidebar.tsx', 'apps/web/src/components/sidebar.tsx']) {
  let src = readFileSync(f, 'utf8');
  const before = Buffer.from(src, 'utf8');
  let ok = true;
  for (const [from, to, label] of SIDEBAR_EDITS) {
    const n = src.split(from).length - 1;
    const expect = label.startsWith('品牌标题') ? 2 : 1;
    if (n !== expect) {
      log.push(`FAIL ${f} [${label}] 命中 ${n}（期望 ${expect}）`);
      ok = false;
      break;
    }
    src = src.split(from).join(to);
    log.push(`OK   ${label} ×${n}`);
  }
  if (ok) {
    const after = Buffer.from(src, 'utf8');
    writeFileSync(f, after);
    log.push(`     ${f} ${sha(before).slice(0, 12)} → ${sha(after).slice(0, 12)} (${after.length - before.length}B)`);
  }
}

// ---- 项 4：ACCENTS 补 system-blue ----
const ACC_OLD = 'const ACCENTS = ["default", "violet", "emerald", "amber", "rose", "ocean", "sky", "latte"] as const;';
const ACC_NEW =
  '// 2026-12-05 同类第四例：system-blue 有 globals 浅色块（与 sky 共用 :root 双选择器）\n' +
  '// 与深色块，但 ACCENTS 漏了它，primary 配对断言从未覆盖。补入，阈值不变（4.5:1）。\n' +
  'const ACCENTS = ["default", "violet", "emerald", "amber", "rose", "ocean", "sky", "system-blue", "latte"] as const;';
for (const f of ['apps/web-overlay/test/a11y-token-contrast.test.ts', 'apps/web/test/a11y-token-contrast.test.ts']) {
  if (existsSync(f)) apply(f, [[ACC_OLD, ACC_NEW, 'ACCENTS 补 system-blue']]);
}

console.log(log.join('\n'));
console.log('\n两树 CSS 一致:', readFileSync('apps/web-overlay/src/styles/globals.css').equals(readFileSync('apps/web/src/styles/globals.css')));
console.log('两树 TSX 一致:', readFileSync('apps/web-overlay/src/components/sidebar.tsx').equals(readFileSync('apps/web/src/components/sidebar.tsx')));
console.log('两树 TEST 一致:', readFileSync('apps/web-overlay/test/a11y-token-contrast.test.ts').equals(readFileSync('apps/web/test/a11y-token-contrast.test.ts')));
