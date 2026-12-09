
import { openDb, Repository } from './packages/store/src/index.ts';
const db = await openDb({ dialect: 'sqlite', sqlitePath: './data/navhub.db' });
const repo = new Repository(db);
const rows = await repo.raw("SELECT key, length(value) len, updated_at FROM system_states WHERE key LIKE 'scenes%'");
console.log('场景快照:');
for (const r of rows) console.log('  key=' + r.key + ' len=' + r.len + ' updated=' + r.updated_at);
if (!rows.length) console.log('  (无场景快照，所以每次冷启动都要重算)');
process.exit(0);
