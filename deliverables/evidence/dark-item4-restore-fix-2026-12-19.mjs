// 精确还原：把变异行按 HEAD 原文改回，不整文件 checkout（避免覆盖他人改动）
// HEAD 原文：--primary: 212 95% 45%; /* L 48→45：pill 4.28→4.80:1 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';

const TARGET = 'apps/web-overlay/src/styles/globals.css';
const MIRROR = 'apps/web/src/styles/globals.css';
const MUTATED = '--primary: 212 95% 92%;';
const RESTORED = '--primary: 212 95% 45%;';

const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
console.log('还原前 overlay', sha(TARGET));

for (const p of [TARGET, MIRROR]) {
  const src = readFileSync(p, 'utf8');
  const n = src.split(MUTATED).length - 1;
  if (n !== 1) {
    console.error(`${p}: 变异行命中 ${n} 处（期望 1），跳过`);
    process.exitCode = 2;
    continue;
  }
  writeFileSync(p, src.replace(MUTATED, RESTORED), 'utf8');
  console.log(`还原后 ${p}`, sha(p));
}

// 与 HEAD 原文逐字节比对
const head = execSync('git show HEAD:apps/web-overlay/src/styles/globals.css', {
  encoding: 'buffer',
  maxBuffer: 64 * 1024 * 1024,
});
const work = readFileSync(TARGET);
console.log('工作区 == HEAD:', head.equals(work));
console.log('overlay == mirror:', readFileSync(TARGET).equals(readFileSync(MIRROR)));
