/**
 * 站点纠错上报 · 共享客户端 helper（升级第 10 条，接口预留见附录 B）。
 *
 * 详情页是首个调用方；搜索 P0-4 落地时，它的纠错弹窗调同一个
 * `reportSiteIssue`（`source: 'search'`），不建第二端点、不建第二张表。
 *
 * 走同源 `/api/hub/*` 代理到中枢（与 navhub-api.ts 的 fetchSite 同路，
 * 不走裸 /api——Next 应用里没有对应的直连路由）。
 */

export const SITE_REPORT_KINDS = [
  'wrong-description',
  'dead-link',
  'wrong-category',
  'wrong-pricing',
  'wrong-fact',
  'other',
] as const

export type SiteReportKind = (typeof SITE_REPORT_KINDS)[number]

export const SITE_REPORT_KIND_LABELS: Record<SiteReportKind, string> = {
  'wrong-description': '描述写错',
  'dead-link': '链接打不开',
  'wrong-category': '分类不对',
  'wrong-pricing': '定价不对',
  'wrong-fact': '核验信息不对',
  other: '其它',
}

export type SiteReportSource = 'site-detail' | 'search' | 'peek'

interface SiteReportInput {
  siteId: string
  kinds: SiteReportKind[]
  detail: string
  contact?: string
  source: SiteReportSource
}

export interface SiteReportResult {
  ok: boolean
  id?: string
}

/**
 * 核验事实纠错的详情预填（战略轮次13 实验）：把字段、当前值与核验日期
 * 带进上报，复核时不用猜是哪条事实错了；证据链接留空待填——无证据的
 * 纠错不进核验队列（人工复核纪律不变，上报仍不直接改数据）。
 */
export function buildFactReportDetail(row: {
  label: string
  valueText: string
  verifiedAt?: string | null
}): string {
  const lines = [
    `【核验事实纠错】字段：${row.label}`,
    `页面当前值：${row.valueText}`,
  ]
  if (row.verifiedAt) lines.push(`页面核验日期：${row.verifiedAt}`)
  lines.push('正确信息应该是：', '证据链接（官网页面优先）：')
  return lines.join('\n')
}

export const SITE_REPORT_DETAIL_MIN = 5
export const SITE_REPORT_DETAIL_MAX = 2000

/** 本地先验：不满足直接抛错，绝不发请求（弹窗据此在原地给提示）。 */
export function validateSiteReportInput(input: SiteReportInput): string | null {
  if (!input.siteId || input.siteId.trim().length === 0) return '站点不存在，无法上报'
  if (!Array.isArray(input.kinds) || input.kinds.length === 0) return '请至少选择一种问题类型'
  const detail = input.detail.trim()
  if (detail.length < SITE_REPORT_DETAIL_MIN || detail.length > SITE_REPORT_DETAIL_MAX) {
    return `请填写 ${SITE_REPORT_DETAIL_MIN}–${SITE_REPORT_DETAIL_MAX} 字的具体情况`
  }
  if (input.contact && input.contact.trim().length > 200) return '联系方式请控制在 200 字以内'
  return null
}

/**
 * 上报站点问题：先校验输入，再 POST 到中枢站点举报接口。
 * @param input 举报内容（站点 id、问题种类、详情、联系方式与来源）
 * @returns 成功返回 ok: true 与举报 id；输入非法、限流或提交失败时抛错
 */
export async function reportSiteIssue(input: SiteReportInput): Promise<SiteReportResult> {
  const invalid = validateSiteReportInput(input)
  if (invalid) throw new Error(invalid)
  const res = await fetch(`/api/hub/sites/${encodeURIComponent(input.siteId)}/reports`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      kinds: input.kinds,
      detail: input.detail.trim(),
      contact: input.contact?.trim() ? input.contact.trim() : undefined,
      source: input.source,
    }),
  })
  // 注意：不要把 res.json() 直接赋给 `let data: ... | null` 再用 `data?.ok` 判——
  // TS 的 try/catch 控制流收窄会把 data 算成 never（三处 TS2339 由此来，与响应
  // 契约是否绑定无关）。先 parse 到 unknown，再一次 cast 成 const。
  let parsed: unknown = null
  try {
    parsed = await res.json()
  } catch {
    parsed = null
  }
  const data = parsed as { ok?: boolean; id?: string; success?: boolean; message?: string } | null
  if (res.status === 429) {
    throw new Error('提交太频繁，请稍后再试')
  }
  if (!res.ok || !data?.ok) {
    throw new Error(data?.message || '提交失败，请稍后再试')
  }
  return { ok: true, id: data.id }
}
