// Performance benchmark for 4 API endpoints — 5 iterations each, P50/P95.
// Uses raw node:http to avoid client-stack overhead influencing timings.
// Usage: node deliverables/security/perf-bench-2026-12-08.mjs
const http = require('node:http');

const BASE = 'http://127.0.0.1:8787';
const TARGETS = [
  { name: '/api/categories', path: '/api/categories' },
  { name: '/api/sites',      path: '/api/sites' },
  { name: '/api/tags',       path: '/api/tags' },
  { name: '/api/search',     path: '/api/search' },
];
const N = 5;

function timeOnce(path) {
  return new Promise((resolve, reject) => {
    const url = new URL(BASE + path);
    const t0 = process.hrtime.bigint();
    const req = http.request({
      hostname: url.hostname, port: url.port,
      path: url.pathname + url.search, method: 'GET',
      headers: { 'accept': 'application/json' },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const ms = Number(process.hrtime.bigint() - t0) / 1e6;
        resolve({ status: res.statusCode, ms: Math.round(ms), bytes: Buffer.concat(chunks).length });
      });
    });
    req.on('error', reject);
    req.setTimeout(60000, () => req.destroy(new Error('timeout')));
    req.end();
  });
}

function pct(sorted, p) {
  if (sorted.length === 0) return NaN;
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(sorted.length - 1, idx))];
}

(async () => {
  for (const t of TARGETS) {
    const times = [];
    for (let i = 0; i < N; i++) {
      try {
        const r = await timeOnce(t.path);
        times.push({ ms: r.ms, status: r.status, bytes: r.bytes });
        console.log(`[${t.name}] iter${i + 1} status=${r.status} ${r.ms}ms ${r.bytes}B`);
      } catch (e) {
        console.log(`[${t.name}] iter${i + 1} ERROR ${e.message}`);
        times.push({ ms: NaN, status: 'ERR', bytes: 0 });
      }
    }
    const valid = times.filter((x) => !isNaN(x.ms)).map((x) => x.ms).sort((a, b) => a - b);
    const p50 = pct(valid, 50);
    const p95 = pct(valid, 95);
    const p90 = pct(valid, 90);
    console.log(`[${t.name}] P50=${p50}ms P90=${p90}ms P95=${p95}ms min=${valid[0]} max=${valid[valid.length - 1]} (n=${valid.length})`);
  }
})();
