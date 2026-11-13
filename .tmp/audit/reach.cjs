const fs = require('fs');
const path = require('path');

const SRC = 'apps/web-overlay/src';
const exts = ['.ts', '.tsx', '.js', '.jsx', '.mjs'];

function walk(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name).replace(/\\/g, '/');
    if (entry.isDirectory()) walk(p, acc);
    else if (/\.(ts|tsx|js|jsx|mjs)$/.test(entry.name)) acc.push(p);
  }
  return acc;
}

const all = walk(SRC);
const allSet = new Set(all);
const cache = new Map();

function resolve(from, spec) {
  let base;
  if (spec.startsWith('@/')) base = `${SRC}/${spec.slice(2)}`;
  else if (spec.startsWith('.')) base = path.posix.normalize(`${path.posix.dirname(from)}/${spec}`);
  else return null;
  for (const ext of ['', ...exts]) {
    const p = base + ext;
    if (allSet.has(p)) return p;
  }
  for (const ext of exts) {
    const p = `${base}/index${ext}`;
    if (allSet.has(p)) return p;
  }
  return null;
}

function importsOf(file) {
  if (cache.has(file)) return cache.get(file);
  const src = fs.readFileSync(file, 'utf8');
  const specs = new Set();
  const re = /(?:import\s+(?:[\s\S]*?)\s+from\s*|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(src))) specs.add(m[1]);
  const deps = [];
  for (const s of specs) {
    const r = resolve(file, s);
    if (r) deps.push(r);
  }
  cache.set(file, deps);
  return deps;
}

// Roots: app/ pages/layouts + instrumentation + middleware/proxy
const roots = all.filter((f) => f.startsWith(`${SRC}/app/`) && /(page|layout|route|template|loading|error|not-found|global-error)\.(ts|tsx)$/.test(f));
roots.push(`${SRC}/instrumentation.ts`, `${SRC}/proxy.ts`);
const seen = new Set();
const queue = [...roots.filter((r) => allSet.has(r))];
while (queue.length) {
  const f = queue.pop();
  if (seen.has(f)) continue;
  seen.add(f);
  for (const d of importsOf(f)) if (!seen.has(d)) queue.push(d);
}

const dead = all.filter((f) => !seen.has(f) && !/\.test\./.test(f) && !f.includes('/test/'));
const deadLib = dead.filter((f) => f.includes('/lib/'));
const deadComp = dead.filter((f) => f.includes('/components/'));
console.log('total src files', all.length, 'reachable', seen.size, 'unreachable', dead.length);
console.log('unreachable lib', deadLib.length);
console.log(deadLib.map((u) => u.replace(`${SRC}/lib/`, '')).join('\n'));
console.log('\nunreachable components', deadComp.length);
console.log(deadComp.map((u) => u.replace(`${SRC}/components/`, '')).join('\n'));
