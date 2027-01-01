/**
 * /compare 候选清单导出与分享（2026-12-27 同行研究落地）。
 *
 * 纯逻辑，不碰 React / DOM / 网络：
 *   - 分享链接：站点标识编码进 `?list=v1.<base64url(JSON 数组)>`，
 *     打开即还原 2–4 站对比；损坏/超限参数诚实报错，重复/空白标识
 *     清洗时带 warnings 明示，绝不静默吞。旧 `?siteIds=` 链接仍兼容
 *     （页面层回落），新分享一律生成 list 编码，避免标识含逗号/斜杠时串位。
 *   - Markdown 候选清单：站名 + 58q8 详情链接 + 已有真实字段
 *     （计费/价格/免费额度/中文支持/国内可用/标签/平台/形态/维护状态）
 *     + 核验日期 + 巡检日期；无真实数据写「暂无（未核验）」，不编造。
 *     所有外部文本过 Markdown 转义，官网只允许 http(s) 做成链接。
 */
import {
  MAX_COMPARE_SITES,
  MIN_COMPARE_SITES,
  formatVerifiedDate,
  normalizeCellValue,
  type ComparisonCell,
  type ComparisonItem,
} from './compare'
import { siteDetailPath } from './seo/site-url'

const SHARE_PREFIX = 'v1.'
/** 分享参数长度上限：4 个标识编码后远小于此，过长即视为损坏/滥用。 */
const MAX_SHARE_PARAM_LENGTH = 1024
const MAX_SITE_ID_LENGTH = 128

const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

function bytesToBase64Url(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!
    const b = i + 1 < bytes.length ? bytes[i + 1]! : 0
    const c = i + 2 < bytes.length ? bytes[i + 2]! : 0
    out += BASE64URL_ALPHABET[a >> 2]
    out += BASE64URL_ALPHABET[((a & 3) << 4) | (b >> 4)]
    if (i + 1 < bytes.length) out += BASE64URL_ALPHABET[((b & 15) << 2) | (c >> 6)]
    if (i + 2 < bytes.length) out += BASE64URL_ALPHABET[c & 63]
  }
  return out
}

function base64UrlToBytes(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text) || text.length % 4 === 1) return null
  const bytes: number[] = []
  let buffer = 0
  let bits = 0
  for (const ch of text) {
    const value = BASE64URL_ALPHABET.indexOf(ch)
    if (value < 0) return null
    buffer = (buffer << 6) | value
    bits += 6
    if (bits >= 8) {
      bits -= 8
      bytes.push((buffer >> bits) & 0xff)
    }
  }
  return new Uint8Array(bytes)
}

/** 清洗标识列表：trim、去空白、去重；清洗动作逐项记入 warnings。 */
function cleanSiteIds(rawIds: readonly unknown[]): { siteIds: string[]; warnings: string[] } | null {
  const warnings: string[] = []
  const seen = new Set<string>()
  const siteIds: string[] = []
  for (const raw of rawIds) {
    if (typeof raw !== 'string') return null
    const id = raw.trim()
    if (!id) {
      warnings.push('分享链接里有空白站点标识，已忽略。')
      continue
    }
    if (id.length > MAX_SITE_ID_LENGTH || /[\u0000-\u001f\u007f]/.test(id)) return null
    if (seen.has(id)) {
      warnings.push(`分享链接里站点「${id}」重复出现，已只保留一次。`)
      continue
    }
    seen.add(id)
    siteIds.push(id)
  }
  return { siteIds, warnings }
}

/** 把 2–4 个站点标识编码为分享参数值（`v1.` + base64url(JSON 数组)）。 */
export function encodeCompareShareParam(siteIds: readonly string[]): string {
  const cleaned = cleanSiteIds(siteIds)
  if (!cleaned) throw new Error('站点标识不合法，无法生成分享链接。')
  if (cleaned.siteIds.length < MIN_COMPARE_SITES) {
    throw new Error(`请勾选 ${MIN_COMPARE_SITES}–${MAX_COMPARE_SITES} 个站点进行对比后再分享。`)
  }
  if (cleaned.siteIds.length > MAX_COMPARE_SITES) {
    throw new Error(`一次最多对比 ${MAX_COMPARE_SITES} 个站点，请先取消多余的勾选。`)
  }
  const json = JSON.stringify(cleaned.siteIds)
  return SHARE_PREFIX + bytesToBase64Url(new TextEncoder().encode(json))
}

export type DecodeCompareShareResult =
  | { ok: true; siteIds: string[]; warnings: string[] }
  | { ok: false; error: string }

/**
 * 解码分享参数：损坏（前缀/编码/JSON/类型不对、过长）与超限（>4 站）
 * 一律诚实报错，不截断、不猜测；重复/空白清洗后带 warnings 返回。
 */
export function decodeCompareShareParam(raw: string | null | undefined): DecodeCompareShareResult {
  const damaged = '这个分享链接已损坏，无法还原对比。请让分享者重新生成链接，或在目录重新勾选 2–4 个站点。'
  if (!raw || raw.length > MAX_SHARE_PARAM_LENGTH || !raw.startsWith(SHARE_PREFIX)) {
    return { ok: false, error: damaged }
  }
  const bytes = base64UrlToBytes(raw.slice(SHARE_PREFIX.length))
  if (!bytes) return { ok: false, error: damaged }
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    return { ok: false, error: damaged }
  }
  if (!Array.isArray(parsed)) return { ok: false, error: damaged }
  const cleaned = cleanSiteIds(parsed)
  if (!cleaned) return { ok: false, error: damaged }
  if (cleaned.siteIds.length > MAX_COMPARE_SITES) {
    return {
      ok: false,
      error: `这个分享链接里有 ${cleaned.siteIds.length} 个站点，一次最多对比 ${MAX_COMPARE_SITES} 个，未做截断。请让分享者重新生成 2–${MAX_COMPARE_SITES} 站的链接。`,
    }
  }
  if (cleaned.siteIds.length < MIN_COMPARE_SITES) {
    return {
      ok: false,
      error: `这个分享链接里只有 ${cleaned.siteIds.length} 个有效站点，至少需要 ${MIN_COMPARE_SITES} 个才能对比。`,
    }
  }
  return { ok: true, siteIds: cleaned.siteIds, warnings: cleaned.warnings }
}

/** 分享链接（绝对或相对）：origin 为空时返回站内相对路径。 */
export function buildCompareShareHref(siteIds: readonly string[], origin?: string): string {
  const base = (origin ?? '').replace(/\/+$/, '')
  return `${base}/compare?list=${encodeCompareShareParam(siteIds)}`
}

/** Markdown 文本转义：结构字符加反斜杠，换行压成空格，防破表/注入链接。 */
export function escapeMarkdownText(text: string): string {
  return text
    .replace(/\r\n|\r|\n/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/([`*_{}[\]()#+\-.!|<>~])/g, '\\$1')
}

function cellText(cell: ComparisonCell | null | undefined): string {
  const value = normalizeCellValue(cell)
  if (!value || value === 'unknown') return '暂无（未核验）'
  return escapeMarkdownText(value)
}

function latestVerifiedDate(item: ComparisonItem): string {
  const cells = [
    item.pricing,
    item.price,
    item.freeQuota,
    item.cnAvailability,
    item.commercialUse,
    item.chineseSupport,
    item.watermarkExport,
  ]
  let latest: number | null = null
  for (const cell of cells) {
    if (cell.verifiedAt != null && (latest == null || cell.verifiedAt > latest)) {
      latest = cell.verifiedAt
    }
  }
  return formatVerifiedDate(latest) ?? '暂无（未核验）'
}

function inspectionDate(item: ComparisonItem): string {
  return (
    formatVerifiedDate(item.maintenance.lastCheckedAt ?? item.maintenance.verifiedAt) ??
    '暂无（未巡检）'
  )
}

function safeHttpUrl(url: string): string | null {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed.toString()
  } catch {
    return null
  }
}

export interface CompareShortlistOptions {
  /** 58q8 站点 origin（如 https://www.58q8.com），详情/分享链接用。 */
  origin: string
  /** 导出时间毫秒戳，缺省用当前时间；测试注入固定值。 */
  exportedAt?: number
}

/**
 * 生成 Markdown 候选清单：对比表 + 详情链接 + 核验/巡检日期 + 分享链接。
 * 只写已有真实字段；缺失写「暂无（未核验）」。站数不在 2–4 直接抛错。
 */
export function buildCompareShortlistMarkdown(
  items: readonly ComparisonItem[],
  options: CompareShortlistOptions,
): string {
  if (items.length < MIN_COMPARE_SITES || items.length > MAX_COMPARE_SITES) {
    throw new Error(`候选清单需要 ${MIN_COMPARE_SITES}–${MAX_COMPARE_SITES} 个站点（当前 ${items.length} 个）。`)
  }
  const origin = options.origin.replace(/\/+$/, '')
  const exportedDate = formatVerifiedDate(options.exportedAt ?? Date.now()) ?? ''
  const shareHref = buildCompareShareHref(
    items.map((item) => item.siteId),
    origin,
  )

  const header = items
    .map((item) => `[${escapeMarkdownText(item.title)}](${origin}${siteDetailPath({ id: item.siteId })})`)
    .join(' | ')
  const rows: Array<[string, (item: ComparisonItem) => string]> = [
    ['官网', (item) => {
      const url = safeHttpUrl(item.url)
      // 链接目标里的括号（维基类 URL）须百分号编码，否则 ](url) 被提前截断。
      const target = url?.replace(/\(/g, '%28').replace(/\)/g, '%29')
      return url && target ? `[${escapeMarkdownText(url)}](${target})` : '暂无（未核验）'
    }],
    ['计费方式', (item) => cellText(item.pricing)],
    ['价格（数值）', (item) => cellText(item.price)],
    ['免费额度（核验）', (item) => cellText(item.freeQuota)],
    ['额度重置/绑卡（核验）', (item) => cellText(item.freeQuotaReset)],
    ['中文支持（核验）', (item) => cellText(item.chineseSupport)],
    ['国内可用（核验）', (item) => cellText(item.cnAvailability)],
    ['标签', (item) => cellText(item.tags)],
    ['支持平台', (item) => cellText(item.platform)],
    ['形态', (item) => cellText(item.form)],
    ['是否还在维护', (item) => cellText(item.maintenance)],
    ['核验日期', (item) => latestVerifiedDate(item)],
    ['巡检日期', (item) => inspectionDate(item)],
  ]

  const lines = [
    '# 58q8 候选清单',
    '',
    `导出日期：${exportedDate} · 数据来源：58q8 横向对比（只列已有真实字段，缺失标「暂无（未核验）」，不排名、不打分）`,
    '',
    `| 项目 | ${header} |`,
    `| --- | ${items.map(() => '---').join(' | ')} |`,
    ...rows.map(([label, get]) => `| ${label} | ${items.map(get).join(' | ')} |`),
    '',
    `在 58q8 打开这次对比：${shareHref}`,
    '',
  ]
  return lines.join('\n')
}
