// 项 4 反向证明（MUT）：把 globals.css 里 system-blue 的 --primary 改成极浅值，
// 若新断言真的覆盖 system-blue，测试必须转红。
// 纪律：变异只改副本，不动主工作区已跟踪文件。
// 做法：备份 globals.css → 改 → 跑测试 → 还原 → 核 sha256 完全一致。
import { readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const TARGET = 'apps/web-overlay/src/styles/globals.css';
const MIRROR = 'apps/web/src/styles/globals.css';
const BAK = TARGET + '.MUTBAK';

const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');

copyFileSync(TARGET, BAK);
copyFileSync(MIRROR, MIRROR + '.MUTBAK');
console.log('BEFORE  overlay', sha(TARGET));
console.log('BEFORE  mirror ', sha(MIRROR));
console.log('BAK     overlay', sha(BAK));

const mode = process.argv[2] || 'mutate';

if (mode === 'mutate') {
  const src = readFileSync(TARGET, 'utf8');
  // 仅命中 system-blue 块里的 --primary: 212 95% 45%（该值同时被 sky 用，
  // 所以用选择器定位后做局部替换，避免误伤 sky 块）
  const marker = ':root[data-accent="system-blue"], [data-accent="system-blue"] {';
  const i = src.indexOf(marker);
  if (i < 0) throw new Error('找不到 system-blue 块');
  const seg = src.slice(i, i + 400);
  const mutatedSeg = seg.replace('--primary: 212 95% 45%;', '--primary: 212 95% 92%;');
  if (mutatedSeg === seg) throw new Error('system-blue 块内未找到 --primary: 212 95% 45%');
  const next = src.slice(0, i) + mutatedSeg + src.slice(i + 400);
  writeFileSync(TARGET, next, 'utf8');
  writeFileSync(MIRROR, next, 'utf8');
  console.log('MUTATED --primary 212 95% 45% → 212 95% 92% (system-blue 块)');
  console.log('AFTER   overlay', sha(TARGET));
  console.log('AFTER   mirror ', sha(MIRROR));
} else {
  writeFileSync(TARGET, readFileSync(BAK));
  writeFileSync(MIRROR, readFileSync(MIRROR + '.MUTBAK'));
  console.log('RESTORED overlay', sha(TARGET));
  console.log('RESTORED mirror ', sha(MIRROR));
  console.log('与 BAK 一致:', sha(TARGET) === sha(BAK));
}
