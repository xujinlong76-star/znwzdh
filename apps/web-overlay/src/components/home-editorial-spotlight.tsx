'use client'

/**
 * 首页编辑感首屏导览带（2026-12-21 · 同行优点 1-8 融合落地）：
 * - 搜索即主角：快捷搜索触发 + 一行可横滑热门词 chips（直达真实 /search?q=...）；
 * - 收藏 / 对比 / 最近访问回访入口（仅当 localStorage 存在真实最近访问时渲染）；
 * - 桌面端（md+）3 张紧凑「编辑精选」导览卡：全部来自当前真实首位分类高序在架站点，
 *   无假评分、无假热度、无广告混排、无快讯、全站 0px 直角；
 * - 双风格一致：editorial 暖新闻纸墨线+衬线；atelier 冷白纸+2.5px 钴蓝顶条+轻投影；
 * - 微动效克制且零布局跳动（固定高度骨架，尊重 prefers-reduced-motion）。
 */
import Link from 'next/link'
import { ArrowRight, Bookmark, Clock, GitCompareArrows, Search } from 'lucide-react'
import { SiteFavicon } from '@/components/site-favicon'
import { useFavoriteCount } from '@/hooks/useFavorites'
import { extractDisplayDomain, stripTemplateDescriptionTail } from '@/lib/site-card-text'
import { safeHref } from '@/lib/safe-url'
import type { RecentVisit } from '@/lib/offline-recent'
import type { NavigationSubItem } from '@/types/navigation'

const QUICK_SEARCH_CHIPS: readonly string[] = [
  'AI 编程',
  '智能体',
  '对话助手',
  '图像生成',
  '开源',
  '免费额度',
]

export interface HomeEditorialSpotlightProps {
  featuredSites: readonly NavigationSubItem[]
  recentVisits: readonly RecentVisit[]
  /** 仅用于展示精选来源分类名，例如「AI 工具」 */
  sourceLabel?: string
}

export function HomeEditorialSpotlight({
  featuredSites,
  recentVisits,
  sourceLabel = '精选推荐',
}: HomeEditorialSpotlightProps) {
  const picks = featuredSites.filter((s) => s && s.id && s.title && s.href && s.enabled !== false).slice(0, 4)
  const recents = recentVisits.filter((r) => r && r.id && r.title && r.href).slice(0, 3)
  const favCount = useFavoriteCount()
  const favLabel = favCount > 0 ? `收藏 (${favCount})` : '收藏'

  const focusGlobalSearch = () => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('navhub:focus-search'))
    }
  }

  return (
    <section
      aria-label="快捷搜索与精选导览"
      data-testid="home-editorial-spotlight"
      data-visual-role="panel"
      className="mb-2 border border-border bg-card px-2.5 py-2 sm:px-3 sm:py-2 rounded-none space-y-1.5"
    >
      {/* Row 1：大搜索触发 + 收藏/对比回访（390/768 同行不孤立）+ lg+ 同行热门词 chips */}
      <div className="flex flex-col gap-1.5 lg:flex-row lg:items-center lg:gap-2">
        <div className="flex items-center gap-1.5 lg:shrink-0">
          <button
            type="button"
            onClick={focusGlobalSearch}
            data-testid="hero-search-trigger"
            aria-label="唤起全站搜索、联想与多引擎找站"
            className="inline-flex h-11 lg:h-8 min-w-0 flex-1 lg:flex-none lg:w-56 items-center gap-2 rounded-none border border-border-strong bg-background px-2.5 text-left text-xs text-muted-foreground transition-colors hover:border-primary hover:text-foreground cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Search className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
            <span className="min-w-0 flex-1 truncate">搜工具、拼音或网址…</span>
            <kbd className="hidden lg:inline-flex items-center border border-border bg-secondary px-1 py-0 text-[10px] font-mono text-foreground">
              /
            </kbd>
          </button>
          <Link
            href="/favorites"
            className="inline-flex h-11 lg:hidden shrink-0 items-center gap-1 whitespace-nowrap rounded-none border border-border px-2.5 text-xs font-medium text-foreground transition-colors hover:border-primary hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Bookmark className="h-3 w-3 shrink-0" aria-hidden />
            <span>{favLabel}</span>
          </Link>
          <Link
            href="/compare"
            className="inline-flex h-11 lg:hidden shrink-0 items-center gap-1 whitespace-nowrap rounded-none border border-border px-2.5 text-xs font-medium text-foreground transition-colors hover:border-primary hover:text-primary"
          >
            <GitCompareArrows className="h-3 w-3 shrink-0" aria-hidden />
            <span>对比</span>
          </Link>
        </div>

        {/* 热门词 chips：单行横滑不占首屏高度（加强右侧渐隐遮罩） */}
        <div
          aria-label="热门搜索词"
          className="flex min-w-0 flex-1 flex-nowrap items-center gap-1.5 overflow-x-auto pr-6 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [mask-image:linear-gradient(to_right,#000_82%,transparent)] [-webkit-mask-image:linear-gradient(to_right,#000_82%,transparent)]"
        >
          {QUICK_SEARCH_CHIPS.map((term) => (
            <Link
              key={term}
              href={`/search?q=${encodeURIComponent(term)}`}
              className="inline-flex h-11 sm:h-7 shrink-0 items-center whitespace-nowrap rounded-none border border-border bg-secondary/70 px-2.5 text-xs font-medium text-foreground transition-colors hover:border-primary hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {term}
            </Link>
          ))}
        </div>

        {/* 桌面端收藏 / 对比 / 最近访问回访出口 */}
        <div className="hidden lg:flex shrink-0 items-center gap-1.5 text-xs">
          <Link
            href="/favorites"
            className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-none border border-border px-2.5 font-medium text-foreground transition-colors hover:border-primary hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Bookmark className="h-3 w-3 shrink-0" aria-hidden />
            <span>{favLabel}</span>
          </Link>
          <Link
            href="/compare"
            className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-none border border-border px-2.5 font-medium text-foreground transition-colors hover:border-primary hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <GitCompareArrows className="h-3 w-3 shrink-0" aria-hidden />
            <span>对比</span>
          </Link>
        </div>
      </div>

      {/* 真实最近访问回访带：仅在存在真实 localStorage 记录时渲染（390/768/1366/1920 全视口可达，绝不造假历史） */}
      {recents.length > 0 ? (
        <div
          data-testid="home-recent-visits"
          aria-label="最近访问回访"
          className="flex flex-nowrap items-center gap-1.5 overflow-x-auto pt-1 border-t border-border/50 text-xs [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-muted-foreground whitespace-nowrap">
            <Clock className="h-3 w-3 shrink-0" aria-hidden />
            <span>最近访问</span>
          </span>
          {recents.map((r) => (
            <Link
              key={r.id}
              href={`/site/${encodeURIComponent(r.id)}`}
              title={`最近访问：${r.title}`}
              className="inline-flex h-11 sm:h-7 max-w-[160px] shrink-0 items-center truncate rounded-none border border-border bg-background px-2 text-xs text-foreground transition-colors hover:border-primary hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {r.title}
            </Link>
          ))}
        </div>
      ) : null}

      {/* Row 2：桌面端跨子分类精选导览卡（3 列 / 1536+ 4 列与主网格对齐，去重不撞第 1 排） */}
      {picks.length > 0 ? (
        <div
          data-testid="home-curated-shelf"
          className="hidden md:grid md:grid-cols-3 min-[1536px]:grid-cols-4 gap-2 pt-1.5 border-t border-border/60"
        >
          {picks.map((site, idx) => {
            const domain = extractDisplayDomain(site.href)
            const desc = stripTemplateDescriptionTail(site.description) || domain || sourceLabel
            const href = safeHref(`/site/${encodeURIComponent(site.id)}`)
            return (
              <Link
                key={site.id}
                href={href}
                data-visual-role="spotlight-card"
                className={
                  idx === 3
                    ? 'group hidden min-[1536px]:flex h-[56px] min-w-0 items-center gap-2.5 rounded-none border border-border bg-background px-2.5 transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
                    : 'group flex h-[56px] min-w-0 items-center gap-2.5 rounded-none border border-border bg-background px-2.5 transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
                }
              >
                <span
                  data-site-icon-frame=""
                  className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-none border border-border/60 bg-muted/40"
                >
                  <SiteFavicon
                    title={site.title}
                    url={site.href}
                    icon={site.icon}
                    useDefaultIcon={site.useDefaultIcon}
                    className="h-6 w-6 rounded-none object-contain"
                  />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-1.5">
                    <span className="truncate text-sm font-semibold text-foreground group-hover:text-link">
                      {site.title}
                    </span>
                    <ArrowRight className="h-3 w-3 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-primary" aria-hidden />
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {desc}
                  </span>
                </span>
              </Link>
            )
          })}
        </div>
      ) : null}
    </section>
  )
}
