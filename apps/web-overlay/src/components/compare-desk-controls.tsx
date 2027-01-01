'use client'

/**
 * A4 决策对比台交互控件（懒加载客户端组件）。
 *
 * 能力：
 *   - 展示当前分享 URL（?sites=id/slug），经 @/lib/clipboard 如实复制；
 *   - 展示并增删已选站点（严格 2–4 上限，越界给出明确提示）；
 *   - 按需调用 /api/hub/api/search 检索真实站点，零静态全量导入 navigation.json；
 *   - 支持一键载入本机对比托盘（navhub.compare.selection.v1）。
 */
import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { Check, Copy, Loader2, Plus, Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { copyText } from '@/lib/clipboard'
import { hubUrl } from '@/lib/navhub-api/core'
import { useCompareSelection } from '@/components/compare-tray'
import {
  COMPARE_DESK_MAX_SITES,
  COMPARE_DESK_MIN_SITES,
  buildCompareDeskHref,
  canonicalCompareSiteRef,
  isDuplicateCompareRef,
  type CompareDeskSuggestion,
} from '@/lib/compare-desk-refs'

interface SearchHitPayload {
  site?: {
    id?: string
    slug?: string | null
    title?: string
    url?: string
  } | null
}

export function CompareDeskControls({
  activeRefs,
  activeIds = [],
  activeSlugs = [],
  activeTitles,
  suggestions,
  validationMessage,
}: {
  activeRefs: string[]
  activeIds?: string[]
  activeSlugs?: string[]
  activeTitles: Record<string, string>
  suggestions: CompareDeskSuggestion[]
  validationMessage: string | null
}) {
  const router = useRouter()
  const { selection: traySelection } = useCompareSelection()
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [searchResults, setSearchResults] = useState<CompareDeskSuggestion[]>([])
  const [actionAlert, setActionAlert] = useState<string | null>(null)
  const [copyStatus, setCopyStatus] = useState<'idle' | 'ok' | 'fail'>('idle')
  const [copyMessage, setCopyMessage] = useState<string | null>(null)

  const canShareFull =
    activeRefs.length >= COMPARE_DESK_MIN_SITES && activeRefs.length <= COMPARE_DESK_MAX_SITES
  const sharePath = canShareFull
    ? buildCompareDeskHref(activeRefs)
    : activeRefs.length === 1
      ? buildCompareDeskHref(activeRefs, { allowPartial: true })
      : '/compare/desk'

  const navigateRefs = (nextRefs: string[]) => {
    const trimmed = nextRefs.slice(0, COMPARE_DESK_MAX_SITES)
    const href = buildCompareDeskHref(trimmed, { allowPartial: true })
    router.push(href)
  }

  const handleAddItem = (item: { ref: string; id?: string | null; slug?: string | null }) => {
    const trimmed = item.ref.trim()
    if (!trimmed) return
    if (isDuplicateCompareRef(item, activeRefs, activeIds, activeSlugs)) {
      setActionAlert('该站点已在当前对比列表中（含同一站点的 id/slug 别名）。')
      return
    }
    if (activeRefs.length >= COMPARE_DESK_MAX_SITES) {
      setActionAlert(`一次最多对比 ${COMPARE_DESK_MAX_SITES} 个站点，请先移除一个再添加。`)
      return
    }
    setActionAlert(null)
    navigateRefs([...activeRefs, trimmed])
  }

  const handleRemoveRef = (ref: string) => {
    const remaining = activeRefs.filter((r) => r !== ref)
    if (remaining.length > COMPARE_DESK_MAX_SITES) {
      setActionAlert(`移除后仍有 ${remaining.length} 个站点，请继续移除至不超过 ${COMPARE_DESK_MAX_SITES} 个。`)
      router.push(`/compare/desk?sites=${remaining.map(encodeURIComponent).join(',')}`)
      return
    }
    setActionAlert(null)
    navigateRefs(remaining)
  }

  const handleCopyShareUrl = async () => {
    const fullUrl =
      typeof window !== 'undefined' ? `${window.location.origin}${sharePath}` : sharePath
    const res = await copyText(fullUrl)
    if (res.ok) {
      setCopyStatus('ok')
      setCopyMessage('已复制可分享对比链接。')
    } else {
      setCopyStatus('fail')
      setCopyMessage(res.reason)
    }
  }

  const handleLoadFromTray = () => {
    const seen = new Set<string>()
    const refs: string[] = []
    for (const entry of traySelection) {
      const key = entry.id.trim().toLowerCase()
      if (!key || seen.has(key)) continue
      seen.add(key)
      refs.push(entry.id.trim())
      if (refs.length >= COMPARE_DESK_MAX_SITES) break
    }
    if (refs.length === 0) return
    setActionAlert(null)
    navigateRefs(refs)
  }

  const handleSearch = async (e: FormEvent) => {
    e.preventDefault()
    const q = query.trim()
    if (!q) return
    setSearching(true)
    setSearchError(null)
    try {
      const res = await fetch(
        hubUrl(`/api/search?q=${encodeURIComponent(q)}&status=active&limit=8`),
        { headers: { Accept: 'application/json' } },
      )
      if (!res.ok) {
        setSearchError(`检索接口暂不可用（HTTP ${res.status}），可先从下方推荐站点中选择。`)
        setSearchResults([])
        return
      }
      const data = (await res.json()) as { hits?: SearchHitPayload[] }
      const rows: CompareDeskSuggestion[] = []
      for (const hit of data.hits ?? []) {
        const s = hit.site
        if (!s?.id || !s.title || !s.url) continue
        rows.push({
          ref: canonicalCompareSiteRef({ id: s.id, slug: s.slug }),
          id: s.id,
          slug: s.slug ?? null,
          title: s.title,
          url: s.url,
          categoryTitle: null,
        })
      }
      setSearchResults(rows)
      if (rows.length === 0) {
        setSearchError('没有匹配到可对比的存活站点，请换个关键词。')
      }
    } catch {
      setSearchError('网络异常，检索暂不可用，可先从下方推荐站点中选择。')
      setSearchResults([])
    } finally {
      setSearching(false)
    }
  }

  const displayList = searchResults.length > 0 ? searchResults : suggestions

  return (
    <section
      aria-label="对比台选站与分享"
      className="rounded-xl border border-border/70 bg-card p-4 space-y-4 min-w-0"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs font-semibold text-foreground">
          已选站点（{activeRefs.length}/{COMPARE_DESK_MAX_SITES}）
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {traySelection.length > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleLoadFromTray}
              className="min-h-11 text-xs"
            >
              载入对比托盘（{traySelection.length} 站）
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleCopyShareUrl()}
            disabled={!canShareFull}
            className="min-h-11 text-xs gap-1.5"
            title={canShareFull ? '复制可分享的 SSR 对比链接' : '选满 2–4 个站点后可分享'}
          >
            {copyStatus === 'ok' ? (
              <Check className="w-3.5 h-3.5 text-success-foreground" aria-hidden />
            ) : (
              <Copy className="w-3.5 h-3.5" aria-hidden />
            )}
            <span>{copyStatus === 'ok' ? '已复制链接' : '复制分享链接'}</span>
          </Button>
        </div>
      </div>

      {activeRefs.length > 0 && (
        <ul className="flex flex-wrap items-center gap-2">
          {activeRefs.map((ref) => {
            const label = Object.hasOwn(activeTitles, ref) ? activeTitles[ref]! : ref
            return (
              <li
                key={ref}
                className="inline-flex items-center gap-1 rounded-lg border border-primary/40 bg-primary/5 pl-3 pr-1 text-xs text-foreground max-w-full"
              >
                <span className="truncate max-w-44" title={label}>
                  {label}
                </span>
                <button
                  type="button"
                  onClick={() => handleRemoveRef(ref)}
                  aria-label={`移除「${label}」`}
                  className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" aria-hidden />
                </button>
              </li>
            )
          })}
        </ul>
      )}

      {canShareFull && (
        <p className="text-[11px] font-mono text-muted-foreground break-all">
          分享路径：{sharePath}
        </p>
      )}

      {copyMessage && (
        <p
          role="status"
          className={copyStatus === 'fail' ? 'text-xs text-destructive-text' : 'text-xs text-success-foreground'}
        >
          {copyMessage}
        </p>
      )}

      {(validationMessage || actionAlert) && (
        <p role="alert" className="text-xs text-destructive-text">
          {actionAlert ?? validationMessage}
        </p>
      )}

      <form onSubmit={(e) => void handleSearch(e)} className="flex flex-wrap items-center gap-2">
        <label htmlFor="compare-desk-search" className="sr-only">
          搜索并添加站点
        </label>
        <div className="relative flex-1 min-w-48">
          <Search
            className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden
          />
          <input
            id="compare-desk-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜站名或域名（2–4 站）"
            className="w-full min-h-11 rounded-lg border border-border/70 bg-background pl-9 pr-3 text-xs text-foreground outline-none focus:ring-2 focus:ring-ring"
          />
        </div>
        <Button type="submit" size="sm" variant="secondary" disabled={searching} className="min-h-11 text-xs gap-1.5">
          {searching && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden />}
          <span>查找站点</span>
        </Button>
      </form>

      {searchError && (
        <p role="status" className="text-xs text-muted-foreground">
          {searchError}
        </p>
      )}

      {displayList.length > 0 && (
        <div className="space-y-2">
          <p className="text-[11px] font-medium text-muted-foreground">
            {searchResults.length > 0 ? '检索结果（点击加入对比）' : '快捷加入站内收录站点'}
          </p>
          <div className="flex flex-wrap gap-2">
            {displayList.map((item) => {
              const already = isDuplicateCompareRef(item, activeRefs, activeIds, activeSlugs)
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={already}
                  onClick={() => handleAddItem(item)}
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-border/70 bg-background px-3 text-xs text-foreground hover:border-primary/40 hover:text-primary disabled:opacity-50 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5 shrink-0" aria-hidden />
                  <span className="truncate max-w-40">{item.title}</span>
                </button>
              )
            })}
          </div>
        </div>
      )}
    </section>
  )
}
