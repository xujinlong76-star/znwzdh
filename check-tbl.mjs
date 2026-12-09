
import { openDb, Repository } from './packages/store/src/index.ts';
const db = await openDb({ dialect: 'sqlite', sqlitePath: './data/navhub.db' });
const repo = new Repository(db);
const tables = await repo.raw("SELECT name FROM sqlite_master WHERE type='table' AND (name LIKE '%system%' OR name LIKE '%state%')");
console.log('相关表: ' + JSON.stringify(tables.map(t => t.name)));
for (const t of tables) {
  const n = await repo.raw('SELECT COUNT(*) c FROM "' + t.name + '"');
  console.log('  ' + t.name + ': ' + n[0].c + ' 行');
  const cols = await repo.raw('PRAGMA table_info("' + t.name + '")');
  console.log('    列: ' + cols.map(c => c.name).join(', '));
}
process.exit(0);
