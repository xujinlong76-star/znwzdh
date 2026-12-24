'use client'

/**
 * SimilarSites.com 级「相似网站发现中心」客户端工作台（/similar & /similar/[domain]）。
 *
 * P0 / P1 / P2 升级特性：
 *   - 主 CTA 品牌强调色提权 + Hero 5 维可拆解透明权重微缩条
 *   - 搜索前高频过滤胶囊（仅看免费 / 国内直连 / 开源 / 免登录 / 原生中文）
 *   - 实时联想下拉（支持子产品路径粒度、分类标签、键盘漫游）
 *   - 热门入口 6 大场景分组 Tab（精选标杆 / AI 与编程 / 办公效率 / 影音内容 / 云与商业 / 跨境电商）+ 卡片底部同类站点剧透
 *   - 未收录外部域名实时页面语义解析横幅 + 一键投稿收录入口（/submit）
 *   - 自然语言约束型找平替解析横幅（如「类似 Cursor 的免费国产平替」）
 */
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  ArrowRight,
  ChevronRight,
  Clock,
  ExternalLink,
  Globe,
  Loader2,
  PlusCircle,
  Radar,
  Route,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import { fetchSimilarSuggestions, lookupSimilarSites, type HubSimilarScenarioGroup, type HubSimilarSuggestion } from '@/lib/navhub-api/similar'
import { alternativeHealthLabel } from '@/lib/navhub-api/types'
import { projectSimilarReport, type SimilarReportCard } from '@/lib/similar-report-card'
import {
  SimilarSitesExplorer,
  type SimilarInitialFilters,
} from '@/components/similar-sites-explorer'
import { SiteFavicon } from '@/components/site-favicon'
import { Button } from '@/components/ui/button'
import { safeHref } from '@/lib/safe-url'
import { SiteOutboundLink } from '@/components/site-outbound-link'
import { cn } from '@/lib/utils'
import { useSiteViewModel } from '@/components/site-view-context'
import { externalLinkRelAttr } from '@/lib/site-settings'
import {
  formatDisplayTarget,
  pricingTierLabel,
  SIMILAR_SCENARIO_TABS,
} from '@/lib/similar-helpers'
import { readRaw, writeRaw } from '@/lib/browser-storage'
import { siteDetailPath } from '@/lib/seo/site-url'

const RECENT_HISTORY_KEY = 'navhub.similar.history.v1'
const MAX_HISTORY_ITEMS = 8

interface AutocompleteSite {
  id: string
  title: string
  url: string
  iconKey?: string | null
  description?: string | null
  categoryName?: string | null
}

interface TrailNode {
  query: string
  label: string
}

const QUICK_EXAMPLES = [
  { label: '类似 Cursor 的免费国产平替', q: '类似 Cursor 的免费国产平替', isNl: true },
  { label: '类似 Notion 但开源', q: '类似 Notion 但开源', isNl: true },
  { label: 'GitHub', q: 'github.com', isNl: false },
  { label: 'Figma', q: 'figma.com', isNl: false },
  { label: 'ChatGPT', q: 'chatgpt.com', isNl: false },
  { label: '豆瓣电影', q: 'douban.com', isNl: false },
  { label: 'DeepSeek', q: 'deepseek.com', isNl: false },
]

const HERO_DIMS = [
  { label: '分类亲缘', weight: '28%' },
  { label: '语义内容', weight: '27%' },
  { label: '标签特异性', weight: '23%' },
  { label: '图谱受众', weight: '14%' },
  { label: '产品定位', weight: '8%' },
]

// 读最近的相似查询历史：解析失败或服务端渲染返回空数组
function readRecentHistory(): string[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = readRaw(RECENT_HISTORY_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, MAX_HISTORY_ITEMS)
      : []
  } catch {
    return []
  }
}

// 写最近的相似查询历史：只留最近 N 条，隐私模式静默忽略
function writeRecentHistory(items: string[]) {
  if (typeof window === 'undefined') return
  try {
    writeRaw(RECENT_HISTORY_KEY, JSON.stringify(items.slice(0, MAX_HISTORY_ITEMS)))
  } catch {
    // 隐私模式静默忽略
  }
}

interface SimilarHubClientProps {
  /** pSEO 独立路径 /similar/[domain] 注入的初始查询词 */
  initialQuery?: string
  /** SSR 预拉取的相似报告（首屏零白屏） */
  initialReport?: SimilarReportCard | null
  /** SSR 预拉取的精选种子列表 */
  initialSuggestions?: { totalActiveSites: number; items: HubSimilarSuggestion[] } | null
  heading?: string // 页面 H1：/similar/[domain] 传入与 title 一致的专属标题（TDK/H1 语义一致）
}

/**
 * 相似站点页客户端：输入网址查 5 维相似平替，支持联想、历史与预筛选。
 * @param initialQuery 初始查询；initialReport 服务端直出的初始报告；initialSuggestions 初始推荐
 * @returns 相似站点页客户端
 */
export function SimilarHubClient({
  initialQuery,
  initialReport = null,
  initialSuggestions = null, heading,
}: SimilarHubClientProps = {}) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const externalRel = externalLinkRelAttr(useSiteViewModel()?.externalLinkRel)

  // Next 16 类型：useSearchParams() 可能返回 null，用 ?. 承接（无参数即空查询）。
  const urlQuery = (searchParams?.get('q') ?? initialQuery ?? '').trim()
  const urlVsParam = (searchParams?.get('vs') ?? '').trim()
  const initialVsIds = useMemo(
    () =>
      urlVsParam
        ? urlVsParam
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
            .slice(0, 3)
        : [],
    [urlVsParam],
  )

  const [inputValue, setInputValue] = useState(urlQuery)
  const [activeQuery, setActiveQuery] = useState(urlQuery)
  const [report, setReport] = useState<SimilarReportCard | null>(initialReport)
  const [loading, setLoading] = useState(Boolean(urlQuery && !initialReport))
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [suggestions, setSuggestions] = useState<HubSimilarSuggestion[]>(initialSuggestions?.items ?? [])
  const [totalActiveSites, setTotalActiveSites] = useState<number>(initialSuggestions?.totalActiveSites ?? 0)
  const [activeScenario, setActiveScenario] = useState<HubSimilarScenarioGroup>('featured')

  // 搜索前高频过滤胶囊（同步透传到结果探索器）
  const [preFilters, setPreFilters] = useState<SimilarInitialFilters>({})

  // 实时联想下拉
  const [acItems, setAcItems] = useState<AutocompleteSite[]>([])
  const [acOpen, setAcOpen] = useState(false)
  const [acIndex, setAcIndex] = useState(-1)
  const searchBoxRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  // 探索路径面包屑 + 最近查询历史
  const [trail, setTrail] = useState<TrailNode[]>(() =>
    initialReport && urlQuery
      ? [{ query: urlQuery, label: initialReport.target?.site.title ?? urlQuery }]
      : [],
  )
  const [recentHistory, setRecentHistory] = useState<string[]>([])
  const skipFirstFetchRef = useRef(Boolean(initialReport && urlQuery))

  useEffect(() => {
    setRecentHistory(readRecentHistory())
  }, [])

  useEffect(() => {
    setInputValue(urlQuery)
    setActiveQuery(urlQuery)
  }, [urlQuery])

  // 点击外部收起联想框
  useEffect(() => {
    // 点搜索框外收起联想框
    const onPointerDown = (e: MouseEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setAcOpen(false)
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [])

  // 180ms 防抖实时联想站内收录网站
  useEffect(() => {
    const q = inputValue.trim()
    if (!q || q.length < 2 || q === activeQuery) {
      setAcItems([])
      setAcIndex(-1)
      return
    }
    const ctrl = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/hub/search?q=${encodeURIComponent(q)}&limit=6`, {
          headers: { accept: 'application/json' }, signal: ctrl.signal,
        })
        if (!res.ok || ctrl.signal.aborted) return
        const data = (await res.json()) as {
          items?: Array<{
            id: string
            title: string
            url: string
            iconKey?: string | null
            description?: string | null
            categoryName?: string | null
            categoryTitle?: string | null
          }>
        }
        if (ctrl.signal.aborted) return
        const items: AutocompleteSite[] = (data.items ?? []).slice(0, 6).map((x) => ({
          id: x.id,
          title: x.title,
          url: x.url,
          iconKey: x.iconKey ?? null,
          description: x.description ?? null,
          categoryName: x.categoryName ?? x.categoryTitle ?? null,
        }))
        setAcItems(items)
        setAcOpen(items.length > 0)
        setAcIndex(-1)
      } catch {
        // 静默忽略联想失败（含输入变化触发的主动取消），不影响主搜索
      }
    }, 180)
    return () => {
      ctrl.abort()
      clearTimeout(timer)
    }
  }, [inputValue, activeQuery])

  // 加载 6 大场景精选标杆种子站（默认 30 条，覆盖所有场景 Tab + 平替预览）
  useEffect(() => {
    if (initialSuggestions && initialSuggestions.items.length > 0) return
    const ctrl = new AbortController()
    fetchSimilarSuggestions(30, undefined, ctrl.signal)
      .then((res) => {
        if (ctrl.signal.aborted) return
        setSuggestions(res.items ?? [])
        setTotalActiveSites(res.totalActiveSites ?? 0)
      })
      // 可吞理由：这批「场景标杆种子站」只为首屏增强内容，不是页面主数据——
      // 失败时保持空态即可（换 Tab / 重新输入都会重取），不弹错、不重试、不留半截列表；
      // 组件卸载路径已由上方 signal 挡掉，这里无需再判。
      .catch(() => {
        /* 见上方理由：增强数据失败 = 保持空态 */
      })
    return () => {
      ctrl.abort()
    }
  }, [initialSuggestions])

  const recordHistory = useCallback((q: string) => {
    const clean = q.trim()
    if (!clean) return
    setRecentHistory((prev) => {
      const next = [clean, ...prev.filter((x) => x.toLowerCase() !== clean.toLowerCase())].slice(0, MAX_HISTORY_ITEMS)
      writeRecentHistory(next)
      return next
    })
  }, [])

  const runLookup = useCallback(
    (q: string, resetTrail = false) => {
      const clean = q.trim()
      setAcOpen(false)
      setAcIndex(-1)
      setInputValue(clean)
      setActiveQuery(clean)
      if (!clean) {
        setReport(null)
        setErrorMsg(null)
        setTrail([])
        router.replace('/similar', { scroll: false })
        return
      }
      if (resetTrail) setTrail([])
      recordHistory(clean)
      router.replace(`/similar?q=${encodeURIComponent(clean)}`, { scroll: false })
    },
    [recordHistory, router],
  )

  useEffect(() => {
    if (!activeQuery) {
      setReport(null)
      setLoading(false)
      return
    }
    if (skipFirstFetchRef.current && initialReport) {
      skipFirstFetchRef.current = false
      return
    }
    const ctrl = new AbortController()
    setLoading(true)
    setErrorMsg(null)
    lookupSimilarSites(activeQuery, { limit: 36 }, undefined, ctrl.signal)
      .then((data) => {
        if (ctrl.signal.aborted) return
        setReport(data ? projectSimilarReport(data) : null)
        if (!data) {
          setErrorMsg('相似站点分析服务暂时不可用，请稍后重试。')
          return
        }
        const nodeLabel = data.target?.site.title ?? activeQuery
        setTrail((prev) => {
          const existingIdx = prev.findIndex((n) => n.query.toLowerCase() === activeQuery.toLowerCase())
          if (existingIdx >= 0) return prev.slice(0, existingIdx + 1)
          return [...prev.slice(-5), { query: activeQuery, label: nodeLabel }]
        })
      })
      .catch(() => {
        if (!ctrl.signal.aborted) {
          setReport(null)
          setErrorMsg('网络波动导致检索失败，请稍后重试。')
        }
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false)
      })
    return () => {
      ctrl.abort()
    }
  }, [activeQuery, initialReport])

  // 提交相似查询：有高亮联想项先选它，否则按输入框内容查
  const handleSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (acOpen && acIndex >= 0 && acItems[acIndex]) {
      const picked = acItems[acIndex]
      runLookup(formatDisplayTarget(picked.url) || picked.title, true)
      return
    }
    if (!inputValue.trim()) {
      inputRef.current?.focus()
      return
    }
    runLookup(inputValue, true)
  }

  // 联想框键盘导航：上下切换、Esc 收起
  const handleInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!acOpen || acItems.length === 0) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setAcIndex((prev) => (prev + 1) % acItems.length)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setAcIndex((prev) => (prev <= 0 ? acItems.length - 1 : prev - 1))
    } else if (e.key === 'Escape') {
      setAcOpen(false)
      setAcIndex(-1)
    }
  }

  // 清空最近查询历史
  const clearHistory = () => {
    setRecentHistory([])
    writeRecentHistory([])
  }

  // 切换预筛选开关
  const togglePreFilter = (key: keyof SimilarInitialFilters) => {
    setPreFilters((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  // 场景计数与过滤后的热门种子卡片
  const scenarioCounts = useMemo(() => {
    const counts: Record<HubSimilarScenarioGroup, number> = {
      featured: Math.min(suggestions.length, 12),
      'ai-dev': 0,
      productivity: 0,
      media: 0,
      'cloud-biz': 0,
      commerce: 0,
    }
    for (const s of suggestions) {
      if (s.scenarioGroup && Object.hasOwn(counts, s.scenarioGroup)) {
        counts[s.scenarioGroup] += 1
      }
    }
    return counts
  }, [suggestions])

  const visibleSuggestions = useMemo(() => {
    if (activeScenario === 'featured') return suggestions.slice(0, 12)
    const matched = suggestions.filter((s) => s.scenarioGroup === activeScenario)
    return matched.length > 0 ? matched : suggestions.slice(0, 12)
  }, [suggestions, activeScenario])

  return (
    <div className="space-y-7">
      {/* SimilarSites 风格居中 Hero 搜索展板 */}
      <section
        aria-label="相似网站智能检索"
        className="relative rounded-3xl border border-border/70 bg-gradient-to-br from-primary/10 via-card to-muted/40 p-6 sm:p-10 shadow-xs"
      >
        <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden rounded-3xl">
          <div className="absolute -right-16 -top-16 h-64 w-64 rounded-full bg-primary/10 blur-3xl" />
          <div className="absolute -left-20 -bottom-20 h-56 w-56 rounded-full bg-primary/8 blur-3xl" />
        </div>

        <div className="relative mx-auto max-w-2xl text-center space-y-5">
          <div className="inline-flex items-center gap-1.5 rounded-full border border-primary/25 bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">
            <Radar className="h-3.5 w-3.5" aria-hidden />
            <span>
              白盒 5 维发现引擎 · 覆盖全库{' '}
              {totalActiveSites > 0 ? totalActiveSites.toLocaleString('zh-CN') : '6,600+'} 个精选网站
            </span>
          </div>

          <h1 className="text-2xl sm:text-4xl font-extrabold tracking-tight text-foreground">
            {heading ?? '一键发现任意网站的相似站点与平替'}
          </h1>
          <p className="text-xs sm:text-sm text-muted-foreground leading-relaxed">
            支持域名、网站名、自然语言约束（如「类似 Cursor 的免费国产平替」）甚至未收录冷门网址，5 大透明维度可实时调参并一键横评对比。
          </p>

          {/* 5 维透明权重微缩预览条（兑现“透明度可拆解”主张） */}
          <div
            data-testid="similar-hero-dimensions"
            className="mx-auto flex max-w-xl flex-wrap items-center justify-center gap-1.5 rounded-2xl border border-border/70 bg-background/75 px-3 py-2 text-[11px]"
          >
            {HERO_DIMS.map((d) => (
              <span
                key={d.label}
                className="inline-flex items-center gap-1 rounded-full bg-muted/70 px-2 py-0.5 text-muted-foreground"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-primary" aria-hidden />
                <span className="font-medium text-foreground">{d.label}</span>
                <span className="font-mono text-[10px]">{d.weight}</span>
              </span>
            ))}
          </div>

          <div ref={searchBoxRef} className="relative mx-auto max-w-xl text-left">
            <form onSubmit={handleSubmit}>
              <div className="flex items-center gap-2 rounded-2xl border border-border-strong bg-background/95 p-1.5 shadow-sm focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/25 transition-all">
                <Search className="ml-2.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                <input
                  ref={inputRef}
                  type="text"
                  value={inputValue}
                  onFocus={() => acItems.length > 0 && setAcOpen(true)}
                  onChange={(e) => setInputValue(e.target.value)}
                  onKeyDown={handleInputKeyDown}
                  placeholder="输入域名、站名或一句话需求，如「类似 Cursor 的免费国产平替」…"
                  aria-label="输入网址、域名、站点名称或平替需求查找相似网站"
                  role="combobox"
                  aria-expanded={acOpen && acItems.length > 0}
                  aria-autocomplete="list"
                  aria-controls={acOpen && acItems.length > 0 ? 'similar-autocomplete-listbox' : undefined}
                  aria-activedescendant={
                    acOpen && acIndex >= 0 && acItems[acIndex] ? `similar-option-${acIndex}` : undefined
                  }
                  className="h-10 min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
                />
                {inputValue && (
                  <button
                    type="button"
                    onClick={() => runLookup('', true)}
                    aria-label="清空输入"
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
                <Button
                  type="submit"
                  size="sm"
                  disabled={loading}
                  className="h-10 rounded-xl bg-primary px-4 text-xs sm:text-sm font-semibold text-primary-foreground shadow-sm hover:bg-primary/90 gap-1.5 cursor-pointer shrink-0"
                >
                  {loading ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>分析中</span>
                    </>
                  ) : (
                    <>
                      <Sparkles className="h-4 w-4" />
                      <span>找相似站</span>
                    </>
                  )}
                </Button>
              </div>
            </form>

            {/* 搜索框下方高频平替过滤胶囊（未搜前即可勾选，搜索后自动生效） */}
            <div
              data-testid="similar-pre-filters"
              className="mt-2.5 flex flex-wrap items-center justify-center gap-1.5 text-[11px]"
            >
              <span className="text-muted-foreground">平替偏好：</span>
              {(
                [
                  { key: 'freeOnly', label: '仅看免费' },
                  { key: 'cnDirectOnly', label: '国内直连' },
                  { key: 'openSourceOnly', label: '开源自托管' },
                  { key: 'noLoginOnly', label: '免登录即用' },
                  { key: 'zhNativeOnly', label: '原生中文' },
                ] as const
              ).map((opt) => {
                const active = Boolean(preFilters[opt.key])
                return (
                  <button
                    key={opt.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => togglePreFilter(opt.key)}
                    className={cn(
                      'rounded-full border px-2.5 py-0.5 font-medium transition-colors cursor-pointer',
                      active
                        ? 'border-primary bg-primary text-primary-foreground shadow-2xs'
                        : 'border-border/70 bg-background/85 text-muted-foreground hover:border-primary/40 hover:text-foreground',
                    )}
                  >
                    {active ? `✓ ${opt.label}` : opt.label}
                  </button>
                )
              })}
            </div>

            {/* 实时站内自动补全联想下拉 */}
            {acOpen && acItems.length > 0 && (
              <ul
                id="similar-autocomplete-listbox"
                role="listbox"
                data-testid="similar-autocomplete-list"
                className="absolute left-0 right-0 top-[54px] z-30 mt-1 overflow-hidden rounded-2xl border border-border/80 bg-popover p-1.5 shadow-xl backdrop-blur-md"
              >
                {acItems.map((site, idx) => {
                  const targetLabel = formatDisplayTarget(site.url)
                  const highlighted = idx === acIndex
                  return (
                    <li key={site.id} id={`similar-option-${idx}`} role="option" aria-selected={highlighted}>
                      <button
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault()
                          runLookup(targetLabel || site.title, true)
                        }}
                        className={cn(
                          'flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors cursor-pointer',
                          highlighted ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/70',
                        )}
                      >
                        <div className="h-7 w-7 shrink-0 rounded-lg border border-border/60 bg-muted/50 p-1 flex items-center justify-center overflow-hidden">
                          <SiteFavicon
                            title={site.title}
                            url={site.url}
                            icon={site.iconKey ?? undefined}
                            className="h-full w-full object-contain rounded"
                          />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="truncate text-xs font-semibold text-foreground">{site.title}</span>
                              {site.categoryName && (
                                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                  {site.categoryName}
                                </span>
                              )}
                            </div>
                            <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{targetLabel}</span>
                          </div>
                          {site.description && (
                            <p className="truncate text-[11px] text-muted-foreground">{site.description}</p>
                          )}
                        </div>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>

          {/* 一键热门示例（含自然语言约束型找平替示范） */}
          <div className="flex flex-wrap items-center justify-center gap-1.5 pt-1 text-xs">
            <span className="text-muted-foreground mr-1">试试搜索：</span>
            {QUICK_EXAMPLES.map((ex) => (
              <button
                key={ex.q}
                type="button"
                onClick={() => runLookup(ex.q, true)}
                className={cn(
                  'rounded-full border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer',
                  ex.isNl
                    ? 'border-primary/35 bg-primary/10 text-primary hover:bg-primary/15'
                    : 'border-border/70 bg-background/80 text-foreground hover:border-primary/50 hover:bg-primary/8 hover:text-primary',
                )}
              >
                {ex.label}
              </button>
            ))}
          </div>

          {/* 最近查询历史 */}
          {recentHistory.length > 0 && (
            <div className="flex flex-wrap items-center justify-center gap-1.5 text-[11px] text-muted-foreground">
              <Clock className="h-3 w-3 shrink-0" aria-hidden />
              <span>最近查过：</span>
              {recentHistory.map((h) => (
                <button
                  key={h}
                  type="button"
                  onClick={() => runLookup(h, true)}
                  className="rounded-md border border-border/60 bg-background/60 px-2 py-0.5 font-mono text-[11px] text-foreground hover:border-primary/40 hover:text-primary transition-colors cursor-pointer"
                >
                  {h}
                </button>
              ))}
              <button
                type="button"
                onClick={clearHistory}
                aria-label="清空最近查询历史"
                title="清空最近查询历史"
                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 text-[11px] text-muted-foreground hover:text-destructive-text cursor-pointer"
              >
                <Trash2 className="h-3 w-3" />
                <span>清空</span>
              </button>
            </div>
          )}
        </div>
      </section>

      {/* 链式探索路径面包屑 */}
      {trail.length > 1 && (
        <nav
          aria-label="相似站点探索路径"
          data-testid="similar-exploration-trail"
          className="flex flex-wrap items-center gap-1.5 rounded-xl border border-border/70 bg-card/70 px-3.5 py-2 text-xs"
        >
          <span className="inline-flex items-center gap-1 font-semibold text-muted-foreground mr-1">
            <Route className="h-3.5 w-3.5 text-primary" aria-hidden />
            <span>探索路径</span>
          </span>
          {trail.map((node, idx) => {
            const isLast = idx === trail.length - 1
            return (
              <span key={`${node.query}-${idx}`} className="inline-flex items-center gap-1.5">
                {idx > 0 && <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />}
                {isLast ? (
                  <span className="rounded-md bg-primary/12 px-2 py-0.5 font-semibold text-primary">
                    {node.label}
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => runLookup(node.query, false)}
                    className="rounded-md px-1.5 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
                  >
                    {node.label}
                  </button>
                )}
              </span>
            )
          })}
        </nav>
      )}

      {errorMsg && (
        <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/15 px-4 py-3 text-xs text-destructive-text">
          {errorMsg}
        </div>
      )}

      {/* 自然语言约束解析生效提示条 */}
      {report?.appliedConstraints && (
        <div
          data-testid="similar-nl-constraints-banner"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/30 bg-primary/10 px-4 py-2.5 text-xs"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Sparkles className="h-4 w-4 text-primary shrink-0" aria-hidden />
            <span className="font-semibold text-foreground">已自动解析约束意图：</span>
            <span>
              基准站点 <strong className="text-primary">「{report.target?.site.title ?? report.appliedConstraints.baseQuery}」</strong>
            </span>
            <span className="text-muted-foreground">· 自动开启筛选：</span>
            {report.appliedConstraints.labels.map((lb) => (
              <span
                key={lb}
                className="rounded-full border border-primary/30 bg-background px-2 py-0.5 text-[11px] font-semibold text-primary"
              >
                {lb}
              </span>
            ))}
          </div>
          <span className="text-[11px] text-muted-foreground">可在下方随时取消任意约束</span>
        </div>
      )}

      {/* 未收录外部域名实时兜底解析提示条 + 一键投稿引导 */}
      {report?.externalPreview && (
        <div
          data-testid="similar-external-preview-banner"
          className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between rounded-2xl border border-border/80 bg-card/90 p-4 text-xs shadow-2xs"
        >
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary">
                <Globe className="h-3 w-3" aria-hidden />
                <span>{report.externalPreview.liveFetched ? '未收录外站 · 实时语义解析成功' : '未收录外站 · 域名语义匹配'}</span>
              </span>
              <span className="font-mono text-muted-foreground">{report.externalPreview.host}</span>
            </div>
            <p className="text-foreground font-medium">
              {report.externalPreview.liveFetched
                ? `该站暂未收录，已实时抓取页面标题「${report.externalPreview.title ?? report.externalPreview.host}」并为你匹配最接近的替代站`
                : '该站暂未收录，已基于域名与主题语义为你匹配最接近的替代站'}
            </p>
            {report.externalPreview.description && (
              <p className="text-muted-foreground line-clamp-2">{report.externalPreview.description}</p>
            )}
          </div>
          <Button asChild size="sm" variant="outline" className="h-8 text-xs gap-1.5 shrink-0">
            <Link
              href={`/submit?url=${encodeURIComponent(report.externalPreview.url)}&title=${encodeURIComponent(report.externalPreview.title ?? report.externalPreview.host)}`}
            >
              <PlusCircle className="h-3.5 w-3.5 text-primary" />
              <span>一键投稿收录该站</span>
            </Link>
          </Button>
        </div>
      )}

      {/* 命中目标站概览卡片 */}
      {report?.target && (
        <section
          aria-label="当前分析目标站点"
          className="rounded-2xl border border-primary/25 bg-card/85 p-4 sm:p-5 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between shadow-2xs"
        >
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="h-12 w-12 shrink-0 rounded-xl border border-border/60 bg-muted/50 p-1.5 flex items-center justify-center overflow-hidden">
              <SiteFavicon
                title={report.target.site.title}
                url={report.target.site.url}
                icon={report.target.site.iconKey ?? undefined}
                eager
                className="h-full w-full object-contain rounded"
              />
            </div>
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-primary">
                  正在分析目标站点
                </span>
                {report.target.categoryName && (
                  <span className="rounded-md bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                    {report.target.parentCategoryName
                      ? `${report.target.parentCategoryName} · ${report.target.categoryName}`
                      : report.target.categoryName}
                  </span>
                )}
                {report.target.decision?.cnDirect && (
                  <span className="rounded-full bg-success/15 px-2 py-0.5 text-[10px] font-semibold text-success-foreground">
                    国内直连
                  </span>
                )}
                {report.target.decision && pricingTierLabel(report.target.decision.pricing) && (
                  <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary">
                    {pricingTierLabel(report.target.decision.pricing)}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  href={siteDetailPath(report.target.site)}
                  className="text-base font-bold text-foreground hover:text-primary hover:underline truncate"
                >
                  {report.target.site.title}
                </Link>
                <span className="font-mono text-xs text-muted-foreground">
                  {report.target.displayTarget || formatDisplayTarget(report.target.site.url)}
                </span>
              </div>
              {report.target.site.description && (
                <p className="text-xs text-muted-foreground line-clamp-2">
                  {report.target.site.description}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button asChild variant="outline" size="sm" className="h-8 text-xs gap-1">
              <Link href={siteDetailPath(report.target.site)}>
                <span>查看完整档案</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </Button>
            <Button asChild size="sm" className="h-8 text-xs gap-1">
              <SiteOutboundLink siteId={report.target.site.id} title={report.target.site.title} href={safeHref(report.target.site.url)} rel={externalRel}>
                <span>直达官网</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </SiteOutboundLink>
            </Button>
          </div>
        </section>
      )}

      {/* 核心结果工作台 */}
      {activeQuery ? (
        <SimilarSitesExplorer
          mode="hub"
          report={report}
          loading={loading}
          initialFilters={preFilters}
          initialVsIds={initialVsIds}
          onExploreSite={(q) => runLookup(q, false)}
        />
      ) : (
        /* 空查询态：6 大场景分组 Tab + 卡片底部同类站点剧透 */
        <section aria-labelledby="similar-seeds-heading" className="space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 id="similar-seeds-heading" className="text-base sm:text-lg font-bold text-foreground">
                热门网站相似发现入口
              </h2>
              <p className="text-xs text-muted-foreground mt-0.5">
                按圈层场景一键切换，每张卡片直出同类站点预览与国内直连/开源标识
              </p>
            </div>
            {/* 6 大场景分组胶囊 */}
            <div
              role="tablist"
              aria-label="按行业场景筛选热门网站"
              data-testid="similar-scenario-tabs"
              className="flex flex-wrap items-center gap-1.5"
            >
              {SIMILAR_SCENARIO_TABS.map((tab) => {
                const active = activeScenario === tab.id
                const count = scenarioCounts[tab.id]
                if (tab.id !== 'featured' && count === 0) return null
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setActiveScenario(tab.id)}
                    className={cn(
                      'inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-xs font-medium transition-colors cursor-pointer',
                      active
                        ? 'border-primary bg-primary text-primary-foreground shadow-2xs'
                        : 'border-border/70 bg-card text-muted-foreground hover:border-primary/40 hover:text-foreground',
                    )}
                  >
                    <span>{tab.label}</span>
                    {count > 0 && <span className="font-mono text-[10px] opacity-80">{count}</span>}
                  </button>
                )
              })}
            </div>
          </div>

          {visibleSuggestions.length === 0 ? (
            // 种子站取数失败/为空时给明确空态，不留「有标题无卡片」的哑区
            // （桌面深测：热门入口无卡片且无任何说明）
            <p className="rounded-xl border border-dashed border-border/70 bg-card/50 p-4 text-sm text-muted-foreground">
              热门入口暂时取不到，可以直接在上方输入域名、站名或一句话需求查找相似网站。
            </p>
          ) : null}
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
            {visibleSuggestions.map((item) => {
              const targetLabel = item.displayTarget || formatDisplayTarget(item.url)
              const priceLabel = item.decision ? pricingTierLabel(item.decision.pricing) : null
              const alts = item.topAlternatives ?? []
              return (
                <div
                  key={item.id}
                  data-similar-seed-card={item.id}
                  className="group flex flex-col justify-between rounded-xl border border-border/75 bg-card/85 p-4 transition-all hover:border-primary/45 hover:shadow-sm"
                >
                  <button
                    type="button"
                    onClick={() => runLookup(targetLabel || item.title, true)}
                    className="flex items-start gap-3 text-left cursor-pointer w-full"
                  >
                    <div className="h-10 w-10 shrink-0 rounded-xl border border-border/60 bg-muted/50 p-1.5 flex items-center justify-center overflow-hidden">
                      <SiteFavicon
                        title={item.title}
                        url={item.url}
                        icon={item.iconKey ?? undefined}
                        className="h-full w-full object-contain rounded"
                      />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-bold text-foreground group-hover:text-primary transition-colors">
                          {item.title}
                        </span>
                        <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-primary shrink-0">
                          <span>查相似</span>
                          <ArrowRight className="h-3 w-3" />
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground font-mono">
                        <span className="inline-flex items-center gap-1 truncate max-w-[175px]">
                          <Globe className="h-3 w-3 shrink-0" aria-hidden />
                          <span className="truncate">{targetLabel}</span>
                        </span>
                        {item.categoryName && (
                          <span className="rounded bg-muted px-1.5 py-0.5 font-sans text-[10px]">
                            {item.categoryName}
                          </span>
                        )}
                      </div>
                      {/* 本土平替决策微标签 */}
                      {item.decision && (
                        <div className="flex flex-wrap items-center gap-1">
                          {item.decision.cnDirect && (
                            <span className="rounded-full bg-success/15 px-1.5 py-0.5 text-[10px] font-medium text-success-foreground">
                              国内直连
                            </span>
                          )}
                          {priceLabel && (
                            <span className="rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                              {priceLabel}
                            </span>
                          )}
                          {item.decision.noLogin && (
                            <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                              免登录
                            </span>
                          )}
                        </div>
                      )}
                      {item.description && (
                        <p className="text-xs text-muted-foreground line-clamp-2 leading-relaxed">
                          {item.description}
                        </p>
                      )}
                    </div>
                  </button>

                  {/* 卡片底部：同类站点微缩剧透条 + 独立 pSEO 报告页直达 */}
                  <div className="mt-3 flex items-center justify-between gap-2 border-t border-border/50 pt-2.5 text-[11px]">
                    {alts.length > 0 ? (
                      <button
                        type="button"
                        onClick={() => runLookup(targetLabel || item.title, true)}
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-muted-foreground hover:text-foreground cursor-pointer"
                      >
                        {/* tier 渲染：suggestions 恒 C「同类站点」；老中枢缺 claimLabel 降级同类、不升级为平替宣称 */}
                        <span className="shrink-0 font-semibold text-primary">{alts[0]?.claimLabel ?? '同类站点'}</span>
                        <span className="flex -space-x-1 shrink-0">
                          {alts.slice(0, 3).map((a) => (
                            <span
                              key={a.id}
                              className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-background bg-muted overflow-hidden"
                            >
                              <SiteFavicon
                                title={a.title}
                                url={a.url}
                                icon={a.iconKey ?? undefined}
                                className="h-3.5 w-3.5 object-contain"
                              />
                            </span>
                          ))}
                        </span>
                        <span className="truncate">
                          {alts.map((a) => {
                            const label = alternativeHealthLabel(a.healthGate)
                            return label && !a.healthGate?.usableClaim ? `${a.title}（${label}）` : a.title
                          }).join(' · ')}
                          {typeof item.similarCount === 'number' && item.similarCount > alts.length
                            ? ` 等 ${item.similarCount} 个`
                            : ''}
                        </span>
                      </button>
                    ) : (
                      <span className="text-muted-foreground">点击展开 5 维相似站排行榜</span>
                    )}
                    {!targetLabel.includes('/') && targetLabel.includes('.') && (
                      <Link
                        href={`/similar/${encodeURIComponent(targetLabel)}`}
                        title={`打开 ${item.title} 独立平替专题页`}
                        className="shrink-0 text-[10px] text-muted-foreground hover:text-primary hover:underline"
                      >
                        专题页
                      </Link>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </section>
      )}
    </div>
  )
}
