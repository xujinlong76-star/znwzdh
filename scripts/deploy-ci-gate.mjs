#!/usr/bin/env node
/**
 * 生产部署 CI 分级闸门 CLI（零外部依赖，仅用 Node 24 内置模块）。
 *
 * 用法：
 *   1) 校验豁免清单格式、归因、到期日与周清节奏：
 *      node scripts/deploy-ci-gate.mjs --validate-exemptions \
 *        [--ci-workflow .github/workflows/ci.yml] [--exemptions .github/deploy-ci-exemptions.json] [--today YYYY-MM-DD]
 *
 *   2) 校验豁免清单相对基底「只许缩不许扩」：
 *      node scripts/deploy-ci-gate.mjs --check-shrink-against <base.json> \
 *        [--ci-workflow .github/workflows/ci.yml] [--exemptions .github/deploy-ci-exemptions.json] [--today YYYY-MM-DD]
 *
 *   3) 校验 deploy.yml 前置 gate 接线：
 *      node scripts/deploy-ci-gate.mjs --check-workflow [.github/workflows/deploy.yml]
 *
 *   4) 线上判定目标 SHA 的 ci-passed 与存量红豁免子集：
 *      node scripts/deploy-ci-gate.mjs --repo owner/repo --sha <40hex> --ref refs/heads/main \
 *        [--ci-workflow .github/workflows/ci.yml] [--exemptions .github/deploy-ci-exemptions.json] \
 *        [--api-base https://api.github.com] [--github-output <path>] [--summary <path>] [--today YYYY-MM-DD]
 *
 * 鉴权：从 GH_TOKEN / GITHUB_TOKEN 环境变量读取，绝不打印或写盘。
 * 退出码：0 = 放行/校验通过；1 = 阻断/校验不通过；2 = 用法或文件读取错误。
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_API_BASE,
  checkDeployWorkflowGate,
  checkExemptionShrinkOnly,
  evaluateDeployGate,
  formatGateSummary,
  isoDate,
  loadCiSpec,
  validateExemptions,
} from './lib/deploy-ci-gate.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PREFIX = '[deploy-ci-gate] ';

function parseArgs(argv) {
  const opts = {
    validateExemptions: false,
    checkShrinkAgainst: null,
    checkWorkflow: null,
    ciWorkflow: resolve(REPO_ROOT, '.github/workflows/ci.yml'),
    exemptions: resolve(REPO_ROOT, '.github/deploy-ci-exemptions.json'),
    repo: process.env.GITHUB_REPOSITORY || '',
    sha: process.env.TARGET_SHA || process.env.GITHUB_SHA || '',
    ref: process.env.TARGET_REF || process.env.GITHUB_REF || '',
    apiBase: DEFAULT_API_BASE,
    githubOutput: null,
    summary: null,
    today: isoDate(),
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--validate-exemptions') {
      opts.validateExemptions = true;
    } else if (arg === '--check-workflow') {
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        opts.checkWorkflow = resolve(next);
        i += 1;
      } else {
        opts.checkWorkflow = resolve(REPO_ROOT, '.github/workflows/deploy.yml');
      }
    } else {
      const valueFlags = [
        ['--check-shrink-against', 'checkShrinkAgainst', true],
        ['--ci-workflow', 'ciWorkflow', true],
        ['--exemptions', 'exemptions', true],
        ['--repo', 'repo', false],
        ['--sha', 'sha', false],
        ['--ref', 'ref', false],
        ['--api-base', 'apiBase', false],
        ['--github-output', 'githubOutput', true],
        ['--summary', 'summary', true],
        ['--today', 'today', false],
      ];
      let matched = false;
      for (const [flag, key, isPath] of valueFlags) {
        if (arg === flag) {
          const val = argv[i + 1];
          if (val === undefined) throw new Error(`参数 ${flag} 缺少值`);
          opts[key] = isPath ? resolve(val) : val;
          i += 1;
          matched = true;
          break;
        }
        if (arg.startsWith(`${flag}=`)) {
          const val = arg.slice(flag.length + 1);
          opts[key] = isPath ? resolve(val) : val;
          matched = true;
          break;
        }
      }
      if (!matched) throw new Error(`未知参数：${arg}`);
    }
  }
  return opts;
}

function readJsonFile(path, label) {
  if (!existsSync(path)) throw new Error(`找不到${label}：${path}`);
  const text = readFileSync(path, 'utf8');
  return JSON.parse(text);
}

function writeOutputs(outputPath, values) {
  if (!outputPath) return;
  const lines = Object.entries(values).map(([k, v]) => `${k}=${v ?? ''}`);
  appendFileSync(outputPath, `${lines.join('\n')}\n`, 'utf8');
}

function writeSummary(summaryPath, markdown) {
  if (!summaryPath) return;
  appendFileSync(summaryPath, markdown, 'utf8');
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`${PREFIX}参数错误：${err.message}`);
    process.exit(2);
  }

  if (opts.checkWorkflow) {
    if (!existsSync(opts.checkWorkflow)) {
      console.error(`${PREFIX}找不到 deploy workflow：${opts.checkWorkflow}`);
      process.exit(2);
    }
    const res = checkDeployWorkflowGate(readFileSync(opts.checkWorkflow, 'utf8'));
    if (!res.ok) {
      console.error(`${PREFIX}❌ deploy.yml CI 闸门接线校验失败：`);
      for (const p of res.problems) console.error(`  - ${p}`);
      process.exit(1);
    }
    console.log(`${PREFIX}✅ deploy.yml CI 闸门接线校验通过`);
    process.exit(0);
  }

  let ciSpec;
  let exemptionsDoc;
  try {
    if (!existsSync(opts.ciWorkflow)) throw new Error(`找不到 CI 工作流：${opts.ciWorkflow}`);
    ciSpec = loadCiSpec(readFileSync(opts.ciWorkflow, 'utf8'));
    exemptionsDoc = readJsonFile(opts.exemptions, '豁免清单');
  } catch (err) {
    console.error(`${PREFIX}读取配置失败：${err.message}`);
    process.exit(2);
  }

  if (opts.checkShrinkAgainst) {
    let prevDoc;
    try {
      prevDoc = readJsonFile(opts.checkShrinkAgainst, '基底豁免清单');
    } catch (err) {
      console.error(`${PREFIX}读取基底清单失败：${err.message}`);
      process.exit(2);
    }
    const res = checkExemptionShrinkOnly(prevDoc, exemptionsDoc, ciSpec, { today: opts.today });
    if (!res.ok) {
      console.error(`${PREFIX}❌ 豁免清单只许缩不许扩校验失败：`);
      for (const p of res.problems) console.error(`  - ${p}`);
      process.exit(1);
    }
    console.log(
      `${PREFIX}✅ 豁免清单缩减校验通过（${prevDoc.entries.length} → ${exemptionsDoc.entries.length}，已清理 ${res.removedKeys.length} 项）`,
    );
    process.exit(0);
  }

  if (opts.validateExemptions) {
    const res = validateExemptions(exemptionsDoc, ciSpec, { today: opts.today });
    if (!res.ok) {
      console.error(`${PREFIX}❌ 豁免清单校验失败：`);
      for (const p of res.problems) console.error(`  - ${p}`);
      process.exit(1);
    }
    console.log(
      `${PREFIX}✅ 豁免清单格式与到期校验通过（共 ${exemptionsDoc.entries.length} 条，基准上限 ${exemptionsDoc.baselineMaxCount}，日期 ${opts.today}）`,
    );
    process.exit(0);
  }

  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';
  const result = await evaluateDeployGate({
    repo: opts.repo,
    sha: opts.sha,
    ref: opts.ref,
    ciSpec,
    exemptionsDoc,
    today: opts.today,
    apiBase: opts.apiBase,
    token,
  });

  writeOutputs(opts.githubOutput, {
    verdict: result.verdict,
    mode: result.mode,
    ci_run_id: result.ciRunId ?? '',
    exempted_count: result.exemptedFailures.length,
    remaining_exemptions: Array.isArray(exemptionsDoc.entries) ? exemptionsDoc.entries.length : '',
  });
  writeSummary(
    opts.summary,
    formatGateSummary(result, {
      sha: opts.sha,
      exemptionsCount: Array.isArray(exemptionsDoc.entries) ? exemptionsDoc.entries.length : 0,
    }),
  );

  for (const w of result.warnings) {
    console.log(`::warning::${w}`);
  }

  if (!result.allow) {
    for (const r of result.reasons) {
      console.error(`::error::${r}`);
    }
    console.error(`${PREFIX}❌ 部署被阻断：verdict=${result.verdict} mode=${result.mode}`);
    process.exit(1);
  }

  console.log(
    `${PREFIX}✅ 部署 CI 闸门放行：verdict=${result.verdict} mode=${result.mode} ci_run_id=${result.ciRunId} exempted=${result.exemptedFailures.length}`,
  );
  process.exit(0);
}

main();
