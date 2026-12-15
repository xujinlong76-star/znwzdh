/**
 * NavHub 中枢 API 客户端子模块：站点自治巡检与自愈 / 候选可信度 / 知识网格 / 重复与离线归档。
 *
 * 由 navhub-api.ts 按域拆分（巨型模块瘦身批二）；公开导出面由
 * ../navhub-api.ts（barrel）统一再导出，调用方 import 路径不变。
 */

import { getJson, sendJson } from './core'

/* ------------------------------------------------------------------ *
 * 站点自治巡检与无感自愈 (Autonomous Health Audit & Self-Healing)
 * ------------------------------------------------------------------ */

export interface HubSiteHealthIssue {
  siteId: string
  url: string
  title: string
  status: 'broken' | 'pending' | 'archived' | 'active'
  statusCode?: number
  cause: string
  severity: 'critical' | 'warning' | 'temporary'
  description: string
  diagnosedAt: number
  waybackRecoveryUrl?: string
  suggestedReplacements?: Array<{
    id: string
    title: string
    url: string
    reason: string
    matchScore: number
    /** 探活档位（verified/dead/suspicious 等）；缺省=未探活 */
    grade?: string
    probeReason?: string
  }>
  recommendedAction: 'wayback_fallback' | 'redirect_to_alternative' | 'archive_and_notify'
  autoResolvable: boolean
  /** 落库修复提案（P1-2 线C）：无提案的 broken 站为占位条目，三字段缺省 */
  proposalId?: string
  proposalKind?: 'wayback' | 'replacement' | 'archive'
  proposalEvidence?: {
    snapshotTimestamp?: string
    snapshotStatus?: string
    probeGrade?: string
    probeReason?: string
    saveUrl?: string
    consecutiveFailures?: number
  }
}

export interface HubSiteHealthSummary {
  scannedAt: number
  totalSites: number
  activeCount: number
  brokenCount: number
  healthScore: number | null
  issues: HubSiteHealthIssue[]
  /** 待处理问题总数；issuesTruncated=true 表示列表被返回上限截断 */
  issuesTotal?: number
  issuesTruncated?: boolean
}

/**
 * 拉取站点健康审计报告（管理端）。
 * @returns 审计摘要
 */
export async function fetchSiteHealthAuditReport(): Promise<{ ok: boolean; summary: HubSiteHealthSummary }> {
  return getJson<{ ok: boolean; summary: HubSiteHealthSummary }>('/api/admin/audit/report')
}

/**
 * 触发一次站点健康扫描（管理端）：返回扫描站点数与审计摘要。
 * @returns 扫描结果
 */
export async function runSiteHealthScan(): Promise<{ ok: boolean; scanned: number; summary: HubSiteHealthSummary }> {
  return sendJson<{ ok: boolean; scanned: number; summary: HubSiteHealthSummary }>('/api/admin/audit/scan', 'POST', {})
}

/**
 * 应用站点修复动作（管理端）：用存档替换、换替代站或忽略；目标 URL 已收录时中枢会归档原站并返回关联结果。
 * @param data 站点 id、修复动作与可选目标链接/标题
 * @returns 修复结果
 */
export async function applySiteHealingAction(data: {
  siteId: string
  /** dismiss=驳回提案（站点保持 broken）；archive=采纳归档提案（站点归档） */
  action: 'wayback' | 'replacement' | 'dismiss' | 'archive'
  targetUrl?: string
  targetTitle?: string
  proposalId?: string
}): Promise<{
  ok: boolean
  action: string
  site?: any
  /** 目标 URL 已在站内收录时：中枢把原站点归档并返回既有条目，这里带上关联结果 */
  merged?: { siteId: string; title: string; url: string }
  archivedSiteId?: string
}> {
  return sendJson<{
    ok: boolean
    action: string
    site?: any
    merged?: { siteId: string; title: string; url: string }
    archivedSiteId?: string
  }>('/api/admin/audit/apply', 'POST', data)
}

/**
 * 候选平替的实测档位。
 *
 * `unverified` 与 `dead` 是两件不同的事：前者是「这次没测到」（超时、连接中断），
 * 后者是「测到了且确认不可用」（404、域名解析失败、内网地址被拦）。
 * 界面把它们都渲染成「不可达」，运营就会放弃一个其实活着的站点。
 */
export type HubCandidateGrade = 'verified' | 'blocked' | 'unverified' | 'suspicious' | 'dead'

/** 可信度分解：总分能追到「可达性 / 内容健康 / 领域匹配」三个来源，不是一个无法解释的数字 */
export interface HubCandidateConfidence {
  total: number
  reachability: number
  contentHealth: number
  domainFit: number
}

export interface HubSiteAlternative {
  title: string
  url: string
  reason: string
  tag?: string
  qualityScore?: number
  /** 仅实测通过为 true */
  verified?: boolean
  latencyMs?: number
  /** 候选来源：模型 / 站内同类目兜底 / 检索 */
  source?: 'ai' | 'catalog' | 'search'
  grade?: HubCandidateGrade
  /** 未通过时的原因（停放页 / 软 404 / HTTP 状态 / 超时 / 内网地址） */
  gradeReason?: string
  confidence?: HubCandidateConfidence
  domainFit?: number
}

/** 一批候选的整体读数；前端据此写横幅文案，而不是逐条猜「是不是都挂了」 */
export interface HubCandidateProbeSummary {
  checked: number
  verified: number
  /** dead + suspicious：实测确认不可用 */
  unreachable: number
  /** blocked + unverified：没测准，慢 ≠ 死 */
  inconclusive: number
  /** 未在总预算内给出结论的条数 */
  pending: number
  budgetMs: number
  hasVerified: boolean
  /** 口径声明：结论只代表「从本机网络实测的即时快照」 */
  caveat: string
}

export interface HubSiteAlternativesResult {
  ok: boolean
  siteId: string
  /** 真实模型名，或哨兵 `fallback-heuristics`（本次是同类活跃站点兜底，没有模型参与） */
  model: string
  recommendations: HubSiteAlternative[]
  probe?: HubCandidateProbeSummary
  aiDegraded?: 'quota' | 'error'
  degradedReason?: string
  quota?: {
    scope: string
    metric: string
    limit: number
    used: number
    retryAfterSeconds: number
  } | null
}

/**
 * 为指定站点推荐替代站。
 * @param siteId 站点 id
 * @returns 替代站推荐结果
 */
export async function recommendSiteAlternatives(siteId: string): Promise<HubSiteAlternativesResult> {
  return sendJson<HubSiteAlternativesResult>(`/api/sites/${encodeURIComponent(siteId)}/recommend-alternative`, 'POST', {})
}

export interface SiteKnowledgeNode {
  id: string
  label: string
  type: 'category' | 'site' | 'tag'
  category?: string
  url?: string
  size?: number
  importance?: number
}

export interface SiteKnowledgeEdge {
  source: string
  target: string
  type: 'belongs_to' | 'tagged_with' | 'alternative_to' | 'complements' | 'cross_link'
  weight?: number
}

export interface SiteKnowledgeMesh {
  nodes: SiteKnowledgeNode[]
  edges: SiteKnowledgeEdge[]
  stats: {
    totalNodes: number
    totalEdges: number
    categoryCount: number
    siteCount: number
  }
}

export interface TechGraphStep {
  from: string
  to: string
  relation: string
  direction: 'outgoing' | 'incoming'
  description?: string
}

export interface TechGraphPath {
  from: string
  to: string
  found: boolean
  steps: TechGraphStep[]
  distance: number
}

export interface SiteDuplicatePair {
  siteA: { id: string; title: string; url: string; categoryId?: string }
  siteB: { id: string; title: string; url: string; categoryId?: string }
  similarity: number
  reason: string
  suggestedAction: 'merge_tags' | 'remove_redundant' | 'keep_both'
}

export interface SiteDuplicateReport {
  scannedCount: number
  duplicatePairs: SiteDuplicatePair[]
  highConfidenceCount: number
}

export interface SiteOfflineArchive {
  siteId: string
  url: string
  title: string
  capturedAt: number
  contentLength: number
  readTimeMinutes: number
  htmlContent: string
  plainText: string
  meta: {
    author?: string
    description?: string
    favicon?: string
    keywords?: string[]
  }
}

/**
 * 拉取站点知识图谱：兼容 mesh 包裹与裸节点两种返回形；都不符合返回空图谱。
 * @returns 知识图谱
 */
export async function fetchKnowledgeMesh(): Promise<{ ok: boolean; mesh: SiteKnowledgeMesh }> {
  const raw = await getJson<any>('/api/graph/mesh')
  if (raw && raw.mesh && Array.isArray(raw.mesh.nodes)) {
    return { ok: true, mesh: raw.mesh }
  }
  if (raw && Array.isArray(raw.nodes)) {
    return {
      ok: true,
      mesh: {
        nodes: raw.nodes.map((n: any) => ({
          ...n,
          label: n.label || n.name || n.id,
          category: n.category || (n.categoryId ? `cat_${n.categoryId}` : undefined),
        })),
        edges: raw.edges || [],
        stats: raw.stats || { totalNodes: raw.nodes.length, totalEdges: (raw.edges || []).length, categoryCount: 0, siteCount: 0 },
      },
    }
  }
  return { ok: false, mesh: { nodes: [], edges: [], stats: { totalNodes: 0, totalEdges: 0, categoryCount: 0, siteCount: 0 } } }
}

/**
 * 找技术图谱中两节点间的路径：归一化返回形，缺字段时用入参补齐起止点。
 * @param start 起点
 * @param target 终点
 * @returns 路径查询结果
 */
export async function findTechGraphPath(start: string, target: string): Promise<{ ok: boolean; path: TechGraphPath; result: TechGraphPath }> {
  const raw = await getJson<any>(
    `/api/graph/path?start=${encodeURIComponent(start)}&target=${encodeURIComponent(target)}`
  )
  const payload = raw?.path || raw?.result || raw
  const normalized: TechGraphPath = {
    found: Boolean(payload?.found),
    from: String(payload?.from || payload?.startId || start),
    to: String(payload?.to || payload?.targetId || target),
    distance: typeof payload?.distance === 'number' ? payload.distance : 0,
    steps: Array.isArray(payload?.steps)
      ? payload.steps.map((s: any) => ({
          from: String(s.from || s.fromNode?.name || s.fromNode?.id || ''),
          to: String(s.to || s.toNode?.name || s.toNode?.id || ''),
          relation: String(s.relation || ''),
          direction: s.direction === 'incoming' ? 'incoming' : 'outgoing',
          description: s.description,
        }))
      : [],
  }
  return { ok: Boolean(raw?.ok ?? true), path: normalized, result: normalized }
}

/**
 * 拉取站点重复报告：归一化重复对与相似度，高置信数缺失时按相似度 ≥0.85 现算。
 * @returns 重复报告
 */
export async function fetchSiteDuplicates(): Promise<{ ok: boolean; report: SiteDuplicateReport }> {
  const raw = await getJson<any>('/api/sites/duplicates')
  const base = raw?.report || raw
  if (base && Array.isArray(base.duplicatePairs)) {
    const pairs: SiteDuplicatePair[] = base.duplicatePairs.map((p: any) => ({
      siteA: p.siteA || { id: p.idA, title: p.titleA, url: p.urlA, categoryId: p.categoryA },
      siteB: p.siteB || { id: p.idB, title: p.titleB, url: p.urlB, categoryId: p.categoryB },
      similarity: Number(p.similarity) || 0,
      reason: String(p.reason || ''),
      suggestedAction:
        p.suggestedAction ||
        (p.recommendation === 'merge' ? 'merge_tags' : p.recommendation === 'archive_b' ? 'remove_redundant' : 'keep_both'),
    }))
    return {
      ok: true,
      report: {
        scannedCount: Number(base.scannedCount) || 0,
        duplicatePairs: pairs,
        highConfidenceCount:
          typeof base.highConfidenceCount === 'number'
            ? base.highConfidenceCount
            : pairs.filter((x) => x.similarity >= 0.85).length,
      },
    }
  }
  return { ok: false, report: { scannedCount: 0, duplicatePairs: [], highConfidenceCount: 0 } }
}

// 归一化站点离线存档返回体：缺 siteId 视为失败，正文缺失时用摘要或去标签后的 HTML 补齐
function normalizeArchivePayload(raw: any): { ok: boolean; archive: SiteOfflineArchive } {
  const base = raw?.archive || raw
  if (!base || typeof base !== 'object' || !base.siteId) {
    return { ok: false, archive: null as unknown as SiteOfflineArchive }
  }
  const htmlContent = String(base.htmlContent || '')
  const plainText =
    typeof base.plainText === 'string' && base.plainText.trim()
      ? base.plainText
      : String(base.excerpt || htmlContent.replace(/<[^>]+>/g, ' ').trim())
  return {
    ok: true,
    archive: {
      siteId: String(base.siteId),
      url: String(base.url || ''),
      title: String(base.title || ''),
      capturedAt: Number(base.capturedAt) || Date.now(),
      contentLength: Number(base.contentLength) || Number(base.byteSize) || plainText.length || htmlContent.length,
      readTimeMinutes: Number(base.readTimeMinutes) || 1,
      htmlContent,
      plainText,
      meta: base.meta || {
        description: base.excerpt || undefined,
        keywords: Array.isArray(base.tags) ? base.tags : [],
      },
    },
  }
}

/**
 * 拉取站点离线存档。
 * @param siteId 站点 id
 * @returns 存档结果
 */
export async function fetchSiteArchive(siteId: string): Promise<{ ok: boolean; archive: SiteOfflineArchive }> {
  const raw = await getJson<any>(`/api/sites/${encodeURIComponent(siteId)}/archive`)
  return normalizeArchivePayload(raw)
}

/**
 * 创建站点离线存档：触发中枢抓取并存档该站点。
 * @param siteId 站点 id
 * @returns 存档结果
 */
export async function createSiteArchive(siteId: string): Promise<{ ok: boolean; archive: SiteOfflineArchive }> {
  const raw = await sendJson<any>(`/api/sites/${encodeURIComponent(siteId)}/archive`, 'POST', {})
  return normalizeArchivePayload(raw)
}
