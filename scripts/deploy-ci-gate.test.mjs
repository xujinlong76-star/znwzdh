import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  checkDeployWorkflowGate,
  checkExemptionShrinkOnly,
  evaluateDeployGate,
  loadCiSpec,
  validateExemptions,
} from './lib/deploy-ci-gate.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEPLOY_PATH = process.env.NAVHUB_DEPLOY_PATH || resolve(ROOT, '.github/workflows/deploy.yml');
const CI_PATH = process.env.NAVHUB_CI_PATH || resolve(ROOT, '.github/workflows/ci.yml');
const EXEMPTIONS_PATH =
  process.env.NAVHUB_DEPLOY_EXEMPTIONS_PATH || resolve(ROOT, '.github/deploy-ci-exemptions.json');
const CLI_SCRIPT = resolve(ROOT, 'scripts/deploy-ci-gate.mjs');

const CI_SOURCE = readFileSync(CI_PATH, 'utf8');
const CI_SPEC = loadCiSpec(CI_SOURCE);
const DEPLOY_SOURCE = readFileSync(DEPLOY_PATH, 'utf8');

const TARGET_SHA = '45f08ef312c5c1c57879274e4720afe88849afad';
const TODAY = '2026-12-30';
const REPO = 'xujinlong76-star/znwzdh';
const MAIN_REF = 'refs/heads/main';
const GIT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe';
const BASH = process.platform === 'win32' && existsSync(GIT_BASH) ? GIT_BASH : 'bash';

const tmpDirs = [];
afterAll(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop(), { recursive: true, force: true });
  }
});

function mkTmp(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function makeAllJobs(overrides = {}, { ciPassed = 'success', includeManual = true } = {}) {
  const jobs = [];
  let id = 1000;
  for (const inst of CI_SPEC.expectedInstances) {
    const ov = overrides[inst.displayName] ?? overrides[inst.jobId];
    const status = ov?.status ?? 'completed';
    const conclusion =
      ov && Object.hasOwn(ov, 'conclusion')
        ? ov.conclusion
        : status === 'completed'
          ? 'success'
          : null;
    jobs.push({
      id: id++,
      name: inst.displayName,
      status,
      conclusion,
    });
  }
  if (ciPassed !== 'omit') {
    const status = typeof ciPassed === 'string' ? 'completed' : (ciPassed.status ?? 'completed');
    const conclusion = typeof ciPassed === 'string' ? ciPassed : (ciPassed.conclusion ?? null);
    jobs.push({
      id: id++,
      name: CI_SPEC.ciPassedName,
      status,
      conclusion,
    });
  }
  if (includeManual) {
    for (const m of CI_SPEC.manualOnlyJobs) {
      const ov = overrides[m.displayName] ?? overrides[m.jobId];
      jobs.push({
        id: id++,
        name: m.displayName,
        status: ov?.status ?? 'completed',
        conclusion: ov?.conclusion ?? 'skipped',
      });
    }
  }
  return jobs;
}

function makeRun(overrides = {}) {
  return {
    id: 51559096533,
    head_sha: TARGET_SHA,
    head_branch: 'main',
    event: 'push',
    status: 'completed',
    conclusion: 'success',
    run_attempt: 1,
    created_at: '2026-12-24T09:48:45Z',
    html_url: `https://github.com/${REPO}/actions/runs/51559096533`,
    ...overrides,
  };
}

function makeMockFetch({ runs, jobsByRunId = {}, jobPagesByRunId = null, statusOverrides = {} }) {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    calls.push({ url: String(url), auth: Boolean(init?.headers?.Authorization) });
    const u = new URL(String(url));
    if (statusOverrides[u.pathname]) {
      const s = statusOverrides[u.pathname];
      return new Response(JSON.stringify(s.body ?? { message: s.message ?? 'error' }), {
        status: s.status,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (u.pathname.endsWith('/actions/workflows/ci.yml/runs')) {
      return new Response(JSON.stringify({ total_count: runs.length, workflow_runs: runs }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    const jobsMatch = u.pathname.match(/\/actions\/runs\/(\d+)\/jobs$/);
    if (jobsMatch) {
      const runId = Number(jobsMatch[1]);
      const page = Number(u.searchParams.get('page') || '1');
      if (jobPagesByRunId && jobPagesByRunId[runId]) {
        const pages = jobPagesByRunId[runId];
        const slice = pages[page - 1] ?? [];
        const total = pages.reduce((acc, p) => acc + p.length, 0);
        return new Response(JSON.stringify({ total_count: total, jobs: slice }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      const list = jobsByRunId[runId] ?? [];
      return new Response(JSON.stringify({ total_count: list.length, jobs: list }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ message: `unexpected url: ${url}` }), { status: 404 });
  };
  return { fetchFn, calls };
}

function makeExemptionEntry(overrides = {}) {
  return {
    job: 'verify-gates',
    jobName: '门禁接线（boundaries / 文档生成物）',
    reason: '主干 run 51559096533 失败步骤：文件行数棘轮、文档文件索引一致性、跨生成物一致性',
    owner: 'xujinlong76-star',
    evidence: 'https://github.com/xujinlong76-star/znwzdh/actions/runs/51559096533',
    addedAt: '2026-12-30',
    expiresAt: '2027-01-06',
    sourceRunId: 51559096533,
    sourceSha: TARGET_SHA,
    ...overrides,
  };
}

function makeExemptionDoc(entries, overrides = {}) {
  return {
    schemaVersion: 1,
    policy: {
      mode: 'shrink-only',
      weeklyCleanupTarget: 1,
      maxTtlDays: 45,
      note: '测试豁免清单',
    },
    baselineMaxCount: entries.length,
    initialCount: entries.length,
    updatedAt: '2026-12-30',
    entries,
    ...overrides,
  };
}

function extractJobBlock(yml, jobId) {
  const normalized = yml.replace(/\r\n/g, '\n');
  const jobsIdx = normalized.indexOf('\njobs:\n');
  expect(jobsIdx, 'workflow 缺少 jobs: 段').toBeGreaterThanOrEqual(0);
  const body = normalized.slice(jobsIdx + 1);
  const re = new RegExp(`^  ${jobId}:\\s*$`, 'm');
  const m = body.match(re);
  if (!m) return null;
  const start = m.index;
  const rest = body.slice(start + m[0].length);
  const next = rest.search(/\n  [a-zA-Z0-9_-]+:\s*$/m);
  return next >= 0 ? body.slice(start, start + m[0].length + next) : body.slice(start);
}

function extractStepRun(jobBlock, stepNameFragment) {
  const marker = `- name: ${stepNameFragment}`;
  const start = jobBlock.indexOf(marker);
  expect(start, `未找到步骤: ${marker}`).toBeGreaterThanOrEqual(0);
  const rest = jobBlock.slice(start + marker.length);
  const next = rest.match(/\n      - (?:name|uses): /);
  const stepBlock = next ? jobBlock.slice(start, start + marker.length + next.index) : jobBlock.slice(start);
  const runIdx = stepBlock.indexOf('\n        run: |\n');
  expect(runIdx, `步骤 ${stepNameFragment} 缺少 run: |`).toBeGreaterThanOrEqual(0);
  return stepBlock
    .slice(runIdx + '\n        run: |\n'.length)
    .split('\n')
    .map((line) => (line.startsWith('          ') ? line.slice(10) : line))
    .join('\n');
}

describe('deploy.yml CI 分级闸门接线守卫（旧版证伪 + 新版转绿）', () => {
  it('当前 deploy.yml 必须包含前置 gate job 并强制 deploy 依赖 needs.gate.result == success', () => {
    const result = checkDeployWorkflowGate(DEPLOY_SOURCE);
    expect(result.ok, `deploy.yml 缺少 CI 闸门:\n- ${result.problems.join('\n- ')}`).toBe(true);
  });

  it('反向证伪：旧版无 gate 的 deploy.yml 结构会被守卫拦截（红 SHA 原本可直入 deploy）', () => {
    const legacyDeploy = DEPLOY_SOURCE
      .replace(/\r\n/g, '\n')
      .replace(/\n  gate:\n[\s\S]*?(?=\n  deploy:\n)/, '\n')
      .replace(/needs:\s*\[plan,\s*gate\]/, 'needs: plan')
      .replace(/\s*&&\s*needs\.gate\.result\s*==\s*'success'/, '');
    const check = checkDeployWorkflowGate(legacyDeploy);
    expect(check.ok).toBe(false);
    expect(check.problems.some((p) => p.includes('gate'))).toBe(true);

    // 语义仿真：无 gate 时只要 dry_run=false，哪怕 CI 全红 SHA 也能直接进入 deploy
    const legacyDeployBlock = extractJobBlock(legacyDeploy, 'deploy');
    expect(legacyDeployBlock).not.toBeNull();
    const legacyHasGateDep = /needs:[^\n]*\bgate\b/.test(legacyDeployBlock);
    expect(legacyHasGateDep).toBe(false);
  });

  it('变异证伪：删掉 needs.gate.result == success 或让 skip_tests 绕过 gate 都必须判红', () => {
    const normalized = DEPLOY_SOURCE.replace(/\r\n/g, '\n');
    const withoutResultCheck = normalized.replace(/\s*&&\s*needs\.gate\.result\s*==\s*'success'/, '');
    expect(withoutResultCheck).not.toBe(normalized);
    const r1 = checkDeployWorkflowGate(withoutResultCheck);
    expect(r1.ok).toBe(false);
    expect(r1.problems.some((p) => p.includes('needs.gate.result'))).toBe(true);

    const gateBypassedBySkip = normalized.replace(
      /(  gate:\n[\s\S]*?if:\s*\$\{\{[^\n]*)(\}\})/,
      "$1 && inputs.skip_tests != true $2",
    );
    expect(gateBypassedBySkip).not.toBe(normalized);
    const r2 = checkDeployWorkflowGate(gateBypassedBySkip);
    expect(r2.ok).toBe(false);
    expect(r2.problems.some((p) => p.includes('skip_tests'))).toBe(true);
  });

  it('端到端行为仿真：从 deploy.yml 抽取 gate 步骤真实 shell，红 SHA 阻断 / 豁免子集放行 / 全绿放行', () => {
    const gateBlock = extractJobBlock(DEPLOY_SOURCE, 'gate');
    expect(gateBlock, 'deploy.yml 缺少 gate job').not.toBeNull();
    const stepRun = extractStepRun(gateBlock, '校验目标 SHA 的 ci-passed');

    const runScenario = (fixture, exemptionsDoc) => {
      const dir = mkTmp('deploy-gate-e2e-');
      const fixtureFile = join(dir, 'api-fixture.json');
      const preloadFile = join(dir, 'mock-fetch.mjs');
      const exFile = join(dir, 'exemptions.json');
      const ghOut = join(dir, 'github_output');
      const ghSum = join(dir, 'github_summary');
      writeFileSync(fixtureFile, JSON.stringify(fixture), 'utf8');
      writeFileSync(exFile, JSON.stringify(exemptionsDoc), 'utf8');
      writeFileSync(ghOut, '', 'utf8');
      writeFileSync(ghSum, '', 'utf8');
      writeFileSync(
        preloadFile,
        `import { readFileSync } from 'node:fs';
const fx = JSON.parse(readFileSync(${JSON.stringify(fixtureFile)}, 'utf8'));
globalThis.fetch = async (url) => {
  const u = new URL(String(url));
  if (u.pathname.endsWith('/actions/workflows/ci.yml/runs')) {
    return new Response(JSON.stringify({ total_count: fx.runs.length, workflow_runs: fx.runs }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (/\\/actions\\/runs\\/\\d+\\/jobs$/.test(u.pathname)) {
    return new Response(JSON.stringify({ total_count: fx.jobs.length, jobs: fx.jobs }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return new Response('{}', { status: 404 });
};
`,
        'utf8',
      );
      const patchedRun = stepRun
        .replace('.github/deploy-ci-exemptions.json', exFile.replace(/\\/g, '/'))
        .replace('.github/workflows/ci.yml', CI_PATH.replace(/\\/g, '/'));
      const shFile = join(dir, 'gate.sh');
      writeFileSync(shFile, patchedRun, 'utf8');
      const res = spawnSync(BASH, [shFile], {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 30_000,
        env: {
          ...process.env,
          GH_TOKEN: 'stub-token-never-used',
          GITHUB_REPOSITORY: REPO,
          TARGET_SHA,
          TARGET_REF: MAIN_REF,
          GITHUB_OUTPUT: ghOut,
          GITHUB_STEP_SUMMARY: ghSum,
          NODE_OPTIONS: `--import=${pathToFileURL(preloadFile).href}`,
        },
      });
      return {
        status: res.status,
        out: `${res.stdout ?? ''}${res.stderr ?? ''}`,
        outputs: readFileSync(ghOut, 'utf8'),
        summary: readFileSync(ghSum, 'utf8'),
      };
    };

    const utcToday = new Date().toISOString().slice(0, 10);
    const plusDays = (days) => {
      const d = new Date(`${utcToday}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + days);
      return d.toISOString().slice(0, 10);
    };
    const redDoc = makeExemptionDoc([
      makeExemptionEntry({ addedAt: utcToday, expiresAt: plusDays(7) }),
    ], { updatedAt: utcToday });
    const unexemptedRed = runScenario(
      {
        runs: [makeRun({ conclusion: 'failure' })],
        jobs: makeAllJobs({ 'audit': { conclusion: 'failure' } }, { ciPassed: 'failure' }),
      },
      redDoc,
    );
    expect(unexemptedRed.status, unexemptedRed.out).toBe(1);
    expect(unexemptedRed.outputs).toContain('verdict=blocked-new-red');

    const exemptedSubset = runScenario(
      {
        runs: [makeRun({ conclusion: 'failure' })],
        jobs: makeAllJobs({ 'verify-gates': { conclusion: 'failure' } }, { ciPassed: 'failure' }),
      },
      redDoc,
    );
    expect(exemptedSubset.status, exemptedSubset.out).toBe(0);
    expect(exemptedSubset.outputs).toContain('verdict=exempted-pass');

    const allGreen = runScenario(
      {
        runs: [makeRun({ conclusion: 'success' })],
        jobs: makeAllJobs({}, { ciPassed: 'success' }),
      },
      makeExemptionDoc([]),
    );
    expect(allGreen.status, allGreen.out).toBe(0);
    expect(allGreen.outputs).toContain('verdict=all-green');
    expect(allGreen.outputs).toContain('mode=strict-all-green');
  });
});

describe('loadCiSpec（从真实 ci.yml 动态解析 14 个上游 job 与分片）', () => {
  it('准确解析 14 个聚合 job、23 个必需实例与手动 job seo-audit-prod', () => {
    expect(CI_SPEC.requiredJobIds).toHaveLength(14);
    expect(CI_SPEC.requiredJobIds).toContain('test-sqlite');
    expect(CI_SPEC.requiredJobIds).toContain('test-e2e');
    expect(CI_SPEC.requiredJobIds).not.toContain('seo-audit-prod');
    expect(CI_SPEC.requiredJobIds).not.toContain('ci-passed');
    expect(CI_SPEC.expectedInstances).toHaveLength(23);
    expect(CI_SPEC.ciPassedName).toBe('CI 整体通过 (All Checks Passed)');
    expect(CI_SPEC.manualOnlyJobs.map((m) => m.jobId)).toEqual(['seo-audit-prod']);
  });
});

describe('evaluateDeployGate 单测（全绿 / 豁免子集 / 新增红 / 清零收紧 / 非豁免态）', () => {
  it('全绿 SHA（空清单）：strict-all-green 放行', async () => {
    const { fetchFn } = makeMockFetch({
      runs: [makeRun({ conclusion: 'success' })],
      jobsByRunId: { 51559096533: makeAllJobs({}, { ciPassed: 'success' }) },
    });
    const res = await evaluateDeployGate({
      repo: REPO,
      sha: TARGET_SHA,
      ref: MAIN_REF,
      ciSpec: CI_SPEC,
      exemptionsDoc: makeExemptionDoc([]),
      today: TODAY,
      fetchFn,
      token: 'test-token',
    });
    expect(res.allow).toBe(true);
    expect(res.verdict).toBe('all-green');
    expect(res.mode).toBe('strict-all-green');
  });

  it('清单清零后自动收紧：哪怕仅 1 个 job 失败也必须阻断', async () => {
    const { fetchFn } = makeMockFetch({
      runs: [makeRun({ conclusion: 'failure' })],
      jobsByRunId: {
        51559096533: makeAllJobs({ 'verify-gates': { conclusion: 'failure' } }, { ciPassed: 'failure' }),
      },
    });
    const res = await evaluateDeployGate({
      repo: REPO,
      sha: TARGET_SHA,
      ref: MAIN_REF,
      ciSpec: CI_SPEC,
      exemptionsDoc: makeExemptionDoc([]),
      today: TODAY,
      fetchFn,
      token: 'test-token',
    });
    expect(res.allow).toBe(false);
    expect(res.verdict).toBe('blocked-strict-all-green');
  });

  it('失败集是有效豁免清单的严格子集且无新增红时放行，并提示已转绿可收紧条目', async () => {
    const e1 = makeExemptionEntry();
    const e2 = makeExemptionEntry({
      job: 'test-e2e',
      jobName: '浏览器 E2E 自动化测试（Playwright，分片 5/8）',
      expiresAt: '2027-01-13',
    });
    const { fetchFn } = makeMockFetch({
      runs: [makeRun({ conclusion: 'failure' })],
      jobsByRunId: {
        51559096533: makeAllJobs({ 'verify-gates': { conclusion: 'failure' } }, { ciPassed: 'failure' }),
      },
    });
    const res = await evaluateDeployGate({
      repo: REPO,
      sha: TARGET_SHA,
      ref: MAIN_REF,
      ciSpec: CI_SPEC,
      exemptionsDoc: makeExemptionDoc([e1, e2]),
      today: TODAY,
      fetchFn,
      token: 'test-token',
    });
    expect(res.allow).toBe(true);
    expect(res.verdict).toBe('exempted-pass');
    expect(res.exemptedFailures).toHaveLength(1);
    expect(res.resolvedExemptions).toHaveLength(1);
    expect(res.resolvedExemptions[0].jobName).toContain('分片 5/8');
  });

  it('新增红（未豁免 job 或未豁免矩阵分片）必须阻断', async () => {
    const e5 = makeExemptionEntry({
      job: 'test-e2e',
      jobName: '浏览器 E2E 自动化测试（Playwright，分片 5/8）',
    });
    const { fetchFn } = makeMockFetch({
      runs: [makeRun({ conclusion: 'failure' })],
      jobsByRunId: {
        51559096533: makeAllJobs(
          {
            '浏览器 E2E 自动化测试（Playwright，分片 5/8）': { conclusion: 'failure' },
            '浏览器 E2E 自动化测试（Playwright，分片 1/8）': { conclusion: 'failure' },
          },
          { ciPassed: 'failure' },
        ),
      },
    });
    const res = await evaluateDeployGate({
      repo: REPO,
      sha: TARGET_SHA,
      ref: MAIN_REF,
      ciSpec: CI_SPEC,
      exemptionsDoc: makeExemptionDoc([e5]),
      today: TODAY,
      fetchFn,
      token: 'test-token',
    });
    expect(res.allow).toBe(false);
    expect(res.verdict).toBe('blocked-new-red');
    expect(res.unexemptedFailures.map((f) => f.jobName)).toEqual([
      '浏览器 E2E 自动化测试（Playwright，分片 1/8）',
    ]);
  });

  it.each(['cancelled', 'timed_out', 'skipped', 'action_required', 'startup_failure', 'neutral', null])(
    '已豁免 job 出现非 failure 结论 %j 时仍不可豁免，必须阻断',
    async (conclusion) => {
      const { fetchFn } = makeMockFetch({
        runs: [makeRun({ conclusion: 'failure' })],
        jobsByRunId: {
          51559096533: makeAllJobs(
            { 'verify-gates': { conclusion } },
            { ciPassed: 'failure' },
          ),
        },
      });
      const res = await evaluateDeployGate({
        repo: REPO,
        sha: TARGET_SHA,
        ref: MAIN_REF,
        ciSpec: CI_SPEC,
        exemptionsDoc: makeExemptionDoc([makeExemptionEntry()]),
        today: TODAY,
        fetchFn,
        token: 'test-token',
      });
      expect(res.allow).toBe(false);
      expect(res.verdict).toBe('blocked-incomplete-or-nonexemptible');
    },
  );

  it('缺失分片、CI 排队、无 CI run、非 main 分支、PR docs_only run、ci-passed 异常失败均阻断', async () => {
    // 缺失 test-sqlite 分片 3/3
    const missingJobs = makeAllJobs({}, { ciPassed: 'success' }).filter(
      (j) => j.name !== '测试（SQLite 默认方言，分片 3/3）',
    );
    const rMissing = await evaluateDeployGate({
      repo: REPO,
      sha: TARGET_SHA,
      ref: MAIN_REF,
      ciSpec: CI_SPEC,
      exemptionsDoc: makeExemptionDoc([]),
      today: TODAY,
      fetchFn: makeMockFetch({ runs: [makeRun()], jobsByRunId: { 51559096533: missingJobs } }).fetchFn,
    });
    expect(rMissing.allow).toBe(false);
    expect(rMissing.missingInstances).toContain('测试（SQLite 默认方言，分片 3/3）');

    // 最新 run 仍在 queued（即便有旧 completed run）
    const rQueued = await evaluateDeployGate({
      repo: REPO,
      sha: TARGET_SHA,
      ref: MAIN_REF,
      ciSpec: CI_SPEC,
      exemptionsDoc: makeExemptionDoc([]),
      today: TODAY,
      fetchFn: makeMockFetch({
        runs: [
          makeRun({ id: 100, status: 'completed', conclusion: 'success', created_at: '2026-12-24T01:00:00Z' }),
          makeRun({ id: 200, status: 'queued', conclusion: null, created_at: '2026-12-24T02:00:00Z' }),
        ],
        jobsByRunId: { 100: makeAllJobs() },
      }).fetchFn,
    });
    expect(rQueued.allow).toBe(false);
    expect(rQueued.verdict).toBe('ci-pending');

    // 无 run
    const rNone = await evaluateDeployGate({
      repo: REPO,
      sha: TARGET_SHA,
      ref: MAIN_REF,
      ciSpec: CI_SPEC,
      exemptionsDoc: makeExemptionDoc([]),
      today: TODAY,
      fetchFn: makeMockFetch({ runs: [] }).fetchFn,
    });
    expect(rNone.allow).toBe(false);
    expect(rNone.verdict).toBe('missing-ci-run');

    // 只存在 pull_request 事件的 docs_only run -> 不得作为生产部署依据
    const rPrOnly = await evaluateDeployGate({
      repo: REPO,
      sha: TARGET_SHA,
      ref: MAIN_REF,
      ciSpec: CI_SPEC,
      exemptionsDoc: makeExemptionDoc([]),
      today: TODAY,
      fetchFn: makeMockFetch({
        runs: [makeRun({ event: 'pull_request', head_branch: 'feat/x' })],
        jobsByRunId: { 51559096533: makeAllJobs() },
      }).fetchFn,
    });
    expect(rPrOnly.allow).toBe(false);
    expect(rPrOnly.verdict).toBe('missing-ci-run');

    // 非 main 分支
    const rRef = await evaluateDeployGate({
      repo: REPO,
      sha: TARGET_SHA,
      ref: 'refs/heads/feat/not-main',
      ciSpec: CI_SPEC,
      exemptionsDoc: makeExemptionDoc([]),
      today: TODAY,
      fetchFn: makeMockFetch({ runs: [makeRun()], jobsByRunId: { 51559096533: makeAllJobs() } }).fetchFn,
    });
    expect(rRef.allow).toBe(false);
    expect(rRef.verdict).toBe('invalid-ref');

    // 0 个上游失败但 ci-passed 报 failure
    const rCiBad = await evaluateDeployGate({
      repo: REPO,
      sha: TARGET_SHA,
      ref: MAIN_REF,
      ciSpec: CI_SPEC,
      exemptionsDoc: makeExemptionDoc([makeExemptionEntry()]),
      today: TODAY,
      fetchFn: makeMockFetch({
        runs: [makeRun({ conclusion: 'failure' })],
        jobsByRunId: { 51559096533: makeAllJobs({}, { ciPassed: 'failure' }) },
      }).fetchFn,
    });
    expect(rCiBad.allow).toBe(false);
    expect(rCiBad.verdict).toBe('ci-passed-failed-without-upstream-red');
  });

  it('旧 run 被取消后重跑新 run 全绿：选取最新 run 放行，并支持多页 jobs 分页抓取', async () => {
    const all = makeAllJobs({}, { ciPassed: 'success' });
    const page1 = all.slice(0, 12);
    const page2 = all.slice(12);
    const { fetchFn } = makeMockFetch({
      runs: [
        makeRun({ id: 101, status: 'completed', conclusion: 'cancelled', created_at: '2026-12-24T01:00:00Z' }),
        makeRun({ id: 102, status: 'completed', conclusion: 'success', created_at: '2026-12-24T03:00:00Z' }),
      ],
      jobPagesByRunId: { 102: [page1, page2] },
    });
    const res = await evaluateDeployGate({
      repo: REPO,
      sha: TARGET_SHA,
      ref: MAIN_REF,
      ciSpec: CI_SPEC,
      exemptionsDoc: makeExemptionDoc([]),
      today: TODAY,
      fetchFn,
      token: 'secret-token',
    });
    expect(res.allow).toBe(true);
    expect(res.ciRunId).toBe(102);
  });

  it('GitHub API 返回 403/500 时 fail-closed 阻断且不泄露 token', async () => {
    const secret = 'ghp_super_secret_token_value_123456';
    const { fetchFn } = makeMockFetch({
      runs: [],
      statusOverrides: {
        [`/repos/${REPO}/actions/workflows/ci.yml/runs`]: { status: 403, message: 'API rate limit exceeded' },
      },
    });
    const res = await evaluateDeployGate({
      repo: REPO,
      sha: TARGET_SHA,
      ref: MAIN_REF,
      ciSpec: CI_SPEC,
      exemptionsDoc: makeExemptionDoc([]),
      today: TODAY,
      fetchFn,
      token: secret,
    });
    expect(res.allow).toBe(false);
    expect(res.verdict).toBe('api-error');
    expect(JSON.stringify(res)).not.toContain(secret);
  });
});

describe('豁免清单格式、到期日、周清节奏与只许缩不许扩校验', () => {
  it('仓库内 .github/deploy-ci-exemptions.json 格式合法、归因齐全、按周错峰且未过期', () => {
    const doc = JSON.parse(readFileSync(EXEMPTIONS_PATH, 'utf8'));
    const res = validateExemptions(doc, CI_SPEC, { today: new Date().toISOString().slice(0, 10) });
    expect(res.ok, `豁免清单校验失败:\n- ${res.problems.join('\n- ')}`).toBe(true);
  });

  it('拒绝非法 schema、占位理由、假日期、超期 TTL、重复项、豁免 ci-passed / 手动 job、同日扎堆到期', () => {
    const cases = [
      ['豁免 ci-passed', makeExemptionDoc([makeExemptionEntry({ job: 'ci-passed', jobName: CI_SPEC.ciPassedName })])],
      ['豁免手动 job', makeExemptionDoc([makeExemptionEntry({ job: 'seo-audit-prod', jobName: '运行时线上检查（生产预览，非 PR 门禁）' })])],
      ['占位理由 TODO', makeExemptionDoc([makeExemptionEntry({ reason: 'TODO' })])],
      ['假日期 2027-02-30', makeExemptionDoc([makeExemptionEntry({ expiresAt: '2027-02-30' })])],
      ['超过 maxTtlDays', makeExemptionDoc([makeExemptionEntry({ expiresAt: '2027-04-01' })])],
      ['重复条目', makeExemptionDoc([makeExemptionEntry(), makeExemptionEntry()])],
      [
        '同日扎堆到期违反每周清一项',
        makeExemptionDoc([
          makeExemptionEntry(),
          makeExemptionEntry({
            job: 'test-postgres',
            jobName: '跨方言测试（PostgreSQL）',
            expiresAt: '2027-01-06',
          }),
        ]),
      ],
      ['entries 超出 baselineMaxCount', makeExemptionDoc([makeExemptionEntry()], { baselineMaxCount: 0 })],
      ['非 shrink-only 模式', makeExemptionDoc([], { policy: { mode: 'open', weeklyCleanupTarget: 1, maxTtlDays: 45 } })],
      ['sourceSha 非 40 位', makeExemptionDoc([makeExemptionEntry({ sourceSha: '45f08ef' })])],
      ['jobName 与 ci.yml 不匹配', makeExemptionDoc([makeExemptionEntry({ jobName: 'wrong-name' })])],
    ];
    for (const [label, doc] of cases) {
      const res = validateExemptions(doc, CI_SPEC, { today: TODAY });
      expect(res.ok, `${label} 应当被拒绝`).toBe(false);
    }
  });

  it('到期日当天仍有效，次日立即失效并阻断部署', async () => {
    const doc = makeExemptionDoc([makeExemptionEntry({ expiresAt: '2027-01-06' })]);
    expect(validateExemptions(doc, CI_SPEC, { today: '2027-01-06' }).ok).toBe(true);
    const expiredCheck = validateExemptions(doc, CI_SPEC, { today: '2027-01-07' });
    expect(expiredCheck.ok).toBe(false);
    expect(expiredCheck.expiredEntries).toHaveLength(1);

    const { fetchFn } = makeMockFetch({
      runs: [makeRun({ conclusion: 'failure' })],
      jobsByRunId: {
        51559096533: makeAllJobs({ 'verify-gates': { conclusion: 'failure' } }, { ciPassed: 'failure' }),
      },
    });
    const gateRes = await evaluateDeployGate({
      repo: REPO,
      sha: TARGET_SHA,
      ref: MAIN_REF,
      ciSpec: CI_SPEC,
      exemptionsDoc: doc,
      today: '2027-01-07',
      fetchFn,
    });
    expect(gateRes.allow).toBe(false);
    expect(gateRes.verdict).toBe('invalid-exemptions');
  });

  it('只许缩不许扩：可删除收紧，禁止新增、替换、延期、抬高基线或在清零后重启豁免', () => {
    const e1 = makeExemptionEntry();
    const e2 = makeExemptionEntry({
      job: 'test-postgres',
      jobName: '跨方言测试（PostgreSQL）',
      expiresAt: '2027-01-13',
    });
    const prev = makeExemptionDoc([e1, e2]);

    // 缩减 1 项并下调基线：通过
    const shrunk = makeExemptionDoc([e2]);
    expect(checkExemptionShrinkOnly(prev, shrunk, CI_SPEC, { today: TODAY }).ok).toBe(true);

    // 清零：通过
    const cleared = makeExemptionDoc([]);
    expect(checkExemptionShrinkOnly(prev, cleared, CI_SPEC, { today: TODAY }).ok).toBe(true);

    // 新增 1 项：拒绝
    const e3 = makeExemptionEntry({
      job: 'audit',
      jobName: '依赖审计',
      expiresAt: '2027-01-20',
    });
    expect(checkExemptionShrinkOnly(prev, makeExemptionDoc([e1, e2, e3]), CI_SPEC, { today: TODAY }).ok).toBe(false);

    // 数量不变但偷梁换柱：拒绝
    expect(checkExemptionShrinkOnly(prev, makeExemptionDoc([e1, e3]), CI_SPEC, { today: TODAY }).ok).toBe(false);

    // 静默延长到期日：拒绝
    const extended = makeExemptionDoc([{ ...e1, expiresAt: '2027-01-20' }, e2]);
    expect(checkExemptionShrinkOnly(prev, extended, CI_SPEC, { today: TODAY }).ok).toBe(false);

    // 抬高 baselineMaxCount：拒绝
    expect(checkExemptionShrinkOnly(prev, { ...shrunk, baselineMaxCount: 3 }, CI_SPEC, { today: TODAY }).ok).toBe(false);

    // 清零后重新加回豁免：拒绝
    expect(checkExemptionShrinkOnly(cleared, makeExemptionDoc([e1]), CI_SPEC, { today: TODAY }).ok).toBe(false);
  });

  it('CLI --validate-exemptions 与 --check-shrink-against 返回正确退出码', () => {
    const dir = mkTmp('deploy-gate-cli-');
    const prevFile = join(dir, 'prev.json');
    const nextFile = join(dir, 'next.json');
    const e1 = makeExemptionEntry();
    const e2 = makeExemptionEntry({
      job: 'test-postgres',
      jobName: '跨方言测试（PostgreSQL）',
      expiresAt: '2027-01-13',
    });
    writeFileSync(prevFile, JSON.stringify(makeExemptionDoc([e1, e2])), 'utf8');
    writeFileSync(nextFile, JSON.stringify(makeExemptionDoc([e2])), 'utf8');

    const okVal = spawnSync(
      process.execPath,
      [CLI_SCRIPT, '--validate-exemptions', '--ci-workflow', CI_PATH, '--exemptions', nextFile, '--today', TODAY],
      { cwd: ROOT, encoding: 'utf8' },
    );
    expect(okVal.status, okVal.stderr).toBe(0);

    const okShrink = spawnSync(
      process.execPath,
      [
        CLI_SCRIPT,
        '--check-shrink-against',
        prevFile,
        '--ci-workflow',
        CI_PATH,
        '--exemptions',
        nextFile,
        '--today',
        TODAY,
      ],
      { cwd: ROOT, encoding: 'utf8' },
    );
    expect(okShrink.status, okShrink.stderr).toBe(0);

    const badExpand = spawnSync(
      process.execPath,
      [
        CLI_SCRIPT,
        '--check-shrink-against',
        nextFile,
        '--ci-workflow',
        CI_PATH,
        '--exemptions',
        prevFile,
        '--today',
        TODAY,
      ],
      { cwd: ROOT, encoding: 'utf8' },
    );
    expect(badExpand.status).toBe(1);
    expect(badExpand.stderr).toMatch(/扩张|新增|数量/);
  });
});
