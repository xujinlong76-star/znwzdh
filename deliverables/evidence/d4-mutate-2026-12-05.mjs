// D4 守卫反向证明（自包含，单次脚本内：变异→跑→还原）
// 变异方式：在目标文件末尾追加一个导出常量，其 className 里含裸 bg-white（无 dark:）。
// 这精确模拟「有人新写了一个没配 dark: 的显式浅色类」这个要被守卫拦下的场景。
// 纪律：改前记 sha、finally 必还原、还原后复验 sha 一致。
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const VICTIM = 'apps/web-overlay/src/components/site-favicon.tsx';
const MIRROR = 'apps/web/src/components/site-favicon.tsx';
const INJECT = '\n// MUTATION PROBE (auto-restored)\nexport const __D4_MUTATION_PROBE__ = "bg-white rounded";\n';
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');

const before = { v: sha(VICTIM), m: sha(MIRROR) };
console.log('BEFORE overlay', before.v);
console.log('BEFORE mirror ', before.m);

let mutated = false;
try {
  for (const p of [VICTIM, MIRROR]) {
    const s = readFileSync(p, 'utf8');
    if (s.includes('__D4_MUTATION_PROBE__')) throw new Error('已有探针残留，中止');
    writeFileSync(p, s + INJECT, 'utf8');
  }
  mutated = true;
  console.log('MUTATED overlay', sha(VICTIM));

  const r = spawnSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    ['vitest', 'run', 'apps/web/test/dark-explicit-light-whitelist.test.ts'],
    { encoding: 'utf8', shell: true, timeout: 240000 },
  );
  const out = (r.stdout || '') + (r.stderr || '');
  const tail = out
    .split(/\r?\n/)
    .filter((l) => /Tests |Test Files|没有 dark: 配对|site-favicon/.test(l))
    .slice(0, 12)
    .join('\n');
  console.log('--- MUT TEST EXIT:', r.status);
  console.log(tail || out.slice(-900));
  console.log('MUT_RED =', r.status !== 0);
} finally {
  if (mutated) {
    for (const p of [VICTIM, MIRROR]) {
      const s = readFileSync(p, 'utf8');
      writeFileSync(p, s.replace(INJECT, ''), 'utf8');
    }
    const after = { v: sha(VICTIM), m: sha(MIRROR) };
    console.log('RESTORED overlay', after.v);
    console.log('RESTORED mirror ', after.m);
    console.log('RESTORE_OK =', after.v === before.v && after.m === before.m);
  }
}
