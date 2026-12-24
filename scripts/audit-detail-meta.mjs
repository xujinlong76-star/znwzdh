#!/usr/bin/env node
/**
 * 详情 meta 量化脚本（2026-12-25 线253 brief B期 PR1）。
 * 只算指标、零 TS 导入、零网络：输入已生成 JSON，输出五指标 JSON。
 *
 * 输入 schema：
 *   { entries: [{ id, hostname, title, metaDescription,
 *                 jsonLdDescription, honestDowngrade?,
 *                 dupAllowlistReason? }] }
 * 用法：node scripts/audit-detail-meta.mjs <input.json>
 *   或 cat input.json | node scripts/audit-detail-meta.mjs
 * 输出：{ descriptionDupGroups, titleDupGroups, thinRate,
 *         navViolations, consistencyRate }
 * 口径：
 *   - descriptionDupGroups：metaDescription 重复组数（整组每条都带
 *     dupAllowlistReason 登记不可消歧原因的组不计，如超限不追加/
 *     同 hostname）；
 *   - titleDupGroups：title 重复组数（PR1 ratchet，PR2 消歧）；
 *   - thinRate：metaDescription <60 占比，诚实降级样本
 *     （honestDowngrade，无种子无槽位）不入分母；
 *   - navViolations：含全站导航句且非导航拼装长度≥80 的条数；
 *   - consistencyRate：metaDescription === jsonLdDescription 占比。
 */
import { readFileSync } from 'node:fs'

const NAV_SLOT = '本页提供官网入口、简介与同类站点导航。'

function dupGroups(entries, key, allowlisted) {
  const groups = new Map()
  for (const e of entries) {
    const v = typeof e?.[key] === 'string' ? e[key] : ''
    if (!v) continue
    if (!groups.has(v)) groups.set(v, [])
    groups.get(v).push(e)
  }
  let count = 0
  for (const members of groups.values()) {
    if (members.length < 2) continue
    if (allowlisted && members.every((m) => m.dupAllowlistReason)) continue
    count += 1
  }
  return count
}

export function auditDetailMeta(entries) {
  const list = Array.isArray(entries) ? entries : []
  const total = list.length
  const honest = list.filter((e) => e?.honestDowngrade).length
  const thinDenominator = total - honest
  const thin = list.filter(
    (e) => !e?.honestDowngrade && (e?.metaDescription ?? '').length < 60,
  ).length
  const navViolations = list.filter((e) => {
    const d = e?.metaDescription ?? ''
    return d.includes(NAV_SLOT) && d.replace(NAV_SLOT, '').length >= 80
  }).length
  const consistent = list.filter(
    (e) => (e?.metaDescription ?? '') === (e?.jsonLdDescription ?? ''),
  ).length
  return {
    descriptionDupGroups: dupGroups(list, 'metaDescription', true),
    titleDupGroups: dupGroups(list, 'title', false),
    thinRate: thinDenominator > 0 ? thin / thinDenominator : 0,
    navViolations,
    consistencyRate: total > 0 ? consistent / total : 1,
  }
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href
if (isMain) {
  const path = process.argv[2]
  const raw = path ? readFileSync(path, 'utf8') : readFileSync(0, 'utf8')
  const input = JSON.parse(raw)
  const entries = Array.isArray(input) ? input : input.entries
  process.stdout.write(`${JSON.stringify(auditDetailMeta(entries), null, 2)}\n`)
}
