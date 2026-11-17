'use client'

/**
 * 插件市场首页的客户端岛（hero + 筛选 + 插件卡片网格 + 弹窗）。
 *
 * 为什么拆（Batch E，2026-10-21）：插件卡片的 `/marketplace/{slug}` 内链
 * 必须进 **SSR HTML**。改版前整页是客户端组件、useEffect 取数，link-graph
 * 实测 64 个插件详情页 100% 孤岛。现在服务端 page 取数经 props 下发，
 * 首帧渲染即 SSR（与 tags / collections 家族同构）。
 *
 * 三种插件形态（全部为声明式 JSON，经 @navhub/core 契约校验，零任意代码执行）：
 *   - site-pack        网站包：站点 + 分类 + 标签
 *   - workspace-preset 工作台预设：Bento 看板与模块组合
 *   - theme            主题：强调色 + 设计 token
 *
 * 数据统一走 /api/hub BFF（见 lib/navhub-api.ts），中枢不可用时降级提示 + 重试。
 * 卡片与安装确认弹窗复用 components/plugins/**（与详情页同一套交互）：
 * 列表页不挂载工作台状态机，workspace-preset 确认后暂存，由 /custom 画布消费。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { HubDegradedNotice } from '@/components/hub-degraded-notice'
import { describeDegrade, type DegradeNotice } from '@/lib/degrade'
import { fetchPlugins, type HubPluginFacets, type HubPluginItem } from '@/lib/navhub-api'
import { getIdentity } from '@/lib/identity'
import { PluginCard } from '@/components/plugins/plugin-card'
import dynamic from 'next/dynamic'

const PluginInstallModal = dynamic(
  () => import('@/components/plugins/plugin-install-modal').then((m) => m.PluginInstallModal),
  { ssr: false }
)
const PluginTapsModal = dynamic(
  () => import('@/components/plugins/plugin-taps-modal').then((m) => m.PluginTapsModal),
  { ssr: false }
)
const AiPluginStudioModal = dynamic(
  () => import('@/components/plugins/ai-plugin-studio-modal').then((m) => m.AiPluginStudioModal),
  { ssr: false }
)
import { stageWorkspacePreset } from '@/lib/plugins/preset-staging'
import {
  DEFAULT_MARKETPLACE_SORT,
  buildMarketplaceQuery,
  leaderboardRanks,
  leaderboardTieNote,
  parseMarketplaceFilters,
  type MarketplaceSort,
} from '@/lib/plugins/marketplace-filters'
import {
  ArrowLeft,
  Crown,
  Flame,
  Loader2,
  PackageCheck,
  Radio,
  Search,
  Sparkles,
  Star,
  Store,
  TrendingUp,
  Upload,
  UserRound,
  X,
} from 'lucide-react'

const PAGE_SIZE = 24

const TOPIC_COLLECTIONS = [
  { id: 'all', title: '全部插件', icon: '🌐' },
  { id: 'trending', title: '🔥 飙升榜', sort: 'trending' },
  { id: 'geek', title: '🚀 极客全栈装备', q: '武器库' },
  { id: 'search', title: '🔍 快捷直达引擎', kind: 'search-pack' },
  { id: 'devops', title: '📊 生产力工作台', kind: 'workspace-preset' },
  { id: 'theme', title: '🎨 赛博与暗黑美学', kind: 'theme' },
  { id: 'bundle', title: '🧩 精选组合包', kind: 'bundle' },
] as const

export function resolveActiveTopicId(kind: string, q: string, sort: MarketplaceSort): string {
  if (q) {
    const qTopic = TOPIC_COLLECTIONS.find((t) => 'q' in t && t.q === q)
    if (qTopic && (!('kind' in qTopic) || qTopic.kind === kind)) {
      return qTopic.id
    }
    return ''
  }

  if (kind) {
    const kindTopic = TOPIC_COLLECTIONS.find((t) => 'kind' in t && t.kind === kind && !('q' in t))
    if (kindTopic) {
      return kindTopic.id
    }
    return ''
  }

  if (sort === 'trending') {
    return 'trending'
  }

  return 'all'
}

const KIND_LABELS: Record<string, string> = {
  'site-pack': '网站包',
  'workspace-preset': '工作台预设',
  theme: '主题',
  'search-pack': '搜索引擎包',
  bundle: '组合包',
}

export interface PluginMarketBoardProps {
  /** 服务端取的默认视图主列表；null = 服务端没取到，挂载后由既有 effect 客户端取数 */
  initialItems: HubPluginItem[] | null
  initialTotal: number
  /** 全市场高频标签与类型统计（由服务端 facets=1 预取） */
  initialFacets?: HubPluginFacets | null
  /** 无筛选时的精选与三榜（服务端预取；null = 未取） */
  initialFeatured: HubPluginItem[] | null
  initialRankings: {
    popular: HubPluginItem[]
    rating: HubPluginItem[]
    fresh: HubPluginItem[]
  } | null
}

export function PluginMarketBoard({
  initialItems,
  initialTotal,
  initialFacets = null,
  initialFeatured,
  initialRankings,
}: PluginMarketBoardProps) {
  const identity = useMemo(() => getIdentity(), [])
  const [items, setItems] = useState<HubPluginItem[]>(initialItems ?? [])
  const [total, setTotal] = useState(initialTotal)
  const [facets, setFacets] = useState<HubPluginFacets | null>(initialFacets)
  // 服务端给了数据就不进骨架屏（SSR 直出卡片）；没给才 loading
  const [loading, setLoading] = useState(initialItems === null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [notice, setNotice] = useState<DegradeNotice | null>(null)
  const [kind, setKind] = useState('')
  const [sort, setSort] = useState<MarketplaceSort>(DEFAULT_MARKETPLACE_SORT)
  const [qInput, setQInput] = useState('')
  // 两份查询串：qInput 跟着输入法即时走，q 是 150ms 防抖后的生效值。
  // 声明顺序很关键——activeTopicId 会立刻读 q，把 q 放到后面就是 TDZ
  // （ReferenceError: Cannot access 'q' before initialization，整页被 error boundary 接走）。
  const [q, setQ] = useState('')
  const [tag, setTag] = useState('')
  const [starredOnly, setStarredOnly] = useState(false)
  const [installedOnly, setInstalledOnly] = useState(false)

  useEffect(() => {
    const timer = setTimeout(() => {
      setQ(qInput.trim())
    }, 150)
    return () => clearTimeout(timer)
  }, [qInput])

  const activeTopicId = useMemo(() => resolveActiveTopicId(kind, q, sort), [kind, q, sort])

  const [filtersReady, setFiltersReady] = useState(false)
  const [reloadToken, setReloadToken] = useState(0)
  const [installTarget, setInstallTarget] = useState<HubPluginItem | null>(null)
  const [installMode, setInstallMode] = useState<'install' | 'uninstall' | 'upgrade'>('install')

  const handleOpenInstallModal = useCallback(
    (plugin: HubPluginItem, mode: 'install' | 'uninstall' | 'upgrade' = 'install') => {
      setInstallTarget(plugin)
      setInstallMode(mode)
    },
    [],
  )
  const [tapsModalOpen, setTapsModalOpen] = useState(false)
  const [studioOpen, setStudioOpen] = useState(false)
  const [featured, setFeatured] = useState<HubPluginItem[]>(initialFeatured ?? [])
  const [rankings, setRankings] = useState<{
    popular: HubPluginItem[]
    rating: HubPluginItem[]
    fresh: HubPluginItem[]
  }>(initialRankings ?? { popular: [], rating: [], fresh: [] })

  // 统一搜索会深链到 /marketplace?q=...，首次进入必须先从地址栏恢复筛选；
  // 监听 popstate 让浏览器前进/后退也能回到同一组条件。
  useEffect(() => {
    const syncFromUrl = () => {
      const parsed = parseMarketplaceFilters(window.location.search)
      setKind(parsed.kind)
      setQ(parsed.q)
      setQInput(parsed.q)
      setSort(parsed.sort)
      setTag(parsed.tag ?? '')
      setStarredOnly(Boolean(parsed.starred))
      setInstalledOnly(Boolean(parsed.installed))
    }
    syncFromUrl()
    setFiltersReady(true)
    window.addEventListener('popstate', syncFromUrl)
    return () => window.removeEventListener('popstate', syncFromUrl)
  }, [])

  // 筛选变化只改写地址栏（replaceState），避免每次输入都触发一次服务端导航；
  // 刷新/复制链接后仍能还原条件。默认排序不落参数，保持 /marketplace 干净。
  useEffect(() => {
    if (!filtersReady) return
    const next =
      window.location.pathname +
      buildMarketplaceQuery({
        kind,
        q,
        tag,
        starred: starredOnly,
        installed: installedOnly,
        sort,
      }) +
      window.location.hash
    const current = window.location.pathname + window.location.search + window.location.hash
    if (next !== current) {
      window.history.replaceState(window.history.state, '', next)
    }
  }, [filtersReady, kind, q, tag, starredOnly, installedOnly, sort])

  const load = useCallback(
    async (offset: number, append: boolean, silent = false) => {
      if (!silent) {
        if (append) setLoadingMore(true)
        else setLoading(true)
        if (!append) setNotice(null)
      }
      let failed = false
      const onDegraded = (error: unknown) => {
        failed = true
        if (!silent) setNotice(describeDegrade(error, '插件市场'))
      }
      const activeLimit =
        silent && !append && !kind && !q && !tag && !starredOnly && !installedOnly && initialItems && initialItems.length > PAGE_SIZE
          ? Math.min(100, initialItems.length)
          : PAGE_SIZE
      const res = await fetchPlugins(
        {
          kind: kind || undefined,
          q: q || undefined,
          tag: tag || undefined,
          starred: starredOnly || undefined,
          installed: installedOnly || undefined,
          slim: true,
          facets: !facets,
          sort,
          limit: activeLimit,
          offset,
        },
        onDegraded,
      )
      // 追加页失败时 res 是降级兜底，不覆盖已有数据；失败保持原样让用户重试。
      if (!(append && failed) && !(silent && failed)) {
        setItems((prev) => (append ? [...prev, ...res.items] : res.items))
        setTotal(res.total)
        if (res.facets) setFacets(res.facets)
        if (silent && !append) {
          const flagsBySlug = new Map(res.items.map((p) => [p.slug, p]))
          setFeatured((prev) =>
            prev.map((f) => {
              const latest = flagsBySlug.get(f.slug)
              return latest ? { ...f, installed: latest.installed, installedVersion: latest.installedVersion, starred: latest.starred } : f
            }),
          )
        }
      }
      if (!silent) {
        if (append) setLoadingMore(false)
        else setLoading(false)
      }
    },
    [kind, q, tag, starredOnly, installedOnly, sort, facets, initialItems],
  )

  // 首帧用服务端数据，但 SSR 拿不到浏览器的匿名身份：挂载后静默重取一次
  // （带身份），只补已装/星标态，不动 loading、不闪骨架——否则刷新后装过
  // 的插件又显示「安装」。无服务端数据时走正常加载（骨架 + 失败提示）。
  // 筛选/排序/搜索变化会改 load 身份触发重取，reloadToken 同理。
  const skipFirstLoad = useRef(initialItems !== null)

  useEffect(() => {
    if (!filtersReady) return
    if (skipFirstLoad.current) {
      skipFirstLoad.current = false
      void load(0, false, true)
      return
    }
    void load(0, false)
  }, [load, filtersReady, reloadToken])

  const reload = useCallback(() => setReloadToken((n) => n + 1), [])

  const resetFilters = useCallback(() => {
    setKind('')
    setQ('')
    setQInput('')
    setTag('')
    setStarredOnly(false)
    setInstalledOnly(false)
    setSort(DEFAULT_MARKETPLACE_SORT)
  }, [])

  const clearSearch = useCallback(() => {
    setQ('')
    setQInput('')
  }, [])

  const patchItem = useCallback((updated: HubPluginItem) => {
    setItems((prev) => prev.map((p) => (p.slug === updated.slug ? { ...p, ...updated } : p)))
    setFeatured((prev) => prev.map((p) => (p.slug === updated.slug ? { ...p, ...updated } : p)))
  }, [])

  const hasFilter = Boolean(q || kind || tag || starredOnly || installedOnly)

  // 精选与三榜只在无筛选且确实需要刷新（SSR 未给出或手动 reloadToken 变化）时请求，消除冗余首屏请求风暴
  useEffect(() => {
    if (!filtersReady || hasFilter) return
    if (reloadToken === 0 && initialFeatured !== null && initialRankings !== null) return
    let cancelled = false
    void Promise.all([
      fetchPlugins({ featured: true, sort: 'featured', slim: true, limit: 6 }),
      fetchPlugins({ sort: 'popular', slim: true, limit: 5 }),
      fetchPlugins({ sort: 'rating', slim: true, limit: 5 }),
      fetchPlugins({ sort: 'new', slim: true, limit: 5 }),
    ]).then(([f, popular, rating, fresh]) => {
      if (cancelled) return
      setFeatured(f.items)
      setRankings({ popular: popular.items, rating: rating.items, fresh: fresh.items })
    })
    return () => {
      cancelled = true
    }
  }, [filtersReady, hasFilter, reloadToken, initialFeatured, initialRankings])

  function cleanLeaderboardTitle(name: string): string {
    const match = name.match(/^([^\(（]+)[\(（]/)
    if (match && match[1].trim().length >= 4) {
      return match[1].trim()
    }
    return name
  }

  const rankingGroups = [
    {
      key: 'popular' as const,
      title: '安装榜',
      icon: TrendingUp,
      metric: (p: HubPluginItem) => {
        if (p.installCount > 0) return `${p.installCount} 次安装`
        const s = p.summary
        if (s?.siteCount) return `${s.siteCount} 个站点`
        if (s?.engineCount) return `${s.engineCount} 个直达引擎`
        if (s?.themeTokenCount) return `${s.themeTokenCount} 项视觉变量`
        if (s?.bundleItemCount) return `${s.bundleItemCount} 件组合套装`
        if (s?.widgetCount) return `${s.widgetCount} 个工作台组件`
        return `v${p.version}`
      },
    },
    {
      key: 'rating' as const,
      title: '口碑榜',
      icon: Star,
      // 口碑只认评价与星标：安全分是另一维度的体检结论，不能借来当口碑；
      // 无评价、无星标时写「暂无评价」，不拿版本号凑数。
      metric: (p: HubPluginItem) => {
        if ((p.reviewCount ?? 0) > 0) {
          return `${(p.ratingAvg ?? 0).toFixed(1)} ★ · ${p.reviewCount} 评`
        }
        if (p.starCount > 0) return `${p.starCount} 星标`
        return '暂无评价'
      },
    },
    {
      key: 'fresh' as const,
      title: '新作榜',
      icon: Sparkles,
      metric: (p: HubPluginItem) =>
        `${p.publishedAt ? new Date(p.publishedAt).toLocaleDateString('zh-CN') : '最新发布'} · v${p.version}`,
    },
  ]

  const topTags = useMemo(() => {
    if (facets?.topTags && facets.topTags.length > 0) {
      return facets.topTags.slice(0, 12)
    }
    const counts = new Map<string, number>()
    for (const p of items) {
      for (const raw of p.tags ?? []) {
        const clean = raw.trim()
        if (!clean) continue
        counts.set(clean, (counts.get(clean) ?? 0) + 1)
      }
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 12)
      .map(([tagName, count]) => ({ tag: tagName, count }))
  }, [facets, items])

  const handleToggleTag = useCallback((nextTag: string) => {
    setTag((prev) => (prev.toLowerCase() === nextTag.toLowerCase() ? '' : nextTag))
  }, [])

  const handleTopicClick = (topic: typeof TOPIC_COLLECTIONS[number]) => {
    setTag('')
    setStarredOnly(false)
    setInstalledOnly(false)
    if (topic.id === 'all') {
      setKind('')
      setQ('')
      setQInput('')
      setSort('popular')
    } else if (topic.id === 'trending') {
      setKind('')
      setQ('')
      setQInput('')
      setSort('trending')
    } else {
      if ('kind' in topic && topic.kind) setKind(topic.kind)
      else setKind('')
      if ('q' in topic && topic.q) {
        setQ(topic.q)
        setQInput(topic.q)
      } else {
        setQ('')
        setQInput('')
      }
      setSort('sort' in topic && typeof topic.sort === 'string' ? (topic.sort as MarketplaceSort) : DEFAULT_MARKETPLACE_SORT)
    }
  }

  return (
    <>
      {/* 外层 Container/div/Breadcrumbs/Footer 由服务端壳提供（page.tsx）；
          本岛只产出内容流（hero/筛选/网格/弹窗），保持 space-y 兄弟节奏 */}
        {/* 顶部展板 */}
        <div className="relative overflow-hidden rounded-2xl border border-border/70 glass-surface market-hero p-4 sm:p-7 shadow-xs">
          {/* 装饰层：纯视觉，不拦截交互 */}
          <div aria-hidden className="pointer-events-none absolute -right-16 -top-24 h-64 w-64 rounded-full bg-primary/10 blur-3xl" />
          <div aria-hidden className="pointer-events-none absolute -left-24 top-24 h-48 w-48 rounded-full bg-sky-400/10 blur-3xl" />
          <Store aria-hidden className="pointer-events-none absolute right-5 top-5 hidden h-16 w-16 text-border/70 sm:block" strokeWidth={1} />
          <div className="flex items-center gap-2 mb-3">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors px-2.5 py-1 rounded-md bg-background/60 hover:bg-background border border-border/60"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>返回首页</span>
            </Link>
            <span className="text-border">/</span>
            <span className="text-xs text-primary font-medium flex items-center gap-1">
              <Store className="w-3.5 h-3.5" />
              插件市场
            </span>
          </div>
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5">
            <div className="min-w-0 flex-1 max-w-3xl">
              <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-foreground">
                插件市场
              </h1>
              <p className="text-xs sm:text-sm text-muted-foreground mt-1.5 leading-relaxed">
                与社区互换收藏的网址包、工作台布局、主题与搜索引擎包。全部插件都是可读可审计的声明式 JSON，
                不含任何可执行代码；安装前可先看清单预览。
              </p>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 shrink-0">
              <Button asChild size="sm" variant="outline" className="h-8 gap-1.5 text-xs justify-center">
                <Link href="/marketplace/installed">
                  <PackageCheck className="w-3.5 h-3.5 text-primary" />
                  <span>已安装管家</span>
                </Link>
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setTapsModalOpen(true)}
                className="h-8 gap-1.5 text-xs justify-center border-indigo-500/30 text-indigo-700 dark:text-indigo-400 hover:bg-indigo-500/10"
              >
                <Radio className="w-3.5 h-3.5" />
                <span>Taps 订阅源</span>
              </Button>
              <Button asChild size="sm" variant="outline" className="h-8 gap-1.5 text-xs justify-center">
                <Link href="/marketplace/import">
                  <Upload className="w-3.5 h-3.5" />
                  <span>导入插件文件</span>
                </Link>
              </Button>
              <Button asChild size="sm" variant="outline" className="h-8 gap-1.5 text-xs justify-center">
                <Link href="/marketplace/mine">
                  <UserRound className="w-3.5 h-3.5" />
                  <span>作者中心</span>
                </Link>
              </Button>
              <Button
                size="sm"
                onClick={() => setStudioOpen(true)}
                className="h-8 gap-1.5 text-xs justify-center bg-gradient-to-r from-primary to-violet-600 hover:from-primary/90 hover:to-violet-700 text-primary-foreground font-medium shadow-xs"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>✨ AI 生成插件</span>
              </Button>
              <Button asChild size="sm" variant="outline" className="h-8 gap-1.5 text-xs justify-center border-primary/40 hover:bg-primary/5 text-primary font-medium">
                <Link href="/marketplace/publish">
                  <span>发布插件</span>
                </Link>
              </Button>
            </div>
          </div>

          {/* 精选专题集胶囊 */}
          <div className="mt-5 pt-4 border-t border-border/50 flex flex-wrap items-center gap-1.5 sm:gap-2">
            <span className="text-xs text-muted-foreground flex items-center gap-1 mr-1">
              <Flame className="w-3 h-3 text-amber-500" />
              精选专题：
            </span>
            {TOPIC_COLLECTIONS.map((topic) => {
              const isTopicActive = activeTopicId === topic.id
              return (
                <button
                  key={topic.id}
                  type="button"
                  aria-pressed={isTopicActive}
                  onClick={() => handleTopicClick(topic)}
                  className={`px-2.5 py-1 rounded-full text-xs transition-all ${
                    isTopicActive
                      ? 'bg-primary text-primary-foreground font-semibold shadow-xs ring-2 ring-primary/20'
                      : 'bg-background/70 hover:bg-background text-muted-foreground hover:text-foreground border border-border/60 hover:border-border hover:-translate-y-px'
                  }`}
                >
                  {topic.title}
                </button>
              )
            })}
          </div>
        </div>

        {/* 筛选栏 */}
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border/60 bg-card/40 p-2 backdrop-blur-xs">
          <select
            aria-label="按类型筛选"
            className="h-8 rounded-md border border-border-strong bg-background px-2 text-base sm:text-sm"
            value={kind}
            onChange={(e) => setKind(e.target.value)}
          >
            <option value="">
              全部类型{facets?.totalPublished ? ` (${facets.totalPublished})` : ''}
            </option>
            <option value="site-pack">
              网站包{facets?.byKind?.['site-pack'] ? ` (${facets.byKind['site-pack']})` : ''}
            </option>
            <option value="workspace-preset">
              工作台预设{facets?.byKind?.['workspace-preset'] ? ` (${facets.byKind['workspace-preset']})` : ''}
            </option>
            <option value="theme">
              主题{facets?.byKind?.['theme'] ? ` (${facets.byKind['theme']})` : ''}
            </option>
            <option value="search-pack">
              搜索引擎包{facets?.byKind?.['search-pack'] ? ` (${facets.byKind['search-pack']})` : ''}
            </option>
            <option value="bundle">
              组合包{facets?.byKind?.['bundle'] ? ` (${facets.byKind['bundle']})` : ''}
            </option>
          </select>
          <select
            aria-label="排序方式"
            className="h-8 rounded-md border border-border-strong bg-background px-2 text-base sm:text-sm"
            value={sort}
            onChange={(e) => setSort(e.target.value as MarketplaceSort)}
          >
            <option value="trending">🔥 7天飙升榜</option>
            <option value="new">最新发布</option>
            <option value="popular">安装最多</option>
            <option value="stars">星标最多</option>
            <option value="rating">评分最高</option>
            <option value="updated">最近更新</option>
          </select>
          <button
            type="button"
            aria-pressed={starredOnly}
            onClick={() => setStarredOnly((v) => !v)}
            className={`inline-flex items-center gap-1 h-8 px-2.5 rounded-md border text-xs transition-colors ${
              starredOnly
                ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40 font-medium'
                : 'border-border-strong bg-background text-muted-foreground hover:text-foreground'
            }`}
          >
            <Star className={`w-3.5 h-3.5 ${starredOnly ? 'fill-amber-400 text-amber-500' : ''}`} />
            已星标
          </button>
          <button
            type="button"
            aria-pressed={installedOnly}
            onClick={() => setInstalledOnly((v) => !v)}
            className={`inline-flex items-center gap-1 h-8 px-2.5 rounded-md border text-xs transition-colors ${
              installedOnly
                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/40 font-medium'
                : 'border-border-strong bg-background text-muted-foreground hover:text-foreground'
            }`}
          >
            <PackageCheck className="w-3.5 h-3.5" />
            已安装
          </button>
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input
              type="text"
              name="q"
              aria-label="搜索插件"
              value={qInput}
              onChange={(e) => setQInput(e.target.value)}
              // 去掉显式「搜索」按钮后，回车必须能立刻提交：直接跳过 150ms 防抖，
              // 与键盘/读屏用户按下「搜索」的语义等价（enterKeyHint 已声明 search）。
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  setQ(qInput.trim())
                }
              }}
              placeholder="搜索名称、描述、!前缀、#标签…"
              enterKeyHint="search"
              className="h-8 w-full rounded-md border border-border-strong bg-background pl-8 pr-7 text-base sm:text-sm transition-colors focus:border-primary"
            />
            {qInput && (
              <button
                type="button"
                aria-label="清除输入"
                onClick={() => {
                  setQInput('')
                  setQ('')
                }}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          {total > 0 && !loading && (
            <span className="text-xs text-muted-foreground ml-auto" role="status" aria-live="polite">
              共 {total} 个插件
            </span>
          )}
        </div>

        {/* 动态热门标签云 (服务端 Tag Facets) */}
        {topTags.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs -mt-2">
            <span className="text-[11px] text-muted-foreground flex items-center gap-1 mr-1">
              <Sparkles className="w-3 h-3 text-primary" />
              热门标签:
            </span>
            {topTags.map((entry) => {
              const isSelected = Boolean(tag && tag.toLowerCase() === entry.tag.toLowerCase())
              return (
                <button
                  key={entry.tag}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => handleToggleTag(entry.tag)}
                  className={`px-2 py-0.5 rounded-md text-[11px] transition-all ${
                    isSelected
                      ? 'bg-primary/20 text-primary font-semibold border border-primary/40'
                      : 'bg-muted/50 hover:bg-muted text-muted-foreground hover:text-foreground border border-border/40'
                  }`}
                >
                  #{entry.tag}
                  <span className="ml-1 opacity-65 tabular-nums">{entry.count}</span>
                </button>
              )
            })}
          </div>
        )}

        {/* 当前筛选条件：与地址栏同步，便于一键清除和分享 */}
        {hasFilter && (
          <div className="flex flex-wrap items-center gap-2 text-xs -mt-2">
            <span className="text-muted-foreground">当前筛选：</span>
            {q && (
              <button
                type="button"
                onClick={clearSearch}
                className="inline-flex items-center gap-1 rounded-full border border-primary/25 bg-primary/5 px-2.5 py-1 text-primary hover:bg-primary/10 transition-colors"
                aria-label={`移除搜索条件 ${q}`}
              >
                搜索“{q}”
                <X className="w-3 h-3" />
              </button>
            )}
            {tag && (
              <button
                type="button"
                onClick={() => setTag('')}
                className="inline-flex items-center gap-1 rounded-full border border-primary/25 bg-primary/5 px-2.5 py-1 text-primary hover:bg-primary/10 transition-colors"
                aria-label={`移除标签筛选 ${tag}`}
              >
                标签：#{tag}
                <X className="w-3 h-3" />
              </button>
            )}
            {kind && (
              <button
                type="button"
                onClick={() => setKind('')}
                className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-background/70 px-2.5 py-1 text-muted-foreground hover:text-foreground hover:bg-background transition-colors"
                aria-label={`移除类型筛选 ${KIND_LABELS[kind] ?? kind}`}
              >
                类型：{KIND_LABELS[kind] ?? kind}
                <X className="w-3 h-3" />
              </button>
            )}
            {starredOnly && (
              <button
                type="button"
                onClick={() => setStarredOnly(false)}
                className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-amber-700 dark:text-amber-300"
              >
                仅已星标
                <X className="w-3 h-3" />
              </button>
            )}
            {installedOnly && (
              <button
                type="button"
                onClick={() => setInstalledOnly(false)}
                className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-emerald-700 dark:text-emerald-300"
              >
                仅已安装
                <X className="w-3 h-3" />
              </button>
            )}
            <button
              type="button"
              onClick={resetFilters}
              className="text-muted-foreground hover:text-foreground underline underline-offset-2"
            >
              清空全部
            </button>
          </div>
        )}

        {notice && <HubDegradedNotice notice={notice} onRetry={reload} subject="插件市场" />}

        {!hasFilter && featured.length > 0 && (
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-sm font-semibold flex items-center gap-1.5">
                <Crown className="w-4 h-4 text-amber-500" />
                编辑精选
              </h2>
              <span className="text-[11px] text-muted-foreground">人工挑选的社区代表作</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {featured.slice(0, 6).map((p) => (
                <PluginCard
                  key={`featured-${p.id}`}
                  plugin={p}
                  identity={identity}
                  onStatusChange={patchItem}
                  onOpenInstallModal={handleOpenInstallModal}
                  onTagClick={handleToggleTag}
                  activeTag={tag}
                />
              ))}
            </div>
          </section>
        )}

        {!hasFilter && (rankings.popular.length > 0 || rankings.rating.length > 0 || rankings.fresh.length > 0) && (
          <section className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {rankingGroups.map((group) => {
              const rows = rankings[group.key]
              // 并列名次（1224 制）+ 并列注明：排序键全相等时这份顺序只是发布时间兜底，
              // 不能写成 1..5 的严格名次；有并列才挂注，无并列不打扰。
              const ranks = leaderboardRanks(group.key, rows)
              const tieNote = leaderboardTieNote(group.key, rows)
              const Icon = group.icon
              return (
                <div key={group.key} className="rounded-xl border border-border/70 bg-card/60 p-4 space-y-2.5 transition-colors hover:border-border hover:bg-card">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                    <Icon className="w-3.5 h-3.5 text-primary" />
                    {group.title}
                  </div>
                  {tieNote && (
                    <p className="text-[10px] text-muted-foreground" data-testid={`leaderboard-tie-note-${group.key}`} role="status">
                      {tieNote}
                    </p>
                  )}
                  {rows.length === 0 ? (
                    <p className="text-[11px] text-muted-foreground py-2">暂无数据</p>
                  ) : (
                    <ol className="space-y-1.5">
                      {rows.map((p, index) => (
                        <li key={`${group.key}-${p.id}`}>
                          <Link
                            href={`/marketplace/${encodeURIComponent(p.slug)}`}
                            title={p.name}
                            className="flex items-center gap-2 rounded-md px-1.5 py-1 -mx-1.5 hover:bg-muted/60 transition-colors"
                          >
                            <span className={`w-4 text-[11px] tabular-nums font-bold ${ranks[index] === 1 ? 'text-amber-500' : ranks[index] === 2 ? 'text-slate-400' : ranks[index] === 3 ? 'text-orange-600/80' : 'text-muted-foreground'}`}>{ranks[index]}</span>
                            <span className="text-xs font-medium truncate flex-1">{cleanLeaderboardTitle(p.name)}</span>
                            <span className="text-[10px] text-muted-foreground shrink-0">{group.metric(p)}</span>
                          </Link>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              )
            })}
          </section>
        )}

        {/* 列表 */}
        {loading ? (
          <div aria-live="polite" aria-label="正在加载插件市场" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 min-[1536px]:grid-cols-4! gap-4">
            {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
              <div key={i} className="rounded-2xl border border-border/70 bg-card/50 p-5 animate-pulse space-y-3">
                <div className="flex items-center gap-2">
                  <div className="h-7 w-7 rounded-lg bg-muted" />
                  <div className="h-3.5 w-16 rounded bg-muted" />
                  <div className="h-3.5 w-10 rounded bg-muted" />
                </div>
                <div className="h-4 w-2/3 rounded bg-muted" />
                <div className="space-y-1.5">
                  <div className="h-3 w-full rounded bg-muted" />
                  <div className="h-3 w-4/5 rounded bg-muted" />
                </div>
                <div className="flex items-center justify-between pt-3 border-t border-border/50">
                  <div className="h-6 w-14 rounded bg-muted" />
                  <div className="h-6 w-16 rounded bg-muted" />
                </div>
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="py-14 text-center border border-dashed border-border/70 rounded-2xl space-y-3">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl border border-border/60 bg-muted/50 shadow-xs">
              <Store className="w-7 h-7 text-muted-foreground" />
            </div>
            <p className="text-sm text-muted-foreground">
              {hasFilter
                ? '没有匹配的插件，换个筛选条件试试'
                : '市场还空着——发布第一个插件，分享你的网址收藏或工作台布局'}
            </p>
            <div className="flex items-center justify-center gap-2">
              <Button asChild size="sm" variant="outline" className="gap-1.5">
                <Link href="/marketplace/import">
                  <Upload className="w-3.5 h-3.5" />
                  导入文件
                </Link>
              </Button>
              <Button asChild size="sm" className="gap-1.5">
                <Link href="/marketplace/publish">发布插件</Link>
              </Button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 min-[1536px]:grid-cols-4! gap-4">
            {items.map((p) => (
              <PluginCard
                key={p.id}
                plugin={p}
                identity={identity}
                onStatusChange={patchItem}
                onOpenInstallModal={handleOpenInstallModal}
                onTagClick={handleToggleTag}
                activeTag={tag}
              />
            ))}
          </div>
        )}

        {items.length < total && (
          <div className="text-center">
            <Button
              variant="outline"
              disabled={loadingMore}
              onClick={() => void load(items.length, true)}
              className="gap-1.5"
            >
              {loadingMore && <Loader2 className="w-4 h-4 animate-spin" />}
              加载更多（{items.length}/{total}）
            </Button>
          </div>
        )}

        {/* 安装确认弹窗：卡片快捷安装统一走这里（预演范围 + 客户端消费 payload） */}
        <PluginInstallModal
          plugin={installTarget}
          mode={installMode}
          identity={identity}
          open={Boolean(installTarget)}
          onOpenChange={(next) => {
            if (!next) {
              setInstallTarget(null)
              setInstallMode('install')
            }
          }}
          onSuccess={reload}
          onApplyPreset={(preset, mode) => {
            // 列表页不挂载工作台状态机：暂存并由 /custom 画布消费（携带用户选择的模式）
            if (installTarget) {
              stageWorkspacePreset(installTarget.slug, installTarget.name, preset, mode)
            }
          }}
        />

        {/* 远程插件市场 Taps 订阅中心 */}
        <PluginTapsModal
          open={tapsModalOpen}
          onOpenChange={setTapsModalOpen}
          onSynced={reload}
        />

        {/* AI 智能插件工坊 */}
        <AiPluginStudioModal
          open={studioOpen}
          onOpenChange={setStudioOpen}
          onPublished={reload}
        />
    </>
  )
}
