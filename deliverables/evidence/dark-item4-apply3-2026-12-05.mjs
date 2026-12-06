import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const p = 'apps/web-overlay/test/a11y-token-contrast.test.ts';
const m = 'apps/web/test/a11y-token-contrast.test.ts';
const sha = (b) => createHash('sha256').update(b).digest('hex');

// 精确定位：换行分隔的整行 ACCENTS 声明（不碰 LINK_ACCENTS）
const OLD_LINE = 'const ACCENTS = ["default", "violet", "emerald", "amber", "rose", "ocean", "sky", "latte"] as const;';
const NEW_LINES = [
  '// 2026-12-05 同类第四例：system-blue 有 globals 浅色块（与 sky 共用 :root 双选择器）',
  '// 与深色块，但 ACCENTS 漏了它，primary 配对断言从未覆盖。补入，阈值不变（4.5:1）。',
  'const ACCENTS = ["default", "violet", "emerald", "amber", "rose", "ocean", "sky", "system-blue", "latte"] as const;',
];

for (const f of [p, m]) {
  const before = readFileSync(f);
  const lines = before.toString('utf8').split('\n');
  const idx = lines.findIndex((l) => l.trim() === OLD_LINE);
  if (idx < 0) {
    console.log('找不到整行 ACCENTS 声明:', f);
    process.exitCode = 2;
    continue;
  }
  lines.splice(idx, 1, ...NEW_LINES);
  const after = Buffer.from(lines.join('\n'), 'utf8');
  writeFileSync(f, after);
  console.log('OK', f, sha(before).slice(0, 12), '→', sha(after).slice(0, 12), `+${after.length - before.length}B`);
}

// 复核
const s = readFileSync(p, 'utf8');
const acc = s.match(/const ACCENTS = \[[^\]]*\]/);
console.log('\n改后 ACCENTS:', acc ? acc[0] : 'NOT FOUND');
console.log('两树一致:', readFileSync(p).equals(readFileSync(m)));
