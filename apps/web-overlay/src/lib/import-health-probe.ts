/**
 * `/import` Step 2 体检的纯函数层（无 React / 无 DOM 依赖，可在 node 里直接单测）。
 *
 * 隐私门是本文件的核心：外发前按 `inspectPrivacy` 分流，私密 URL 只留在
 * 本地（health 标「未检·私密」），永远不进发往服务端的 items。服务端端点
 * 还有第二道门（`isPrivateImportUrl`），但第一道必须在前端——私密 URL
 * 连请求体都不该进。
 *
 * 体检结果按指纹挂（`fingerprintUrl`）：StagingItem 的 id 是按位置生成
 * 的（`bm-${index}`），追加文件/改判重建后会漂移；指纹是去重键，不漂移。
 */
import { createUncheckedHealth, fingerprintUrl, inspectPrivacy, type ImportBookmarkHealth } from './import-workbench'
import { importHealthBucket, type ImportHealthBucket } from './site-health'
import type { ImportHealthProbeResponse } from './rest-contracts.generated'
/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

/** 体检端点（经 web 网关代理到中枢 /api/import/health-probe） */


export const IMPORT_HEALTH_PROBE_ENDPOINT = '/api/hub/import/health-probe'
/** 单批上限：与服务端 IMPORT_HEALTH_PROBE_MAX_ITEMS（30 条）一致 */
export const IMPORT_HEALTH_PROBE_CHUNK_SIZE = 30

export interface ImportHealthProbeTarget {
  id: string
  url: string
}

export interface SplitProbeTargetsResult {
  /** 发往服务端的条目（已去私密、按指纹去重，保留首次出现的 id） */
  probe: ImportHealthProbeTarget[]
  /** 私密跳过：按指纹挂的未检结果，调用方直接并进 health 表 */
  privateByFingerprint: Map<string, ImportBookmarkHealth>
  /** 跳过的私密条目数（按条目计，与 privateByFingerprint 的去重后条数不同） */
  privateCount: number
}

/**
 * 外发前分流（隐私门第一道）：
 *  - `inspectPrivacy` 判 blocked → 不进 probe 列表，本地标「未检·私密」
 *  - 其余按指纹去重后进 probe 列表（同一 URL 只探一次）
 *  - 空 URL 直接丢弃（解析层已判 invalid，这里不再回传）
 */
export function splitProbeTargets(items: Array<{ id: string; url: string }>): SplitProbeTargetsResult {
  const probe: ImportHealthProbeTarget[] = []
  const seen = new Set<string>()
  const privateByFingerprint = new Map<string, ImportBookmarkHealth>()
  let privateCount = 0
  for (const item of items) {
    const url = item.url.trim()
    if (!url) continue
    const verdict = inspectPrivacy(url)
    const fp = fingerprintUrl(url) || url
    if (verdict.blocked) {
      privateCount += 1
      if (!privateByFingerprint.has(fp)) {
        privateByFingerprint.set(fp, createUncheckedHealth(`未检·私密：${verdict.reason}`))
      }
      continue
    }
    if (seen.has(fp)) continue
    seen.add(fp)
    probe.push({ id: item.id, url })
  }
  return { probe, privateByFingerprint, privateCount }
}

/** 服务端结果按指纹并进 health 表（后一次体检覆盖前一次，不丢未检条目） */
export function applyImportHealthResults(
  prev: Record<string, ImportBookmarkHealth>,
  results: ImportHealthProbeResponse['results'],
): Record<string, ImportBookmarkHealth> {
  const next = { ...prev }
  for (const r of results) {
    const fp = fingerprintUrl(r.url) || r.url
    setOwnRecordValue(next, fp, { state: r.state, httpStatus: r.httpStatus, latencyMs: r.latencyMs, checkedAt: r.checkedAt, reason: r.reason })
  }
  return next
}

export interface ImportHealthSummary {
  total: number
  /** 已出结论的条数（不含未检） */
  checked: number
  counts: Record<ImportHealthBucket, number>
}

/** 按当前条目汇总分档：没有 health 的条目按「未检」计（体检未跑 / 本批未覆盖） */
export function summarizeImportHealth(
  items: Array<{ url: string }>,
  healthByFingerprint: Record<string, ImportBookmarkHealth>,
): ImportHealthSummary {
  const counts: Record<ImportHealthBucket, number> = { dead: 0, suspect: 0, slow: 0, bot: 0, unchecked: 0, ok: 0 }
  let checked = 0
  for (const item of items) {
    const fp = fingerprintUrl(item.url) || item.url
    const bucket = importHealthBucket(Object.hasOwn(healthByFingerprint, fp) ? healthByFingerprint[fp] : undefined)
    counts[bucket] += 1
    if (bucket !== 'unchecked') checked += 1
  }
  return { total: items.length, checked, counts }
}
