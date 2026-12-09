
import { openDb, Repository } from './packages/store/src/index.ts';
import { resolveSceneSummaries } from './apps/api/src/scene-resolve.ts';

const db = await openDb({ dialect: 'sqlite', sqlitePath: './data/navhub.db' });
const repo = new Repository(db);
const ctx = { repo, search: null, embedding: null };

const t0 = Date.now();
const r = await resolveSceneSummaries(ctx);
const t1 = Date.now();
console.log('resolveSceneSummaries 耗时: ' + (t1 - t0) + 'ms');
console.log('场景数: ' + r.scenes.length + ' · retrievalFailed: ' + r.retrievalFailed);
console.log('首条: ' + r.scenes[0].id + ' siteCount=' + r.scenes[0].siteCount);
process.exit(0);
