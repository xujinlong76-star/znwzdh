import { openDb, Repository } from './packages/store/src/index.ts';
const db = await openDb({ dialect: 'sqlite', sqlitePath: './data/navhub.db' });
const repo = new Repository(db);
const t0 = Date.now();
const snap = await repo.getSystemState('scenes.summaries.v1');
const t1 = Date.now();
console.log('getSystemState 耗时: ' + (t1 - t0) + 'ms');
console.log('快照有值: ' + (snap != null));
if (snap) {
  console.log('version: ' + snap.version);
  console.log('scenes 长度: ' + (snap.scenes ? snap.scenes.length : 'n/a'));
  if (snap.scenes && snap.scenes[0]) {
    const s = snap.scenes[0];
    console.log('首条: id=' + s.id + ' siteCount=' + s.siteCount + ' stepLabels=' + (Array.isArray(s.stepLabels) ? s.stepLabels.length : 'n/a'));
  }
}
process.exit(0);