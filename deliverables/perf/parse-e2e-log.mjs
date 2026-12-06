// Parse Playwright list-reporter logs into verdicts about where wall time goes.
// usage: node parse-e2e-log.mjs <logA> [logB]
//   logA = baseline (dev), logB = candidate (prod); B 存在时额外做同实例配对比较。
// 只依赖日志里的 "(12.3s)" 时长与 ok/x 状态，不改动仓库任何文件。
import { readFileSync } from 'node:fs';

const LINE =
  /^\s*(ok|x|✘|✓|-)\s+\d+\s+\[([^\]]+)\]\s+›\s+([^\s›]+):\d+:\d+\s+›\s+(.*?)\s+\((\d+(?:\.\d+)?)(ms|s|m)\)\s*$/u;

const dur = (v, u) => (u === 'ms' ? Number(v) / 1000 : u === 'm' ? Number(v) * 60 : Number(v));

function analyze(path) {
  const raw = readFileSync(path, 'utf8');
  const rows = [];
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(LINE);
    if (!m) continue;
    const [, status, proj, spec, title, d, u] = m;
    rows.push({
      status,
      proj,
      spec: spec.replace(/\\/g, '/').replace(/^e2e\//, ''),
      title: title.replace(/ \(retry #\d+\)/, ''),
      retry: /\(retry #\d+\)/.test(title),
      dur: dur(d, u),
    });
  }
  const run = raw.match(/Running (\d+) tests? using (\d+) worker/);
  const score = raw.match(/(\d+) passed/);
  const failed = raw.match(/(\d+) failed/);

  let passFirst = 0, passRetry = 0, fail = 0;
  const bySpec = new Map();
  for (const r of rows) {
    if (r.status === 'ok') r.retry ? (passRetry += r.dur) : (passFirst += r.dur);
    else fail += r.dur;
    const cur = bySpec.get(r.spec) || { time: 0, attempts: 0, fails: 0, cases: new Set() };
    cur.time += r.dur; cur.attempts++;
    if (r.status !== 'ok') cur.fails++;
    cur.cases.add(r.title);
    bySpec.set(r.spec, cur);
  }

  // 以「项目 + spec + 用例」为单位判定：一次都没绿 = 必红（确定性红，不是 flaky）
  const inst = new Map();
  for (const r of rows) {
    const k = `${r.proj}|${r.spec}|${r.title}`;
    const cur = inst.get(k) || { status: 'ok', attempts: 0, time: 0 };
    if (r.status !== 'ok') cur.status = 'red';
    cur.attempts++; cur.time += r.dur;
    inst.set(k, cur);
  }
  const reds = [...inst.entries()].filter(([, v]) => v.status === 'red');

  return {
    path, running: run && Number(run[1]), workers: run && Number(run[2]),
    passed: score && Number(score[1]), failed: failed && Number(failed[1]),
    rows, bySpec, passFirst, passRetry, fail, reds,
    testTime: passFirst + passRetry + fail,
  };
}

const A = analyze(process.argv[2]);
const B = process.argv[3] ? analyze(process.argv[3]) : null;

for (const a of [A, B].filter(Boolean)) {
  console.log(`\n=== ${a.path.split('\\').pop()} ===`);
  if (a.rows.length === 0) {
    console.log('  no per-test lines -> 本轮没有真正跑起作用例，不能作为测量样本');
    continue;
  }
  console.log(
    `running=${a.running} workers=${a.workers} passed=${a.passed} failed=${a.failed} ` +
      `testTime=${a.testTime.toFixed(0)}s  [first-try green=${a.passFirst.toFixed(0)}s  retry-green=${a.passRetry.toFixed(0)}s  red=${a.fail.toFixed(0)}s]`,
  );
  for (const [spec, v] of [...a.bySpec].sort((x, y) => y[1].time - x[1].time)) {
    console.log(
      `  ${spec.padEnd(40)} instances=${String(v.cases.size).padStart(2)} attempts=${String(v.attempts).padStart(3)} red-attempts=${String(v.fails).padStart(2)} time=${v.time.toFixed(0).padStart(5)}s`,
    );
  }
  const redTime = a.reds.reduce((s, [, v]) => s + v.time, 0);
  const redAttempts = a.reds.reduce((s, [, v]) => s + v.attempts, 0);
  console.log(
    `  deterministic reds: ${a.reds.length} instances / ${redAttempts} attempts / ${redTime.toFixed(0)}s ` +
      `(${((redTime / a.testTime) * 100).toFixed(0)}% of test time, avg ${(redTime / Math.max(redAttempts, 1)).toFixed(1)}s per attempt)`,
  );
  for (const [k, v] of a.reds) {
    console.log(`    [${v.attempts}x ${(v.time / v.attempts).toFixed(1)}s] ${k}`);
  }
}

if (B) {
  const keyOf = (r) => `${r.proj}|${r.spec}|${r.title}`;
  const mapA = new Map(A.rows.filter((r) => !r.retry).map((r) => [keyOf(r), r]));
  const pairs = B.rows
    .filter((r) => !r.retry && r.status === 'ok')
    .map((r) => ({ k: keyOf(r), a: mapA.get(keyOf(r)), b: r }))
    .filter((p) => p.a && p.a.status === 'ok');
  const sumA = pairs.reduce((s, p) => s + p.a.dur, 0);
  const sumB = pairs.reduce((s, p) => s + p.b.dur, 0);
  console.log(`\n=== paired first-attempt green instances: n=${pairs.length} ===`);
  console.log(
    `A=${sumA.toFixed(0)}s  B=${sumB.toFixed(0)}s  delta=${(sumB - sumA).toFixed(1)}s (${(((sumB - sumA) / Math.max(sumA, 1)) * 100).toFixed(1)}%)`,
  );
  const byProj = new Map();
  for (const p of pairs) {
    const c = byProj.get(p.b.proj) || { n: 0, a: 0, b: 0 };
    c.n++; c.a += p.a.dur; c.b += p.b.dur;
    byProj.set(p.b.proj, c);
  }
  for (const [proj, c] of byProj) {
    console.log(`  ${proj.padEnd(18)} n=${String(c.n).padStart(2)} A=${c.a.toFixed(0)}s B=${c.b.toFixed(0)}s delta=${(c.b - c.a).toFixed(1)}s`);
  }
}
