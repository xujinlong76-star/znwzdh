#!/usr/bin/env node
/** W1013 核验：无标签 Top30 候选标签映射数据稿，校验 30 条/无重复站/标签全命中既有受控词表/1-3 标签/每条附理由/确为无标签站。纯 Node + node:sqlite readOnly。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const dir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(dir, '../..');
const dbPath = process.env.NAVHUB_DB || [path.join(root, 'data/navhub.db'), path.resolve(root, '../源码镜像/data/navhub.db')].find(p => fs.existsSync(p));
if (!dbPath) { console.error('DB_NOT_FOUND'); process.exit(2); }
const db = new DatabaseSync(dbPath, { readOnly: true });
const tags = new Set(db.prepare('select name from tags').all().map(r => r.name));
const noTagRows = db.prepare('select s.id,s.title,s.url,s.category_id,s.featured,s.popularity_score from sites s where s.deleted_at is null and not exists(select 1 from site_tags st where st.site_id=s.id) order by s.featured desc, s.popularity_score desc, s.visit_count desc limit 30').all();
const noTagById = new Map(noTagRows.map(r => [r.id, r]));
const noTagTotal = db.prepare('select count(*) n from sites s where s.deleted_at is null and not exists(select 1 from site_tags st where st.site_id=s.id)').get().n;

const data = JSON.parse(fs.readFileSync(path.join(dir, 'tag-gap-candidates-top30-1225.json'), 'utf8'));
const items = data.items || [];
let fail = 0;
console.log('DB=' + dbPath + ' VOCAB=' + tags.size + ' NO_TAG_TOTAL=' + noTagTotal + ' TOP30=' + noTagRows.length);
if (items.length !== 30) { console.log('COUNT_FAIL=' + items.length); fail++; }
const seen = new Set();
for (const it of items) {
  const src = noTagById.get(it.siteId);
  const tagOk = Array.isArray(it.candidateTags) && it.candidateTags.length >= 1 && it.candidateTags.length <= 3 && new Set(it.candidateTags).size === it.candidateTags.length && it.candidateTags.every(t => tags.has(t));
  const reasonOk = typeof it.reason === 'string' && it.reason.trim().length >= 10;
  const srcOk = !!src && src.title === it.title && src.url === it.url && src.category_id === it.category_id;
  const dupOk = !seen.has(it.siteId);
  const ok = tagOk && reasonOk && srcOk && dupOk;
  if (!ok) fail++;
  seen.add(it.siteId);
  console.log(`${it.rank} ${it.siteId} ${it.title} tags=${it.candidateTags.join('/')} tagOk=${tagOk} reasonOk=${reasonOk} srcOk=${srcOk} dupOk=${dupOk} ${ok ? 'PASS' : 'FAIL'}`);
}
if (seen.size !== 30) { console.log('UNIQUE_FAIL=' + seen.size); fail++; }
console.log('TOTAL=' + items.length + ' FAIL=' + fail);
db.close();
process.exit(fail === 0 && items.length === 30 ? 0 : 1);