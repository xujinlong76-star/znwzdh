#!/usr/bin/env node
/** W900 文案数据稿自检：字数、禁词、22 条 ID/标签/URL/分组与 ecosystem-batch1.ts 对齐。纯 Node，无依赖。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(dir, '../..');
const data = JSON.parse(fs.readFileSync(path.join(dir, 'sublink-copy-batch1-1225.json'), 'utf8'));
const src = fs.readFileSync(path.join(root, 'packages/core/src/ecosystem-batch1.ts'), 'utf8');

const expect = { BAIDU_SUB_LINKS: 13, TAOBAO_SUB_LINKS: 6, TMALL_SUB_LINKS: 3 };
const ban = /最好|最佳|最强|必备|第一|排名|评分|顶级|唯一|最大|首选|绝对|权威|领先/;
let total = 0, fail = 0;
for (const [key, want] of Object.entries(expect)) {
  const arr = data[key] || [];
  console.log(`${key} count=${arr.length} expect=${want}`);
  if (arr.length !== want) fail++;
  for (const r of arr) {
    total++;
    const dl = [...r.description].length, ul = [...r.usage].length;
    const hitBan = ban.test(r.description) || ban.test(r.usage);
    const inSrc = src.includes(`id: "${r.id}", label: "${r.label}", urlTemplate: "${r.urlTemplate}", group: "${r.group}", description: "${r.description}"`);
    const ok = dl <= 30 && ul >= 60 && ul <= 120 && !hitBan && inSrc;
    if (!ok) fail++;
    console.log(`${r.id} desc=${dl} usage=${ul} ban=${hitBan} srcMatch=${inSrc} ${ok ? 'PASS' : 'FAIL'}`);
  }
}
console.log(`TOTAL=${total} FAIL=${fail}`);
process.exit(fail === 0 && total === 22 ? 0 : 1);