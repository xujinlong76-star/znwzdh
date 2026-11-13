const fs = require('fs');
const path = require('path');

const root = 'apps/web-overlay/src';
function walk(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, acc);
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) acc.push(p.replace(/\\/g, '/'));
  }
  return acc;
}

const files = walk(root);
const contents = new Map(files.map((f) => [f, fs.readFileSync(f, 'utf8')]));
const targets = files.filter((f) => f.includes('/lib/'));
const unused = [];
for (const t of targets) {
  const base = path.basename(t).replace(/\.(ts|tsx)$/, '');
  let used = 0;
  for (const [f, c] of contents) {
    if (f === t) continue;
    if (c.includes(`/${base}'`) || c.includes(`/${base}"`)) { used++; break; }
  }
  if (!used) unused.push(t);
}
console.log('lib files', targets.length, 'unreferenced', unused.length);
console.log(unused.map((u) => u.replace('apps/web-overlay/src/lib/', '')).join('\n'));
