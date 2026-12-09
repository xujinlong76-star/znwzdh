/**
 * 用户个人采集本机存储引擎（仅保存在用户当前电脑浏览器，绝不上传服务端）。
 *
 * 边界约定：
 * - 采集结果（UserLocalCrawlResultItem）：严格仅写入本机 IndexedDB（无 IndexedDB 时回退
 *   localStorage），绝不提交到任何云端接口；支持 JSON / CSV / Netscape 书签 HTML 导出到本机磁盘。
 * - 采集配置（UserCrawlConfig）：同时缓存于本机 localStorage（离线/匿名可用），登录用户可通过
 *   `/api/me/crawl-configs` 同步到云端，跨设备漫游配置但不漫游采集结果。
 */

export const USER_CRAWL_RESULTS_STORAGE_SCOPE = 'local-device-only' as const
export const USER_CRAWL_CONFIGS_LOCAL_KEY = 'navhub_user_crawl_configs_v1'
export const USER_CRAWL_RESULTS_FALLBACK_KEY = 'navhub_user_crawl_results_fallback_v1'
export const USER_CRAWL_RESULTS_COUNT_KEY = 'navhub_user_crawl_results_count_v1'
export const USER_CRAWL_RUN_META_LOCAL_KEY = 'navhub_user_crawl_run_meta_v1'
export const USER_CRAWL_AUTORUN_LOCAL_KEY = 'navhub_user_crawl_autorun_v1'

const IDB_NAME = 'navhub_user_crawl_local_db'
const IDB_VERSION = 1
const IDB_STORE = 'results'
const MAX_LOCAL_RESULTS = 2000

export type UserCrawlKind = 'sitemap' | 'rss' | 'page'

export interface UserCrawlConfig {
  id: string
  name: string
  url: string
  kind: UserCrawlKind
  maxUrls: number
  intervalMinutes: number
  enabled: boolean
  tags: string[]
  includeKeywords?: string[]
  excludeKeywords?: string[]
  createdAt: number
  updatedAt: number
}

export interface UserLocalCrawlResultItem {
  canonicalUrl: string
  url: string
  title: string
  description: string | null
  icon: string | null
  excerpt: string
  tokenCount: number
  lang: string | null
  publishedAt?: string | null
  fetchedAt: number
  configId: string
  configName: string
  sourceUrl: string
  starred?: boolean
  read?: boolean
  note?: string
}

export interface LocalRunMeta {
  lastRunAt: number
  lastCount: number
  lastError: string | null
}

/* ---------------------------- 配置本地读写与合并 ---------------------------- */

export function readLocalCrawlConfigs(): UserCrawlConfig[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(USER_CRAWL_CONFIGS_LOCAL_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? (parsed as UserCrawlConfig[]) : []
  } catch {
    return []
  }
}

export function writeLocalCrawlConfigs(items: UserCrawlConfig[]): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(USER_CRAWL_CONFIGS_LOCAL_KEY, JSON.stringify(items.slice(0, 20)))
  } catch {
    // 忽略配额或隐私模式异常
  }
}

/** 合并本机与云端采集配置：按 id 去重，保留 updatedAt 较新的版本，最多 20 条 */
export function mergeUserCrawlConfigs(
  localItems: readonly UserCrawlConfig[],
  cloudItems: readonly UserCrawlConfig[],
): UserCrawlConfig[] {
  const byId = new Map<string, UserCrawlConfig>()
  for (const item of cloudItems) {
    if (item && item.id) byId.set(item.id, item)
  }
  for (const item of localItems) {
    if (!item || !item.id) continue
    const prev = byId.get(item.id)
    if (!prev || item.updatedAt > prev.updatedAt) {
      byId.set(item.id, item)
    }
  }
  return [...byId.values()]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 20)
}

export function readLocalRunMeta(): Record<string, LocalRunMeta> {
  if (typeof window === 'undefined') return {}
  try {
    const raw = window.localStorage.getItem(USER_CRAWL_RUN_META_LOCAL_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, LocalRunMeta>)
      : {}
  } catch {
    return {}
  }
}

export function writeLocalRunMeta(meta: Record<string, LocalRunMeta>): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(USER_CRAWL_RUN_META_LOCAL_KEY, JSON.stringify(meta))
  } catch {
    // 忽略配额异常
  }
}

export function readAutoRunOnVisit(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return window.localStorage.getItem(USER_CRAWL_AUTORUN_LOCAL_KEY) === '1'
  } catch {
    return false
  }
}

export function writeAutoRunOnVisit(enabled: boolean): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(USER_CRAWL_AUTORUN_LOCAL_KEY, enabled ? '1' : '0')
  } catch {
    // 忽略配额异常
  }
}

/** 轻量读取本机采集结果条数（供 /me 概览卡片零异步开销展示） */
export function readLocalCrawlResultsCount(): number {
  if (typeof window === 'undefined') return 0
  try {
    const raw = window.localStorage.getItem(USER_CRAWL_RESULTS_COUNT_KEY)
    const n = Number(raw)
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
  } catch {
    return 0
  }
}

function writeLocalCrawlResultsCount(count: number): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(USER_CRAWL_RESULTS_COUNT_KEY, String(Math.max(0, Math.floor(count))))
  } catch {
    // 忽略配额异常
  }
}

/** 将用户输入的逗号/空格分隔关键词规整为去重数组（上限 16 个） */
export function parseKeywordInput(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(/[\s,，、;；]+/)
        .map((s) => s.trim().slice(0, 32))
        .filter((s) => s.length > 0),
    ),
  ].slice(0, 16)
}

/* ---------------------------- 本机采集结果 IndexedDB / localStorage ---------------------------- */

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null
}

function openLocalCrawlDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        const store = db.createObjectStore(IDB_STORE, { keyPath: 'canonicalUrl' })
        store.createIndex('fetchedAt', 'fetchedAt', { unique: false })
        store.createIndex('configId', 'configId', { unique: false })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('无法打开本机 IndexedDB'))
  })
}

function readFallbackResults(): UserLocalCrawlResultItem[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(USER_CRAWL_RESULTS_FALLBACK_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? (parsed as UserLocalCrawlResultItem[]) : []
  } catch {
    return []
  }
}

function writeFallbackResults(items: UserLocalCrawlResultItem[]): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(
      USER_CRAWL_RESULTS_FALLBACK_KEY,
      JSON.stringify(items.slice(0, 500)),
    )
  } catch {
    // 忽略 localStorage 配额上限
  }
}

/** 去重合并新采集结果（按 canonicalUrl 覆盖更新并保留既有星标，按 fetchedAt 降序并限制总条数） */
export function mergeLocalCrawlResults(
  existing: readonly UserLocalCrawlResultItem[],
  incoming: readonly UserLocalCrawlResultItem[],
  maxItems = MAX_LOCAL_RESULTS,
): UserLocalCrawlResultItem[] {
  const map = new Map<string, UserLocalCrawlResultItem>()
  for (const item of existing) {
    if (item.canonicalUrl) map.set(item.canonicalUrl, item)
  }
  for (const item of incoming) {
    if (!item.canonicalUrl) continue
    const prev = map.get(item.canonicalUrl)
    map.set(item.canonicalUrl, {
      ...item,
      starred: item.starred !== undefined ? item.starred : prev?.starred,
      read: item.read !== undefined ? item.read : prev?.read,
      note: item.note !== undefined ? item.note : prev?.note,
    })
  }
  return [...map.values()]
    .sort((a, b) => b.fetchedAt - a.fetchedAt)
    .slice(0, maxItems)
}

/** 读取保存在本机电脑上的全部采集结果（按采集时间降序） */
export async function loadLocalCrawlResults(): Promise<{
  items: UserLocalCrawlResultItem[]
  backend: 'indexeddb' | 'localstorage'
}> {
  if (hasIndexedDb()) {
    try {
      const db = await openLocalCrawlDb()
      try {
        const items = await new Promise<UserLocalCrawlResultItem[]>((resolve, reject) => {
          const tx = db.transaction(IDB_STORE, 'readonly')
          const req = tx.objectStore(IDB_STORE).getAll()
          req.onsuccess = () => resolve((req.result as UserLocalCrawlResultItem[]) ?? [])
          req.onerror = () => reject(req.error ?? new Error('读取本机采集结果失败'))
        })
        const sorted = items.sort((a, b) => b.fetchedAt - a.fetchedAt)
        writeLocalCrawlResultsCount(sorted.length)
        return {
          items: sorted,
          backend: 'indexeddb',
        }
      } finally {
        db.close()
      }
    } catch {
      // IndexedDB 不可用时自动降级 localStorage
    }
  }
  const fallback = readFallbackResults().sort((a, b) => b.fetchedAt - a.fetchedAt)
  writeLocalCrawlResultsCount(fallback.length)
  return {
    items: fallback,
    backend: 'localstorage',
  }
}

/** 将新采集的结果仅写入本机电脑，并按 canonicalUrl 自动去重 */
export async function saveLocalCrawlResults(
  incoming: readonly UserLocalCrawlResultItem[],
): Promise<{ total: number; addedOrUpdated: number; backend: 'indexeddb' | 'localstorage' }> {
  const current = await loadLocalCrawlResults()
  const merged = mergeLocalCrawlResults(current.items, incoming, MAX_LOCAL_RESULTS)
  writeLocalCrawlResultsCount(merged.length)
  if (hasIndexedDb()) {
    try {
      const db = await openLocalCrawlDb()
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(IDB_STORE, 'readwrite')
          const store = tx.objectStore(IDB_STORE)
          store.clear()
          for (const item of merged) {
            store.put(item)
          }
          tx.oncomplete = () => resolve()
          tx.onerror = () => reject(tx.error ?? new Error('写入本机采集结果失败'))
        })
        return { total: merged.length, addedOrUpdated: incoming.length, backend: 'indexeddb' }
      } finally {
        db.close()
      }
    } catch {
      // 降级 localStorage
    }
  }
  writeFallbackResults(merged)
  return { total: merged.length, addedOrUpdated: incoming.length, backend: 'localstorage' }
}

/** 切换单条本机采集结果的星标状态 */
export async function toggleLocalCrawlResultStar(canonicalUrl: string): Promise<boolean> {
  const current = await loadLocalCrawlResults()
  let nextStar = false
  const updated = current.items.map((item) => {
    if (item.canonicalUrl !== canonicalUrl) return item
    nextStar = !item.starred
    return { ...item, starred: nextStar }
  })
  if (hasIndexedDb()) {
    try {
      const db = await openLocalCrawlDb()
      try {
        const target = updated.find((x) => x.canonicalUrl === canonicalUrl)
        if (target) {
          await new Promise<void>((resolve, reject) => {
            const tx = db.transaction(IDB_STORE, 'readwrite')
            tx.objectStore(IDB_STORE).put(target)
            tx.oncomplete = () => resolve()
            tx.onerror = () => reject(tx.error ?? new Error('更新本机星标失败'))
          })
          return nextStar
        }
      } finally {
        db.close()
      }
    } catch {
      // 降级 localStorage
    }
  }
  writeFallbackResults(updated)
  return nextStar
}

async function patchLocalCrawlResult(
  canonicalUrl: string,
  updater: (item: UserLocalCrawlResultItem) => UserLocalCrawlResultItem,
): Promise<UserLocalCrawlResultItem | null> {
  const current = await loadLocalCrawlResults()
  let patched: UserLocalCrawlResultItem | null = null
  const updated = current.items.map((item) => {
    if (item.canonicalUrl !== canonicalUrl) return item
    patched = updater(item)
    return patched
  })
  if (!patched) return null
  if (hasIndexedDb()) {
    try {
      const db = await openLocalCrawlDb()
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(IDB_STORE, 'readwrite')
          tx.objectStore(IDB_STORE).put(patched)
          tx.oncomplete = () => resolve()
          tx.onerror = () => reject(tx.error ?? new Error('更新本机采集条目失败'))
        })
        return patched
      } finally {
        db.close()
      }
    } catch {
      // 降级 localStorage
    }
  }
  writeFallbackResults(updated)
  return patched
}

/** 标记单条本机采集结果的已读/未读状态 */
export async function setLocalCrawlResultRead(canonicalUrl: string, read: boolean): Promise<boolean> {
  const res = await patchLocalCrawlResult(canonicalUrl, (item) => ({ ...item, read }))
  return Boolean(res?.read)
}

/** 保存单条本机采集结果的个人笔记（仅存本机，不上传云端） */
export async function updateLocalCrawlResultNote(canonicalUrl: string, note: string): Promise<string> {
  const cleanNote = note.trim().slice(0, 500)
  const res = await patchLocalCrawlResult(canonicalUrl, (item) => ({
    ...item,
    note: cleanNote || undefined,
  }))
  return res?.note ?? ''
}

/** 将本机全部采集结果标为已读 */
export async function markAllLocalCrawlResultsRead(): Promise<number> {
  const current = await loadLocalCrawlResults()
  const updated = current.items.map((item) => ({ ...item, read: true }))
  await replaceAllLocalResults(updated)
  return updated.length
}

/** 清理 N 天前已读且未星标的旧结果，释放本机空间（绝不误删星标或未读） */
export async function pruneOldReadLocalResults(days = 30): Promise<{ removed: number; remaining: number }> {
  const current = await loadLocalCrawlResults()
  const cutoff = Date.now() - Math.max(1, Math.floor(days)) * 86_400_000
  const kept = current.items.filter((item) => {
    if (item.starred) return true
    if (!item.read) return true
    return item.fetchedAt >= cutoff
  })
  const removed = current.items.length - kept.length
  if (removed > 0) {
    await replaceAllLocalResults(kept)
  }
  return { removed, remaining: kept.length }
}

async function replaceAllLocalResults(items: UserLocalCrawlResultItem[]): Promise<void> {
  writeLocalCrawlResultsCount(items.length)
  if (hasIndexedDb()) {
    try {
      const db = await openLocalCrawlDb()
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(IDB_STORE, 'readwrite')
          const store = tx.objectStore(IDB_STORE)
          store.clear()
          for (const item of items) store.put(item)
          tx.oncomplete = () => resolve()
          tx.onerror = () => reject(tx.error ?? new Error('更新本机采集结果失败'))
        })
        return
      } finally {
        db.close()
      }
    } catch {
      // 降级 localStorage
    }
  }
  writeFallbackResults(items)
}

/** 从本机删除单条采集结果 */
export async function deleteLocalCrawlResult(canonicalUrl: string): Promise<void> {
  if (hasIndexedDb()) {
    try {
      const db = await openLocalCrawlDb()
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(IDB_STORE, 'readwrite')
          tx.objectStore(IDB_STORE).delete(canonicalUrl)
          tx.oncomplete = () => resolve()
          tx.onerror = () => reject(tx.error ?? new Error('删除本机采集结果失败'))
        })
        const after = await loadLocalCrawlResults()
        writeLocalCrawlResultsCount(after.items.length)
        return
      } finally {
        db.close()
      }
    } catch {
      // 降级 localStorage
    }
  }
  const rest = readFallbackResults().filter((x) => x.canonicalUrl !== canonicalUrl)
  writeFallbackResults(rest)
  writeLocalCrawlResultsCount(rest.length)
}

/** 清空本机保存的全部采集结果（不影响云端采集配置） */
export async function clearLocalCrawlResults(): Promise<void> {
  writeLocalCrawlResultsCount(0)
  if (hasIndexedDb()) {
    try {
      const db = await openLocalCrawlDb()
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(IDB_STORE, 'readwrite')
          tx.objectStore(IDB_STORE).clear()
          tx.oncomplete = () => resolve()
          tx.onerror = () => reject(tx.error ?? new Error('清空本机采集结果失败'))
        })
        return
      } finally {
        db.close()
      }
    } catch {
      // 降级 localStorage
    }
  }
  writeFallbackResults([])
}

/** 解析用户从本机导入的 JSON 备份文件（只收合法 http/https 条目，纯本机合并，绝不上传服务端） */
export function parseImportedCrawlResultsJson(rawText: string): UserLocalCrawlResultItem[] {
  const parsed = JSON.parse(rawText) as unknown
  if (!Array.isArray(parsed)) {
    throw new Error('备份文件格式无效：根节点必须是 JSON 数组')
  }
  const out: UserLocalCrawlResultItem[] = []
  const now = Date.now()
  for (const row of parsed.slice(0, MAX_LOCAL_RESULTS)) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue
    const r = row as Record<string, unknown>
    const urlRaw = typeof r.url === 'string' ? r.url.trim() : ''
    if (!urlRaw) continue
    let u: URL
    try {
      u = new URL(urlRaw)
    } catch {
      continue
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') continue
    const canonicalUrl =
      typeof r.canonicalUrl === 'string' && r.canonicalUrl.trim() ? r.canonicalUrl.trim() : u.toString()
    const title = (typeof r.title === 'string' ? r.title.trim() : '').slice(0, 200) || u.hostname
    out.push({
      canonicalUrl,
      url: u.toString(),
      title,
      description: typeof r.description === 'string' ? r.description.slice(0, 600) : null,
      icon: typeof r.icon === 'string' ? r.icon : null,
      excerpt: typeof r.excerpt === 'string' ? r.excerpt.slice(0, 1000) : '',
      tokenCount: typeof r.tokenCount === 'number' && Number.isFinite(r.tokenCount) ? r.tokenCount : 0,
      lang: typeof r.lang === 'string' ? r.lang : null,
      publishedAt: typeof r.publishedAt === 'string' ? r.publishedAt : null,
      fetchedAt: typeof r.fetchedAt === 'number' && Number.isFinite(r.fetchedAt) ? r.fetchedAt : now,
      configId: typeof r.configId === 'string' && r.configId.trim() ? r.configId.trim() : 'imported',
      configName: typeof r.configName === 'string' && r.configName.trim() ? r.configName.trim() : '本机导入备份',
      sourceUrl: typeof r.sourceUrl === 'string' && r.sourceUrl.trim() ? r.sourceUrl.trim() : u.origin,
      starred: r.starred === true,
      read: r.read === true,
      note: typeof r.note === 'string' && r.note.trim() ? r.note.trim().slice(0, 500) : undefined,
    })
  }
  return out
}

/** 生成干净的 Markdown 列表（适合一键复制到 Notion / Obsidian / 笔记软件） */
export function buildCrawlResultsMarkdown(items: readonly UserLocalCrawlResultItem[]): string {
  return items
    .map((item) => {
      const safeTitle = item.title.replace(/[\[\]\r\n]/g, ' ').trim()
      const desc = item.description ? ` — ${item.description.replace(/\r?\n/g, ' ').trim()}` : ''
      const notePart = item.note ? `（笔记：${item.note.replace(/\r?\n/g, ' ').trim()}）` : ''
      return `- [${safeTitle}](${item.url})${desc}${notePart}`
    })
    .join('\n')
}

function unescapeXmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
}

/** 解析标准 OPML 2.0 订阅文件，抽取合法 http/https RSS 源作为个人采集配置（最多 20 条） */
export function parseOpmlCrawlConfigs(xml: string, maxItems = 20): UserCrawlConfig[] {
  const outlineRe = /<outline\b([^>]*?)\/?>/gi
  const out: UserCrawlConfig[] = []
  const seenUrls = new Set<string>()
  const now = Date.now()
  let m: RegExpExecArray | null

  while ((m = outlineRe.exec(xml.slice(0, 500_000))) !== null && out.length < maxItems) {
    const attrs = m[1] ?? ''
    const xmlUrlRaw = /\bxmlUrl=["']([^"']+)["']/i.exec(attrs)?.[1]?.trim()
    if (!xmlUrlRaw) continue
    const xmlUrl = unescapeXmlEntities(xmlUrlRaw)
    let parsed: URL
    try {
      parsed = new URL(xmlUrl)
    } catch {
      continue
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue
    if (parsed.username || parsed.password) continue
    const host = parsed.hostname.toLowerCase()
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) continue
    const normalizedUrl = parsed.toString()
    if (seenUrls.has(normalizedUrl)) continue
    seenUrls.add(normalizedUrl)

    const titleRaw =
      /\btitle=["']([^"']+)["']/i.exec(attrs)?.[1] ??
      /\btext=["']([^"']+)["']/i.exec(attrs)?.[1] ??
      ''
    const name = unescapeXmlEntities(titleRaw).trim().slice(0, 80) || parsed.hostname
    out.push({
      id: `opml_${now}_${out.length}`,
      name,
      url: normalizedUrl,
      kind: 'rss',
      maxUrls: 10,
      intervalMinutes: 360,
      enabled: true,
      tags: ['opml'],
      includeKeywords: [],
      excludeKeywords: [],
      createdAt: now,
      updatedAt: now,
    })
  }
  return out
}

/** 将个人采集配置导出为标准 OPML 2.0 文件（兼容 Feedly / Inoreader / FreshRSS / Follow） */
export function buildOpmlFromCrawlConfigs(configs: readonly UserCrawlConfig[]): string {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    '  <head>',
    '    <title>山羊胡 · 个人采集订阅配置</title>',
    `    <dateCreated>${new Date().toUTCString()}</dateCreated>`,
    '  </head>',
    '  <body>',
    '    <outline text="个人采集源" title="个人采集源">',
  ]
  for (const cfg of configs) {
    const safeName = escapeHtmlAttr(cfg.name)
    const safeUrl = escapeHtmlAttr(cfg.url)
    const outlineType = cfg.kind === 'rss' ? 'rss' : 'link'
    lines.push(
      `      <outline type="${outlineType}" text="${safeName}" title="${safeName}" xmlUrl="${safeUrl}" htmlUrl="${safeUrl}" />`,
    )
  }
  lines.push('    </outline>', '  </body>', '</opml>')
  return lines.join('\n')
}

/* ---------------------------- 本机导出工具（JSON / CSV / 浏览器书签 HTML） ---------------------------- */

function escapeHtmlAttr(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function escapeCsvCell(raw: string): string {
  const safe = raw.replace(/\r?\n/g, ' ')
  return /[",]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

export function buildCrawlResultsCsv(items: readonly UserLocalCrawlResultItem[]): string {
  const header = ['标题', '链接', '简介', '采集来源', '语言', '词元数', '采集时间']
  const rows = items.map((item) => [
    escapeCsvCell(item.title),
    escapeCsvCell(item.url),
    escapeCsvCell(item.description ?? ''),
    escapeCsvCell(item.configName || item.sourceUrl),
    escapeCsvCell(item.lang ?? ''),
    String(item.tokenCount),
    new Date(item.fetchedAt).toISOString(),
  ])
  // UTF-8 BOM 确保 Windows Excel 直接打开中文不乱码
  return '\uFEFF' + [header.join(','), ...rows.map((r) => r.join(','))].join('\r\n')
}

export function buildCrawlResultsBookmarksHtml(items: readonly UserLocalCrawlResultItem[]): string {
  const lines = [
    '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
    '<TITLE>山羊胡 · 本机个人采集书签</TITLE>',
    '<H1>山羊胡 · 本机个人采集书签</H1>',
    '<DL><p>',
    '  <DT><H3>个人采集结果（仅本机保存）</H3>',
    '  <DL><p>',
  ]
  for (const item of items) {
    const addDate = Math.floor(item.fetchedAt / 1000)
    lines.push(
      `    <DT><A HREF="${escapeHtmlAttr(item.url)}" ADD_DATE="${addDate}">${escapeHtmlAttr(item.title)}</A>`,
    )
    if (item.description) {
      lines.push(`    <DD>${escapeHtmlAttr(item.description)}`)
    }
  }
  lines.push('  </DL><p>', '</DL><p>')
  return lines.join('\n')
}

export function estimateLocalResultsBytes(items: readonly UserLocalCrawlResultItem[]): number {
  try {
    return new TextEncoder().encode(JSON.stringify(items)).byteLength
  } catch {
    return 0
  }
}

export function formatLocalBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}
