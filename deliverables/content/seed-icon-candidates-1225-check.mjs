#!/usr/bin/env node
/** W1044 核验：153 条种子缺 icon 逐条覆盖、126 条与 DB icon_key 逐字一致且本地文件存在、27 条如实标待补齐不编造。纯 Node + node:sqlite readOnly。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const dir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(dir, '../..');
const navPath = path.join(root, 'apps/web-overlay/src/navsphere/content/navigation.json');
const dbPath = process.env.NAVHUB_DB || [path.join(root, 'data/navhub.db'), path.resolve(root, '../源码镜像/data/navhub.db')].find(p => fs.existsSync(p));
if (!dbPath || !fs.existsSync(navPath)) { console.error('SOURCE_NOT_FOUND'); process.exit(2); }
const nav = JSON.parse(fs.readFileSync(navPath, 'utf8'));
const seed = [];
for (const r of nav.navigationItems || []) for (const sc of r.subCategories || []) for (const it of sc.items || []) seed.push({ ...it, _root: r.id, _sub: sc.id });
const missing = seed.filter(x => typeof x.icon !== 'string' || x.icon.trim() === '');
const db = new DatabaseSync(dbPath, { readOnly: true });
const byId = new Map(db.prepare('select id,title,url,url_key,icon_key,deleted_at from sites').all().map(s => [s.id, s]));
const ov = path.join(root, 'apps/web-overlay/public'), wb = path.join(root, 'apps/web/public');

const data = JSON.parse(fs.readFileSync(path.join(dir, 'seed-icon-candidates-1225.json'), 'utf8'));
const items = data.items || [];
let fail = 0;
console.log('DB=' + dbPath + ' SEED_TOTAL=' + seed.length + ' MISSING=' + missing.length + ' NO_FIELD=' + seed.filter(x => x.icon === undefined).length + ' EMPTY=' + seed.filter(x => x.icon === '').length);
if (missing.length !== 153) { console.log('MISSING_BASELINE_FAIL=' + missing.length); fail++; }
if (items.length !== 153) { console.log('COUNT_FAIL=' + items.length); fail++; }
const seen = new Set();
let withKey = 0, noKey = 0;
for (const it of items) {
  const src = missing.find(m => m.id === it.seedId);
  const s = byId.get(it.seedId) || byId.get(it.hubId);
  const expectKey = (s && s.icon_key && s.icon_key.trim()) ? s.icon_key : null;
  const coverOk = !!src && src.title === it.title && src.href === it.href && it.iconField === (src.icon === undefined ? 'missing_field' : 'empty_string') && !seen.has(it.seedId);
  seen.add(it.seedId);
  let keyOk, fileOk = true, statusOk;
  if (expectKey) {
    withKey++;
    keyOk = it.candidateIconKey === expectKey && it.source === 'data/navhub.db sites.icon_key' && it.dbSiteId === s.id;
    statusOk = it.status === 'DB 已有 icon_key，可回填';
    if (expectKey.startsWith('/brand-icons/')) {
      const rel = expectKey.replace(/^\/+/, '');
      fileOk = fs.existsSync(path.join(ov, rel)) || fs.existsSync(path.join(wb, rel));
    }
  } else {
    noKey++;
    keyOk = it.candidateIconKey === null && it.source === null;
    statusOk = it.status === 'DB 无 icon_key，待图标补齐';
  }
  const ok = coverOk && keyOk && fileOk && statusOk;
  if (!ok) fail++;
  console.log(`${it.rank} ${it.seedId} ${it.title} ${expectKey ? 'DB_KEY=' + expectKey : 'NO_DB_KEY'} coverOk=${coverOk} keyOk=${keyOk} fileOk=${fileOk} statusOk=${statusOk} ${ok ? 'PASS' : 'FAIL'}`);
}
if (seen.size !== 153) { console.log('COVERAGE_FAIL=' + seen.size); fail++; }
if (withKey !== 126 || noKey !== 27) { console.log('SPLIT_FAIL=' + withKey + '/' + noKey); fail++; }
console.log('WITH_DB_KEY=' + withKey + ' NO_DB_KEY=' + noKey + ' TOTAL=' + items.length + ' FAIL=' + fail);
db.close();
process.exit(fail === 0 ? 0 : 1);