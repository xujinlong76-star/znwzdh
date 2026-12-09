'use client'

/**
 * 用户中心「个人采集」工作台。
 *
 * 数据边界：
 *  1. 采集配置（含关键词包含/排除过滤）：默认保存在本机 localStorage，登录用户自动与
 *     `/api/me/crawl-configs` 云端同步；
 *  2. 采集执行：调用无状态接口 `POST /api/me/crawl/run`（服务器零落库，支持增量跳过本机已有 URL），
 *     结果只回传给浏览器；
 *  3. 采集结果：严格保存在本机 IndexedDB（无 IndexedDB 时回退 localStorage），支持星标、检索、
 *     JSON 导入/导出、CSV / 浏览器书签 HTML 导出、一键复制 Markdown 清单，以及主动加入「我的站点」。
 */
import Link from 'next/link'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  BookmarkPlus,
  Check,
  CheckCheck,
  CheckCircle2,
  Cloud,
  CloudOff,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  HardDrive,
  Loader2,
  NotebookPen,
  Pencil,
  Play,
  Plus,
  Radar,
  RefreshCw,
  Search,
  SearchCheck,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { Container } from '@/components/ui/container'
import { Footer } from '@/components/footer'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { safeHref } from '@/lib/safe-url'
import {
  buildCrawlResultsBookmarksHtml,
  buildCrawlResultsCsv,
  buildCrawlResultsMarkdown,
  buildOpmlFromCrawlConfigs,
  clearLocalCrawlResults,
  deleteLocalCrawlResult,
  estimateLocalResultsBytes,
  formatLocalBytes,
  loadLocalCrawlResults,
  markAllLocalCrawlResultsRead,
  mergeUserCrawlConfigs,
  parseImportedCrawlResultsJson,
  parseKeywordInput,
  parseOpmlCrawlConfigs,
  pruneOldReadLocalResults,
  readAutoRunOnVisit,
  readLocalCrawlConfigs,
  readLocalRunMeta,
  saveLocalCrawlResults,
  setLocalCrawlResultRead,
  toggleLocalCrawlResultStar,
  updateLocalCrawlResultNote,
  USER_CRAWL_RESULTS_STORAGE_SCOPE,
  writeAutoRunOnVisit,
  writeLocalCrawlConfigs,
  writeLocalRunMeta,
  type LocalRunMeta,
  type UserCrawlConfig,
  type UserCrawlKind,
  type UserLocalCrawlResultItem,
} from '@/lib/user-crawl-local-store'

interface UserProbeResult {
  ok: boolean
  url: string
  finalUrl: string | null
  status: number | null
  charset: string | null
  robotsAllowed: boolean
  detectedKind: UserCrawlKind
  discoveredCount: number
  discoveredFeeds?: Array<{ url: string; title?: string; type: 'rss' | 'atom' }>
  metadata: { title: string | null; description: string | null } | null
  error: string | null
}

interface RunApiItem {
  url: string
  canonicalUrl: string
  title: string
  description: string | null
  icon: string | null
  excerpt: string
  tokenCount: number
  lang: string | null
  publishedAt?: string | null
  fetchedAt: number
}

interface RunApiResponse {
  ok: true
  persistedOnServer: false
  result: {
    sourceUrl: string
    kind: UserCrawlKind
    detectedKind: UserCrawlKind
    discoveredCount: number
    processedCount: number
    skippedExistingCount?: number
    filteredOutCount?: number
    robotsBlockedCount: number
    failedCount: number
    durationMs: number
    items: RunApiItem[]
    errors?: Array<{ url: string; reason: string }>
  }
}

const PRESET_USER_CONFIGS: ReadonlyArray<{
  name: string
  url: string
  kind: UserCrawlKind
  maxUrls: number
  intervalMinutes: number
}> = [
  { name: '阮一峰周刊/博客', url: 'https://www.ruanyifeng.com/blog/atom.xml', kind: 'rss', maxUrls: 10, intervalMinutes: 360 },
  { name: 'Hacker News 官方 RSS', url: 'https://news.ycombinator.com/rss', kind: 'rss', maxUrls: 10, intervalMinutes: 120 },
  { name: 'V2EX 社区 RSS', url: 'https://www.v2ex.com/index.xml', kind: 'rss', maxUrls: 10, intervalMinutes: 180 },
  { name: 'GitHub Trending', url: 'https://github.com/trending', kind: 'page', maxUrls: 10, intervalMinutes: 360 },
]

function formatTime(ts: number | string | null | undefined): string {
  if (!ts) return '尚未运行'
  const d = typeof ts === 'number' ? new Date(ts) : new Date(ts)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleString('zh-CN', { hour12: false })
}

function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

export function UserCrawlView() {
  const [configs, setConfigs] = useState<UserCrawlConfig[]>([])
  const [results, setResults] = useState<UserLocalCrawlResultItem[]>([])
  const [storageBackend, setStorageBackend] = useState<'indexeddb' | 'localstorage'>('indexeddb')
  const [runMeta, setRunMeta] = useState<Record<string, LocalRunMeta>>({})
  const [autoRunOnVisit, setAutoRunOnVisit] = useState(false)
  const [incrementalOnly, setIncrementalOnly] = useState(true)

  const [isAnonymous, setIsAnonymous] = useState(false)
  const [cloudUpdatedAt, setCloudUpdatedAt] = useState<number>(0)
  const [syncingCloud, setSyncingCloud] = useState(false)
  const [loading, setLoading] = useState(true)

  const [runningId, setRunningId] = useState<string | null>(null)
  const [runningAll, setRunningAll] = useState(false)
  const [savingSiteUrl, setSavingSiteUrl] = useState<string | null>(null)
  const [lastRunErrors, setLastRunErrors] = useState<Array<{ url: string; reason: string }>>([])
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  // 新增配置表单
  const [formName, setFormName] = useState('')
  const [formUrl, setFormUrl] = useState('')
  const [formKind, setFormKind] = useState<UserCrawlKind>('rss')
  const [formMaxUrls, setFormMaxUrls] = useState(10)
  const [formIntervalMin, setFormIntervalMin] = useState(360)
  const [formIncludeKw, setFormIncludeKw] = useState('')
  const [formExcludeKw, setFormExcludeKw] = useState('')

  // 行内编辑配置状态
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [editUrl, setEditUrl] = useState('')
  const [editKind, setEditKind] = useState<UserCrawlKind>('rss')
  const [editMaxUrls, setEditMaxUrls] = useState(10)
  const [editIntervalMin, setEditIntervalMin] = useState(360)
  const [editIncludeKw, setEditIncludeKw] = useState('')
  const [editExcludeKw, setEditExcludeKw] = useState('')

  // 本机结果筛选与阅读箱状态
  const [keyword, setKeyword] = useState('')
  const [filterConfigId, setFilterConfigId] = useState<string>('all')
  const [starredOnly, setStarredOnly] = useState(false)
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [sortBy, setSortBy] = useState<'fetchedAt' | 'publishedAt' | 'tokenCount'>('fetchedAt')

  // 智能探测与行内笔记状态
  const [probingForm, setProbingForm] = useState(false)
  const [probeInfo, setProbeInfo] = useState<UserProbeResult | null>(null)
  const [noteEditingUrl, setNoteEditingUrl] = useState<string | null>(null)
  const [noteDraft, setNoteDraft] = useState('')

  const autoRunTriggeredRef = useRef(false)
  const importInputRef = useRef<HTMLInputElement | null>(null)
  const opmlInputRef = useRef<HTMLInputElement | null>(null)

  const syncConfigsToCloud = useCallback(async (nextConfigs: UserCrawlConfig[], silent = false): Promise<boolean> => {
    setSyncingCloud(true)
    try {
      const res = await fetch('/api/me/crawl-configs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: nextConfigs }),
        cache: 'no-store',
      })
      if (res.status === 401) {
        setIsAnonymous(true)
        if (!silent) setNotice('配置已保存在本机；登录后即可同步到云端')
        return false
      }
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean
        items?: UserCrawlConfig[]
        updatedAt?: number
        error?: string
      }
      if (!res.ok) {
        throw new Error(data.error || '云端保存配置失败')
      }
      setIsAnonymous(false)
      if (Array.isArray(data.items)) {
        setConfigs(data.items)
        writeLocalCrawlConfigs(data.items)
      }
      if (typeof data.updatedAt === 'number') setCloudUpdatedAt(data.updatedAt)
      if (!silent) setNotice('采集配置已同步保存到云端（采集结果仍严格仅存本机）')
      return true
    } catch (e) {
      if (!silent) setError(e instanceof Error ? e.message : '云端同步失败')
      return false
    } finally {
      setSyncingCloud(false)
    }
  }, [])

  const loadAll = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const localConfigs = readLocalCrawlConfigs()
      const localMeta = readLocalRunMeta()
      setRunMeta(localMeta)
      setAutoRunOnVisit(readAutoRunOnVisit())

      const localStore = await loadLocalCrawlResults()
      setResults(localStore.items)
      setStorageBackend(localStore.backend)

      const res = await fetch('/api/me/crawl-configs', { cache: 'no-store' })
      if (res.status === 401) {
        setIsAnonymous(true)
        setConfigs(localConfigs)
      } else if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as {
          items?: UserCrawlConfig[]
          updatedAt?: number
          anonymous?: boolean
        }
        if (data.anonymous) {
          setIsAnonymous(true)
          setConfigs(localConfigs)
        } else {
          setIsAnonymous(false)
          const cloudItems = Array.isArray(data.items) ? data.items : []
          const merged = mergeUserCrawlConfigs(localConfigs, cloudItems)
          setConfigs(merged)
          writeLocalCrawlConfigs(merged)
          setCloudUpdatedAt(typeof data.updatedAt === 'number' ? data.updatedAt : 0)
        }
      } else {
        setConfigs(localConfigs)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载个人采集工作台失败')
      setConfigs(readLocalCrawlConfigs())
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  const persistConfigs = async (next: UserCrawlConfig[], msg: string) => {
    setConfigs(next)
    writeLocalCrawlConfigs(next)
    setError(null)
    if (!isAnonymous) {
      const ok = await syncConfigsToCloud(next, true)
      setNotice(ok ? `${msg}（配置已自动同步云端）` : `${msg}（已暂存本机）`)
    } else {
      setNotice(`${msg}（仅本机保存，登录后可同步云端）`)
    }
  }

  const addConfig = async (preset?: (typeof PRESET_USER_CONFIGS)[number]) => {
    const rawUrl = (preset?.url ?? formUrl).trim()
    if (!rawUrl) return
    let parsed: URL
    try {
      parsed = new URL(rawUrl)
    } catch {
      setError('请输入有效的 http:// 或 https:// 网址')
      return
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      setError('采集地址仅支持 http 或 https 协议')
      return
    }
    if (configs.length >= 20) {
      setError('个人采集配置最多支持 20 条，请先删除不用的配置')
      return
    }
    const now = Date.now()
    const item: UserCrawlConfig = {
      id: typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `cfg_${now}`,
      name: (preset?.name ?? formName).trim() || parsed.hostname,
      url: parsed.toString(),
      kind: preset?.kind ?? formKind,
      maxUrls: Math.max(1, Math.min(15, Math.floor(preset?.maxUrls ?? formMaxUrls))),
      intervalMinutes: Math.max(15, Math.min(10080, Math.floor(preset?.intervalMinutes ?? formIntervalMin))),
      enabled: true,
      tags: [],
      includeKeywords: preset ? [] : parseKeywordInput(formIncludeKw),
      excludeKeywords: preset ? [] : parseKeywordInput(formExcludeKw),
      createdAt: now,
      updatedAt: now,
    }
    const next = [item, ...configs]
    if (!preset) {
      setFormName('')
      setFormUrl('')
      setFormIncludeKw('')
      setFormExcludeKw('')
    }
    await persistConfigs(next, `已添加采集配置「${item.name}」`)
  }

  const startEditConfig = (cfg: UserCrawlConfig) => {
    setEditingId(cfg.id)
    setEditName(cfg.name)
    setEditUrl(cfg.url)
    setEditKind(cfg.kind)
    setEditMaxUrls(cfg.maxUrls)
    setEditIntervalMin(cfg.intervalMinutes)
    setEditIncludeKw((cfg.includeKeywords ?? []).join(', '))
    setEditExcludeKw((cfg.excludeKeywords ?? []).join(', '))
  }

  const saveEditConfig = async () => {
    if (!editingId) return
    let parsed: URL
    try {
      parsed = new URL(editUrl.trim())
    } catch {
      setError('请输入有效的 http:// 或 https:// 网址')
      return
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      setError('采集地址仅支持 http 或 https 协议')
      return
    }
    const now = Date.now()
    const next = configs.map((c) =>
      c.id === editingId
        ? {
            ...c,
            name: editName.trim() || parsed.hostname,
            url: parsed.toString(),
            kind: editKind,
            maxUrls: Math.max(1, Math.min(15, Math.floor(editMaxUrls || 10))),
            intervalMinutes: Math.max(15, Math.min(10080, Math.floor(editIntervalMin || 360))),
            includeKeywords: parseKeywordInput(editIncludeKw),
            excludeKeywords: parseKeywordInput(editExcludeKw),
            updatedAt: now,
          }
        : c,
    )
    setEditingId(null)
    await persistConfigs(next, '已保存采集配置修改')
  }

  const toggleConfig = async (id: string) => {
    const now = Date.now()
    const next = configs.map((c) => (c.id === id ? { ...c, enabled: !c.enabled, updatedAt: now } : c))
    await persistConfigs(next, '已更新采集配置启用状态')
  }

  const removeConfig = async (id: string) => {
    if (editingId === id) setEditingId(null)
    const next = configs.filter((c) => c.id !== id)
    await persistConfigs(next, '已删除采集配置')
  }

  const runSingleConfig = useCallback(
    async (cfg: UserCrawlConfig): Promise<number> => {
      setRunningId(cfg.id)
      setError(null)
      setLastRunErrors([])
      try {
        // 增量模式：把本机已保存的该来源 canonicalUrl 传给无状态执行器跳过重复抓取（不写库、提速 5–10 倍）
        const currentLocal = await loadLocalCrawlResults()
        const skipUrls = incrementalOnly
          ? currentLocal.items.map((x) => x.canonicalUrl).slice(0, 300)
          : []

        const res = await fetch('/api/me/crawl/run', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            url: cfg.url,
            kind: cfg.kind,
            maxUrls: cfg.maxUrls,
            includeKeywords: cfg.includeKeywords ?? [],
            excludeKeywords: cfg.excludeKeywords ?? [],
            skipUrls,
          }),
          cache: 'no-store',
        })
        if (res.status === 401) {
          setIsAnonymous(true)
          throw new Error('请先登录后再执行采集（服务器仅代为抓取并返回给你，结果只保存在你的电脑本地）')
        }
        const data = (await res.json().catch(() => ({}))) as Partial<RunApiResponse> & { error?: string }
        if (!res.ok || !data.ok || !data.result) {
          throw new Error(data.error || '采集执行失败')
        }

        const incoming: UserLocalCrawlResultItem[] = data.result.items.map((item) => ({
          ...item,
          configId: cfg.id,
          configName: cfg.name,
          sourceUrl: cfg.url,
        }))

        const saved = await saveLocalCrawlResults(incoming)
        const reloaded = await loadLocalCrawlResults()
        setResults(reloaded.items)
        setStorageBackend(saved.backend)
        setLastRunErrors(data.result.errors ?? [])

        const nextMeta: Record<string, LocalRunMeta> = {
          ...readLocalRunMeta(),
          [cfg.id]: {
            lastRunAt: Date.now(),
            lastCount: incoming.length,
            lastError: data.result.failedCount > 0 ? `${data.result.failedCount} 条失败` : null,
          },
        }
        writeLocalRunMeta(nextMeta)
        setRunMeta(nextMeta)

        const skipped = data.result.skippedExistingCount ?? 0
        const filtered = data.result.filteredOutCount ?? 0
        const summaryBits = [
          `发现 ${data.result.discoveredCount} 条`,
          `新增保存 ${incoming.length} 条至本机`,
          ...(skipped > 0 ? [`跳过本机已有 ${skipped} 条`] : []),
          ...(filtered > 0 ? [`关键词过滤 ${filtered} 条`] : []),
          ...(data.result.robotsBlockedCount > 0 ? [`robots 跳过 ${data.result.robotsBlockedCount} 条`] : []),
          `耗时 ${(data.result.durationMs / 1000).toFixed(1)}s`,
        ]
        setNotice(`「${cfg.name}」采集完成：${summaryBits.join(' · ')}（服务器未落库）`)
        return incoming.length
      } catch (e) {
        const msg = e instanceof Error ? e.message : '采集执行失败'
        const nextMeta: Record<string, LocalRunMeta> = {
          ...readLocalRunMeta(),
          [cfg.id]: {
            lastRunAt: Date.now(),
            lastCount: 0,
            lastError: msg,
          },
        }
        writeLocalRunMeta(nextMeta)
        setRunMeta(nextMeta)
        setError(`「${cfg.name}」：${msg}`)
        return 0
      } finally {
        setRunningId(null)
      }
    },
    [incrementalOnly],
  )

  const runEnabledConfigs = useCallback(
    async (onlyDue = false) => {
      const now = Date.now()
      const meta = readLocalRunMeta()
      const targets = configs.filter((c) => {
        if (!c.enabled) return false
        if (!onlyDue) return true
        const prev = meta[c.id]?.lastRunAt ?? 0
        return now - prev >= c.intervalMinutes * 60_000
      })
      if (targets.length === 0) {
        if (!onlyDue) setNotice('没有可运行的启用配置')
        return
      }
      setRunningAll(true)
      let totalAdded = 0
      try {
        for (const cfg of targets) {
          totalAdded += await runSingleConfig(cfg)
        }
        setNotice(`批量采集完成：共运行 ${targets.length} 个配置，累计新增写入本机 ${totalAdded} 条结果`)
      } finally {
        setRunningAll(false)
      }
    },
    [configs, runSingleConfig],
  )

  useEffect(() => {
    if (loading || isAnonymous || !autoRunOnVisit || autoRunTriggeredRef.current) return
    if (configs.length === 0) return
    autoRunTriggeredRef.current = true
    void runEnabledConfigs(true)
  }, [loading, isAnonymous, autoRunOnVisit, configs, runEnabledConfigs])

  const handleToggleAutoRun = (checked: boolean) => {
    setAutoRunOnVisit(checked)
    writeAutoRunOnVisit(checked)
    setNotice(checked ? '已开启：打开本页时将自动执行已到期的启用配置（结果仅存本机）' : '已关闭打开本页自动采集')
  }

  const handleToggleStar = async (canonicalUrl: string) => {
    const nextStar = await toggleLocalCrawlResultStar(canonicalUrl)
    setResults((cur) => cur.map((x) => (x.canonicalUrl === canonicalUrl ? { ...x, starred: nextStar } : x)))
  }

  const handleSetRead = async (canonicalUrl: string, read: boolean) => {
    const nextRead = await setLocalCrawlResultRead(canonicalUrl, read)
    setResults((cur) => cur.map((x) => (x.canonicalUrl === canonicalUrl ? { ...x, read: nextRead } : x)))
  }

  const handleMarkAllRead = async () => {
    const count = await markAllLocalCrawlResultsRead()
    setResults((cur) => cur.map((x) => ({ ...x, read: true })))
    setNotice(`已将本机 ${count} 条采集结果全部标为已读`)
  }

  const handlePruneOldRead = async () => {
    const { removed, remaining } = await pruneOldReadLocalResults(30)
    if (removed > 0) {
      const reloaded = await loadLocalCrawlResults()
      setResults(reloaded.items)
      setNotice(`已清理 ${removed} 条 30 天前已读且未星标的旧结果，当前保留 ${remaining} 条`)
    } else {
      setNotice('暂无 30 天前已读且未星标的旧结果需要清理')
    }
  }

  const handleSaveNote = async (canonicalUrl: string) => {
    const saved = await updateLocalCrawlResultNote(canonicalUrl, noteDraft)
    setResults((cur) =>
      cur.map((x) => (x.canonicalUrl === canonicalUrl ? { ...x, note: saved || undefined } : x)),
    )
    setNoteEditingUrl(null)
    setNoteDraft('')
    setNotice(saved ? '本机笔记已保存（仅存当前电脑）' : '已清除该条本机笔记')
  }

  const handleSmartProbe = async () => {
    const raw = formUrl.trim()
    if (!raw || probingForm) return
    setProbingForm(true)
    setError(null)
    setProbeInfo(null)
    try {
      const res = await fetch('/api/me/crawl/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: raw }),
        cache: 'no-store',
      })
      if (res.status === 401) {
        setIsAnonymous(true)
        throw new Error('请先登录后使用智能探测功能')
      }
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; probe?: UserProbeResult; error?: string }
      if (!res.ok || !data.probe) {
        throw new Error(data.error || '智能探测失败')
      }
      setProbeInfo(data.probe)
      if (data.probe.ok) {
        setFormKind(data.probe.detectedKind)
        if (!formName.trim() && data.probe.metadata?.title) {
          setFormName(data.probe.metadata.title.slice(0, 80))
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '智能探测失败')
    } finally {
      setProbingForm(false)
    }
  }

  const handleImportOpmlFile = async (file: File | null) => {
    if (!file) return
    setError(null)
    try {
      const xml = await file.text()
      const parsed = parseOpmlCrawlConfigs(xml, 20)
      if (parsed.length === 0) {
        setError('未在 OPML 文件中找到有效的 http/https RSS 订阅源')
        return
      }
      const existingUrls = new Set(configs.map((c) => c.url))
      const fresh = parsed.filter((c) => !existingUrls.has(c.url))
      const combined = [...fresh, ...configs].slice(0, 20)
      const addedCount = combined.length - configs.length
      if (addedCount <= 0) {
        setNotice('OPML 中的订阅源已全部存在或已达到 20 条上限')
        return
      }
      await persistConfigs(combined, `已从 OPML 导入 ${addedCount} 个订阅源`)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'OPML 解析失败')
    } finally {
      if (opmlInputRef.current) opmlInputRef.current.value = ''
    }
  }

  const handleDeleteResult = async (canonicalUrl: string) => {
    await deleteLocalCrawlResult(canonicalUrl)
    setResults((cur) => cur.filter((x) => x.canonicalUrl !== canonicalUrl))
  }

  const handleClearResults = async () => {
    await clearLocalCrawlResults()
    setResults([])
    setNotice('已清空本机电脑保存的全部采集结果（云端采集配置不受影响）')
  }

  const handleImportJsonFile = async (file: File | null) => {
    if (!file) return
    setError(null)
    try {
      const text = await file.text()
      const imported = parseImportedCrawlResultsJson(text)
      if (imported.length === 0) {
        setError('未在文件中解析到合法的 http/https 采集结果条目')
        return
      }
      const saved = await saveLocalCrawlResults(imported)
      const reloaded = await loadLocalCrawlResults()
      setResults(reloaded.items)
      setStorageBackend(saved.backend)
      setNotice(`已从本机备份导入并合并 ${imported.length} 条结果（当前本机共 ${saved.total} 条，未上传服务器）`)
    } catch (e) {
      setError(e instanceof Error ? e.message : '解析 JSON 备份失败')
    } finally {
      if (importInputRef.current) importInputRef.current.value = ''
    }
  }

  const handleCopyMarkdown = async (targetItems: UserLocalCrawlResultItem[]) => {
    if (targetItems.length === 0) return
    try {
      await navigator.clipboard.writeText(buildCrawlResultsMarkdown(targetItems))
      setNotice(`已复制 ${targetItems.length} 条结果的 Markdown 清单到剪贴板`)
    } catch {
      setError('浏览器拒绝访问剪贴板，请使用导出功能')
    }
  }

  const saveResultToCustomSites = async (item: UserLocalCrawlResultItem) => {
    setSavingSiteUrl(item.canonicalUrl)
    setError(null)
    try {
      const res = await fetch('/api/me/custom-sites', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: item.title.slice(0, 120),
          url: item.url,
          note: item.description ? item.description.slice(0, 200) : `来自个人采集：${item.configName}`,
        }),
      })
      if (res.status === 401) {
        throw new Error('请先登录后再加入「我的站点」')
      }
      const data = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) throw new Error(data.error || '加入我的站点失败')
      setNotice(`已将「${item.title}」加入你的个人「我的站点」`)
    } catch (e) {
      setError(e instanceof Error ? e.message : '加入我的站点失败')
    } finally {
      setSavingSiteUrl(null)
    }
  }

  const starredCount = useMemo(() => results.filter((x) => x.starred).length, [results])
  const unreadCount = useMemo(() => results.filter((x) => !x.read).length, [results])

  const filteredResults = useMemo(() => {
    const q = keyword.trim().toLowerCase()
    const list = results.filter((item) => {
      if (starredOnly && !item.starred) return false
      if (unreadOnly && item.read) return false
      if (filterConfigId !== 'all' && item.configId !== filterConfigId) return false
      if (!q) return true
      return (
        item.title.toLowerCase().includes(q) ||
        item.url.toLowerCase().includes(q) ||
        (item.description ?? '').toLowerCase().includes(q) ||
        (item.note ?? '').toLowerCase().includes(q) ||
        item.excerpt.toLowerCase().includes(q)
      )
    })
    return [...list].sort((a, b) => {
      if (sortBy === 'tokenCount') return b.tokenCount - a.tokenCount
      if (sortBy === 'publishedAt') {
        const pa = a.publishedAt ? Date.parse(a.publishedAt) || 0 : 0
        const pb = b.publishedAt ? Date.parse(b.publishedAt) || 0 : 0
        return pb - pa || b.fetchedAt - a.fetchedAt
      }
      return b.fetchedAt - a.fetchedAt
    })
  }, [results, keyword, filterConfigId, starredOnly, unreadOnly, sortBy])

  const localBytes = useMemo(() => estimateLocalResultsBytes(results), [results])

  return (
    <div className="min-h-screen bg-background">
      <Container className="max-w-6xl space-y-6 py-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="flex items-center gap-2 text-2xl font-bold text-foreground">
              <Radar className="h-6 w-6 text-primary" />
              个人采集工作台
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              自由配置你关注的 RSS/Atom、Sitemap 或目录网页并按关键词过滤采集。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {isAnonymous ? (
              <Link
                href="/auth/signin"
                className="inline-flex h-9 items-center gap-1.5 rounded-md border border-border bg-card px-3 text-xs font-medium text-foreground hover:bg-muted"
              >
                <CloudOff className="h-3.5 w-3.5 text-muted-foreground" />
                登录后可云端保存配置并执行采集
              </Link>
            ) : (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void syncConfigsToCloud(configs, false)}
                disabled={syncingCloud}
              >
                {syncingCloud ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Cloud className="mr-1.5 h-3.5 w-3.5" />
                )}
                同步配置到云端
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={() => void loadAll()} disabled={loading}>
              <RefreshCw className={'mr-1.5 h-3.5 w-3.5 ' + (loading ? 'animate-spin' : '')} />
              刷新
            </Button>
          </div>
        </div>

        {/* 存储边界声明卡片 */}
        <Card className="border-primary/30 bg-primary/5" data-storage-scope={USER_CRAWL_RESULTS_STORAGE_SCOPE}>
          <CardContent className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs">
            <div className="flex items-center gap-2 text-foreground">
              <HardDrive className="h-4 w-4 shrink-0 text-primary" />
              <span>
                <strong>本机隐私存储边界：</strong>
                你的所有采集结果<strong>仅保存在当前电脑浏览器（{storageBackend === 'indexeddb' ? 'IndexedDB' : 'localStorage'}）</strong>，
                绝不上传或写入服务器数据库；仅「采集配置」支持在云端保存并跨设备同步。
              </span>
            </div>
            <span className="text-muted-foreground">
              本机已存 {results.length} 条（星标 {starredCount}）· 占用 {formatLocalBytes(localBytes)}
              {!isAnonymous && cloudUpdatedAt > 0 ? ` · 配置云端更新 ${formatTime(cloudUpdatedAt)}` : ''}
            </span>
          </CardContent>
        </Card>

        {error && (
          <Card className="border-destructive/50">
            <CardContent className="flex items-center gap-2 py-3 text-sm text-destructive-text">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </CardContent>
          </Card>
        )}

        {notice && (
          <Card className="border-primary/40 bg-primary/5">
            <CardContent className="space-y-2 py-3 text-sm text-foreground">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-primary" />
                <span>{notice}</span>
              </div>
              {lastRunErrors.length > 0 && (
                <details className="text-xs text-muted-foreground">
                  <summary className="cursor-pointer select-none">查看本轮 {lastRunErrors.length} 条抓取告警明细</summary>
                  <ul className="mt-1.5 list-disc space-y-1 pl-5">
                    {lastRunErrors.map((e, idx) => (
                      <li key={`${e.url}-${idx}`} className="break-all">
                        {e.url}：{e.reason}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </CardContent>
          </Card>
        )}

        {/* 1. 采集配置区（云端保存） */}
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Cloud className="h-4 w-4 text-primary" />
                  我的采集配置（最多 20 条 · 支持云端保存）
                </CardTitle>
                <CardDescription>
                  支持包含/排除关键词过滤与增量去重；受 robots.txt 与 SSRF 保护，单次最多采集 15 条。
                </CardDescription>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <input
                    type="checkbox"
                    aria-label="仅采新增跳过本机已有"
                    checked={incrementalOnly}
                    onChange={(e) => setIncrementalOnly(e.target.checked)}
                    className="h-4 w-4 rounded border-border"
                  />
                  仅采新增（跳过已有）
                </label>
                <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <input
                    type="checkbox"
                    aria-label="打开本页时自动运行到期配置"
                    checked={autoRunOnVisit}
                    onChange={(e) => handleToggleAutoRun(e.target.checked)}
                    className="h-4 w-4 rounded border-border"
                  />
                  打开本页自动采集到期配置
                </label>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => opmlInputRef.current?.click()}
                  disabled={syncingCloud}
                >
                  <Upload className="mr-1 h-3.5 w-3.5" />
                  导入 OPML
                </Button>
                <input
                  ref={opmlInputRef}
                  type="file"
                  accept=".opml,.xml,text/xml,application/xml"
                  aria-label="导入 OPML 订阅文件"
                  className="hidden"
                  onChange={(e) => void handleImportOpmlFile(e.target.files?.[0] ?? null)}
                />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={configs.length === 0}
                  onClick={() =>
                    downloadTextFile(
                      `navhub-crawl-configs-${new Date().toISOString().slice(0, 10)}.opml`,
                      buildOpmlFromCrawlConfigs(configs),
                      'application/xml;charset=utf-8',
                    )
                  }
                >
                  <Download className="mr-1 h-3.5 w-3.5" />
                  导出 OPML
                </Button>
                <Button
                  size="sm"
                  onClick={() => void runEnabledConfigs(false)}
                  disabled={runningAll || runningId !== null || configs.filter((c) => c.enabled).length === 0 || isAnonymous}
                >
                  {runningAll ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Play className="mr-1.5 h-3.5 w-3.5" />}
                  一键运行全部启用配置
                </Button>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <div className="grid gap-2 sm:grid-cols-12">
                <input
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="配置名称（如：阮一峰周刊）"
                  aria-label="采集配置名称"
                  className="h-10 rounded-md border border-border bg-background px-3 text-sm sm:col-span-3"
                />
                <input
                  value={formUrl}
                  onChange={(e) => setFormUrl(e.target.value)}
                  placeholder="https://example.com/feed.xml 或任意博客首页"
                  aria-label="采集来源 URL"
                  className="h-10 rounded-md border border-border bg-background px-3 text-sm sm:col-span-3"
                />
                <Button
                  type="button"
                  variant="outline"
                  className="h-10 sm:col-span-1"
                  aria-label="智能探测网站与 RSS 订阅源"
                  title="智能探测类型并自动发现官方 RSS/Atom 源"
                  onClick={() => void handleSmartProbe()}
                  disabled={!formUrl.trim() || probingForm || isAnonymous}
                >
                  {probingForm ? <Loader2 className="h-4 w-4 animate-spin" /> : <SearchCheck className="h-4 w-4" />}
                </Button>
                <select
                  value={formKind}
                  onChange={(e) => setFormKind(e.target.value as UserCrawlKind)}
                  aria-label="采集来源类型"
                  className="h-10 rounded-md border border-border bg-background px-2 text-sm sm:col-span-2"
                >
                  <option value="rss">RSS / Atom</option>
                  <option value="sitemap">Sitemap</option>
                  <option value="page">普通网页</option>
                </select>
                <input
                  type="number"
                  min={1}
                  max={15}
                  value={formMaxUrls}
                  onChange={(e) => setFormMaxUrls(Number(e.target.value) || 10)}
                  aria-label="单次最大条数"
                  title="单次最大条数（1..15）"
                  className="h-10 rounded-md border border-border bg-background px-2 text-sm sm:col-span-1"
                />
                <Button
                  className="h-10 sm:col-span-2"
                  onClick={() => void addConfig()}
                  disabled={!formUrl.trim() || syncingCloud}
                >
                  <Plus className="mr-1 h-4 w-4" />
                  添加配置
                </Button>
              </div>
              {probeInfo && (
                <div className="space-y-2 rounded-md border border-border bg-muted/30 p-3 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={probeInfo.ok ? 'font-medium text-foreground' : 'font-medium text-destructive-text'}>
                      {probeInfo.ok ? '探测成功' : '探测失败'}
                    </span>
                    <span className="rounded bg-background px-1.5 py-0.5">HTTP {probeInfo.status ?? '—'}</span>
                    <span className="rounded bg-background px-1.5 py-0.5">推荐类型 {probeInfo.detectedKind.toUpperCase()}</span>
                    <span className="rounded bg-background px-1.5 py-0.5">编码 {probeInfo.charset ?? '—'}</span>
                    <span className="rounded bg-background px-1.5 py-0.5">robots：{probeInfo.robotsAllowed ? '允许' : '禁止'}</span>
                    <span className="rounded bg-background px-1.5 py-0.5">发现 {probeInfo.discoveredCount} 条</span>
                    <button
                      type="button"
                      className="ml-auto text-muted-foreground hover:text-foreground"
                      onClick={() => setProbeInfo(null)}
                    >
                      收起
                    </button>
                  </div>
                  {probeInfo.error && <div className="text-destructive-text">{probeInfo.error}</div>}
                  {probeInfo.discoveredFeeds && probeInfo.discoveredFeeds.length > 0 && (
                    <div className="space-y-1 border-t border-border pt-2">
                      <div className="font-medium text-foreground">自动发现官方 RSS / Atom 源（推荐采用）：</div>
                      {probeInfo.discoveredFeeds.map((f) => (
                        <div key={f.url} className="flex flex-wrap items-center justify-between gap-2 rounded bg-background px-2 py-1">
                          <span className="min-w-0 flex-1 truncate">
                            <span className="mr-1 rounded bg-muted px-1 py-0.5 text-[10px] uppercase">{f.type}</span>
                            {f.title ? `${f.title} — ` : ''}
                            {f.url}
                          </span>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-6 px-2 text-[11px]"
                            onClick={() => {
                              setFormUrl(f.url)
                              setFormKind('rss')
                              if (f.title) setFormName(f.title.slice(0, 80))
                              setNotice(`已填入自动发现的 ${f.type.toUpperCase()} 源，点击「添加配置」即可保存`)
                            }}
                          >
                            采用此源
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <div className="grid gap-2 sm:grid-cols-12">
                <input
                  value={formIncludeKw}
                  onChange={(e) => setFormIncludeKw(e.target.value)}
                  placeholder="可选包含关键词（逗号分隔，如：AI, Rust, Next.js）"
                  aria-label="包含关键词过滤"
                  className="h-9 rounded-md border border-border bg-background px-3 text-xs sm:col-span-5"
                />
                <input
                  value={formExcludeKw}
                  onChange={(e) => setFormExcludeKw(e.target.value)}
                  placeholder="可选排除关键词（逗号分隔，如：招聘, 广告）"
                  aria-label="排除关键词过滤"
                  className="h-9 rounded-md border border-border bg-background px-3 text-xs sm:col-span-5"
                />
                <input
                  type="number"
                  min={15}
                  max={10080}
                  value={formIntervalMin}
                  onChange={(e) => setFormIntervalMin(Number(e.target.value) || 360)}
                  aria-label="自动间隔分钟数"
                  title="建议间隔（分钟，15..10080）"
                  className="h-9 rounded-md border border-border bg-background px-2 text-xs sm:col-span-2"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs">
              <span className="text-muted-foreground">推荐公开源一键加入：</span>
              {PRESET_USER_CONFIGS.map((preset) => {
                const exists = configs.some((c) => c.url === preset.url)
                return (
                  <Button
                    key={preset.url}
                    size="sm"
                    variant="outline"
                    className="h-7 px-2 text-xs"
                    disabled={exists || syncingCloud}
                    onClick={() => void addConfig(preset)}
                  >
                    {exists ? '已添加 · ' : '+ '}
                    {preset.name}
                  </Button>
                )
              })}
            </div>

            {!configs.length ? (
              <p className="rounded-lg border border-border p-6 text-center text-sm text-muted-foreground">
                还没有个人采集配置。点击上方推荐源或填写你喜欢的 RSS / Sitemap / 网页目录即可开始。
              </p>
            ) : (
              <div className="divide-y divide-border rounded-lg border border-border">
                {configs.map((cfg) => {
                  const meta = runMeta[cfg.id]
                  const isBusy = runningId === cfg.id
                  const isEditing = editingId === cfg.id
                  if (isEditing) {
                    return (
                      <div key={cfg.id} className="space-y-2 bg-muted/20 p-3">
                        <div className="grid gap-2 sm:grid-cols-12">
                          <input
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            aria-label="编辑配置名称"
                            className="h-9 rounded-md border border-border bg-background px-2.5 text-sm sm:col-span-3"
                          />
                          <input
                            value={editUrl}
                            onChange={(e) => setEditUrl(e.target.value)}
                            aria-label="编辑配置 URL"
                            className="h-9 rounded-md border border-border bg-background px-2.5 text-sm sm:col-span-5"
                          />
                          <select
                            value={editKind}
                            onChange={(e) => setEditKind(e.target.value as UserCrawlKind)}
                            aria-label="编辑配置类型"
                            className="h-9 rounded-md border border-border bg-background px-2 text-sm sm:col-span-2"
                          >
                            <option value="rss">RSS / Atom</option>
                            <option value="sitemap">Sitemap</option>
                            <option value="page">普通网页</option>
                          </select>
                          <input
                            type="number"
                            min={1}
                            max={15}
                            value={editMaxUrls}
                            onChange={(e) => setEditMaxUrls(Number(e.target.value) || 10)}
                            aria-label="编辑单次最大条数"
                            className="h-9 rounded-md border border-border bg-background px-2 text-sm sm:col-span-2"
                          />
                        </div>
                        <div className="grid gap-2 sm:grid-cols-12">
                          <input
                            value={editIncludeKw}
                            onChange={(e) => setEditIncludeKw(e.target.value)}
                            placeholder="包含关键词（逗号分隔）"
                            aria-label="编辑包含关键词"
                            className="h-8 rounded-md border border-border bg-background px-2.5 text-xs sm:col-span-4"
                          />
                          <input
                            value={editExcludeKw}
                            onChange={(e) => setEditExcludeKw(e.target.value)}
                            placeholder="排除关键词（逗号分隔）"
                            aria-label="编辑排除关键词"
                            className="h-8 rounded-md border border-border bg-background px-2.5 text-xs sm:col-span-4"
                          />
                          <input
                            type="number"
                            min={15}
                            max={10080}
                            value={editIntervalMin}
                            onChange={(e) => setEditIntervalMin(Number(e.target.value) || 360)}
                            aria-label="编辑间隔分钟数"
                            className="h-8 rounded-md border border-border bg-background px-2 text-xs sm:col-span-2"
                          />
                          <div className="flex items-center justify-end gap-1.5 sm:col-span-2">
                            <Button size="sm" className="h-8" onClick={() => void saveEditConfig()} disabled={syncingCloud}>
                              <Check className="mr-1 h-3.5 w-3.5" />
                              保存
                            </Button>
                            <Button size="sm" variant="outline" className="h-8" aria-label="取消编辑" onClick={() => setEditingId(null)}>
                              <X className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </div>
                      </div>
                    )
                  }

                  return (
                    <div key={cfg.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-foreground">{cfg.name}</span>
                          <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] uppercase text-muted-foreground">
                            {cfg.kind}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            上限 {cfg.maxUrls} 条 · 间隔 {cfg.intervalMinutes} 分钟
                          </span>
                          {!cfg.enabled && (
                            <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">已暂停</span>
                          )}
                        </div>
                        <div className="mt-1 break-all text-xs text-muted-foreground">{cfg.url}</div>
                        {((cfg.includeKeywords?.length ?? 0) > 0 || (cfg.excludeKeywords?.length ?? 0) > 0) && (
                          <div className="mt-1 flex flex-wrap gap-2 text-[11px] text-muted-foreground">
                            {(cfg.includeKeywords?.length ?? 0) > 0 && (
                              <span>包含：{cfg.includeKeywords!.join(' / ')}</span>
                            )}
                            {(cfg.excludeKeywords?.length ?? 0) > 0 && (
                              <span>排除：{cfg.excludeKeywords!.join(' / ')}</span>
                            )}
                          </div>
                        )}
                        <div className="mt-1 text-[11px] text-muted-foreground">
                          {meta
                            ? `本机最近采集：${formatTime(meta.lastRunAt)} · 新增 ${meta.lastCount} 条${meta.lastError ? ` · ${meta.lastError}` : ''}`
                            : '本机尚未运行过此配置'}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          size="sm"
                          onClick={() => void runSingleConfig(cfg)}
                          disabled={isBusy || runningAll || isAnonymous}
                        >
                          {isBusy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Play className="mr-1 h-3.5 w-3.5" />}
                          立即采集
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          aria-label={`编辑采集配置 ${cfg.name}`}
                          onClick={() => startEditConfig(cfg)}
                          disabled={syncingCloud}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => void toggleConfig(cfg.id)} disabled={syncingCloud}>
                          {cfg.enabled ? '暂停' : '启用'}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          aria-label={`删除采集配置 ${cfg.name}`}
                          onClick={() => void removeConfig(cfg.id)}
                          disabled={syncingCloud}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </CardContent>
        </Card>

        {/* 2. 本机采集结果仓库（严格仅保存在用户电脑） */}
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <CardTitle className="flex items-center gap-2 text-base">
                  <HardDrive className="h-4 w-4 text-primary" />
                  本机采集结果仓库（{filteredResults.length} / {results.length} 条）
                </CardTitle>
                <CardDescription>
                  以下内容仅存在你的浏览器本地存储中，换电脑不会同步；支持本机 JSON 备份导入/导出、CSV / 书签导出与 Markdown 复制。
                </CardDescription>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={importInputRef}
                  type="file"
                  accept="application/json,.json"
                  aria-label="导入本机 JSON 备份文件"
                  className="hidden"
                  onChange={(e) => void handleImportJsonFile(e.target.files?.[0] ?? null)}
                />
                <Button size="sm" variant="outline" onClick={() => importInputRef.current?.click()}>
                  <Upload className="mr-1 h-3.5 w-3.5" />
                  导入 JSON
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={filteredResults.length === 0}
                  onClick={() => void handleCopyMarkdown(filteredResults)}
                >
                  <Copy className="mr-1 h-3.5 w-3.5" />
                  复制 Markdown
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={filteredResults.length === 0}
                  onClick={() =>
                    downloadTextFile(
                      `navhub-local-crawl-${new Date().toISOString().slice(0, 10)}.json`,
                      JSON.stringify(filteredResults, null, 2),
                      'application/json;charset=utf-8',
                    )
                  }
                >
                  <Download className="mr-1 h-3.5 w-3.5" />
                  导出 JSON
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={filteredResults.length === 0}
                  onClick={() =>
                    downloadTextFile(
                      `navhub-local-crawl-${new Date().toISOString().slice(0, 10)}.csv`,
                      buildCrawlResultsCsv(filteredResults),
                      'text/csv;charset=utf-8',
                    )
                  }
                >
                  <Download className="mr-1 h-3.5 w-3.5" />
                  导出 CSV
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={filteredResults.length === 0}
                  onClick={() =>
                    downloadTextFile(
                      `navhub-local-crawl-bookmarks-${new Date().toISOString().slice(0, 10)}.html`,
                      buildCrawlResultsBookmarksHtml(filteredResults),
                      'text/html;charset=utf-8',
                    )
                  }
                >
                  <Download className="mr-1 h-3.5 w-3.5" />
                  导出书签 HTML
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={unreadCount === 0}
                  onClick={() => void handleMarkAllRead()}
                >
                  <CheckCheck className="mr-1 h-3.5 w-3.5" />
                  全部已读
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={results.length === 0}
                  onClick={() => void handlePruneOldRead()}
                >
                  清理30天已读
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={results.length === 0}
                  onClick={() => void handleClearResults()}
                >
                  清空本机结果
                </Button>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[220px] flex-1">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                <input
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  placeholder="在本机采集结果中搜索标题、网址或正文摘要…"
                  aria-label="搜索本机采集结果"
                  className="h-9 w-full rounded-md border border-border bg-background pl-9 pr-3 text-sm"
                />
              </div>
              <select
                value={filterConfigId}
                onChange={(e) => setFilterConfigId(e.target.value)}
                aria-label="按采集配置筛选结果"
                className="h-9 rounded-md border border-border bg-background px-3 text-sm"
              >
                <option value="all">全部来源（{results.length}）</option>
                {configs.map((cfg) => (
                  <option key={cfg.id} value={cfg.id}>
                    {cfg.name}
                  </option>
                ))}
              </select>
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as 'fetchedAt' | 'publishedAt' | 'tokenCount')}
                aria-label="本机采集结果排序方式"
                className="h-9 rounded-md border border-border bg-background px-3 text-sm"
              >
                <option value="fetchedAt">按采集时间最新</option>
                <option value="publishedAt">按发布时间最新</option>
                <option value="tokenCount">按正文词元最多</option>
              </select>
              <Button
                size="sm"
                variant={unreadOnly ? 'default' : 'outline'}
                onClick={() => setUnreadOnly((v) => !v)}
              >
                未读（{unreadCount}）
              </Button>
              <Button
                size="sm"
                variant={starredOnly ? 'default' : 'outline'}
                onClick={() => setStarredOnly((v) => !v)}
              >
                <Star className={'mr-1 h-3.5 w-3.5 ' + (starredOnly ? 'fill-current' : '')} />
                仅看星标（{starredCount}）
              </Button>
            </div>

            {!filteredResults.length ? (
              <p className="rounded-lg border border-border p-8 text-center text-sm text-muted-foreground">
                {results.length === 0
                  ? '本机尚无采集结果。点击上方任意配置的「立即采集」，结果将直接保存到你的电脑本地。'
                  : '当前筛选条件下没有匹配的结果。'}
              </p>
            ) : (
              <div className="divide-y divide-border rounded-lg border border-border">
                {filteredResults.map((item) => (
                  <div key={item.canonicalUrl} className="space-y-2 p-4">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <a
                          href={safeHref(item.url)}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => {
                            if (!item.read) void handleSetRead(item.canonicalUrl, true)
                          }}
                          className={
                            'inline-flex items-center gap-1.5 font-medium hover:text-primary ' +
                            (item.read ? 'text-muted-foreground' : 'text-foreground')
                          }
                        >
                          {!item.read && (
                            <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-primary" aria-label="未读" />
                          )}
                          <span className="break-words">{item.title}</span>
                          <ExternalLink className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                        </a>
                        <div className="mt-0.5 break-all text-xs text-muted-foreground">{item.url}</div>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        <Button
                          size="sm"
                          variant="outline"
                          aria-label={item.read ? `标为未读 ${item.title}` : `标为已读 ${item.title}`}
                          title={item.read ? '标为未读' : '标为已读'}
                          onClick={() => void handleSetRead(item.canonicalUrl, !item.read)}
                        >
                          {item.read ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                        </Button>
                        <Button
                          size="sm"
                          variant={item.note ? 'secondary' : 'outline'}
                          aria-label={`编辑本机笔记 ${item.title}`}
                          title="编辑本机笔记"
                          onClick={() => {
                            if (noteEditingUrl === item.canonicalUrl) {
                              setNoteEditingUrl(null)
                            } else {
                              setNoteEditingUrl(item.canonicalUrl)
                              setNoteDraft(item.note ?? '')
                            }
                          }}
                        >
                          <NotebookPen className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          size="sm"
                          variant={item.starred ? 'default' : 'outline'}
                          aria-label={item.starred ? `取消星标 ${item.title}` : `星标收藏 ${item.title}`}
                          onClick={() => void handleToggleStar(item.canonicalUrl)}
                        >
                          <Star className={'h-3.5 w-3.5 ' + (item.starred ? 'fill-current' : '')} />
                        </Button>
                        {!isAnonymous && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={savingSiteUrl === item.canonicalUrl}
                            onClick={() => void saveResultToCustomSites(item)}
                          >
                            {savingSiteUrl === item.canonicalUrl ? (
                              <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <BookmarkPlus className="mr-1 h-3.5 w-3.5" />
                            )}
                            加入我的站点
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="outline"
                          aria-label={`删除本机结果 ${item.title}`}
                          onClick={() => void handleDeleteResult(item.canonicalUrl)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                    {item.note && noteEditingUrl !== item.canonicalUrl && (
                      <div className="rounded border border-primary/20 bg-primary/5 px-2.5 py-1.5 text-xs text-foreground">
                        <strong>本机笔记：</strong>
                        {item.note}
                      </div>
                    )}
                    {noteEditingUrl === item.canonicalUrl && (
                      <div className="space-y-2 rounded border border-border bg-muted/20 p-2.5">
                        <textarea
                          value={noteDraft}
                          onChange={(e) => setNoteDraft(e.target.value)}
                          maxLength={500}
                          rows={2}
                          aria-label="本机笔记内容"
                          placeholder="写点备注（仅保存在本机电脑，最多 500 字）…"
                          className="w-full rounded border border-border bg-background p-2 text-xs"
                        />
                        <div className="flex justify-end gap-2">
                          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setNoteEditingUrl(null)}>
                            取消
                          </Button>
                          <Button size="sm" className="h-7 text-xs" onClick={() => void handleSaveNote(item.canonicalUrl)}>
                            保存本机笔记
                          </Button>
                        </div>
                      </div>
                    )}
                    {item.description && <p className="text-sm text-muted-foreground">{item.description}</p>}
                    {item.excerpt && item.excerpt !== item.description && (
                      <p className="line-clamp-2 rounded bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground">
                        {item.excerpt}
                      </p>
                    )}
                    <div className="flex flex-wrap gap-3 text-[11px] text-muted-foreground">
                      <span>来源：{item.configName}</span>
                      <span>词元：{item.tokenCount}</span>
                      {item.lang && <span>语言：{item.lang}</span>}
                      {item.publishedAt && <span>发布于：{formatTime(item.publishedAt)}</span>}
                      <span>采集于：{formatTime(item.fetchedAt)}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </Container>
      <Footer />
    </div>
  )
}
