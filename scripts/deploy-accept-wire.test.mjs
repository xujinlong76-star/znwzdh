import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const ROOT = resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const DEPLOY_YML = readFileSync(resolve(ROOT, '.github/workflows/deploy.yml'), 'utf8');
const DEPLOY_ATOMIC = readFileSync(resolve(ROOT, 'scripts/ops/deploy-atomic.sh'), 'utf8');

const NEW_SHA = '45f08ef312c5c1c57879274e4720afe88849afad';
const OLD_SHA = 'aa2e258700000000000000000000000000000000';
const APP_VERSION = '1.6.0';
const GIT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe';
const BASH = process.platform === 'win32' && existsSync(GIT_BASH) ? GIT_BASH : 'bash';

const tempDirs = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    rmSync(dir, { recursive: true, force: true });
  }
});

function extractStepBlock(yml, stepNameFragment) {
  const marker = `- name: ${stepNameFragment}`;
  const start = yml.indexOf(marker);
  expect(start, `未找到步骤: ${marker}`).toBeGreaterThanOrEqual(0);
  const next = yml.indexOf('\n      - name: ', start + marker.length);
  return next >= 0 ? yml.slice(start, next) : yml.slice(start);
}

function extractStepRun(stepBlock) {
  const runIdx = stepBlock.indexOf('\n        run: |\n');
  expect(runIdx, '步骤缺少 run: | 块').toBeGreaterThanOrEqual(0);
  return stepBlock
    .slice(runIdx + '\n        run: |\n'.length)
    .split('\n')
    .map((line) => (line.startsWith('          ') ? line.slice(10) : line))
    .join('\n');
}

function runVerifyStep(scenario) {
  const dir = mkdtempSync(join(tmpdir(), 'deploy-wire-'));
  tempDirs.push(dir);
  const githubOutput = join(dir, 'github_output');
  const githubSummary = join(dir, 'github_summary');
  const stubLog = join(dir, 'curl_calls.log');
  writeFileSync(githubOutput, '', 'utf8');
  writeFileSync(githubSummary, '', 'utf8');
  writeFileSync(stubLog, '', 'utf8');

  const verifyBlock = extractStepBlock(DEPLOY_YML, '生产验收');
  const verifyRun = extractStepRun(verifyBlock);
  const stubCfgPath = join(dir, 'scenario.json');
  writeFileSync(stubCfgPath, JSON.stringify(scenario), 'utf8');

  const stubHelper = `
const fs = require('node:fs');
const cfg = JSON.parse(fs.readFileSync(process.env.SCENARIO_FILE, 'utf8'));
const args = process.argv.slice(2);
let outFile = null;
let writeOut = '';
let url = '';
for (let i = 0; i < args.length; i += 1) {
  const a = args[i];
  if (a === '-o') outFile = args[++i];
  else if (a === '-w') writeOut = args[++i];
  else if (a === '--max-time') i += 1;
  else if (a.startsWith('http://') || a.startsWith('https://')) url = a;
}
fs.appendFileSync(process.env.STUB_LOG, url + '\\n');
let rule = null;
if (cfg.routes && cfg.routes[url]) rule = cfg.routes[url];
else if (url === 'https://www.58q8.com/api/health') rule = cfg.health;
else if (url === 'https://www.58q8.com/') rule = cfg.home;
else if (url === 'https://58q8.com/') rule = cfg.apex || { code: 301, rc: 0, body: '' };
else if (url === 'https://www.58q8.com/site/nav-13c7322f7903') rule = cfg.legacy || { code: 301, redirect: 'https://www.58q8.com/site/baidu', rc: 0, body: '' };
else if (url === 'https://www.58q8.com/site/baidu') rule = cfg.legacyTarget || { code: 200, rc: 0, body: '<section data-sub-links>旗下产品与服务</section>' };
else if (url === 'https://www.58q8.com/sitemap.xml') rule = cfg.sitemap || { code: 200, rc: 0, body: '<sitemapindex></sitemapindex>' };
else if (url === 'https://www.58q8.com/robots.txt') rule = cfg.robots || { code: 200, rc: 0, body: 'User-agent: *\\nSitemap: https://www.58q8.com/sitemap.xml\\n' };
else if (url === 'https://www.58q8.com/en') rule = cfg.en || { code: 200, rc: 0, body: '<script type="application/ld+json">{"@type":"WebSite"}</script>' };
else if (url.endsWith('.css')) rule = cfg.css || { code: 200, rc: 0, body: 'body{}' };
else rule = { code: 200, rc: 0, body: '<html>ok</html>' };

let body = '';
if (rule.body != null) {
  body = rule.body;
} else if (rule.bodySize) {
  const prefix = rule.bodyPrefix || '';
  const suffix = rule.bodySuffix || '';
  const padLen = Math.max(0, rule.bodySize - Buffer.byteLength(prefix) - Buffer.byteLength(suffix));
  body = prefix + 'x'.repeat(padLen) + suffix;
}
if (outFile && outFile !== '/dev/null' && outFile.toLowerCase() !== 'nul') fs.writeFileSync(outFile, body, 'utf8');
else if (!writeOut && !args.includes('-o')) process.stdout.write(body);
if (writeOut) {
  const out = writeOut
    .replace('%{http_code}', String(rule.code ?? 0).padStart(3, '0'))
    .replace('%{redirect_url}', rule.redirect || '');
  process.stdout.write(out);
}
process.exit(rule.rc ?? 0);
`;
  const stubJs = join(dir, 'curl-stub.cjs');
  writeFileSync(stubJs, stubHelper, 'utf8');

  const posix = (p) => p.replace(/\\/g, '/');
  const shPath = join(dir, 'verify-step.sh');
  const harness = `
curl() { node "${posix(stubJs)}" "$@"; }
sleep() { :; }
export SECONDS=0
${verifyRun}
`;
  writeFileSync(shPath, harness, 'utf8');
  const res = spawnSync(BASH, [shPath], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: process.platform === 'win32' ? 120_000 : 60_000,
    env: {
      ...process.env,
      APP_VERSION,
      BUILD_SHA: NEW_SHA,
      DEPLOY_HEALTH_TIMEOUT_SEC: '2',
      GITHUB_OUTPUT: githubOutput,
      GITHUB_STEP_SUMMARY: githubSummary,
      SCENARIO_FILE: stubCfgPath,
      STUB_LOG: stubLog,
    },
  });
  const outputs = {};
  for (const line of readFileSync(githubOutput, 'utf8').split(/\r?\n/)) {
    const eq = line.indexOf('=');
    if (eq > 0) outputs[line.slice(0, eq)] = line.slice(eq + 1);
  }
  return {
    error: res.error,
    status: res.status,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    outputs,
    summary: readFileSync(githubSummary, 'utf8'),
    calls: readFileSync(stubLog, 'utf8').trim().split(/\r?\n/).filter(Boolean),
  };
}

function makeHomeHtml({ markers, size, beian = false, degraded = false }) {
  const head = markers === 'full'
    ? '<title>58q8导航</title><span>180</span><span>1294</span><link rel="stylesheet" href="/_next/static/chunks/app.css">'
    : '<title>58q8导航</title><script src="/_next/static/chunks/head.js"></script>';
  const banner = degraded ? '<p>下方内容可能不完整</p>' : '';
  const tail = beian ? '<footer>京ICP备13037175号</footer></html>' : '';
  return { bodyPrefix: head + banner, bodySuffix: tail, bodySize: size };
}

function healthOk(sha = NEW_SHA, version = APP_VERSION) {
  return { code: 200, rc: 0, body: JSON.stringify({ ok: true, status: 'ok', build: { sha, version } }) };
}

function runVerifyLocal({ target = 'both', scenario }) {
  const dir = mkdtempSync(join(tmpdir(), 'deploy-local-'));
  tempDirs.push(dir);
  const cfgPath = join(dir, 'local.json');
  writeFileSync(cfgPath, JSON.stringify(scenario), 'utf8');
  const stubJs = join(dir, 'curl-local.cjs');
  writeFileSync(
    stubJs,
    `
const fs = require('node:fs');
const cfg = JSON.parse(fs.readFileSync(process.env.SCENARIO_FILE, 'utf8'));
const args = process.argv.slice(2);
let outFile = null;
let writeOut = '';
let url = '';
for (let i = 0; i < args.length; i += 1) {
  const a = args[i];
  if (a === '-o') outFile = args[++i];
  else if (a === '-w') writeOut = args[++i];
  else if (a === '--max-time') i += 1;
  else if (a.startsWith('http://') || a.startsWith('https://')) url = a;
}
const rule = cfg[url] || { code: 200, rc: 0, body: 'ok' };
const body = rule.body != null
  ? rule.body
  : (rule.bodyPrefix || '') + 'x'.repeat(Math.max(0, (rule.bodySize || 0) - Buffer.byteLength(rule.bodyPrefix || '') - Buffer.byteLength(rule.bodySuffix || ''))) + (rule.bodySuffix || '');
if (outFile && outFile !== '/dev/null' && outFile.toLowerCase() !== 'nul') fs.writeFileSync(outFile, body, 'utf8');
else if (!writeOut && !args.includes('-o')) process.stdout.write(body);
if (writeOut) {
  process.stdout.write(writeOut.replace('%{http_code}', String(rule.code ?? 0).padStart(3, '0')).replace('%{redirect_url}', rule.redirect || ''));
}
process.exit(rule.rc ?? 0);
`,
    'utf8',
  );
  const fnStart = DEPLOY_ATOMIC.indexOf('dump_container_logs() {');
  const fnEnd = DEPLOY_ATOMIC.indexOf('\npurge_nginx_cache() {');
  const localStart = DEPLOY_ATOMIC.indexOf('verify_local() {');
  const localEnd = DEPLOY_ATOMIC.indexOf('\ncheck_baseline() {');
  expect(fnStart, '缺少 dump_container_logs').toBeGreaterThanOrEqual(0);
  expect(localStart, 'deploy-atomic.sh 缺少 verify_local()').toBeGreaterThanOrEqual(0);
  const localEndIdx = localEnd > localStart ? localEnd : DEPLOY_ATOMIC.indexOf('\nif [[ "$MODE" == "logs" ]]', localStart);
  const posix = (p) => p.replace(/\\/g, '/');
  const shPath = join(dir, 'verify-local.sh');
  const harness = `
set -uo pipefail
ROOT="${posix(dir)}"
TARGET="${target}"
BUILD_SHA="${NEW_SHA}"
APP_VERSION="${APP_VERSION}"
DEPLOY_LOCAL_VERIFY_TIMEOUT_SEC=60
curl() { node "${posix(stubJs)}" "$@"; }
docker() { echo "stub-docker $*"; }
write_deploy_meta() { :; }
sleep() { :; }
${DEPLOY_ATOMIC.slice(fnStart, fnEnd)}
${DEPLOY_ATOMIC.slice(localStart, localEndIdx)}
verify_local ${target === 'both' ? 'web api' : target}
echo "verify_local exit=$?"
`;
  writeFileSync(shPath, harness, 'utf8');
  const res = spawnSync(BASH, [shPath], {
    encoding: 'utf8',
    timeout: process.platform === 'win32' ? 120_000 : 60_000,
    env: { ...process.env, SCENARIO_FILE: cfgPath },
  });
  return { status: res.status, out: `${res.stdout ?? ''}${res.stderr ?? ''}` };
}

describe('deploy acceptance 分层判据接线守卫', () => {
  it('deploy.yml 接线 deploy-accept-verdict.mjs 且回滚门禁跳过 INCONCLUSIVE', () => {
    const verifyBlock = extractStepBlock(DEPLOY_YML, '生产验收');
    const rollbackBlock = extractStepBlock(DEPLOY_YML, '验收失败自动回滚');
    const inconclusiveBlock = extractStepBlock(DEPLOY_YML, '验收存疑告警');
    expect(verifyBlock).toContain('scripts/deploy-accept-verdict.mjs');
    expect(verifyBlock).toContain('verdict=');
    expect(verifyBlock).toContain('--transfer-complete');
    expect(verifyBlock).toContain('--transfer-incomplete');
    expect(rollbackBlock).toContain("steps.verify.outputs.verdict != 'INCONCLUSIVE'");
    expect(rollbackBlock).toContain("steps.ssh_setup.outcome == 'success'");
    expect(inconclusiveBlock).toContain("steps.verify.outputs.verdict == 'INCONCLUSIVE'");
    expect(inconclusiveBlock).not.toContain('"rollback"');
  });

  it('deploy.yml 不碰 secrets/environment/DEPLOY_BASE_SHA 变量写入', () => {
    expect(DEPLOY_YML).toContain('environment: production');
    expect(DEPLOY_YML).toContain('DEPLOY_BASE_SHA');
    expect(DEPLOY_YML).not.toContain('gh variable set');
    expect(DEPLOY_YML).not.toContain('gh secret set');
  });

  it.each([63716, 30986, 80082])(
    '历史回滚样本 %iB：curl 60s 截断且标记未收齐 → INCONCLUSIVE（exit 3），绝不误回滚',
    (bytes) => {
      const res = runVerifyStep({
        health: healthOk(),
        home: { code: 200, rc: 28, ...makeHomeHtml({ markers: 'head-only', size: bytes }) },
      });
      expect(res.error).toBeUndefined();
      expect(res.status).toBe(3);
      expect(res.outputs.verdict).toBe('INCONCLUSIVE');
      expect(res.outputs.rollback).toBe('false');
      expect(res.summary).toMatch(/INCONCLUSIVE/);
      expect(res.summary).toMatch(/不自动回滚|未自动回滚/);
    },
  );

  it.each([63716, 30986, 80082])(
    '历史回滚样本 %iB：curl 60s 截断但 sha 与核心标记已齐 → VERIFIED_VERSION（exit 0，带截断警告，不回滚）',
    (bytes) => {
      const res = runVerifyStep({
        health: healthOk(),
        home: { code: 200, rc: 28, ...makeHomeHtml({ markers: 'full', size: bytes }) },
      });
      expect(res.error).toBeUndefined();
      expect(res.status).toBe(0);
      expect(res.outputs.verdict).toBe('VERIFIED_VERSION');
      expect(res.outputs.rollback).toBe('false');
      expect(res.stdout + res.summary).toMatch(/截断|涓流|warning/i);
    },
  );

  it('完整首页 (>500KB) + 版本对 + 核心路由/301/apex/CSS 全过 → VERIFIED_VERSION 无截断警告，且不重复 prime', () => {
    const res = runVerifyStep({
      health: healthOk(),
      home: { code: 200, rc: 0, ...makeHomeHtml({ markers: 'full', size: 600000, beian: true }) },
    });
    expect(res.error).toBeUndefined();
    expect(res.status).toBe(0);
    expect(res.outputs.verdict).toBe('VERIFIED_VERSION');
    expect(res.outputs.rollback).toBe('false');
    expect(res.outputs.public_complete).toBe('true');
    expect(res.summary).toMatch(/部署验收通过/);
    expect(res.calls.filter((u) => u === 'https://www.58q8.com/changelog').length).toBe(1);
  });

  it('版本指纹错（health.build.sha 为旧版）→ VERSION_BAD（exit 2），触发回滚', () => {
    const res = runVerifyStep({
      health: healthOk(OLD_SHA),
      home: { code: 200, rc: 0, ...makeHomeHtml({ markers: 'full', size: 600000, beian: true }) },
    });
    expect(res.status).toBe(2);
    expect(res.outputs.verdict).toBe('VERSION_BAD');
    expect(res.outputs.rollback).toBe('true');
  });

  it('降级横幅出现 → VERSION_BAD（exit 2），触发回滚', () => {
    const res = runVerifyStep({
      health: healthOk(),
      home: { code: 200, rc: 28, ...makeHomeHtml({ markers: 'full', size: 200000, degraded: true }) },
    });
    expect(res.status).toBe(2);
    expect(res.outputs.verdict).toBe('VERSION_BAD');
    expect(res.outputs.rollback).toBe('true');
  });

  it('首页完整但内容标记缺失（空壳小页）→ VERSION_BAD（exit 2），触发回滚', () => {
    const res = runVerifyStep({
      health: healthOk(),
      home: { code: 200, rc: 0, body: '<html><body>empty</body></html>' },
    });
    expect(res.status).toBe(2);
    expect(res.outputs.verdict).toBe('VERSION_BAD');
    expect(res.outputs.rollback).toBe('true');
  });

  it('CSS chunk 返回 404 → VERSION_BAD（exit 2），触发回滚', () => {
    const res = runVerifyStep({
      health: healthOk(),
      home: { code: 200, rc: 0, ...makeHomeHtml({ markers: 'full', size: 600000, beian: true }) },
      css: { code: 404, rc: 0, body: 'not found' },
    });
    expect(res.status).toBe(2);
    expect(res.outputs.verdict).toBe('VERSION_BAD');
    expect(res.outputs.rollback).toBe('true');
  });

  it('旧详情路径不再 301（误返 200）→ VERSION_BAD（exit 2），触发回滚', () => {
    const res = runVerifyStep({
      health: healthOk(),
      home: { code: 200, rc: 0, ...makeHomeHtml({ markers: 'full', size: 600000, beian: true }) },
      legacy: { code: 200, rc: 0, redirect: '', body: '' },
    });
    expect(res.status).toBe(2);
    expect(res.outputs.verdict).toBe('VERSION_BAD');
    expect(res.outputs.rollback).toBe('true');
  });

  it('公网路由超时（/marketplace curl rc=28）→ INCONCLUSIVE（exit 3），不回滚', () => {
    const res = runVerifyStep({
      health: healthOk(),
      home: { code: 200, rc: 0, ...makeHomeHtml({ markers: 'full', size: 600000, beian: true }) },
      routes: {
        'https://www.58q8.com/marketplace': { code: 0, rc: 28, body: '' },
      },
    });
    expect(res.status).toBe(3);
    expect(res.outputs.verdict).toBe('INCONCLUSIVE');
    expect(res.outputs.rollback).toBe('false');
  });

  it('health 无 sha（公网网关 502）→ INCONCLUSIVE（exit 3），不回滚', () => {
    const res = runVerifyStep({
      health: { code: 502, rc: 0, body: 'bad gateway' },
      home: { code: 502, rc: 0, body: 'bad gateway' },
    });
    expect(res.status).toBe(3);
    expect(res.outputs.verdict).toBe('INCONCLUSIVE');
    expect(res.outputs.rollback).toBe('false');
  });

  it('deploy-atomic.sh verify_local：本地 web+api 完整性/版本指纹/301→slug 全过', () => {
    const goodHome = makeHomeHtml({ markers: 'full', size: 520000, beian: true });
    const res = runVerifyLocal({
      target: 'both',
      scenario: {
        'http://127.0.0.1:8787/api/health': healthOk(),
        'http://127.0.0.1:8787/api/ready': { code: 200, rc: 0, body: '{"ok":true}' },
        'http://127.0.0.1:8787/api/similar/lookup?q=cp.baidu.com': { code: 200, rc: 0, body: '{}' },
        'http://127.0.0.1:3000/api/health': healthOk(),
        'http://127.0.0.1:3000/': { code: 200, rc: 0, ...goodHome },
        'http://127.0.0.1:3000/marketplace': { code: 200, rc: 0, body: 'ok' },
        'http://127.0.0.1:3000/changelog': { code: 200, rc: 0, body: 'ok' },
        'http://127.0.0.1:3000/api/similar?q=cp.baidu.com': { code: 200, rc: 0, body: '{}' },
        'http://127.0.0.1:3000/site/nav-13c7322f7903': { code: 301, rc: 0, redirect: 'http://127.0.0.1:3000/site/baidu', body: '' },
        'http://127.0.0.1:3000/site/baidu': { code: 200, rc: 0, body: 'ok' },
        'http://127.0.0.1:3000/sitemap.xml': { code: 200, rc: 0, body: '<sitemapindex></sitemapindex>' },
        'http://127.0.0.1:3000/robots.txt': { code: 200, rc: 0, body: 'User-agent: *\nSitemap: https://www.58q8.com/sitemap.xml\n' },
        'http://127.0.0.1:3000/en': { code: 200, rc: 0, body: '<script type="application/ld+json">{}</script>' },
      },
    });
    expect(res.out).toContain('verify_local exit=0');
  });

  it('deploy-atomic.sh verify_local：本地版本指纹错或降级横幅即 dump 日志并失败', () => {
    const res = runVerifyLocal({
      target: 'web',
      scenario: {
        'http://127.0.0.1:3000/api/health': healthOk(OLD_SHA),
      },
    });
    expect(res.out).toContain('verify_local exit=1');
    expect(res.out).toContain('stub-docker compose logs');
  });

  it('deploy-atomic.sh verify_local：target=api 只验 api 不误读旧 web 指纹', () => {
    const res = runVerifyLocal({
      target: 'api',
      scenario: {
        'http://127.0.0.1:8787/api/health': healthOk(),
        'http://127.0.0.1:8787/api/ready': { code: 200, rc: 0, body: '{"ok":true}' },
        'http://127.0.0.1:8787/api/similar/lookup?q=cp.baidu.com': { code: 200, rc: 0, body: '{}' },
        'http://127.0.0.1:3000/api/health': healthOk(OLD_SHA),
      },
    });
    expect(res.out).toContain('verify_local exit=0');
  });
});
