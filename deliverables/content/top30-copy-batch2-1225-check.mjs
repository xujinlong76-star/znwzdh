#!/usr/bin/env node
/** W924 核验：10 条站点描述数据稿，校验条数/字数/主语完整/禁词/与现有描述无完全重复。纯 Node + node:sqlite readOnly。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const dir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(dir, '../..');
const dbPath = process.env.NAVHUB_DB || [path.join(root, 'data/navhub.db'), path.resolve(root, '../源码镜像/data/navhub.db')].find(p => fs.existsSync(p));
if (!dbPath) { console.error('DB_NOT_FOUND'); process.exit(2); }
const db = new DatabaseSync(dbPath, { readOnly: true });
const q = (s, ...p) => db.prepare(s).all(...p);
const rows = q('select id,title,url,description from sites where deleted_at is null');
const byId = new Map(rows.map(r => [r.id, r]));
const existing = new Set(rows.map(r => (r.description || '').trim()).filter(Boolean));
const freq = new Map();
for (const r of rows) { const d = (r.description || '').trim(); if (d) freq.set(d, (freq.get(d) || 0) + 1); }
const dupGroups = new Set([...freq.entries()].filter(([, c]) => c >= 2).map(([d]) => d));

const data = JSON.parse(fs.readFileSync(path.join(dir, 'top30-copy-batch2-1225.json'), 'utf8'));
const items = data.items || [];
const ban = /最好|最佳|最强|必备|第一|排名|评分|顶级|唯一|最大|首选|绝对|权威|领先/;
let fail = 0;
console.log('DB=' + dbPath + ' ACTIVE=' + rows.length + ' DUP_DESC_GROUPS=' + dupGroups.size);
if (items.length !== 10) { console.log('COUNT_FAIL=' + items.length); fail++; }
for (const it of items) {
  const src = byId.get(it.siteId);
  const pl = [...it.purpose].length, dl = [...it.detail].length;
  const subjectOk = !/^是/.test(it.purpose) && !/^是/.test(it.detail);
  const banOk = !ban.test(it.purpose) && !ban.test(it.detail);
  const dupOk = !existing.has(it.purpose) && !existing.has(it.detail) && !dupGroups.has(it.purpose) && !dupGroups.has(it.detail);
  const srcOk = !!src && src.title === it.title && src.url === it.url && src.description === it.oldDescription;
  const ok = pl <= 30 && dl >= 30 && subjectOk && banOk && dupOk && srcOk;
  if (!ok) fail++;
  console.log(`${it.rank} ${it.siteId} ${it.title} purpose=${pl} detail=${dl} subjectOk=${subjectOk} banOk=${banOk} dupOk=${dupOk} srcOk=${srcOk} ${ok ? 'PASS' : 'FAIL'}`);
}
console.log('TOTAL=' + items.length + ' FAIL=' + fail);
db.close();
process.exit(fail === 0 && items.length === 10 ? 0 : 1);