// 在新基补齐项 4：ACCENTS 补 system-blue（overlay + 镜像两树）
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';

const OLD = 'const ACCENTS = ["default", "violet", "emerald", "amber", "rose", "ocean", "sky", "latte"] as const;';
const NEW =
  '// 2026-12-05 同类第四例：system-blue 有 globals 浅色块（与 sky 共用 :root 双选择器）\n' +
  '// 与深色块，但 ACCENTS 漏了它，primary 配对断言从未覆盖。补入，阈值不变（4.5:1）。\n' +
  'const ACCENTS = ["default", "violet", "emerald", "amber", "rose", "ocean", "sky", "system-blue", "latte"] as const;';

const sha = (b) => createHash('sha256').update(b).digest('hex');
for (const p of ['apps/web-overlay/test/a11y-token-contrast.test.ts', 'apps/web/test/a11y-token-contrast.test.ts']) {
  if (!existsSync(p)) { console.log('SKIP', p, '(不存在)'); continue; }
  const before = readFileSync(p);
  const src = before.toString('utf8');
  if (src.includes('"system-blue", "latte"] as const')) { console.log('ALREADY', p); continue; }
  const n = src.split(OLD).length - 1;
  if (n !== 1) { console.log('FAIL', p, '命中', n); process.exitCode = 2; continue; }
  const after = Buffer.from(src.replace(OLD, NEW), 'utf8');
  writeFileSync(p, after);
  console.log('OK', p, sha(before).slice(0, 12), '→', sha(after).slice(0, 12), `+${after.length - before.length}B`);
}
