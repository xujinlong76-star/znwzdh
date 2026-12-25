/**
 * Gemini/千问等外部智能体研究包入库闸门（纯函数，无 IO）。
 *
 * 背景：2026-12-25 一天产出 30+ 结构化数据包，审核全为 ISSUES 可用、
 * 逐条未抽审、原文表在 Drive/电脑未取回。William 令研发成果必须实际用上，
 * 但零假数据红线不变：无原文不编行、自报验活不算抽审。本库把入库判据
 * 代码化，登记表 scripts/research-ingest-registry.json 逐包写明差什么，
 * 每包取回原文后过闸门全绿才许生成入库数据文件。
 */

export const INGEST_STATUSES = [
  'pending-retrieval', // 原文表未取回本地
  'pending-audit', // 已取回，抽审/去重未证
  'pending-domestic-recheck', // 境外验活低，须境内复核
  'pending-confirmation', // 待 William 确认（如 logo）
  'in-progress', // 产出方仍在跑，未完成
  'ingested', // 已入库（须有入库文件证据）
]

/** 非空文本：纯空格不算明示（5340 小洞：exempt/missing 只查 length 可被空格绕过）。 */
export const INGEST_SOURCES = ['gemini', 'qianwen']

const hasText = (v) => typeof v === 'string' && v.trim().length > 0

const FORBIDDEN_TERMS = ['aggregateRating', '假评分', '[invalid URL]']

/** URL/host 归一：去协议、www、端口、路径、大小写；非法输入返回 ''。 */
export function normalizeHost(input) {
  if (!input || typeof input !== 'string') return ''
  const s = input.trim().toLowerCase()
  if (!s || s.includes(' ') || s.includes('[')) return ''
  const noProto = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
  const host = noProto.split(/[/?#]/)[0].split(':')[0].replace(/^www\./, '')
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : ''
}

const rowHost = (row) => normalizeHost(row?.url ?? row?.host ?? row?.site_url ?? '')

/** 跨批/对 main 去重：同 host 只留首条，已有 host 全剔。无 host 行保留在 kept 供报告，但闸门对无 host/重复一律拦截。 */
export function dedupeRows(rows, existingHosts = []) {
  const seen = new Set(existingHosts.map(normalizeHost).filter(Boolean))
  const kept = []
  const duplicates = []
  for (const row of rows) {
    const host = rowHost(row)
    if (host && seen.has(host)) duplicates.push(row)
    else {
      if (host) seen.add(host)
      kept.push(row)
    }
  }
  return { kept, duplicates }
}

/**
 * 入库闸门。sample 为抽审实测条目 [{status:'alive'|'dead'|'waf'|'unknown', url|host}]，
 * 必须是取回原文后的实测抽审，产出方自报数字不算；每条样本必须带 url/host
 * 且 host 须对应原文行（5297 探针：不绑定时 1 alive+29 waf 即可过闸）。
 * 判据：原文非空 → 行数与登记闭合（无 expectedRows 须明示豁免理由）→
 * 无 host 行 0、重复 host 0（去重结果必须拦截，不能只报告）→
 * 绑定样本的 alive+dead 结论数 ≥min(30,行数)（WAF/unknown 不凑数）→
 * 验活率 alive/(alive+dead) ≥85% →
 * 大包（≥100 行）unknown 占比 0 疑强填（除非已复核标记）→ 禁用词 0 命中。
 */
export function evaluateIngestGate({ pack, rows, sample, existingHosts = [] }) {
  const failures = []
  if (!Array.isArray(rows) || rows.length === 0) {
    return { ok: false, failures: ['原文表未取回或为空，不得入库'], kept: 0, duplicates: 0, noHost: 0 }
  }
  if (pack?.expectedRows != null) {
    if (!Number.isInteger(pack.expectedRows) || pack.expectedRows <= 0) {
      failures.push(`登记 expectedRows 非法：${pack.expectedRows}`)
    } else if (rows.length !== pack.expectedRows) {
      failures.push(`行数不闭合：登记 ${pack.expectedRows}，原文 ${rows.length}`)
    }
  } else if (!hasText(pack?.expectedRowsExempt)) {
    failures.push('行数闭合判据缺失：登记无 expectedRows 且未明示豁免理由，不得入库')
  }
  const rowHosts = rows.map(rowHost)
  const noHost = rowHosts.filter((h) => !h).length
  if (noHost > 0) failures.push(`无 host 行 ${noHost} 条：无法去重/验活，不得入库`)
  const needSample = Math.min(30, rows.length)
  if (!Array.isArray(sample) || sample.length < needSample) {
    failures.push(`抽审样本不足：需 ≥${needSample} 条实测，自报验活不算`)
  } else {
    const rowHostSet = new Set(rowHosts.filter(Boolean))
    const sampleHosts = sample.map((s) => normalizeHost(s?.url ?? s?.host ?? s?.site_url ?? ''))
    const unbound = sampleHosts.filter((h) => !h || !rowHostSet.has(h)).length
    if (unbound > 0) {
      failures.push(`抽审样本未绑定原文行 ${unbound} 条：样本须带 url/host 且对应原文 host`)
    }
    const distinctBound = new Set(sampleHosts.filter((h) => h && rowHostSet.has(h))).size
    if (distinctBound < needSample) {
      failures.push(`抽审绑定 host 不足：需 ≥${needSample} 个不同原文 host，实测 ${distinctBound}`)
    }
    const alive = sample.filter((s) => s.status === 'alive').length
    const dead = sample.filter((s) => s.status === 'dead').length
    if (alive + dead < needSample) {
      failures.push(
        `抽审结论不足：alive+dead 需 ≥${needSample}，实测 ${alive + dead}（WAF/unknown 不凑数）`,
      )
    } else if (alive / (alive + dead) < 0.85) {
      failures.push(`抽审验活率 ${(100 * alive / (alive + dead)).toFixed(1)}% < 85%`)
    }
  }
  if (rows.length >= 100 && !pack?.unknownZeroReviewed) {
    const cells = rows.flatMap((r) => Object.values(r ?? {}))
    const unknown = cells.filter(
      (v) => typeof v === 'string' && v.trim().toLowerCase() === 'unknown',
    ).length
    if (unknown === 0) failures.push('大包 unknown 占比 0%，疑强填，须抽审复核后标记')
  }
  const blob = JSON.stringify(rows)
  for (const term of FORBIDDEN_TERMS) {
    if (blob.includes(term)) failures.push(`禁用词命中：${term}`)
  }
  const { kept, duplicates } = dedupeRows(rows, existingHosts)
  if (duplicates.length > 0) {
    failures.push(`重复 host ${duplicates.length} 条：去重未清零，不得入库（kept=${kept.length}）`)
  }
  return {
    ok: failures.length === 0,
    failures,
    kept: kept.length,
    duplicates: duplicates.length,
    noHost,
  }
}

/** 登记表结构校验：id 唯一、状态枚举、未入库逐包写明差什么。返回问题列表。 */
export function validateRegistry(registry, { exists } = {}) {
  const problems = []
  if (!Array.isArray(registry?.packs)) return ['registry.packs 不是数组']
  const ids = new Set()
  for (const p of registry.packs) {
    if (!p.id || ids.has(p.id)) problems.push(`id 缺失或重复：${p.id ?? '(空)'}`)
    ids.add(p.id)
    if (!INGEST_STATUSES.includes(p.status)) problems.push(`${p.id}: 状态非法 ${p.status}`)
    if (!p.source || !p.title) problems.push(`${p.id}: 缺 source/title`)
    else if (!INGEST_SOURCES.includes(p.source)) {
      problems.push(`${p.id}: source 非法 ${p.source}（须 ${INGEST_SOURCES.join('/')}）`)
    }
    if (p.status !== 'ingested' && !hasText(p.missing)) {
      problems.push(`${p.id}: 未入库但未写明差什么`)
    }
    if (p.status === 'ingested' && !p.ingestedFile) {
      problems.push(`${p.id}: 标已入库但无入库文件证据`)
    }
    if (p.status === 'ingested' && p.ingestedFile && exists && !exists(p.ingestedFile)) {
      problems.push(`${p.id}: ingestedFile 不存在 ${p.ingestedFile}，不得冒充已入库`)
    }
    if (p.expectedRows != null) {
      if (!Number.isInteger(p.expectedRows) || p.expectedRows <= 0) {
        problems.push(`${p.id}: expectedRows 非法 ${p.expectedRows}`)
      }
    } else if (!hasText(p.expectedRowsExempt)) {
      problems.push(`${p.id}: 无 expectedRows 且未明示行数闭合豁免理由`)
    }
  }
  return problems
}
