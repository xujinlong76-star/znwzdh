import { readFileSync } from 'node:fs';
const p = 'apps/web-overlay/test/a11y-token-contrast.test.ts';
const s = readFileSync(p, 'utf8');
const probe = ', "system-blue", "latte"] as const';
console.log('检测串 indexOf:', s.indexOf(probe));
const m = s.match(/const ACCENTS = \[[^\]]*\]/);
console.log('ACCENTS 实际:', m ? m[0] : 'NOT FOUND');
// 统计行数核对
console.log('system-blue 出现次数:', s.split('system-blue').length - 1);
