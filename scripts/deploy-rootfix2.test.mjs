import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const ROOT = resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const DEPLOY_YML = readFileSync(resolve(ROOT, '.github/workflows/deploy.yml'), 'utf8');
const DEPLOY_ATOMIC_PATH = resolve(ROOT, 'scripts/ops/deploy-atomic.sh');
const DEPLOY_ATOMIC = readFileSync(DEPLOY_ATOMIC_PATH, 'utf8');
const ENTRYPOINT_SLIM = readFileSync(resolve(ROOT, 'docker/entrypoint-web-standalone.sh'), 'utf8');

const GIT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe';
const BASH = process.platform === 'win32' && existsSync(GIT_BASH) ? GIT_BASH : 'bash';
const NEW_SHA = '45f08ef312c5c1c57879274e4720afe88849afad';
const OLD_SHA = 'aa2e258700000000000000000000000000000000';
const OLD_VER = '1.5.9';
const NEW_VER = '1.6.0';

const tempDirs = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

function mkTmp(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(d);
  return d;
}

function toPosix(p) {
  return p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);
}

function setupFakeServer(dir, opts = {}) {
  const root = join(dir, 'srv');
  const binDir = join(dir, 'bin');
  const eventsLog = join(dir, 'events.log');
  mkdirSync(join(root, 'ops'), { recursive: true });
  mkdirSync(join(root, 'rollback'), { recursive: true });
  mkdirSync(join(root, 'api'), { recursive: true });
  mkdirSync(join(root, 'web/apps/web/.next'), { recursive: true });
  mkdirSync(join(root, 'nginx-cache'), { recursive: true });
  mkdirSync(binDir, { recursive: true });
  writeFileSync(eventsLog, '', 'utf8');
  writeFileSync(join(root, 'ops/.baseline-confirmed'), `${OLD_SHA}\n`, 'utf8');
  writeFileSync(join(root, 'docker-compose.yml'), 'services:\n  api:\n    ulimits:\n      core: 0\n', 'utf8');
  writeFileSync(
    join(root, 'prod.env'),
    `NAVHUB_BUILD_SHA=${opts.initialEnvSha ?? OLD_SHA}\nNAVHUB_APP_VERSION=${opts.initialEnvVer ?? OLD_VER}\nNAVHUB_VERSION=${opts.initialEnvVer ?? OLD_VER}\n`,
    'utf8',
  );
  writeFileSync(join(root, 'api/main.mjs'), opts.initialApi ?? 'OLD_API', 'utf8');
  if (opts.withApiBak !== false) {
    writeFileSync(join(root, 'api/main.mjs.bak-prev'), 'OLD_API', 'utf8');
  }
  writeFileSync(join(root, 'web/apps/web/server.js'), 'OLD_SERVER', 'utf8');
  writeFileSync(join(root, 'web/apps/web/.next/BUILD_ID'), opts.initialWeb ?? 'OLD_WEB', 'utf8');
  writeFileSync(join(root, 'nginx-cache/cached-home'), 'stale', 'utf8');

  if (opts.withWebRollbackTar !== false) {
    const rbStage = join(dir, 'rb-next-src');
    mkdirSync(rbStage, { recursive: true });
    writeFileSync(join(rbStage, 'BUILD_ID'), 'OLD_WEB', 'utf8');
    const tarRes = spawnSync('tar', ['-czf', join(root, 'rollback/next-20261224-010101.tgz'), '-C', rbStage, 'BUILD_ID'], { encoding: 'utf8' });
    expect(tarRes.status).toBe(0);
  }

  // Create new web release tarball in dir (avoid /tmp collision)
  const webTar = join(dir, 'release-45f08ef312c5.tar.gz');
  const pkgDir = join(dir, 'web-pkg');
  mkdirSync(join(pkgDir, 'apps/web/.next'), { recursive: true });
  writeFileSync(join(pkgDir, 'apps/web/server.js'), 'NEW_SERVER', 'utf8');
  writeFileSync(join(pkgDir, 'apps/web/.next/BUILD_ID'), 'NEW_WEB', 'utf8');
  const webTarRes = spawnSync('tar', ['-czf', webTar, '-C', pkgDir, 'apps'], { encoding: 'utf8' });
  expect(webTarRes.status).toBe(0);

  const apiFile = join(dir, 'api-main-45f08ef312c5.mjs');
  writeFileSync(apiFile, 'NEW_API', 'utf8');

  // Inject isolated ROOT / NGINX_CACHE / regex relax for local test temp paths (NEVER alters production script).
  const patched = DEPLOY_ATOMIC
    .replace(/^ROOT="\/www\/wwwroot\/www\.58q8\.com"$/m, `ROOT="${toPosix(root)}"`)
    .replace(/^NGINX_CACHE="\/www\/server\/nginx\/proxy_cache\/navhub"$/m, `NGINX_CACHE="${toPosix(join(root, 'nginx-cache'))}"`)
    .replace(/\^\/tmp\/release-\[0-9a-f\]\{12\}\\\.tar\\\.gz\$/g, '.*release-[0-9a-f]{12}\\.tar\\.gz$')
    .replace(/\^\/tmp\/api-main-\[0-9a-f\]\{12\}\\\.mjs\$/g, '.*api-main-[0-9a-f]{12}\\.mjs$');
  const atomicCopy = join(dir, 'deploy-atomic-isolated.sh');
  writeFileSync(atomicCopy, patched, 'utf8');

  // Stub docker / sleep / df / curl via Node script in bin/
  writeFileSync(
    join(binDir, 'docker'),
    `#!/usr/bin/env bash
printf 'docker %s\\n' "$*" >> "${toPosix(eventsLog)}"
if [[ "$1" == "compose" && "$2" == "logs" ]]; then
  echo "stub-log $*"
fi
if [[ "$1" == "compose" && "$2" == "ps" ]]; then
  echo "stub-ps ok"
fi
exit 0
`,
    'utf8',
  );
  writeFileSync(join(binDir, 'df'), '#!/usr/bin/env bash\necho "Filesystem Size Used Avail Use% Mounted"\necho "/dev/sda1 40G 10G 30G 25% /"\n', 'utf8');
  writeFileSync(join(binDir, 'sleep'), '#!/usr/bin/env bash\nexit 0\n', 'utf8');
  writeFileSync(
    join(binDir, 'curl'),
    `#!/usr/bin/env bash
node "${toPosix(join(dir, 'curl-stub.cjs'))}" "$@"
`,
    'utf8',
  );
  spawnSync('chmod', ['+x', join(binDir, 'docker'), join(binDir, 'df'), join(binDir, 'sleep'), join(binDir, 'curl')]);

  const curlStub = opts.curlStub ?? `
const fs = require('node:fs');
const args = process.argv.slice(2);
let o = null, w = '', u = '';
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '-o') o = args[++i];
  else if (args[i] === '-w') w = args[++i];
  else if (args[i] === '--max-time') i += 1;
  else if (args[i].startsWith('http')) u = args[i];
}
fs.appendFileSync(${JSON.stringify(eventsLog)}, 'curl ' + u + '\\n');
let code = 200, rc = 0, body = 'ok', redirect = '';
const env = fs.readFileSync(${JSON.stringify(join(root, 'prod.env'))}, 'utf8');
const shaMatch = env.match(/^NAVHUB_BUILD_SHA=(.+)$/m);
const sha = shaMatch ? shaMatch[1].trim() : '${OLD_SHA}';
const verMatch = env.match(/^NAVHUB_APP_VERSION=(.+)$/m);
const ver = verMatch ? verMatch[1].trim() : '${OLD_VER}';
if (u.endsWith('/api/health')) body = JSON.stringify({ ok: true, status: 'ok', build: { sha, version: ver } });
else if (u === 'http://127.0.0.1:3000/') body = '<title>58q8导航</title><span>180</span><span>1294</span>' + 'x'.repeat(520000) + '</html>';
else if (u.includes('nav-13c7322f7903')) { code = 301; redirect = 'http://127.0.0.1:3000/site/baidu'; body = ''; }
else if (u.endsWith('/sitemap.xml')) body = '<sitemapindex></sitemapindex>';
else if (u.endsWith('/robots.txt')) body = 'User-agent: *\\nSitemap: https://www.58q8.com/sitemap.xml';
else if (u.endsWith('/en')) body = '<script type="application/ld+json">{}</script>';
if (o && o !== '/dev/null' && o.toLowerCase() !== 'nul') fs.writeFileSync(o, body, 'utf8');
else if (!w && !args.includes('-o')) process.stdout.write(body);
if (w) process.stdout.write(w.replace('%{http_code}', String(code).padStart(3, '0')).replace('%{redirect_url}', redirect));
process.exit(rc);
`;
  writeFileSync(join(dir, 'curl-stub.cjs'), curlStub, 'utf8');

  const runAtomic = (args, extraEnv = {}) => {
    const wrapper = join(dir, 'run-atomic-wrap.sh');
    const qArgs = args.map((a) => `'${String(a).replace(/'/g, "'\\''")}'`).join(' ');
    writeFileSync(wrapper, `#!/usr/bin/env bash\nexport PATH="${toPosix(binDir)}:$PATH"\nexec bash "${toPosix(atomicCopy)}" ${qArgs}\n`, 'utf8');
    return spawnSync(BASH, [wrapper], {
      cwd: dir,
      encoding: 'utf8',
      timeout: process.platform === 'win32' ? 150_000 : 30_000,
      env: {
        ...process.env,
        DEPLOY_READY_TIMEOUT_SEC: '2',
        DEPLOY_API_READY_TIMEOUT_SEC: '2',
        DEPLOY_WEB_READY_TIMEOUT_SEC: '2',
        DEPLOY_LOCAL_VERIFY_TIMEOUT_SEC: '5',
        ...extraEnv,
      },
    });
  };

  return {
    root,
    webTar,
    apiFile,
    eventsLog,
    runAtomic,
    readEvents: () => readFileSync(eventsLog, 'utf8').trim().split(/\r?\n/).filter(Boolean),
  };
}

describe('deploy-rootfix2：run 51591308012 根治守卫（先红后绿）', () => {
  it('target=both 切换顺序必须先 api 重建+就绪，通过后再动 web（禁同时 --no-deps api web）', () => {
    const dir = mkTmp('rf2-order-');
    const srv = setupFakeServer(dir);
    const res = srv.runAtomic([
      '--target=both',
      `--web-tar=${toPosix(srv.webTar)}`,
      `--api-file=${toPosix(srv.apiFile)}`,
      `--version=${NEW_VER}`,
      `--sha=${NEW_SHA}`,
    ]);
    const out = `${res.stdout}${res.stderr}`;
    expect(res.status, out).toBe(0);
    const events = srv.readEvents();
    const apiUpIdx = events.findIndex((e) => e === 'docker compose up -d --force-recreate --no-deps api');
    const apiReadyIdx = events.findIndex((e, i) => i > apiUpIdx && e === 'curl http://127.0.0.1:8787/api/ready');
    const webUpIdx = events.findIndex((e) => e === 'docker compose up -d --force-recreate --no-deps web');
    const webHealthIdx = events.findIndex((e, i) => i > webUpIdx && e === 'curl http://127.0.0.1:3000/api/health');
    expect(events.some((e) => e.includes('--no-deps web api') || e.includes('--no-deps api web'))).toBe(false);
    expect(apiUpIdx).toBeGreaterThanOrEqual(0);
    expect(apiReadyIdx).toBeGreaterThan(apiUpIdx);
    expect(webUpIdx).toBeGreaterThan(apiReadyIdx);
    expect(webHealthIdx).toBeGreaterThan(webUpIdx);
  });

  it('target=both API 就绪失败时绝不动旧 web，且自动恢复旧 api + env 指纹并 exit 1', () => {
    const dir = mkTmp('rf2-api-fail-');
    const srv = setupFakeServer(dir, {
      curlStub: `
const fs = require('node:fs');
const args = process.argv.slice(2);
let o = null, w = '', u = '';
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '-o') o = args[++i];
  else if (args[i] === '-w') w = args[++i];
  else if (args[i] === '--max-time') i += 1;
  else if (args[i].startsWith('http')) u = args[i];
}
fs.appendFileSync(${JSON.stringify(join(dir, 'events.log'))}, 'curl ' + u + '\\n');
const apiCode = fs.readFileSync(${JSON.stringify(join(dir, 'srv/api/main.mjs'))}, 'utf8').trim();
let code = 200, rc = 0, body = 'ok';
if (u === 'http://127.0.0.1:8787/api/ready') {
  if (apiCode === 'NEW_API') { code = 0; rc = 7; body = ''; }
  else { code = 200; rc = 0; body = '{"ok":true}'; }
} else if (u === 'http://127.0.0.1:8787/api/health') {
  body = '{"ok":true,"status":"ok","build":{"sha":"${OLD_SHA}"}}';
}
if (o && o !== '/dev/null' && o.toLowerCase() !== 'nul') fs.writeFileSync(o, body, 'utf8');
else if (!w && !args.includes('-o')) process.stdout.write(body);
if (w) process.stdout.write(w.replace('%{http_code}', String(code).padStart(3, '0')));
process.exit(rc);
`,
    });
    const res = srv.runAtomic([
      '--target=both',
      `--web-tar=${toPosix(srv.webTar)}`,
      `--api-file=${toPosix(srv.apiFile)}`,
      `--version=${NEW_VER}`,
      `--sha=${NEW_SHA}`,
    ]);
    const out = `${res.stdout}${res.stderr}`;
    expect(res.status).toBe(1);
    const events = srv.readEvents();
    expect(events.some((e) => e.includes('recreate --no-deps web'))).toBe(false);
    expect(readFileSync(join(srv.root, 'web/apps/web/.next/BUILD_ID'), 'utf8')).toBe('OLD_WEB');
    expect(readFileSync(join(srv.root, 'api/main.mjs'), 'utf8')).toBe('OLD_API');
    expect(readFileSync(join(srv.root, 'prod.env'), 'utf8')).toContain(`NAVHUB_BUILD_SHA=${OLD_SHA}`);
    expect(out).toMatch(/AUTO_ROLLBACK_ON_DEPLOY_FAIL=api/);
  });

  it('target=web 启动前 API 不就绪（ECONNREFUSED）直接阻断，旧 web 服务零中断', () => {
    const dir = mkTmp('rf2-web-api-down-');
    const srv = setupFakeServer(dir, {
      curlStub: `
const fs = require('node:fs');
const args = process.argv.slice(2);
let w = '', u = '';
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '-w') w = args[++i];
  else if (args[i] === '--max-time') i += 1;
  else if (args[i] === '-o') i += 1;
  else if (args[i].startsWith('http')) u = args[i];
}
fs.appendFileSync(${JSON.stringify(join(dir, 'events.log'))}, 'curl ' + u + '\\n');
if (w) process.stdout.write(w.replace('%{http_code}', '000'));
process.exit(7);
`,
    });
    const res = srv.runAtomic([
      '--target=web',
      `--web-tar=${toPosix(srv.webTar)}`,
      `--version=${NEW_VER}`,
      `--sha=${NEW_SHA}`,
    ]);
    expect(res.status).toBe(1);
    expect(readFileSync(join(srv.root, 'web/apps/web/.next/BUILD_ID'), 'utf8')).toBe('OLD_WEB');
    expect(srv.readEvents().some((e) => e.includes('recreate --no-deps web'))).toBe(false);
  });

  it('web 启动探活拒绝 status=degraded 与缺失 </html> 的假 200，超时 dump ps+api+web 并 exit 1', () => {
    const dir = mkTmp('rf2-web-timeout-');
    const srv = setupFakeServer(dir, {
      curlStub: `
const fs = require('node:fs');
const args = process.argv.slice(2);
let o = null, w = '', u = '';
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '-o') o = args[++i];
  else if (args[i] === '-w') w = args[++i];
  else if (args[i] === '--max-time') i += 1;
  else if (args[i].startsWith('http')) u = args[i];
}
let body = 'ok';
if (u === 'http://127.0.0.1:8787/api/ready') body = '{"ok":true}';
else if (u === 'http://127.0.0.1:3000/api/health') body = '{"ok":true,"status":"degraded"}';
else if (u === 'http://127.0.0.1:3000/') body = '<html><body>truncated';
if (o && o !== '/dev/null' && o.toLowerCase() !== 'nul') fs.writeFileSync(o, body, 'utf8');
else if (!w && !args.includes('-o')) process.stdout.write(body);
if (w) process.stdout.write(w.replace('%{http_code}', '200'));
process.exit(0);
`,
    });
    const res = srv.runAtomic([
      '--target=web',
      `--web-tar=${toPosix(srv.webTar)}`,
      `--version=${NEW_VER}`,
      `--sha=${NEW_SHA}`,
    ], { DEPLOY_WEB_READY_TIMEOUT_SEC: '1' });
    const out = `${res.stdout}${res.stderr}`;
    expect(res.status).toBe(1);
    expect(out).toMatch(/degraded|readiness timeout for web/i);
    expect(out).toContain('stub-ps ok');
    expect(out).toContain('stub-log compose logs --tail=200 api');
    expect(out).toContain('stub-log compose logs --tail=100 web');
    // Web should be rolled back to OLD_WEB automatically on startup probe failure
    expect(readFileSync(join(srv.root, 'web/apps/web/.next/BUILD_ID'), 'utf8')).toBe('OLD_WEB');
  });

  it('rollback 缺备份文件不得静默跳过报 exit 0，必须显式失败 exit 1', () => {
    const dir = mkTmp('rf2-rb-nobak-');
    const srv = setupFakeServer(dir, { withWebRollbackTar: false, withApiBak: false });
    const res = srv.runAtomic(['--rollback']);
    expect(res.status).toBe(1);
    expect(`${res.stdout}${res.stderr}`).toMatch(/missing|not found|缺失/i);
  });

  it('rollback 强制按 api → ready → web → ready 顺序重启并验活本机 8787/3000；验活失败必须 exit 1', () => {
    const dir = mkTmp('rf2-rb-livefail-');
    const srv = setupFakeServer(dir, {
      initialEnvSha: NEW_SHA,
      initialEnvVer: NEW_VER,
      initialApi: 'NEW_API',
      initialWeb: 'NEW_WEB',
      curlStub: `
const fs = require('node:fs');
const args = process.argv.slice(2);
let o = null, w = '', u = '';
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '-o') o = args[++i];
  else if (args[i] === '-w') w = args[++i];
  else if (args[i] === '--max-time') i += 1;
  else if (args[i].startsWith('http')) u = args[i];
}
fs.appendFileSync(${JSON.stringify(join(dir, 'events.log'))}, 'curl ' + u + '\\n');
let code = 200, rc = 0, body = 'ok';
if (u === 'http://127.0.0.1:8787/api/ready') body = '{"ok":true}';
else if (u === 'http://127.0.0.1:8787/api/health') body = '{"ok":true,"status":"ok","build":{"sha":"${OLD_SHA}"}}';
else if (u === 'http://127.0.0.1:3000/api/health') { code = 502; rc = 22; body = 'bad'; }
else if (u === 'http://127.0.0.1:3000/') { code = 502; rc = 22; body = 'bad'; }
if (o && o !== '/dev/null' && o.toLowerCase() !== 'nul') fs.writeFileSync(o, body, 'utf8');
else if (!w && !args.includes('-o')) process.stdout.write(body);
if (w) process.stdout.write(w.replace('%{http_code}', String(code).padStart(3, '0')));
process.exit(rc);
`,
    });
    const res = srv.runAtomic(['--rollback']);
    const out = `${res.stdout}${res.stderr}`;
    expect(res.status).toBe(1);
    const events = srv.readEvents();
    const apiUpIdx = events.findIndex((e) => e === 'docker compose up -d --force-recreate --no-deps api');
    const apiReadyIdx = events.findIndex((e, i) => i > apiUpIdx && e === 'curl http://127.0.0.1:8787/api/ready');
    const webUpIdx = events.findIndex((e) => e === 'docker compose up -d --force-recreate --no-deps web');
    expect(apiUpIdx).toBeGreaterThanOrEqual(0);
    expect(apiReadyIdx).toBeGreaterThan(apiUpIdx);
    expect(webUpIdx).toBeGreaterThan(apiReadyIdx);
    expect(out).toMatch(/ROLLBACK_LIVENESS=FAIL|readiness timeout for web/i);
  });

  it('deploy.yml 自动回滚步不得用 || true 吞掉回滚失败', () => {
    const start = DEPLOY_YML.indexOf('- name: 验收失败自动回滚');
    expect(start).toBeGreaterThanOrEqual(0);
    const block = DEPLOY_YML.slice(start);
    expect(block).not.toMatch(/"rollback"\s*\|\|\s*true/);
    expect(block).toMatch(/exit\s+"?\$rb_rc"?/);
  });

  it('docker/entrypoint-web-standalone.sh 尊重 NAVHUB_SESSION_SECRET_FILE（不改 CSP nonce）', () => {
    expect(ENTRYPOINT_SLIM).toContain('NAVHUB_SESSION_SECRET_FILE:-/data/.session-secret');
    expect(ENTRYPOINT_SLIM).toContain('exec node /app/apps/web/server.js');
  });
});
