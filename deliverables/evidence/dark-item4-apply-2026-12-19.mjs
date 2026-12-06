// 项 4 落地：在两棵树（overlay + web 镜像）同批把 system-blue 补进 ACCENTS
// 改法：仅替换第 129 行数组字面量，并补一行理由注释（照 126-128 的 F4 注释同型）。
// 使用逐字节替换，不做整文件重写，避免误伤他人行。
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const OLD =
  'const ACCENTS = ["default", "violet", "emerald", "amber", "rose", "ocean", "sky", "latte"] as const;';
const NOTE =
  '// 2026-12-05 同类第四例：system-blue 有 globals 浅色块（L893，与 sky 共用 :root 双选择器）\n' +
  '// 与深色块（L931），但 ACCENTS 漏了它，primary 配对断言从未覆盖。补入，阈值不变（4.5:1）。\n';
const NEW =
  NOTE +
  'const ACCENTS = ["default", "violet", "emerald", "amber", "rose", "ocean", "sky", "system-blue", "latte"] as const;';

const TARGETS = [
  'apps/web-overlay/test/a11y-token-contrast.test.ts',
  'apps/web/test/a11y-token-contrast.test.ts',
];

for (const p of TARGETS) {
  const before = readFileSync(p);
  const sha0 = createHash('sha256').update(before).digest('hex');
  const src = before.toString('utf8');
  const hits = src.split(OLD).length - 1;
  if (hits !== 1) {
    console.error(`${p}: 期望唯一命中，实际 ${hits} 处，放弃`);
    process.exitCode = 2;
    continue;
  }
  const next = src.replace(OLD, NEW);
  const after = Buffer.from(next, 'utf8');
  writeFileSync(p, after);
  const sha1 = createHash('sha256').update(after).digest('hex');
  console.log(`${p}\n  before ${before.length}B ${sha0}\n  after  ${after.length}B ${sha1}\n  delta  +${after.length - before.length}B`);
}

// 两树一致性
const a = readFileSync(TARGETS[0]);
const b = readFileSync(TARGETS[1]);
console.log('两树逐字节一致:', a.equals(b));
