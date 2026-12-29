/**
 * NavHub 生产部署 CI 分级闸门（纯逻辑，CLI 在 scripts/deploy-ci-gate.mjs）。
 *
 * 背景：
 *   - `.github/workflows/deploy.yml` 真部署此前只有 production 环境审批 + 基底门禁，
 *     零 CI 校验，CI 全红 SHA 也能直接进 deploy。
 *   - `.github/workflows/ci.yml` 已有聚合闸门 `ci-passed`（14 个上游 job 全 success 才绿）。
 *
 * 分级策略（存量红过渡 → 清零自动收紧全绿）：
 *   1. 动态解析 `ci.yml` 中 `ci-passed.needs` 的全部上游作业与矩阵分片（不硬编码清单）。
 *   2. 豁免清单（`.github/deploy-ci-exemptions.json`）逐项带归因、责任人、证据与到期日，
 *      强制 `shrink-only`（只许缩不许扩、禁止偷梁换柱、禁止延期、同日到期上限受每周清理约束）。
 *   3. 目标 SHA 的 CI 必须是 `push` 或 `workflow_dispatch`（拒绝 PR `docs_only` 跳过跑出的假绿），
 *      最新 run 必须已完成（queued/in_progress/无记录/API 失败一律 fail-closed 阻断）。
 *   4. `cancelled` / `timed_out` / `skipped` / `null` / 缺失分片 / `ci-passed` 本身异常
 *      均属「未完成有效判定」，不可豁免，一律阻断。
 *   5. 仅当失败集是「有效且未过期」豁免清单的子集、且零新增红时才放行（`exempted-pass`）；
 *      一旦清单清零（`entries.length === 0`），自动收紧为 `strict-all-green`（全绿才放行）且
 *      shrink-only 锁定后不可重新加回豁免。
 */
import { parseWorkflow, stripYamlCommentLines } from './ci-workflow.mjs';

export const EXEMPTIONS_SCHEMA_VERSION = 1;
export const MAX_ALLOWED_TTL_DAYS = 90;
export const MAIN_REF = 'refs/heads/main';
export const DEFAULT_API_BASE = 'https://api.github.com';
const PLACEHOLDER_REASON_RE = /^(todo|tbd|fixme|待补|待填|暂无|无|n\/a|\.+|-+)$/i;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SHA40_RE = /^[0-9a-f]{40}$/i;
const EVIDENCE_REF_RE = /^(https:\/\/\S+|#\d+|run:\d+|PR\s*#\d+|issue\s*#\d+)$/i;

/** 返回 UTC `YYYY-MM-DD`，与 scripts/lib/ci-red-ledger.mjs 保持同口径。 */
export function isoDate(date = new Date()) {
  return new Date(date).toISOString().slice(0, 10);
}

/** 严格校验真实公历 `YYYY-MM-DD` 日期（拒绝 2027-02-30 这类溢出日期）。 */
export function isValidIsoDate(value) {
  if (typeof value !== 'string' || !ISO_DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return false;
  return parsed.toISOString().slice(0, 10) === value;
}

/** 计算 `fromIso` 到 `toIso` 的整天差（`to - from`）。 */
export function diffIsoDays(fromIso, toIso) {
  const from = Date.parse(`${fromIso}T00:00:00Z`);
  const to = Date.parse(`${toIso}T00:00:00Z`);
  return Math.round((to - from) / 86_400_000);
}

function unquoteYamlScalar(raw) {
  const trimmed = String(raw ?? '').trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function extractJobDisplayName(jobBlock, fallbackId) {
  const clean = stripYamlCommentLines(jobBlock);
  const m = clean.match(/^    name:\s*(.+)$/m);
  return m ? unquoteYamlScalar(m[1]) : fallbackId;
}

function extractMatrixShards(jobBlock) {
  const clean = stripYamlCommentLines(jobBlock);
  const matrixMatch = clean.match(/^      matrix:\s*\n([\s\S]*?)(?=^    [a-zA-Z0-9_-]+:|\n*$)/m);
  if (!matrixMatch) return null;
  const shardMatch = matrixMatch[1].match(/^\s{8}shard:\s*\[([^\]]+)\]/m);
  if (!shardMatch) return null;
  return shardMatch[1]
    .split(',')
    .map((s) => unquoteYamlScalar(s))
    .filter(Boolean);
}

function entryKey(job, jobName) {
  return `${job}::${jobName}`;
}

/**
 * 从 `.github/workflows/ci.yml` 原文解析聚合闸门契约。
 * 动态读取 `ci-passed.needs`、各作业展示名、矩阵分片与手动作业清单，避免硬编码漂移。
 */
export function loadCiSpec(ciYamlSource) {
  const normalized = String(ciYamlSource ?? '').replace(/\r\n/g, '\n');
  const workflow = parseWorkflow(normalized);
  if (!workflow.hasJobs) {
    throw new Error('ci.yml 缺少 jobs: 段，无法推导部署闸门契约');
  }
  if (!workflow.ciPassedBlock || !workflow.needsFound || workflow.needs.length === 0) {
    throw new Error('ci.yml 缺少 ci-passed 或其 needs 列表，无法推导必需检查项');
  }

  const ciPassedName = extractJobDisplayName(workflow.ciPassedBlock, 'ci-passed');
  const jobMap = new Map(workflow.jobs.map((j) => [j.name, j]));
  const requiredJobIds = [...workflow.needs];
  const jobsById = new Map();
  const expectedInstances = [];
  const byDisplayName = new Map();

  byDisplayName.set(ciPassedName, {
    jobId: 'ci-passed',
    displayName: ciPassedName,
    isMatrixShard: false,
    shard: null,
    isCiPassed: true,
    isManualOnly: false,
  });

  for (const jobId of requiredJobIds) {
    const job = jobMap.get(jobId);
    if (!job) {
      throw new Error(`ci-passed.needs 引用了不存在的作业: ${jobId}`);
    }
    const rawName = extractJobDisplayName(job.block, jobId);
    const shards = extractMatrixShards(job.block);
    const hasShardExpr = /\$\{\{\s*matrix\.shard\s*\}\}/.test(rawName);
    if (hasShardExpr && (!shards || shards.length === 0)) {
      throw new Error(`作业 ${jobId} 名称含 matrix.shard 但未解析到 shard 矩阵`);
    }

    const expectedNames = [];
    if (shards && shards.length > 0 && hasShardExpr) {
      for (const shard of shards) {
        const displayName = rawName.replace(/\$\{\{\s*matrix\.shard\s*\}\}/g, shard);
        expectedNames.push(displayName);
        const inst = {
          jobId,
          displayName,
          isMatrixShard: true,
          shard,
          isCiPassed: false,
          isManualOnly: false,
        };
        expectedInstances.push(inst);
        byDisplayName.set(displayName, inst);
      }
    } else {
      expectedNames.push(rawName);
      const inst = {
        jobId,
        displayName: rawName,
        isMatrixShard: false,
        shard: null,
        isCiPassed: false,
        isManualOnly: false,
      };
      expectedInstances.push(inst);
      byDisplayName.set(rawName, inst);
    }

    jobsById.set(jobId, { jobId, rawName, expectedNames, shards });
  }

  const manualOnlyJobs = [];
  for (const job of workflow.jobs) {
    if (job.name === 'ci-passed' || requiredJobIds.includes(job.name)) continue;
    if (job.manualOnly) {
      const displayName = extractJobDisplayName(job.block, job.name);
      const meta = {
        jobId: job.name,
        displayName,
        isMatrixShard: false,
        shard: null,
        isCiPassed: false,
        isManualOnly: true,
      };
      manualOnlyJobs.push(meta);
      byDisplayName.set(displayName, meta);
    }
  }

  return {
    ciPassedName,
    requiredJobIds,
    jobsById,
    expectedInstances,
    manualOnlyJobs,
    byDisplayName,
  };
}

/**
 * 校验豁免清单格式、归因完整性、作业合法性、到期日与每周清理错峰约束。
 * @param {unknown} doc
 * @param {ReturnType<typeof loadCiSpec>} ciSpec
 * @param {{ today?: string, ignoreExpiry?: boolean }} [options]
 */
export function validateExemptions(doc, ciSpec, options = {}) {
  const today = options.today ?? isoDate();
  const ignoreExpiry = Boolean(options.ignoreExpiry);
  const problems = [];
  const expiredEntries = [];
  const activeByKey = new Map();

  if (!isValidIsoDate(today)) {
    return {
      ok: false,
      problems: [`校验日期 today 非法：${String(today)}`],
      expiredEntries,
      activeByKey,
      entryMap: new Map(),
    };
  }

  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return {
      ok: false,
      problems: ['豁免清单必须是 JSON 对象'],
      expiredEntries,
      activeByKey,
      entryMap: new Map(),
    };
  }

  if (doc.schemaVersion !== EXEMPTIONS_SCHEMA_VERSION) {
    problems.push(`schemaVersion 必须为 ${EXEMPTIONS_SCHEMA_VERSION}，实得 ${String(doc.schemaVersion)}`);
  }

  const policy = doc.policy;
  let weeklyCleanupTarget = 1;
  let maxTtlDays = MAX_ALLOWED_TTL_DAYS;
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) {
    problems.push('缺少 policy 对象');
  } else {
    if (policy.mode !== 'shrink-only') {
      problems.push(`policy.mode 必须为 "shrink-only"，实得 ${String(policy.mode)}`);
    }
    if (!Number.isInteger(policy.weeklyCleanupTarget) || policy.weeklyCleanupTarget < 1) {
      problems.push(`policy.weeklyCleanupTarget 必须为 >= 1 的整数，实得 ${String(policy.weeklyCleanupTarget)}`);
    } else {
      weeklyCleanupTarget = policy.weeklyCleanupTarget;
    }
    if (
      !Number.isInteger(policy.maxTtlDays) ||
      policy.maxTtlDays < 1 ||
      policy.maxTtlDays > MAX_ALLOWED_TTL_DAYS
    ) {
      problems.push(
        `policy.maxTtlDays 必须为 1..${MAX_ALLOWED_TTL_DAYS} 的整数，实得 ${String(policy.maxTtlDays)}`,
      );
    } else {
      maxTtlDays = policy.maxTtlDays;
    }
  }

  if (!Number.isInteger(doc.baselineMaxCount) || doc.baselineMaxCount < 0) {
    problems.push(`baselineMaxCount 必须为 >= 0 的整数，实得 ${String(doc.baselineMaxCount)}`);
  }
  if (!Number.isInteger(doc.initialCount) || doc.initialCount < 0) {
    problems.push(`initialCount 必须为 >= 0 的整数，实得 ${String(doc.initialCount)}`);
  } else if (Number.isInteger(doc.baselineMaxCount) && doc.initialCount < doc.baselineMaxCount) {
    problems.push(`initialCount(${doc.initialCount}) 不得小于 baselineMaxCount(${doc.baselineMaxCount})`);
  }
  if (!isValidIsoDate(doc.updatedAt)) {
    problems.push(`updatedAt 必须是有效 YYYY-MM-DD 日期，实得 ${String(doc.updatedAt)}`);
  }

  if (!Array.isArray(doc.entries)) {
    problems.push('entries 必须是数组');
    return { ok: false, problems, expiredEntries, activeByKey, entryMap: new Map() };
  }

  if (Number.isInteger(doc.baselineMaxCount) && doc.entries.length > doc.baselineMaxCount) {
    problems.push(`entries 数量(${doc.entries.length}) 超出 baselineMaxCount(${doc.baselineMaxCount})，违反只许缩不许扩`);
  }

  const requiredSet = new Set(ciSpec.requiredJobIds);
  const manualSet = new Set(ciSpec.manualOnlyJobs.map((m) => m.jobId));
  const entryMap = new Map();
  const expiryCountByDate = new Map();

  for (let i = 0; i < doc.entries.length; i += 1) {
    const e = doc.entries[i];
    const tag = `entries[${i}]`;
    if (!e || typeof e !== 'object' || Array.isArray(e)) {
      problems.push(`${tag} 必须是对象`);
      continue;
    }
    const job = typeof e.job === 'string' ? e.job.trim() : '';
    const jobName = typeof e.jobName === 'string' ? e.jobName.trim() : '';

    if (!job) {
      problems.push(`${tag}.job 缺失`);
    } else if (job === 'ci-passed') {
      problems.push(`${tag}.job 禁止豁免聚合闸门 ci-passed`);
    } else if (manualSet.has(job)) {
      problems.push(`${tag}.job 不允许豁免手动/定时作业 ${job}`);
    } else if (!requiredSet.has(job)) {
      problems.push(`${tag}.job 不是 ci-passed.needs 中的合法上游作业：${job}`);
    } else {
      const meta = ciSpec.jobsById.get(job);
      if (!meta?.expectedNames.includes(jobName)) {
        problems.push(
          `${tag}.jobName 与 ci.yml 中 ${job} 的渲染名称不匹配（实得 "${jobName}"，可选：${meta?.expectedNames.join(' / ')}）`,
        );
      }
    }

    const reason = typeof e.reason === 'string' ? e.reason.trim() : '';
    if (reason.length < 10 || PLACEHOLDER_REASON_RE.test(reason)) {
      problems.push(`${tag}.reason 必须写明具体归因（>=10 字符，禁止占位词）`);
    }

    const owner = typeof e.owner === 'string' ? e.owner.trim() : '';
    if (!owner) problems.push(`${tag}.owner 缺失`);

    const evidence = typeof e.evidence === 'string' ? e.evidence.trim() : '';
    if (!evidence || !EVIDENCE_REF_RE.test(evidence)) {
      problems.push(`${tag}.evidence 必须是 https:// 链接或 #PR/Issue/run:ID 引用，实得 "${evidence}"`);
    }

    if (!Number.isInteger(e.sourceRunId) || e.sourceRunId <= 0) {
      problems.push(`${tag}.sourceRunId 必须是正整数`);
    }
    if (typeof e.sourceSha !== 'string' || !SHA40_RE.test(e.sourceSha)) {
      problems.push(`${tag}.sourceSha 必须是 40 位十六进制 SHA`);
    }

    const addedOk = isValidIsoDate(e.addedAt);
    const expiresOk = isValidIsoDate(e.expiresAt);
    if (!addedOk) problems.push(`${tag}.addedAt 不是有效 YYYY-MM-DD 日期：${String(e.addedAt)}`);
    if (!expiresOk) problems.push(`${tag}.expiresAt 不是有效 YYYY-MM-DD 日期：${String(e.expiresAt)}`);

    if (addedOk && e.addedAt > today && !ignoreExpiry) {
      problems.push(`${tag}.addedAt(${e.addedAt}) 不得晚于当前日期(${today})`);
    }
    if (addedOk && expiresOk) {
      const ttl = diffIsoDays(e.addedAt, e.expiresAt);
      if (ttl < 0) {
        problems.push(`${tag}.expiresAt(${e.expiresAt}) 早于 addedAt(${e.addedAt})`);
      } else if (ttl > maxTtlDays) {
        problems.push(`${tag} TTL 为 ${ttl} 天，超过 policy.maxTtlDays(${maxTtlDays})`);
      }
    }

    if (expiresOk) {
      expiryCountByDate.set(e.expiresAt, (expiryCountByDate.get(e.expiresAt) ?? 0) + 1);
      if (e.expiresAt < today) {
        expiredEntries.push({ job, jobName, expiresAt: e.expiresAt, owner, reason });
        if (!ignoreExpiry) {
          problems.push(`${tag}（${jobName || job}）已于 ${e.expiresAt} 到期，请修复或删除该豁免项`);
        }
      }
    }

    if (job && jobName) {
      const key = entryKey(job, jobName);
      if (entryMap.has(key)) {
        problems.push(`${tag} 与已有条目重复：${key}`);
      } else {
        entryMap.set(key, e);
        if (!expiresOk || e.expiresAt >= today) {
          activeByKey.set(key, e);
        }
      }
    }
  }

  // 每周清一项约束：同一到期日聚集超过 weeklyCleanupTarget 条视为规避分周清理。
  if (Number.isInteger(weeklyCleanupTarget) && weeklyCleanupTarget >= 1) {
    for (const [date, count] of expiryCountByDate.entries()) {
      if (count > weeklyCleanupTarget) {
        problems.push(
          `到期日 ${date} 堆积了 ${count} 条豁免，超过 weeklyCleanupTarget=${weeklyCleanupTarget}；请按每周至少清一项错峰排期`,
        );
      }
    }
  }

  return {
    ok: problems.length === 0,
    problems,
    expiredEntries,
    activeByKey,
    entryMap,
  };
}

/**
 * 校验豁免清单相对基底版本「只许缩不许扩」：
 *   - 数量不得增加、baselineMaxCount 不得上调；
 *   - 不得引入基底不存在的新 job/分片（禁止偷梁换柱）；
 *   - 存活条目的 expiresAt 不得延期；
 *   - 基底清零后永久锁定为 0（禁止重启豁免）。
 */
export function checkExemptionShrinkOnly(prevDoc, nextDoc, ciSpec, options = {}) {
  const today = options.today ?? isoDate();
  const problems = [];
  const prevVal = validateExemptions(prevDoc, ciSpec, { today, ignoreExpiry: true });
  if (!prevVal.ok) {
    return {
      ok: false,
      problems: prevVal.problems.map((p) => `基底清单非法：${p}`),
      removedKeys: [],
    };
  }
  const nextVal = validateExemptions(nextDoc, ciSpec, { today, ignoreExpiry: false });
  if (!nextVal.ok) {
    problems.push(...nextVal.problems);
  }

  if (nextDoc.baselineMaxCount > prevDoc.baselineMaxCount) {
    problems.push(
      `baselineMaxCount 扩张：${prevDoc.baselineMaxCount} → ${nextDoc.baselineMaxCount}（只许缩不许扩）`,
    );
  }
  if (prevDoc.entries.length === 0 && nextDoc.entries.length > 0) {
    problems.push(`豁免清单已清零并锁定全绿，禁止重新新增 ${nextDoc.entries.length} 条豁免`);
  }
  if (nextDoc.entries.length > prevDoc.entries.length) {
    problems.push(
      `豁免数量扩张：${prevDoc.entries.length} → ${nextDoc.entries.length}（只许缩不许扩）`,
    );
  }

  for (const [key, nextEntry] of nextVal.entryMap.entries()) {
    const prevEntry = prevVal.entryMap.get(key);
    if (!prevEntry) {
      problems.push(`禁止新增或替换豁免项：${key}`);
      continue;
    }
    if (
      isValidIsoDate(prevEntry.expiresAt) &&
      isValidIsoDate(nextEntry.expiresAt) &&
      nextEntry.expiresAt > prevEntry.expiresAt
    ) {
      problems.push(
        `禁止延长豁免项到期日：${key}（${prevEntry.expiresAt} → ${nextEntry.expiresAt}）`,
      );
    }
  }

  const removedKeys = [...prevVal.entryMap.keys()].filter((k) => !nextVal.entryMap.has(k));
  return { ok: problems.length === 0, problems, removedKeys };
}

function buildHeaders(token) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'navhub-deploy-ci-gate',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function fetchJsonStrict(fetchFn, url, headers) {
  let res;
  try {
    res = await fetchFn(url, { headers });
  } catch (err) {
    throw new Error(`网络请求失败（${url}）：${err?.message ?? String(err)}`);
  }
  if (!res || typeof res.ok !== 'boolean') {
    throw new Error(`fetch 返回非标准响应对象（${url}）`);
  }
  if (!res.ok) {
    const bodyText = typeof res.text === 'function' ? await res.text().catch(() => '') : '';
    throw new Error(`GitHub API HTTP ${res.status}（${url}）：${bodyText.slice(0, 200)}`);
  }
  return res.json();
}

async function fetchAllRunJobs(fetchFn, apiBase, repo, runId, headers) {
  const allJobs = [];
  const maxPages = 20;
  for (let page = 1; page <= maxPages; page += 1) {
    const url = `${apiBase}/repos/${repo}/actions/runs/${runId}/jobs?filter=latest&per_page=100&page=${page}`;
    const payload = await fetchJsonStrict(fetchFn, url, headers);
    const batch = Array.isArray(payload?.jobs) ? payload.jobs : null;
    if (!batch) {
      throw new Error(`GitHub Jobs API 响应缺少 jobs 数组（run=${runId}, page=${page}）`);
    }
    allJobs.push(...batch);
    const total = Number(payload.total_count ?? allJobs.length);
    if (allJobs.length >= total || batch.length === 0) break;
  }
  return allJobs;
}

function baseResult(mode, extra = {}) {
  return {
    allow: false,
    verdict: 'unknown',
    mode,
    ciRunId: null,
    ciRunUrl: null,
    exemptedFailures: [],
    unexemptedFailures: [],
    nonExemptibleInstances: [],
    missingInstances: [],
    incompleteInstances: [],
    resolvedExemptions: [],
    warnings: [],
    reasons: [],
    ...extra,
  };
}

/**
 * 评估目标 SHA 是否允许进入真部署。
 * 任何缺失、排队、非 failure 结论、API 错误、非法或过期豁免清单均 fail-closed 返回 allow=false。
 */
export async function evaluateDeployGate({
  repo,
  sha,
  ref,
  ciSpec,
  exemptionsDoc,
  today = isoDate(),
  fetchFn = globalThis.fetch,
  apiBase = DEFAULT_API_BASE,
  token = '',
}) {
  const mode =
    exemptionsDoc && Array.isArray(exemptionsDoc.entries) && exemptionsDoc.entries.length === 0
      ? 'strict-all-green'
      : 'exemptions-active';

  if (ref !== MAIN_REF) {
    return baseResult(mode, {
      verdict: 'invalid-ref',
      reasons: [`真部署只允许 ${MAIN_REF}，当前 ref=${String(ref)}`],
    });
  }
  if (typeof sha !== 'string' || !SHA40_RE.test(sha)) {
    return baseResult(mode, {
      verdict: 'invalid-sha',
      reasons: [`目标 SHA 必须是 40 位十六进制提交哈希，实得 ${String(sha)}`],
    });
  }
  if (typeof repo !== 'string' || !/^[^/\s]+\/[^/\s]+$/.test(repo)) {
    return baseResult(mode, {
      verdict: 'invalid-repo',
      reasons: [`仓库标识非法，期望 owner/repo，实得 ${String(repo)}`],
    });
  }

  const val = validateExemptions(exemptionsDoc, ciSpec, { today, ignoreExpiry: false });
  if (!val.ok) {
    return baseResult(mode, {
      verdict: 'invalid-exemptions',
      reasons: val.problems,
    });
  }

  const cleanApiBase = String(apiBase || DEFAULT_API_BASE).replace(/\/+$/, '');
  const headers = buildHeaders(token);
  let runsPayload;
  try {
    const runsUrl = `${cleanApiBase}/repos/${repo}/actions/workflows/ci.yml/runs?head_sha=${sha}&per_page=100`;
    runsPayload = await fetchJsonStrict(fetchFn, runsUrl, headers);
  } catch (err) {
    return baseResult(mode, {
      verdict: 'api-error',
      reasons: [String(err?.message ?? err)],
    });
  }

  const allRuns = Array.isArray(runsPayload?.workflow_runs) ? runsPayload.workflow_runs : [];
  const candidates = allRuns
    .filter((r) => {
      const sameSha = typeof r?.head_sha === 'string' && r.head_sha.toLowerCase() === sha.toLowerCase();
      const allowedEvent = r?.event === 'push' || r?.event === 'workflow_dispatch';
      const allowedBranch = !r?.head_branch || r.head_branch === 'main';
      return sameSha && allowedEvent && allowedBranch;
    })
    .sort((a, b) => {
      const ta = Date.parse(a?.created_at ?? '') || 0;
      const tb = Date.parse(b?.created_at ?? '') || 0;
      if (tb !== ta) return tb - ta;
      const idDiff = Number(b?.id ?? 0) - Number(a?.id ?? 0);
      if (idDiff !== 0) return idDiff;
      return Number(b?.run_attempt ?? 1) - Number(a?.run_attempt ?? 1);
    });

  if (candidates.length === 0) {
    return baseResult(mode, {
      verdict: 'missing-ci-run',
      reasons: [`目标 SHA ${sha} 在 main 上没有 push/workflow_dispatch 触发的 ci.yml 运行记录（拒绝 PR docs_only 运行）`],
    });
  }

  const selectedRun = candidates[0];
  const ciRunId = selectedRun.id ?? null;
  const ciRunUrl = selectedRun.html_url ?? null;

  if (selectedRun.status !== 'completed') {
    return baseResult(mode, {
      verdict: 'ci-pending',
      ciRunId,
      ciRunUrl,
      reasons: [`目标 SHA ${sha} 的最新 CI run ${ciRunId} 尚未完成（status=${selectedRun.status}）`],
    });
  }

  let jobs;
  try {
    jobs = await fetchAllRunJobs(fetchFn, cleanApiBase, repo, ciRunId, headers);
  } catch (err) {
    return baseResult(mode, {
      verdict: 'api-error',
      ciRunId,
      ciRunUrl,
      reasons: [String(err?.message ?? err)],
    });
  }

  const byName = new Map();
  for (const job of jobs) {
    if (!job || typeof job.name !== 'string') continue;
    const prev = byName.get(job.name);
    if (!prev || Number(job.id ?? 0) >= Number(prev.id ?? 0)) {
      byName.set(job.name, job);
    }
  }

  const missingInstances = [];
  const incompleteInstances = [];
  const nonExemptibleInstances = [];
  const failedInstances = [];
  const succeededNames = new Set();
  const warnings = [];

  const ciPassedJob = byName.get(ciSpec.ciPassedName);
  if (!ciPassedJob) {
    missingInstances.push(ciSpec.ciPassedName);
  } else if (ciPassedJob.status !== 'completed') {
    incompleteInstances.push({ jobId: 'ci-passed', jobName: ciSpec.ciPassedName, status: ciPassedJob.status });
  } else if (ciPassedJob.conclusion !== 'success' && ciPassedJob.conclusion !== 'failure') {
    nonExemptibleInstances.push({
      jobId: 'ci-passed',
      jobName: ciSpec.ciPassedName,
      conclusion: ciPassedJob.conclusion ?? null,
    });
  }

  for (const inst of ciSpec.expectedInstances) {
    const found = byName.get(inst.displayName);
    if (!found) {
      missingInstances.push(inst.displayName);
      continue;
    }
    if (found.status !== 'completed') {
      incompleteInstances.push({ jobId: inst.jobId, jobName: inst.displayName, status: found.status });
      continue;
    }
    if (found.conclusion === 'success') {
      succeededNames.add(entryKey(inst.jobId, inst.displayName));
    } else if (found.conclusion === 'failure') {
      failedInstances.push({ jobId: inst.jobId, jobName: inst.displayName });
    } else {
      nonExemptibleInstances.push({
        jobId: inst.jobId,
        jobName: inst.displayName,
        conclusion: found.conclusion ?? null,
      });
    }
  }

  for (const [name, job] of byName.entries()) {
    const meta = ciSpec.byDisplayName.get(name);
    if (!meta) {
      if (job.status !== 'completed') {
        incompleteInstances.push({ jobId: 'unknown', jobName: name, status: job.status });
      } else if (job.conclusion !== 'success' && job.conclusion !== 'skipped') {
        nonExemptibleInstances.push({
          jobId: 'unknown',
          jobName: name,
          conclusion: job.conclusion ?? null,
        });
      }
      continue;
    }
    if (meta.isManualOnly && job.conclusion && job.conclusion !== 'skipped' && job.conclusion !== 'success') {
      warnings.push(`手动/定时作业 ${name} 结论为 ${job.conclusion}（不在 ci-passed.needs 中，仅提示）`);
    }
  }

  const resolvedExemptions = [];
  for (const [key, entry] of val.entryMap.entries()) {
    if (succeededNames.has(key)) {
      resolvedExemptions.push({
        job: entry.job,
        jobName: entry.jobName,
        expiresAt: entry.expiresAt,
      });
    }
  }

  if (
    missingInstances.length > 0 ||
    incompleteInstances.length > 0 ||
    nonExemptibleInstances.length > 0
  ) {
    const reasons = [];
    if (missingInstances.length > 0) reasons.push(`缺失必需 job：${missingInstances.join('、')}`);
    if (incompleteInstances.length > 0) {
      reasons.push(`存在未完成 job：${incompleteInstances.map((x) => `${x.jobName}(${x.status})`).join('、')}`);
    }
    if (nonExemptibleInstances.length > 0) {
      reasons.push(
        `存在不可豁免状态（cancelled/timed_out/skipped 等）：${nonExemptibleInstances
          .map((x) => `${x.jobName}(${x.conclusion})`)
          .join('、')}`,
      );
    }
    return baseResult(mode, {
      verdict: 'blocked-incomplete-or-nonexemptible',
      ciRunId,
      ciRunUrl,
      missingInstances,
      incompleteInstances,
      nonExemptibleInstances,
      resolvedExemptions,
      warnings,
      reasons,
    });
  }

  if (failedInstances.length === 0) {
    if (ciPassedJob.conclusion === 'success') {
      if (resolvedExemptions.length > 0) {
        warnings.push(
          `目标 SHA 已全绿！以下 ${resolvedExemptions.length} 条豁免可立即删除以收紧闸门：${resolvedExemptions
            .map((x) => x.jobName)
            .join('、')}`,
        );
      }
      return baseResult(mode, {
        allow: true,
        verdict: 'all-green',
        ciRunId,
        ciRunUrl,
        resolvedExemptions,
        warnings,
      });
    }
    return baseResult(mode, {
      verdict: 'ci-passed-failed-without-upstream-red',
      ciRunId,
      ciRunUrl,
      resolvedExemptions,
      warnings,
      reasons: ['全部 14 个上游 job（23 个实例）均成功，但 ci-passed 报 failure，状态自相矛盾，阻断部署'],
    });
  }

  if (exemptionsDoc.entries.length === 0) {
    return baseResult('strict-all-green', {
      verdict: 'blocked-strict-all-green',
      ciRunId,
      ciRunUrl,
      unexemptedFailures: failedInstances,
      warnings,
      reasons: [
        `豁免清单已清零，自动收紧为全绿模式；阻断失败 job：${failedInstances.map((x) => x.jobName).join('、')}`,
      ],
    });
  }

  const exemptedFailures = [];
  const unexemptedFailures = [];
  for (const fail of failedInstances) {
    const key = entryKey(fail.jobId, fail.jobName);
    const entry = val.activeByKey.get(key);
    if (entry) {
      exemptedFailures.push({
        job: fail.jobId,
        jobName: fail.jobName,
        owner: entry.owner,
        reason: entry.reason,
        evidence: entry.evidence,
        expiresAt: entry.expiresAt,
        daysRemaining: diffIsoDays(today, entry.expiresAt),
      });
    } else {
      unexemptedFailures.push(fail);
    }
  }

  if (unexemptedFailures.length > 0) {
    return baseResult(mode, {
      verdict: 'blocked-new-red',
      ciRunId,
      ciRunUrl,
      exemptedFailures,
      unexemptedFailures,
      resolvedExemptions,
      warnings,
      reasons: [
        `检出 ${unexemptedFailures.length} 项未豁免新增红，阻断部署：${unexemptedFailures
          .map((x) => x.jobName)
          .join('、')}`,
      ],
    });
  }

  if (ciPassedJob.conclusion !== 'failure') {
    return baseResult(mode, {
      verdict: 'inconsistent-ci-passed',
      ciRunId,
      ciRunUrl,
      exemptedFailures,
      resolvedExemptions,
      warnings,
      reasons: [`存在上游失败项但 ci-passed 结论为 ${ciPassedJob.conclusion}，状态异常，阻断部署`],
    });
  }

  warnings.push(
    `存量红豁免放行（${exemptedFailures.length} 项命中清单，清单共 ${exemptionsDoc.entries.length} 项；清零后自动收紧全绿）`,
  );
  if (resolvedExemptions.length > 0) {
    warnings.push(
      `本轮已转绿、可立即清理收紧的豁免项：${resolvedExemptions.map((x) => x.jobName).join('、')}`,
    );
  }
  return baseResult(mode, {
    allow: true,
    verdict: 'exempted-pass',
    ciRunId,
    ciRunUrl,
    exemptedFailures,
    resolvedExemptions,
    warnings,
  });
}

function extractWorkflowJobBlock(normalizedYml, jobId) {
  const jobsIdx = normalizedYml.indexOf('\njobs:\n');
  if (jobsIdx < 0) return null;
  const body = normalizedYml.slice(jobsIdx + 1);
  const re = new RegExp(`^  ${jobId}:\\s*$`, 'm');
  const m = body.match(re);
  if (!m || m.index === undefined) return null;
  const start = m.index;
  const rest = body.slice(start + m[0].length);
  const next = rest.search(/\n  [a-zA-Z0-9_-]+:\s*$/m);
  return next >= 0 ? body.slice(start, start + m[0].length + next) : body.slice(start);
}

function parseJobNeeds(jobBlock) {
  const clean = stripYamlCommentLines(jobBlock);
  const inline = clean.match(/^    needs:\s*(?:\[([^\]]*)\]|([a-zA-Z0-9_-]+))\s*$/m);
  if (inline) {
    if (inline[1] !== undefined) {
      return inline[1].split(',').map((s) => s.trim()).filter(Boolean);
    }
    return [inline[2].trim()];
  }
  const listMatch = clean.match(/^    needs:\s*\n((?:      -\s*[a-zA-Z0-9_-]+\s*\n?)+)/m);
  if (!listMatch) return [];
  return [...listMatch[1].matchAll(/^\s*-\s*([a-zA-Z0-9_-]+)\s*$/gm)].map((m) => m[1]);
}

function extractJobIf(jobBlock) {
  const clean = stripYamlCommentLines(jobBlock);
  return clean.match(/^    if:\s*(.+)$/m)?.[1]?.trim() ?? '';
}

/**
 * 语义/结构校验 `.github/workflows/deploy.yml` 是否正确接线前置 `gate` job。
 */
export function checkDeployWorkflowGate(deployYamlSource) {
  const normalized = String(deployYamlSource ?? '').replace(/\r\n/g, '\n');
  const problems = [];
  const gateBlock = extractWorkflowJobBlock(normalized, 'gate');
  const deployBlock = extractWorkflowJobBlock(normalized, 'deploy');

  if (!gateBlock) {
    problems.push('deploy.yml 缺少前置 gate job（真部署前零 CI 校验）');
  } else {
    const gateClean = stripYamlCommentLines(gateBlock);
    const gateIf = extractJobIf(gateBlock);
    if (!/workflow_dispatch/.test(gateIf) || !/dry_run\s*==\s*false/.test(gateIf)) {
      problems.push('gate job 的 if 条件必须限定 workflow_dispatch 且 dry_run == false');
    }
    if (/skip_tests/.test(gateClean)) {
      problems.push('gate job 禁止被 skip_tests 绕过或引用');
    }
    if (/^    environment:/m.test(gateClean)) {
      problems.push('gate job 必须排在 environment: production 审批之前，不得挂审批阻塞前置拦截');
    }
    if (!/permissions:\s*\n[\s\S]*?actions:\s*read/m.test(gateClean)) {
      problems.push('gate job 必须显式声明 permissions.actions: read');
    }
    if (!/permissions:\s*\n[\s\S]*?contents:\s*read/m.test(gateClean)) {
      problems.push('gate job 必须显式声明 permissions.contents: read');
    }
    if (/continue-on-error:\s*true/.test(gateClean)) {
      problems.push('gate job 禁止设置 continue-on-error: true');
    }
    if (!gateClean.includes('scripts/deploy-ci-gate.mjs')) {
      problems.push('gate job 未调用 scripts/deploy-ci-gate.mjs');
    }
    for (const flag of ['--sha', '--ref', '--ci-workflow', '--exemptions']) {
      if (!gateClean.includes(flag)) {
        problems.push(`gate job 调用 deploy-ci-gate.mjs 缺少参数 ${flag}`);
      }
    }
    if (!gateClean.includes('.github/workflows/ci.yml')) {
      problems.push('gate job 必须指向 .github/workflows/ci.yml');
    }
    if (!gateClean.includes('.github/deploy-ci-exemptions.json')) {
      problems.push('gate job 必须指向 .github/deploy-ci-exemptions.json');
    }
    if (!gateClean.includes('--check-shrink-against') || !gateClean.includes('--validate-exemptions')) {
      problems.push('gate job 必须执行豁免清单只许缩不许扩（--check-shrink-against）与格式到期校验（--validate-exemptions）');
    }
    if (!gateClean.includes('github.sha') || !gateClean.includes('github.ref')) {
      problems.push('gate job 必须传入 github.sha 与 github.ref');
    }
  }

  if (!deployBlock) {
    problems.push('deploy.yml 缺少 deploy job');
  } else {
    const needs = parseJobNeeds(deployBlock);
    if (!needs.includes('gate')) {
      problems.push(`deploy job 的 needs 未包含 gate（当前：${needs.join(', ') || '<无>'}）`);
    }
    const deployIf = extractJobIf(deployBlock);
    if (!/needs\.gate\.result\s*==\s*'success'/.test(deployIf)) {
      problems.push("deploy job 的 if 条件必须显式要求 needs.gate.result == 'success'");
    }
    if (/\b(?:always|failure|cancelled)\s*\(\s*\)/.test(deployIf)) {
      problems.push('deploy job 的 if 条件禁止使用 always()/failure()/cancelled()');
    }
    if (/skip_tests/.test(deployIf)) {
      problems.push('deploy job 的 if 条件禁止引用 skip_tests');
    }
  }

  return { ok: problems.length === 0, problems };
}

/** 生成写进 `$GITHUB_STEP_SUMMARY` 的 Markdown 摘要。 */
export function formatGateSummary(result, { sha, exemptionsCount = 0 } = {}) {
  const lines = [];
  const icon = result.allow ? '✅' : '❌';
  lines.push(`## ${icon} 部署 CI 分级闸门：${result.verdict}`);
  lines.push(`- 目标 SHA：\`${sha ?? 'unknown'}\``);
  lines.push(`- 策略模式：\`${result.mode}\`（当前豁免清单条数：${exemptionsCount}）`);
  if (result.ciRunId) {
    const runRef = result.ciRunUrl ? `[#${result.ciRunId}](${result.ciRunUrl})` : `#${result.ciRunId}`;
    lines.push(`- 采信 CI Run：${runRef}`);
  }
  if (result.reasons.length > 0) {
    lines.push('- 阻断原因：');
    for (const r of result.reasons) lines.push(`  - ${r}`);
  }
  if (result.exemptedFailures.length > 0) {
    lines.push('- 命中豁免清单的存量红：');
    for (const item of result.exemptedFailures) {
      lines.push(
        `  - \`${item.jobName}\`（责任人：${item.owner}，到期：${item.expiresAt}，剩余 ${item.daysRemaining} 天，证据：${item.evidence}）`,
      );
    }
  }
  if (result.resolvedExemptions.length > 0) {
    lines.push('- 已转绿可立即清理收紧的豁免项：');
    for (const item of result.resolvedExemptions) {
      lines.push(`  - \`${item.jobName}\`（原到期：${item.expiresAt}）`);
    }
  }
  if (result.warnings.length > 0) {
    lines.push('- 提醒：');
    for (const w of result.warnings) lines.push(`  - ${w}`);
  }
  return `${lines.join('\n')}\n`;
}
