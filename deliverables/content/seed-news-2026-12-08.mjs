
import { openDb, Repository, insertDerivedNewsItem, listNewsItems } from '../../packages/store/src/index.ts';
import { readFileSync } from 'node:fs';

const DRY = process.argv.includes('--dry-run');
const batch = JSON.parse(readFileSync('./deliverables/content/news-pilot-batch2-2026-12-08.json', 'utf8'));

const db = await openDb({ dialect: 'sqlite', sqlitePath: './data/navhub.db' });
const repo = new Repository(db);
const before = await repo.raw('SELECT COUNT(*) as n FROM news_items');
console.log('入库前 news_items: ' + before[0].n + ' 行');
console.log('待入库: ' + batch.length + ' 条 · 模式: ' + (DRY ? 'DRY-RUN' : '真实写入'));

let ok = 0, skip = 0, fail = 0;
const errors = [];
for (const item of batch) {
  try {
    if (DRY) {
      if (!item.id || !item.title) throw new Error('缺 id 或 title');
      ok++;
      continue;
    }
    await insertDerivedNewsItem(repo, {
      id: item.id,
      title: item.title,
      summary: item.summary || '',
      sourceUrl: item.sourceUrl || null,
      publishedAt: item.publishedAt || Date.now(),
      tags: item.tags || [],
      siteIds: item.siteIds || [],
      derivedFrom: item.srcId || 'content-pilot-2026-12-08',
    });
    ok++;
  } catch (e) {
    const msg = String(e.message || e);
    if (/UNIQUE|already exists|PRIMARY/i.test(msg)) skip++;
    else { fail++; errors.push(item.id + ': ' + msg.slice(0, 90)); }
  }
}
const after = await repo.raw('SELECT COUNT(*) as n FROM news_items');
console.log('\n结果: 成功 ' + ok + ' · 跳过 ' + skip + ' · 失败 ' + fail);
if (errors.length) console.log('错误:\n' + errors.slice(0, 8).join('\n'));
console.log('入库后 news_items: ' + after[0].n + ' 行');
const rows = await repo.raw('SELECT id, status, title FROM news_items ORDER BY published_at DESC LIMIT 5');
console.log('\nGET 前 5 条:');
for (const n of rows) console.log('  [' + n.status + '] ' + String(n.title).slice(0, 50));
process.exit(0);
