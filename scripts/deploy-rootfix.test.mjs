import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const ROOT = resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const DEPLOY_YML = readFileSync(resolve(ROOT, '.github/workflows/deploy.yml'), 'utf8');
const DEPLOY_ATOMIC = readFileSync(resolve(ROOT, 'scripts/ops/deploy-atomic.sh'), 'utf8');

const GIT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe';
const BASH = process.platform === 'win32' && existsSync(GIT_BASH) ? GIT_BASH : 'bash';
const NEW_SHA = '45f08ef312c5c1c57879274e4720afe88849afad';
const OLD_SHA = 'aa2e258700000000000000000000000000000000';
const APP_VERSION = '1.6.0';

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

function posix(p) {
  return p.replace(/\\/g, '/');
}

function extractStepBlock(yml, stepNameFragment) {
  const marker = `- name: ${stepNameFragment}`;
  const start = yml.indexOf(marker);
  expect(start, `未找到步骤: ${marker}`).toBeGreaterThanOrEqual(0);
  const rest = yml.slice(start + marker.length);
  const nextMatch = rest.match(/\n      - (?:name|uses): /);
  return nextMatch ? yml.slice(start, start + marker.length + nextMatch.index) : yml.slice(start);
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

function runBashFile(dir, name, content, env = {}, cwd = ROOT) {
  const sh = join(dir, name);
  writeFileSync(sh, content, 'utf8');
  return spawnSync(BASH, [sh], {
    cwd,
    encoding: 'utf8',
    timeout: process.platform === 'win32' ? 120_000 : 60_000,
    env: { ...process.env, ...env },
  });
}

function initFixtureRepo() {
  const dir = mkTmp('deploy-sha-repo-');
  const git = (args) => {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
    expect(r.status, `git ${args.join(' ')}: ${r.stderr}`).toBe(0);
    return r.stdout.trim();
  };
  git(['init', '-b', 'main']);
  git(['config', 'user.email', 'test@example.com']);
  git(['config', 'user.name', 'Test']);
  writeFileSync(join(dir, 'a.txt'), 'v1\n', 'utf8');
  git(['add', 'a.txt']);
  git(['commit', '-m', 'base']);
  const baseFull = git(['rev-parse', 'HEAD']);
  writeFileSync(join(dir, 'a.txt'), 'v2\n', 'utf8');
  git(['add', 'a.txt']);
  git(['commit', '-m', 'head']);
  const headFull = git(['rev-parse', 'HEAD']);
  // 提供 deploy-plan 最小 stub，专注测 base_sha 归一化与门禁。
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  writeFileSync(
    join(dir, 'scripts/deploy-plan.mjs'),
    `import { writeFileSync } from 'node:fs';
const outIdx = process.argv.indexOf('--out');
const out = outIdx >= 0 ? process.argv[outIdx + 1] : 'deploy-manifest.json';
writeFileSync(out, JSON.stringify({ summary: { deletions: 0 }, requires: { web: true, api: false }, deletions: [] }));
`,
    'utf8',
  );
  return { dir, baseFull, baseShort: baseFull.slice(0, 8), headFull };
}

function parseKv(file) {
  const out = {};
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const eq = line.indexOf('=');
    if (eq > 0) out[line.slice(0, eq)] = line.slice(eq + 1);
  }
  return out;
}

function runPlanAndBaseGate({ repo, varBase, inputBase, eventName = 'workflow_dispatch', dryRun = 'false' }) {
  const out1 = join(repo.dir, 'plan.out');
  const sum1 = join(repo.dir, 'plan.sum');
  writeFileSync(out1, '', 'utf8');
  writeFileSync(sum1, '', 'utf8');
  const planRun = extractStepRun(extractStepBlock(DEPLOY_YML, '判定 base/target 并生成 manifest'));
  const planRes = runBashFile(
    repo.dir,
    'plan.sh',
    planRun,
    {
      EVENT_NAME: eventName,
      INPUT_BASE: inputBase,
      INPUT_TARGET: 'auto',
      PUSH_BEFORE: '',
      VAR_BASE: varBase,
      HEAD_SHA: repo.headFull,
      REAL_DEPLOY: eventName === 'workflow_dispatch' && dryRun === 'false' ? 'true' : 'false',
      GITHUB_OUTPUT: out1,
      GITHUB_STEP_SUMMARY: sum1,
    },
    repo.dir,
  );
  const planOutputs = parseKv(out1);
  if (planRes.status !== 0) {
    return { phase: 'plan', status: planRes.status, stdout: planRes.stdout, stderr: planRes.stderr, planOutputs };
  }
  const sum2 = join(repo.dir, 'gate.sum');
  writeFileSync(sum2, '', 'utf8');
  const gateRun = extractStepRun(extractStepBlock(DEPLOY_YML, '基底与分支门禁'));
  const gateRes = runBashFile(
    repo.dir,
    'gate.sh',
    gateRun,
    {
      BASELINE_CONFIRMED: 'true',
      VAR_BASE: varBase,
      VAR_BASE_FULL: planOutputs.var_base_full ?? '',
      PLAN_BASE: planOutputs.base_sha ?? '',
      REF: 'refs/heads/main',
      CONFIRM_DELETIONS: 'true',
      CONFIRM_LIVE: 'true',
      SKIP_TESTS: 'false',
      GITHUB_STEP_SUMMARY: sum2,
    },
    repo.dir,
  );
  return {
    phase: 'gate',
    status: gateRes.status,
    stdout: `${planRes.stdout}\n${gateRes.stdout}`,
    stderr: `${planRes.stderr}\n${gateRes.stderr}`,
    planOutputs,
  };
}

function makeAtomicHarness(dir, bodyScript, env = {}) {
  const root = join(dir, 'srv');
  mkdirSync(join(root, 'ops'), { recursive: true });
  mkdirSync(join(root, 'rollback'), { recursive: true });
  mkdirSync(join(root, 'api'), { recursive: true });
  mkdirSync(join(root, 'web/apps/web'), { recursive: true });
  writeFileSync(join(root, 'prod.env'), `NAVHUB_BUILD_SHA=${OLD_SHA}\nNAVHUB_APP_VERSION=1.5.9\nNAVHUB_VERSION=1.5.9\n`, 'utf8');
  writeFileSync(join(root, 'docker-compose.yml'), 'services:\n  api:\n    ulimits:\n      core: 0\n', 'utf8');
  const fnStart = DEPLOY_ATOMIC.indexOf('dump_container_logs() {');
  const fnEnd = DEPLOY_ATOMIC.indexOf('\ncheck_baseline() {');
  const snapStart = DEPLOY_ATOMIC.indexOf('ENV_VERSION_KEYS=');
  const snapEnd = DEPLOY_ATOMIC.indexOf('\nif [[ "$MODE" == "logs" ]]');
  expect(fnStart).toBeGreaterThanOrEqual(0);
  expect(fnEnd).toBeGreaterThan(fnStart);
  const script = `
set -uo pipefail
ROOT="${posix(root)}"
WEB_ROOT="$ROOT/web"
WEB_APP="$WEB_ROOT/apps/web"
API_ROOT="$ROOT/api"
NGINX_CACHE="$ROOT/nginx-cache"
COMPOSE_FILE="$ROOT/docker-compose.yml"
PROD_ENV="$ROOT/prod.env"
BUILD_SHA="${NEW_SHA}"
APP_VERSION="${APP_VERSION}"
TARGET="both"
sleep() { :; }
${DEPLOY_ATOMIC.slice(fnStart, fnEnd)}
${DEPLOY_ATOMIC.slice(snapStart, snapEnd)}
${bodyScript}
`;
  return { root, res: runBashFile(dir, 'atomic-test.sh', script, env, dir) };
}

describe('部署不通一次性根治六项回归守卫', () => {
  it('#2 首页慢请求第 1 次截断、第 2 次完整 200 → VERIFIED_VERSION 不回滚', () => {
    const dir = mkTmp('rootfix-retry-');
    const out = join(dir, 'out');
    const sum = join(dir, 'sum');
    const countFile = join(dir, 'home-attempts');
    writeFileSync(out, '', 'utf8');
    writeFileSync(sum, '', 'utf8');
    writeFileSync(countFile, '0', 'utf8');
    const stub = join(dir, 'curl.cjs');
    writeFileSync(
      stub,
      `
const fs = require('node:fs');
const args = process.argv.slice(2);
let o = null, w = '', u = '';
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '-o') o = args[++i];
  else if (args[i] === '-w') w = args[++i];
  else if (args[i] === '--max-time') i += 1;
  else if (args[i].startsWith('http')) u = args[i];
}
let r = { code: 200, rc: 0, body: 'ok' };
if (u === 'https://www.58q8.com/api/health') {
  r = { code: 200, rc: 0, body: JSON.stringify({ ok: true, status: 'ok', build: { sha: '${NEW_SHA}', version: '${APP_VERSION}' } }) };
} else if (u === 'https://www.58q8.com/') {
  const n = Number(fs.readFileSync(process.env.COUNT_FILE, 'utf8')) + 1;
  fs.writeFileSync(process.env.COUNT_FILE, String(n));
  if (n === 1) r = { code: 200, rc: 28, body: '<title>58q8</title>' + 'x'.repeat(63700) };
  else r = { code: 200, rc: 0, body: '<title>58q8导航</title><span>180</span><span>1294</span>' + 'x'.repeat(520000) + '<footer>京ICP备13037175号</footer></html>' };
} else if (u === 'https://58q8.com/') {
  r = { code: 301, rc: 0, body: '' };
} else if (u.includes('nav-13c7322f7903')) {
  r = { code: 301, rc: 0, redirect: 'https://www.58q8.com/site/baidu', body: '' };
} else if (u.endsWith('/sitemap.xml')) {
  r = { code: 200, rc: 0, body: '<sitemapindex></sitemapindex>' };
} else if (u.endsWith('/robots.txt')) {
  r = { code: 200, rc: 0, body: 'User-agent: *\\nSitemap: https://www.58q8.com/sitemap.xml' };
} else if (u === 'https://www.58q8.com/en') {
  r = { code: 200, rc: 0, body: '<script type="application/ld+json">{}</script>' };
} else if (u === 'https://www.58q8.com/site/baidu') {
  r = { code: 200, rc: 0, body: '<section data-sub-links>旗下产品与服务</section>' };
}
if (o && o !== '/dev/null' && o.toLowerCase() !== 'nul') fs.writeFileSync(o, r.body, 'utf8');
if (w) process.stdout.write(w.replace('%{http_code}', String(r.code).padStart(3, '0')).replace('%{redirect_url}', r.redirect || ''));
process.exit(r.rc);
`,
      'utf8',
    );
    const verifyRun = extractStepRun(extractStepBlock(DEPLOY_YML, '生产验收'));
    const res = runBashFile(
      dir,
      'verify-retry.sh',
      `curl() { node "${posix(stub)}" "$@"; }\nsleep() { :; }\nexport SECONDS=0\n${verifyRun}\n`,
      {
        APP_VERSION,
        BUILD_SHA: NEW_SHA,
        DEPLOY_HEALTH_TIMEOUT_SEC: '2',
        GITHUB_OUTPUT: out,
        GITHUB_STEP_SUMMARY: sum,
        COUNT_FILE: countFile,
      },
      ROOT,
    );
    expect(res.status).toBe(0);
    expect(Number(readFileSync(countFile, 'utf8'))).toBe(2);
    const outputs = parseKv(out);
    expect(outputs.verdict).toBe('VERIFIED_VERSION');
    expect(outputs.public_complete).toBe('true');
    expect(outputs.rollback).toBe('false');
  });

  it('#3 API readiness 超时支持从 prod.env 读取且输出耗时/HTTP 码诊断 + 容器日志', () => {
    const dir = mkTmp('rootfix-ready-');
    const { res } = makeAtomicHarness(
      dir,
      `
printf 'DEPLOY_READY_TIMEOUT_SEC=240\n' >> "$PROD_ENV"
docker() { echo "stub-docker $*"; }
# 覆盖 date 验证超时的秒数读法与 prod.env 解析；直接测超时诊断字段。
curl() { printf '503'; return 22; }
DEPLOY_READY_TIMEOUT_SEC=1 wait_ready api
rc=$?
echo "WAIT_RC=$rc"
`,
    );
    const out = `${res.stdout}${res.stderr}`;
    expect(out).toContain('WAIT_RC=1');
    expect(out).toContain('elapsed=');
    expect(out).toContain('last_http=503');
    expect(out).toContain('stub-docker compose logs --tail=200 api');
    expect(DEPLOY_ATOMIC).toContain("grep -E '^DEPLOY_READY_TIMEOUT_SEC='");
  });

  it('#4 web /api/health 返回 status=degraded 时不得冒充健康（本地 fail、公网 INCONCLUSIVE）', () => {
    const dir = mkTmp('rootfix-degraded-');
    const { res: localRes } = makeAtomicHarness(
      dir,
      `
docker() { echo "stub-docker $*"; }
curl() {
  local args="$*"
  if [[ "$args" == *"127.0.0.1:3000/api/health"* ]]; then
    printf '{"ok":true,"status":"degraded","build":{"sha":"${NEW_SHA}","version":"${APP_VERSION}"}}'
    return 0
  fi
  return 0
}
DEPLOY_LOCAL_VERIFY_TIMEOUT_SEC=5 verify_local web
echo "LOCAL_RC=$?"
`,
    );
    expect(`${localRes.stdout}${localRes.stderr}`).toContain('degraded');
    expect(`${localRes.stdout}${localRes.stderr}`).toContain('LOCAL_RC=1');

    const out = join(dir, 'out');
    const sum = join(dir, 'sum');
    writeFileSync(out, '', 'utf8');
    writeFileSync(sum, '', 'utf8');
    const stub = join(dir, 'curl-deg.cjs');
    writeFileSync(
      stub,
      `
const fs = require('node:fs');
const args = process.argv.slice(2);
let o = null, w = '';
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '-o') o = args[++i];
  else if (args[i] === '-w') w = args[++i];
  else if (args[i] === '--max-time') i += 1;
}
const body = JSON.stringify({ ok: true, status: 'degraded', build: { sha: '${NEW_SHA}', version: '${APP_VERSION}' } });
if (o && o !== '/dev/null' && o.toLowerCase() !== 'nul') fs.writeFileSync(o, body, 'utf8');
if (w) process.stdout.write(w.replace('%{http_code}', '200').replace('%{redirect_url}', ''));
process.exit(0);
`,
      'utf8',
    );
    const verifyRun = extractStepRun(extractStepBlock(DEPLOY_YML, '生产验收'));
    const pubRes = runBashFile(
      dir,
      'verify-deg.sh',
      `curl() { node "${posix(stub)}" "$@"; }\nsleep() { :; }\nexport SECONDS=0\n${verifyRun}\n`,
      { APP_VERSION, BUILD_SHA: NEW_SHA, DEPLOY_HEALTH_TIMEOUT_SEC: '1', GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: sum },
      ROOT,
    );
    expect(pubRes.status).toBe(3);
    expect(parseKv(out).verdict).toBe('INCONCLUSIVE');
    expect(parseKv(out).rollback).toBe('false');
  });

  it('#5 DEPLOY_BASE_SHA 短 SHA 与完整 SHA 归一化匹配通过，不同/非法 SHA 明确报错', () => {
    const repo = initFixtureRepo();
    const shortVar = runPlanAndBaseGate({ repo, varBase: repo.baseShort, inputBase: repo.baseFull });
    expect(shortVar.status, shortVar.stderr).toBe(0);
    expect(shortVar.planOutputs.base_sha).toBe(repo.baseFull);
    expect(shortVar.planOutputs.var_base_full).toBe(repo.baseFull);

    const shortInput = runPlanAndBaseGate({ repo, varBase: repo.baseFull, inputBase: repo.baseShort });
    expect(shortInput.status, shortInput.stderr).toBe(0);
    expect(shortInput.planOutputs.base_sha).toBe(repo.baseFull);

    const mismatch = runPlanAndBaseGate({ repo, varBase: repo.headFull, inputBase: repo.baseShort });
    expect(mismatch.status).not.toBe(0);
    expect(mismatch.stdout + mismatch.stderr).toMatch(/不一致/);

    const invalid = runPlanAndBaseGate({ repo, varBase: 'not-a-sha!', inputBase: '' });
    expect(invalid.status).not.toBe(0);
    expect(invalid.stdout + invalid.stderr).toMatch(/非法|40 位/);
  });

  it('#6 target=both 分别判定 web/api，web 坏 api 好时记录 PARTIAL_API_ONLY 且自动回滚不连带 api', () => {
    const dir = mkTmp('rootfix-partial-');
    const goodHome = '<title>58q8导航</title><span>180</span><span>1294</span>' + 'x'.repeat(520000);
    const homeFile = join(dir, 'home.html');
    writeFileSync(homeFile, goodHome, 'utf8');
    const { root, res } = makeAtomicHarness(
      dir,
      `
docker() { echo "stub-docker $*"; }
curl() {
  local out="" w="" url=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      -o) out="$2"; shift 2 ;;
      -w) w="$2"; shift 2 ;;
      --max-time) shift 2 ;;
      http://*|https://*) url="$1"; shift ;;
      *) shift ;;
    esac
  done
  case "$url" in
    http://127.0.0.1:3000/api/health)
      printf '{"ok":true,"status":"ok","build":{"sha":"${OLD_SHA}","version":"${APP_VERSION}"}}'
      return 0 ;;
    http://127.0.0.1:8787/api/health)
      printf '{"ok":true,"status":"ok","build":{"sha":"${NEW_SHA}","version":"${APP_VERSION}"}}'
      return 0 ;;
    http://127.0.0.1:8787/api/ready|http://127.0.0.1:8787/api/similar*)
      if [[ -n "$w" ]]; then printf '200'; fi; return 0 ;;
    *)
      if [[ -n "$w" ]]; then printf '500'; fi; return 0 ;;
  esac
}
snapshot_env_version
write_deploy_meta "both" "web,api" "${NEW_SHA}" "PENDING" ""
DEPLOY_LOCAL_VERIFY_TIMEOUT_SEC=5 verify_local web api
echo "VERIFY_RC=$?"
cat "$ROOT/rollback/last-deploy.meta"
`,
    );
    const out = `${res.stdout}${res.stderr}`;
    expect(out).toContain('LOCAL_VERIFY_WEB=fail');
    expect(out).toContain('LOCAL_VERIFY_API=ok');
    expect(out).toContain('LOCAL_VERIFY_RESULT=PARTIAL_API_ONLY');
    expect(out).toContain('FAILED_SERVICES=web');
    expect(out).toContain('VERIFY_RC=1');

    // 再验证 deploy-atomic.sh --rollback 在 auto 模式下只回滚 web，不连带回滚健康的 api！
    mkdirSync(join(root, 'rollback'), { recursive: true });
    writeFileSync(join(root, 'api/main.mjs'), 'NEW_API', 'utf8');
    writeFileSync(join(root, 'api/main.mjs.bak-prev'), 'OLD_API', 'utf8');
    mkdirSync(join(root, 'web/apps/web/.next'), { recursive: true });
    writeFileSync(join(root, 'web/apps/web/.next/BUILD_ID'), 'NEW_WEB', 'utf8');
    const tarStage = join(dir, 'prev-web');
    mkdirSync(tarStage, { recursive: true });
    writeFileSync(join(tarStage, 'BUILD_ID'), 'OLD_WEB', 'utf8');
    const tarPath = join(root, 'rollback/next-20261224.tgz');
    const tarRes = spawnSync('tar', ['-czf', tarPath, '-C', tarStage, 'BUILD_ID'], { encoding: 'utf8' });
    expect(tarRes.status).toBe(0);
    writeFileSync(join(root, 'prod.env'), `NAVHUB_BUILD_SHA=${NEW_SHA}\nNAVHUB_APP_VERSION=1.6.0\nNAVHUB_VERSION=1.6.0\n`, 'utf8');

    const rbDir = posix(dir).replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);
    const rbRoot = posix(root).replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);
    const rbScript = `
set -euo pipefail
mkdir -p "${rbDir}/bin"
cat > "${rbDir}/bin/docker" <<'EOF'
#!/usr/bin/env bash
echo "docker $*"
EOF
cat > "${rbDir}/bin/curl" <<'EOF'
#!/usr/bin/env bash
out=""
fmt=""
url=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    -w) fmt="$2"; shift 2 ;;
    --max-time) shift 2 ;;
    http://*|https://*) url="$1"; shift ;;
    *) shift ;;
  esac
done
body='{"ok":true}'
case "$url" in
  *"/api/health"*) body='{"ok":true,"status":"ok","build":{"sha":"${OLD_SHA}"}}' ;;
  *"127.0.0.1:3000/"*) body='<html><body>ok</body></html>' ;;
esac
if [[ -n "$out" && "$out" != "/dev/null" ]]; then
  printf '%s' "$body" > "$out"
elif [[ -z "$fmt" && -z "$out" ]]; then
  printf '%s' "$body"
fi
if [[ -n "$fmt" ]]; then
  printf '%s' "$fmt" | sed 's/%{http_code}/200/g'
fi
exit 0
EOF
chmod +x "${rbDir}/bin/docker" "${rbDir}/bin/curl"
export PATH="${rbDir}/bin:$PATH"
export DEPLOY_READY_TIMEOUT_SEC=2
export DEPLOY_WEB_READY_TIMEOUT_SEC=2
# 以可注入 ROOT 的方式运行真实 --rollback 分支逻辑（不改生产路径）。
sed -e 's|^ROOT="/www/wwwroot/www.58q8.com"|ROOT="${rbRoot}"|' "${posix(resolve(ROOT, 'scripts/ops/deploy-atomic.sh'))}" > "${rbDir}/atomic-rb.sh"
bash "${rbDir}/atomic-rb.sh" --rollback
`;
    const rbRes = runBashFile(dir, 'rb.sh', rbScript, {}, dir);
    const rbOut = `${rbRes.stdout}${rbRes.stderr}`;
    expect(rbRes.status, rbOut).toBe(0);
    expect(rbOut).toContain('ROLLBACK_SCOPE_APPLIED=web:1,api:0');
    expect(rbOut).toContain('PARTIAL_ROLLBACK_ENV_KEPT');
    expect(readFileSync(join(root, 'api/main.mjs'), 'utf8')).toBe('NEW_API');
    expect(readFileSync(join(root, 'web/apps/web/.next/BUILD_ID'), 'utf8')).toBe('OLD_WEB');
  });
});
