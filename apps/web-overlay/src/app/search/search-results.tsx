import Link from 'next/link'
import { AlertTriangle, ArrowRight, ExternalLink, Search, Sparkles, MonitorPlay, Globe, Store } from 'lucide-react'
import { Container } from '@/components/ui/container'
import { Footer } from '@/components/footer'
import { SiteFavicon } from '@/components/site-favicon'
import { SiteOutboundLink } from '@/components/site-outbound-link'
import { isSafeHttpUrl, safeHref } from '@/lib/safe-url'
import { buildZeroResultEngines, classifyTaskIntent } from '@/lib/zero-result-engines'
import {
  SEARCH_QUERY_MAX_LENGTH,
  describeSelectedFacets,
  inferredConditionLabels,
  relaxedPricingNotice,
  searchHref,
  searchMaxPage,
  searchPageWindow,
} from '@/lib/search-page'
import { removeFacetValue } from '@/lib/facet-editing'
import type { HubPluginSearchResponse } from '@/lib/navhub-api/plugins';
import type { HubSearchHit, HubSearchResult, HubSite } from '@/lib/navhub-api/types';
import { pluginDetailHref } from '@/lib/plugins/detail-href'
import { Fragment } from 'react'
import { highlightParts } from '@/lib/highlight'
import { SearchFacetBar, type FacetGroup } from '@/components/search-facet-bar'
import { SearchEngineSwitch } from '@/components/search/search-engine-switch'
import { RecentSearchChips } from '@/components/search/recent-search-chips'
import { SearchHistoryRecorder } from '@/components/search/search-history-recorder'
import { ZeroResultActions } from '@/components/search/zero-result-actions'
import { AlgorithmHudBadge } from '@/components/algorithm-hud-badge'
import { WantedActions } from '@/components/search/wanted-actions'
// 收藏星标：客户端岛。FavoriteButton 自身声明了客户端指令，本文件保持纯服务端组件
// （search-hotwords 守卫断言本文件不含该指令字面量；RSC 渲染客户端子组件合规）。
import { FavoriteButton } from '@/components/favorite-button'
import { siteDetailPath } from '@/lib/seo/site-url'

/**
 * /search 的视图（纯服务端组件）。
 *
 * 输入框用原生 GET form，不引入客户端状态：搜索页本身就是「URL 即状态」，
 * 无 JS 也能用，且不会把又一个搜索面板打进首屏包。
 */

interface SearchResultsProps {
  q: string
  page: number
  tag: string | null
  /** 分类作用域（slug 或 id）：分类页「全局搜索本分类」入口透传 */
  category?: string | null
  /** 分类中文展示名（page.tsx 用类目表解析；取不到时退回 slug，见下） */
  categoryName?: string | null
  /** 已生效的正交分面筛选 */
  facets?: Record<string, string[]>
  /** 分面分布（中枢 /api/facets）；null = 取数失败或未启用，整块不渲染 */
  facetGroups?: FacetGroup[] | null
  result: HubSearchResult | null
  failed: boolean
  unavailable: HubSearchHit[]
  /** 与查询词匹配的插件（GET /api/plugins/search，前 5 条）；null = 未取 / 取数失败，分区不渲染 */
  plugins?: HubPluginSearchResponse | null
  /** 零结果救援的「今日热榜」：今日热榜前 6（/search 页取数，失败为空数组） */
  recommended?: HubSite[]
  /**
   * 空搜索页热词（W4-0622-1 收尾③）：GET /api/search/hotwords，前 8，
   * 与零结果页 popular 同口径（排除零结果词）。空数组 = 未取到或取数失败，
   * 热词区整块不渲染。点选即 searchHref({ q: 词 })，纯 <a> 链接，无 JS 照常直达。
   */
  hotwords?: string[]
  /** 收录站点外链 rel（站点级设置，服务端透传）；缺省 nofollow */
  externalRel?: string
  /** INT-09 当前地区偏好与语言视角（供显式切换条与重搜表单透传） */
  region?: string
  lang?: 'zh' | 'en'
}

const intlScope = (region?: string, lang?: 'zh' | 'en') =>
  lang === 'en' ? { region: region || 'GLOBAL', lang: 'en' as const } : region === 'GLOBAL' ? { region: 'GLOBAL' } : {}

/** 只展示「为什么这条会被搜到」里不直观的通道；exact/fts 是用户预期内的 */
const CHANNEL_LABELS: Record<string, string> = {
  pinyin: '拼音',
  semantic: '语义',
  personal: '个性化',
  ctr: '点击偏好',
  region: '地区优先',
}

// 取站点 URL 的域名（去 www. 前缀），非法 URL 返回 null。
function siteHost(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return null
  }
}

/** 字面命中高亮：复用客户端同款 highlightParts（多词 / 正则转义 / 代理对安全） */
function Highlight({ text, query }: { text: string; query: string }) {
  const segments = highlightParts(text, query)
  if (segments.length === 1 && !segments[0].hit) return <>{text}</>
  return (
    <>
      {segments.map((seg, i) =>
        seg.hit ? (
          <mark key={i} className="rounded-sm bg-primary/15 px-0 text-foreground">
            {seg.text}
          </mark>
        ) : (
          <Fragment key={i}>{seg.text}</Fragment>
        ),
      )}
    </>
  )
}

// 检索服务无响应提示条：说明不是「没有收录」，并给重试入口。
function FailedNotice({ q, page, tag, category, facets, region, lang }: { q: string; page: number; tag: string | null; category?: string | null; facets?: Record<string, string[]>; region?: string; lang?: 'zh' | 'en' }) {
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-amber-500/40 bg-amber-500/5 px-4 py-3 text-xs text-amber-700 dark:text-amber-400"
    >
      <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
      <span>检索服务本次没有响应（不是「没有收录这个站点」）。稍后重试，或先按分类 / 标签浏览。</span>
      <Link
        rel="nofollow"
        href={searchHref({ q, page, tag, category, facets, ...intlScope(region, lang) })}
        className="font-medium underline underline-offset-2 hover:no-underline"
      >
        重试
      </Link>
    </div>
  )
}

// 相关替代与对标方案条带：展示与查询目标相关的站点。
function RelationBand({
  relations,
  q = '',
  externalRel = 'nofollow noopener noreferrer',
}: {
  relations: NonNullable<HubSearchResult['relationHits']>
  q?: string
  externalRel?: string
}) {
  return (
    <section
      aria-label="相关替代与对标方案"
      className="space-y-2 rounded-xl border border-primary/20 bg-primary/5 p-3"
    >
      <h2 className="flex items-center gap-1.5 text-xs font-semibold text-primary">
        <Sparkles className="h-3.5 w-3.5" aria-hidden />
        相关替代与对标
      </h2>
      <ul className="space-y-1.5">
        {relations.map((rel) => {
          const site = rel.sourceSite
          if (!site) return null
          return (
            <li
              key={rel.id}
              className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-border/60 bg-card/80 px-2.5 py-2"
            >
              <Link
                href={siteDetailPath(site)}
                className="text-sm font-medium text-foreground hover:text-primary hover:underline"
              >
                {site.title}
              </Link>
              <span className="text-[11px] text-muted-foreground">对标 {rel.targetTitle}</span>
              {rel.isFreeOrOpenSource ? (
                <span className="rounded border border-emerald-500/20 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-400">
                  开源/免费
                </span>
              ) : null}
              {rel.note ? (
                <span className="text-[11px] text-muted-foreground">· {rel.note}</span>
              ) : null}
              {isSafeHttpUrl(site.url) ? (
                <SiteOutboundLink
                  siteId={site.id}
                  href={safeHref(site.url)}
                  title={site.title}
                  icon={site.iconKey ?? undefined}
                  rel={externalRel}
                  context={{ query: q }}
                  className="ml-auto inline-flex items-center gap-1 text-xs text-primary hover:underline"
                >
                  直达
                  <ExternalLink className="h-3 w-3" aria-hidden />
                </SiteOutboundLink>
              ) : null}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/**
 * 单条搜索结果行：标题链站内详情，站外直达为次级链接。
 *
 * @param hit 搜索命中（含站点与各渠道贡献）
 * @param q 当前查询词
 */
export function ResultRow({
  hit,
  q,
  category = null,
  facets = {},
  externalRel = 'nofollow noopener noreferrer',
  region,
  lang,
}: {
  hit: HubSearchHit
  q: string
  /** 当前分类（U-112 残留：结果行标签 chip 保留作用域，只丢 q） */
  category?: string | null
  /** 当前分面筛选（同上） */
  facets?: Record<string, string[]>
  externalRel?: string
  region?: string
  lang?: 'zh' | 'en'
}) {
  const site = hit.site
  if (!site) return null

  const scope = intlScope(region, lang)
  const displayTitle = lang === 'en' ? site.titleEn?.trim() || site.title : site.title
  const displayDesc = lang === 'en' ? site.descriptionEn?.trim() || site.description : site.description
  const host = siteHost(site.url)
  const linkable = isSafeHttpUrl(site.url)
  // 有 exact/fts 字面贡献时不标「拼音命中」：拉丁查询（如 AI）下拼音通道
  // 靠标题前缀 ai% 命中，字面含 AI 的结果只剩拼音标签会被误读为误标。
  const hasLiteralChannel = Boolean(hit.contributions?.exact || hit.contributions?.fts)
  const channels = Object.keys(hit.contributions ?? {}).filter(
    (channel) => Object.hasOwn(CHANNEL_LABELS, channel) && !(channel === 'pinyin' && hasLiteralChannel),
  )

  return (
    <li className="rounded-xl border border-border/70 bg-card/60 p-3 transition-colors hover:border-border hover:bg-muted/30">
      <div className="flex items-start gap-3">
        <SiteFavicon
          title={displayTitle}
          url={site.url}
          icon={site.iconKey ?? undefined}
          className="h-9 w-9 shrink-0 rounded-lg border border-border/50 bg-muted/40 object-contain p-1"
        />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            {/* P3-13：主次倒置修正——标题是站内详情（最显眼的主操作），
                站外直达降为次级链接。原来标题本身是外链、详情反是 26px 小按钮。 */}
            <Link
              href={siteDetailPath(site)}
              prefetch
              title={displayTitle}
              // 高亮分段会让可访问名被插入空格（「E2E 收藏可达性 测试站」），
              // 读屏与自动化按完整标题定位都会落空；aria-label 钉死完整标题。
              aria-label={displayTitle}
              className="inline-flex min-h-11 max-w-full items-center rounded text-sm font-semibold text-foreground hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:min-h-7"
            >
              <span className="truncate">
                <Highlight text={displayTitle} query={q} />
              </span>
            </Link>
            {host ? <span className="text-[11px] text-muted-foreground">{host}</span> : null}
            {site.status === 'broken' ? (
              <span
                title="最近一次健康巡检被对方站点拒绝（常见 401/403 反爬），不代表站点已下线"
                className="rounded-full border border-amber-500/20 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-400"
              >
                巡检打不开
              </span>
            ) : site.health?.ok === true && site.health?.lastCheckedAt ? (
              <span
                data-trust-evidence="health"
                title={`最近巡检${site.health.httpStatus ? ` HTTP ${site.health.httpStatus}` : '可达'} · ${new Date(site.health.lastCheckedAt).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' })}`}
                className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-muted/40 px-2 py-0.5 text-[10px] font-medium text-foreground"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden />
                巡检可达
              </span>
            ) : null}
          </div>
          {displayDesc ? (
            <p className="line-clamp-2 text-xs text-muted-foreground" title={displayDesc}>
              <Highlight text={displayDesc} query={q} />
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-1.5">
            {site.tags?.slice(0, 4).map((tag) => (
              // 标签即筛选：点一下看该标签下的全部站点。不保留当前关键词——
              // 「按这个标签浏览」比「在本次查询里再收窄」更符合点击标签的预期。
              // U-112 残留裁决：只丢 q（有意行为，注释在案），分类与分面保留——
              // 站内导航不得静默丢掉用户已设的作用域。
              <Link
                rel="nofollow"
                key={tag}
                href={searchHref({ tag, category, facets, ...scope })}
                className="inline-flex min-h-11 items-center rounded bg-primary/10 px-2.5 py-0.5 text-[11px] text-primary hover:bg-primary/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:min-h-7 sm:px-2"
              >
                {tag}
              </Link>
            ))}
            {/* U-191：标签超 4 个时静默丢弃无提示，补 +N 余数标记（仅计数，不跳转）。 */}
            {site.tags && site.tags.length > 4 ? (
              <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                +{site.tags.length - 4}
              </span>
            ) : null}
            {channels.map((channel) => (
              <span key={channel} className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                {CHANNEL_LABELS[channel]}命中
              </span>
            ))}
            <AlgorithmHudBadge contributions={hit.contributions} />
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <FavoriteButton
            site={{
              siteId: site.id,
              title: site.title,
              href: site.url,
              icon: site.iconKey ?? undefined,
              description: site.description ?? undefined,
            }}
          />
          {linkable ? (
            <SiteOutboundLink
              siteId={site.id}
              href={safeHref(site.url)}
              title={site.title}
              icon={site.iconKey ?? undefined}
              rel={externalRel}
              context={{ query: q }}
              className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1 rounded-lg border border-border/70 bg-card px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:border-primary/40 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              直达
              <ExternalLink className="h-3 w-3" aria-hidden />
            </SiteOutboundLink>
          ) : null}
        </div>
      </div>
    </li>
  )
}

/**
 * 搜索零结果区：纠正建议、热词、热榜与投稿/AI 找站等出口。
 *
 * @param q 当前查询词
 * @param suggestions 建议词
 * @param popular 热门词
 * @param recommended 零结果救援的今日热榜站点
 */
/**
 * 多引擎出口（八引擎，buildZeroResultEngines 单一来源）：零结果、
 * 语义近似（无关键词命中）、检索失败三态共用——后两态此前没有出口，
 * 用户被近邻结果/失败提示堵住（2026-12-23 守卫
 * search-zero-engines-states.test.ts）。
 */
const TASK_INTENT_LABELS = {
  general: '通用综合优先',
  video: '视频/教程优先',
  code: '代码/开源优先',
} as const

function EngineLinks({ q, heading }: { q: string; heading: string }) {
  const intent = classifyTaskIntent(q)
  const primaryCount = intent === 'video' ? 1 : 2
  return (
    <div data-task-intent={intent} className="space-y-2 border-t border-border/60 pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex items-start gap-1 text-xs font-semibold text-foreground">
          <Globe className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
          {heading}
        </p>
        <span className="rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary">
          {TASK_INTENT_LABELS[intent]}
        </span>
      </div>
      <div className="flex flex-wrap gap-2">
        {buildZeroResultEngines(q).map((engine, index) => (
          <a
            key={engine.id}
            href={safeHref(engine.url)}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className={
              index < primaryCount
                ? 'inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-primary/40 bg-primary/5 px-3.5 py-1.5 text-xs font-semibold text-foreground shadow-2xs transition-colors hover:border-primary hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary'
                : 'inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-border bg-card px-3 py-1.5 text-xs text-foreground shadow-2xs transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary'
            }
          >
            <span>{engine.name}</span>
            <ExternalLink className="h-3 w-3 shrink-0" aria-hidden />
          </a>
        ))}
      </div>
    </div>
  )
}

function EmptyResults({
  q,
  page,
  tag,
  category = null,
  categoryName: categoryNameProp = null,
  facets = {},
  suggestions,
  popular,
  inferredCategory,
  recommended,
  externalRel = 'nofollow noopener noreferrer',
  correction = null,
  hideGenericRecommendations = false,
  hasPlugins = false,
  region,
  lang,
}: {
  q: string
  page: number
  tag: string | null
  /** 当前分类（U-143）：「回到第 1 页」保留它，翻页不丢筛选 */
  category?: string | null
  /** 分类中文展示名（SearchResults 透传；取不到时退回 slug） */
  categoryName?: string | null
  /** 当前分面筛选（U-143）：同上 */
  facets?: Record<string, string[]>
  suggestions: string[]
  popular: string[]
  /** 中枢从查询里理解到的分类（如 @开发工具 / “开发工具”一词）；没有推断出来时不硬凑 */
  inferredCategory?: string | null
  /** 零结果救援的「今日热榜」：今日热榜站点；取数失败为空数组，整块不渲染 */
  recommended: HubSite[]
  externalRel?: string
  /** 自动纠正（有值时两出口的「新建收藏」优先用纠正后的词做标题） */
  correction?: { original: string; corrected: string } | null
  /**
   * 纠正后仍零结果：隐藏「换个词试试 / 大家在搜 / 今日热榜」三块泛推荐，
   * 只留 AI 找站 / 投稿收录 / 存为待找 / 新建收藏四个明确出口（协调人决定 1）。
   */
  hideGenericRecommendations?: boolean
  /**
   * A3（方案 b）：插件命中时空态仍渲染，但标题必须限定为站点——页面
   * 上方已有插件分区，再写无限定的「站内暂时没有收录」会自相矛盾，
   * 且与状态行「站点暂无匹配；插件市场有 N 个相关结果。」口径一致。
   */
  hasPlugins?: boolean
  region?: string
  lang?: 'zh' | 'en'
}) {
  // 分类中文名：取不到时退回 slug（与 SearchResults 同口径）。
  const categoryName = categoryNameProp ?? category ?? ''
  const scope = intlScope(region, lang)
  const isEn = lang === 'en'
  return (
    <section className="space-y-4 rounded-2xl border border-dashed border-border/70 bg-card/40 p-6">
      {isEn && page === 1 ? (
        <p className="text-sm font-medium text-foreground">
          {q ? `No listed sites matched "${q}".` : 'No matching sites found for this international view.'}{' '}
          <Link href="/en" className="text-primary hover:underline">Back to English entry (/en)</Link>
          <span className="text-muted-foreground"> (full directory UI is currently in Chinese)</span>
        </p>
      ) : null}
      {/* U-28：零结果标题必须定性——三种情况的下一步完全不同，不能只说
          「没有找到」：A 成功 0 命中 = 站内未收录（投稿/待找/AI 找站）；
          B 纠正后仍 0 命中 = 已换词还是没有；C 取数失败不在这里——
          failed 时本组件根本不渲染，改由 FailedNotice 明示「服务没响应」。 */}
      <p className="text-sm font-medium text-foreground">
        {page > 1
          ? `第 ${page} 页没有更多结果。`
          : hasPlugins
            ? tag
              ? q
                ? `站点暂无与“${q}”匹配、且带标签「${tag}」的收录。`
                : `标签「${tag}」下站点暂无收录。`
              : category
                ? q
                  ? `站点暂无与“${q}”匹配、且在分类「${categoryName}」下的收录。`
                  : `分类「${categoryName}」下站点暂无收录。`
                : correction
                  ? `换了“${correction.corrected}”还是没有——站点暂无匹配的收录。`
                  : q
                    ? `站点暂无与“${q}”匹配的收录。`
                    : `站点暂无匹配的收录。`
            : tag
              ? q
                ? `站内暂时没有收录与“${q}”匹配、且带标签「${tag}」的站点。`
                : `标签「${tag}」下暂时没有站点。`
              : category
                ? q
                  ? `站内暂时没有收录与“${q}”匹配、且在分类「${categoryName}」下的站点。`
                  : `分类「${categoryName}」下暂时没有站点。`
                : correction
                  ? `换了“${correction.corrected}”还是没有——站内暂时没有收录匹配的站点。`
                  : Object.keys(facets).length > 0
                    ? `按当前分面筛选暂时没有站点。`
                    : `站内暂时没有收录与“${q}”匹配的站点。`}
      </p>
      {/* U-187：翻页越界（page > 1）时首要恢复动作放最前——空态标题正下方，
          不用翻过 AI 找站 / 待找收藏 / 相关分类四组出口；第 1 页零结果顺序不变。 */}
      {page > 1 ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Link rel="nofollow" href={searchHref({ q, tag, category, facets, ...scope })} className="text-xs text-primary hover:underline">
            回到第 1 页
          </Link>
        </div>
      ) : null}
      {/* A11：零结果不是死胡同——两个真出口放最前（AI 找站带词自动问、
          投稿收录带词预填），再往下才是换词/热门词/全网穿透这些次要出口 */}
      {q ? <ZeroResultActions query={q} /> : null}
      {/* 容错纠错两出口：存为待找 / 新建收藏（客户端岛） */}
      {q ? <WantedActions query={q} correctedQuery={correction?.corrected ?? null} /> : null}
      {/* 相关分类：中枢从查询里理解到的分类（@算子或分类词）才给——没有推断
          出来不硬凑分类；点进去是该分类的全部站点（不带原查询词，带原词
          会把用户送回同一个零结果）。 */}
      {inferredCategory ? (
        <div className="space-y-1.5">
          <p className="text-xs text-muted-foreground">相关分类</p>
          <div className="flex flex-wrap gap-1.5">
            <Link
              href={searchHref({ category: inferredCategory, ...scope })}
              className="inline-flex min-h-11 items-center rounded-full bg-primary/10 px-2.5 py-1 text-xs text-primary transition-colors hover:bg-primary/20"
            >
              浏览「{inferredCategory}」分类的全部站点
            </Link>
          </div>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {tag ? (
          <Link rel="nofollow" href={searchHref({ q, category, facets, ...scope })} className="text-xs text-primary hover:underline">
            去掉标签筛选
          </Link>
        ) : null}
      </div>
      {q && !tag && !hideGenericRecommendations && suggestions.length > 0 ? (
        <div className="space-y-1.5">
          <p className="text-xs text-muted-foreground">换个词试试</p>
          <div className="flex flex-wrap gap-1.5">
            {suggestions.map((item) => (
              <Link
                rel="nofollow"
                key={item}
                href={searchHref({ q: item, category, facets, ...scope })}
                className="inline-flex min-h-11 items-center rounded-full bg-primary/10 px-2.5 py-1 text-xs text-primary transition-colors hover:bg-primary/20"
              >
                {item}
              </Link>
            ))}
          </div>
        </div>
      ) : null}
      {!hideGenericRecommendations && popular.length > 0 ? (
        <div className="space-y-1.5">
          <p className="text-xs text-muted-foreground">大家在搜</p>
          <div className="flex flex-wrap gap-1.5">
            {popular.map((item) => (
              <Link
                rel="nofollow"
                key={item}
                href={searchHref({ q: item, tag, category, facets, ...scope })}
                className="inline-flex min-h-11 items-center rounded-full border border-border px-3 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                {item}
              </Link>
            ))}
          </div>
        </div>
      ) : null}
      {/* 今日热榜（research #2）：零结果页不能只剩「没有」——热榜站点是现成
          的兜底内容，复用正常结果行的 ResultRow（命中即 HubSearchHit，
          contributions 为空，不标任何通道）。取数失败时 recommended 为空，
          整块不渲染，不谎称「没有推荐」。标题只说「今日热榜」，不写
          「为你推荐」——这份榜单与查询词无关，不能冒充个性化推荐。 */}
      {!hideGenericRecommendations && recommended.length > 0 ? (
        <div className="space-y-2 border-t border-border/60 pt-3">
          <p className="text-xs text-muted-foreground flex items-center gap-1 font-medium">
            <Sparkles className="h-3.5 w-3.5 text-primary" />
            今日热榜站点
          </p>
          <ul className="space-y-2">
            {recommended.map((site) => (
              <ResultRow
                key={site.id}
                hit={{ siteId: site.id, score: 0, contributions: {}, site }}
                q={q}
                category={category}
                facets={facets}
                externalRel={externalRel}
                region={region}
                lang={lang}
              />
            ))}
          </ul>
          <Link href="/hot" className="inline-block text-xs text-primary hover:underline">
            查看完整热榜 →
          </Link>
        </div>
      ) : null}
      {q ? (
        <EngineLinks
          q={q}
          heading={
            hasPlugins
              ? `全网穿透搜索：站点暂无匹配，也可以直接去外部引擎查找 “${q}”（按任务意图排序）`
              : `全网穿透搜索：当前条件下没有找到站点，直接去外部引擎查找 “${q}”（按任务意图排序）`
          }
        />
      ) : null}
      <nav aria-label="浏览入口" className="flex flex-wrap gap-x-4 gap-y-2 border-t border-border/60 pt-3 text-xs">
        <Link className="inline-flex min-h-11 items-center rounded px-1 py-1 text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:min-h-8" href="/category">按分类浏览</Link>
        <Link className="inline-flex min-h-11 items-center rounded px-1 py-1 text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:min-h-8" href="/tags">按标签浏览</Link>
        <Link className="inline-flex min-h-11 items-center rounded px-1 py-1 text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:min-h-8" href="/sites">全部站点目录</Link>
        <Link className="inline-flex min-h-11 items-center rounded px-1 py-1 text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:min-h-8" href="/scenes">场景工作流找工具</Link>
        <Link className="inline-flex min-h-11 items-center rounded px-1 py-1 text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:min-h-8" href="/similar">找平替工具</Link>
        {q ? (
          <Link
            className="inline-flex min-h-11 items-center gap-1 rounded px-1 py-1 font-medium text-blue-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary dark:text-blue-400 sm:min-h-8"
            href={`/videos?q=${encodeURIComponent(q)}`}
          >
            <MonitorPlay className="w-3.5 h-3.5" aria-hidden />
            <span>在视频库中搜索 “{q}”</span>
          </Link>
        ) : null}
        {/* P1-3：零结果页的插件出口——不依赖插件取数成败，始终可点去市场搜 */}
        {q ? (
          <Link
            className="inline-flex min-h-11 items-center gap-1 rounded px-1 py-1 font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:min-h-8"
            href={`/marketplace?q=${encodeURIComponent(q)}`}
          >
            <Store className="w-3.5 h-3.5" aria-hidden />
            <span>在插件市场中搜索 “{q}”</span>
          </Link>
        ) : null}
      </nav>
    </section>
  )
}

/**
 * 字面匹配但最近巡检打不开的站点。
 *
 * 与正常结果分区展示而不是混排：巡检失败（401/403 反爬）不代表站点真的
 * 下线，混进正常结果会让用户以为它们"匹配度低"；整段藏起来又会造成
 * 「大站搜不到」。名字照常可点，说明如实给出。
 */
function UnavailableSection({
  hits,
  q,
  category = null,
  facets = {},
  region,
  lang,
}: {
  hits: HubSearchHit[]
  q: string
  /** 当前分类（U-112 残留：内层结果行标签 chip 保留作用域） */
  category?: string | null
  /** 当前分面筛选（同上） */
  facets?: Record<string, string[]>
  region?: string
  lang?: 'zh' | 'en'
}) {
  const externalRel = 'nofollow noopener noreferrer'
  return (
    <section aria-label="最近巡检打不开的匹配站点" className="space-y-2">
      <div
        role="status"
        className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/5 px-4 py-3 text-xs text-amber-700 dark:text-amber-400"
      >
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        <span>
          以下 {hits.length} 个站点与你的查询字面匹配，但最近一次健康巡检被对方站点拒绝（常见 401/403
          反爬）。这不代表站点已下线，点击通常仍可正常打开；巡检恢复后会自动回到正常结果。
        </span>
      </div>
      <ul className="space-y-2">
        {hits.map((hit) => (hit.site ? <ResultRow key={hit.siteId} hit={hit} q={q} category={category} facets={facets} externalRel={externalRel} region={region} lang={lang} /> : null))}
      </ul>
    </section>
  )
}

/** 插件类型文案与插件市场列表页同一套（plugin-market-board.tsx 的 KIND_LABELS） */
const PLUGIN_KIND_LABELS: Record<string, string> = {
  'site-pack': '网站包',
  'workspace-preset': '工作台预设',
  theme: '主题',
  'search-pack': '搜索引擎包',
  bundle: '组合包',
}

/**
 * P1-3：/search 的「插件市场」分区。
 *
 * 搜索浮层用同一接口（GET /api/plugins/search）能搜到插件，结果页却只取
 * 站点——同一查询前后不一致。分区只展示前 5 条，更多走 /marketplace?q=…；
 * 详情链接经 pluginDetailHref（非 published 记录走 /preview，不直接 404）。
 * items 为空时返回 null：插件取数失败（plugins=null）与零命中都不留空分区。
 */
export function PluginSection({ plugins, q }: { plugins: HubPluginSearchResponse; q: string }) {
  const items = plugins.items ?? []
  if (items.length === 0) return null
  return (
    <section aria-label="插件市场" className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
          <Store className="h-4 w-4 text-primary" aria-hidden />
          插件市场
          {plugins.total > items.length ? (
            <span className="text-xs font-normal text-muted-foreground">共 {plugins.total} 个</span>
          ) : null}
          {plugins.degraded ? (
            <span className="text-[11px] font-normal text-muted-foreground">语义检索未就绪 · 关键词匹配</span>
          ) : null}
        </h2>
        <Link
          href={`/marketplace?q=${encodeURIComponent(q)}`}
          className="text-xs text-primary hover:underline"
        >
          查看全部插件结果 →
        </Link>
      </div>
      <ul className="space-y-2">
        {items.map((plugin) => (
          <li
            key={plugin.id}
            className="rounded-xl border border-border/70 bg-card/60 p-3 transition-colors hover:border-border hover:bg-muted/30"
          >
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <Link
                href={pluginDetailHref(plugin.slug, plugin.status)}
                title={plugin.name}
                className="inline-flex min-h-11 max-w-full items-center rounded text-sm font-semibold text-foreground hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:min-h-7"
              >
                <span className="truncate">
                  <Highlight text={plugin.name} query={q} />
                </span>
              </Link>
              <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[11px] text-primary">
                {(Object.hasOwn(PLUGIN_KIND_LABELS, plugin.kind) ? PLUGIN_KIND_LABELS[plugin.kind] : undefined) ?? plugin.kind}
              </span>
              {plugin.version ? (
                <span className="text-[11px] text-muted-foreground">v{plugin.version}</span>
              ) : null}
            </div>
            {plugin.description ? (
              <p className="mt-1 line-clamp-2 text-xs text-muted-foreground" title={plugin.description}>
                <Highlight text={plugin.description} query={q} />
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  )
}

// 搜索结果分页导航：上一页 / 页码窗口 / 下一页。
function Pagination({
  q,
  page,
  tag,
  category,
  facets,
  hasMore,
  region,
  lang,
}: {
  q: string
  page: number
  tag: string | null
  category?: string | null
  facets?: Record<string, string[]>
  hasMore: boolean
  region?: string
  lang?: 'zh' | 'en'
}) {
  const pages = searchPageWindow(page, hasMore)
  const scope = intlScope(region, lang)
  const linkClass = 'inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border border-border/70 px-3 py-1.5 text-xs hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary'
  return (
    <nav aria-label="搜索结果分页" className="flex flex-wrap items-center gap-2 pt-2">
      {page > 1 ? (
        <Link
          rel="nofollow"
          href={searchHref({ q, page: page - 1, tag, category, facets, ...scope })}
          prefetch
          className={linkClass}
        >
          上一页
        </Link>
      ) : null}
      {pages.map((n) => (
        <Link
          rel="nofollow"
          key={n}
          href={searchHref({ q, page: n, tag, category, facets, ...scope })}
          aria-current={n === page ? 'page' : undefined}
          className={
            n === page
              ? 'inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border border-primary bg-primary/10 px-3 py-1.5 text-xs font-semibold text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary'
              : linkClass
          }
        >
          {n}
        </Link>
      ))}
      {hasMore && page < searchMaxPage() ? (
        <Link
          rel="nofollow"
          href={searchHref({ q, page: page + 1, tag, category, facets, ...scope })}
          prefetch
          className={linkClass}
        >
          下一页
        </Link>
      ) : null}
    </nav>
  )
}

// 相关主题标签 chips：换标签时保留查询词与分类/分面作用域。
function SearchRelatedTags({
  tags,
  currentTag,
  q,
  category = null,
  facets = {},
  region,
  lang,
}: {
  tags: Array<{ name: string; slug: string; count: number }>
  currentTag: string | null
  q: string
  /** 当前分类（U-112 残留：换标签保留作用域） */
  category?: string | null
  /** 当前分面筛选（同上） */
  facets?: Record<string, string[]>
  region?: string
  lang?: 'zh' | 'en'
}) {
  const displayTags = tags.filter((t) => t.slug !== currentTag?.toLowerCase())
  if (displayTags.length === 0) return null
  const scope = intlScope(region, lang)
  return (
    // 移动端首屏（P0-2）：相关主题 chips 在 390 折 3 行（86px），把搜索首条
    // 顶到 454px、首屏完整仅 2 条；窄屏单行横滑（与站内其它横滑条同形态），
    // sm 起恢复折行。chips 全部可横滑到达，不裁剪。
    <div className="flex flex-nowrap items-center gap-1.5 overflow-x-auto pt-1 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [&>a]:shrink-0 [&>a]:whitespace-nowrap sm:flex-wrap sm:overflow-visible">
      <span className="text-xs text-muted-foreground font-medium mr-1 flex shrink-0 items-center gap-1">
        相关主题:
      </span>
      {displayTags.map((t) => (
        <Link
          rel="nofollow"
          key={t.slug}
          href={searchHref({ q: q || undefined, tag: t.slug, category, facets, ...scope })}
          className="inline-flex min-h-11 items-center gap-1 rounded-full border border-border/60 bg-muted/60 px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:min-h-8"
          title={`本页 ${t.count} 个命中站点包含此标签`}
        >
          <span>#{t.name}</span>
          <span className="text-[10px]">({t.count})</span>
        </Link>
      ))}
    </div>
  )
}

/**
 * 空搜索页热词 chips（W4-0622-1 收尾③）：纯服务端组件，无客户端状态。
 *
 * 每个 chip 都是指向 `/search?q=<词>` 的普通 <a>（经 searchHref 编码），
 * 点选即直达该词的站内搜索；无 JS 时同样可点——搜索框空态不依赖任何脚本。
 * 空数组返回 null：未取到或取数失败时整块不渲染，不谎称「没有热词」。
 */
export function HotwordChips({ hotwords }: { hotwords: string[] }) {
  if (hotwords.length === 0) return null
  return (
    <div className="space-y-1.5">
      <p className="text-xs text-muted-foreground">大家都在搜</p>
      <div className="flex flex-wrap justify-center gap-1.5">
        {hotwords.map((item) => (
          <Link
            key={item}
            href={searchHref({ q: item })}
            className="rounded-full border border-border px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent"
          >
            {item}
          </Link>
        ))}
      </div>
    </div>
  )
}

/**
 * 搜索结果区：结果列表、零结果区、插件区与分页的总装。
 *
 * @param result 检索结果（命中/分面/纠正/建议）
 * @param failed 检索服务是否无响应
 * @param plugins 插件市场命中
 */
export function SearchResults({
  q,
  page,
  tag,
  category = null,
  categoryName: categoryNameProp = null,
  facets = {},
  facetGroups = null,
  result,
  failed,
  unavailable,
  plugins = null,
  recommended = [],
  hotwords = [],
  externalRel = 'nofollow noopener noreferrer',
  region = 'CN',
  lang = 'zh',
}: SearchResultsProps) {
  const hits = result?.hits ?? []
  // 分类中文名：page.tsx 已用类目表解析；未解析/取数失败时退回 slug 原样
  //（站内已有「显示原始标识」的容忍口径，见 :332 相关分类链接）。
  const categoryName = categoryNameProp ?? category ?? ''
  const hasMore = result?.hasMore === true
  const relations = (result?.relationHits ?? []).filter((rel) => rel.sourceSite).slice(0, 3)
  const relatedTags = result?.relatedTags ?? []
  const suggestions = result?.suggestions ?? []
  const popular = result?.popular ?? []
  const didYouMean = result?.didYouMean
  const correction = result?.correction ?? null
  // 纠正后仍零结果：只给两个明确出口（存为待找 / 新建收藏），不再叠
  // 「换个词试试 / 大家在搜 / 今日热榜」这类泛推荐（协调人决定 1）。
  // 未纠正的零结果态保持现有 P0 兜底不变。
  const correctedZero = Boolean(correction) && hits.length === 0
  // A3（方案 b）：站点零命中但插件命中时，EmptyResults 仍渲染——
  // 插件命中可能是弱匹配，用户要找的站点仍未收录，不能丢掉页内唯一的
  // 升级路径（AI 找站 / 投稿收录 / 存为待找 / 新建收藏四个出口都挂在
  // EmptyResults 内，抑制它会比协调人划定的最精简态还少）。只把空态
  // 标题限定为站点（见 EmptyResults 的 hasPlugins 分支），状态行亦
  // 已改写为「站点暂无匹配；插件市场有 N 个相关结果。」；PluginSection
  // 保持在 EmptyResults 之前，视觉优先。
  const hasPlugins = (plugins?.items.length ?? 0) > 0
  const excluded = result?.excludedTerms ?? []
  const semanticsOff = result !== null && result.semanticAvailable === false
  // 语义 KNN 对任何输入都会返回最近邻，乱码查询也会"有结果"。
  // 整页没有一条关键词命中时如实说明，别让用户以为这些就是匹配项。
  // 通道必须非空：标签筛选 / 兜底路径返回的 contributions 是 {}，空对象的
  // every() 恒为 true，会把「按标签列出」误标成「全是语义近似」。
  const semanticOnly =
    hits.length > 0 &&
    hits.every((hit) => {
      const channels = Object.keys(hit.contributions ?? {})
      return channels.length > 0 && channels.every((channel) => channel === 'semantic')
    })
  // A-07：混合态（部分语义近邻混在关键词命中里）也要在状态行声明——
  // 逐条虽有「语义命中」徽章，状态行不说，用户会把近邻当匹配项。
  const hasSemanticNeighbors =
    !semanticOnly &&
    hits.some((hit) => {
      const channels = Object.keys(hit.contributions ?? {})
      return channels.length > 0 && channels.every((channel) => channel === 'semantic')
    })
  // 中枢在「带筛选却零命中」时会自动放宽筛选重试并标记 fallback=filter。
  // 此时结果已不满足筛选条件（显式 tag 或查询里的 #/@ 算子），不能再把它们
  // 说成「在标签 X 下」——那是错误归因。
  const inferred = result ? inferredConditionLabels(result) : []
  const filterRelaxed = result?.fallback === 'filter'
  const tagApplied = tag !== null && !filterRelaxed
  // U-210：已选分面 chips 只依赖 facets prop（URL 归一化后的真相），
  // 不依赖 facetGroups——/api/facets 取数失败时分面栏不渲染，已选分面仍可见、可清。
  const facetChips = describeSelectedFacets(facets)
  const fuzzy = result?.fallback === 'fuzzy'
  // U-184：resultLabel 必须覆盖全部四类筛选态（q/tag/category/facets）——
  // 空态门（:839）开门后纯分类/纯分面态进入结果分支，若这里仍为空串，
  // 状态行模板「{resultLabel}：第 X 页 · 本页 N 条」会渲染首字孤冒号。门条件保证
  // 结果分支内至少其一非空，模板本身保持无条件拼接（不掩盖下一次枚举遗漏）。
  const scope = intlScope(region, lang)
  const isEn = lang === 'en'
  const resultLabel = q
    ? filterRelaxed
      ? `“${q}” 的结果（已放宽筛选）`
      : tag
        ? `“${q}” 在标签「${tag}」下`
        : category
          ? `“${q}” 在分类「${categoryName}」下`
          : `“${q}” 的结果`
    : tag
      ? `标签「${tag}」下的站点`
      : category
        ? `分类「${categoryName}」下的站点`
        : Object.keys(facets).length > 0
          ? `分面筛选下的站点`
          : isEn
            ? 'International & global picks'
            : ''

  return (
    <>
      {/* DS1204-A6：主搜索落历史（客户端岛，只记录不渲染）；中枢失败时不记 */}
      <SearchHistoryRecorder
        q={q}
        resultCount={(result?.offset ?? 0) + hits.length}
        enabled={result !== null && !failed}
      />
      <Container as="main" id="main-content">
        {/* 内栏 4xl→5xl（同行设计 P0-7）；移动端纵距压缩（P0-2），sm 起恢复原值。 */}
        <div lang={isEn ? 'en' : undefined} className="mx-auto max-w-5xl space-y-3 py-3 sm:space-y-6 sm:py-10">
          <header className="space-y-2 sm:space-y-3">
            <h1 className="text-xl font-extrabold tracking-tight text-foreground sm:text-3xl">{isEn ? 'International Search' : '搜索站点'}</h1>
            <p className="line-clamp-2 text-sm text-muted-foreground sm:line-clamp-none">
              {category
                ? `在分类「${categoryName}」中检索，支持中文、拼音与语义匹配；结果是可分享、可回退的固定链接。`
                : '从站内全部收录站点中检索，支持中文、拼音与语义匹配；结果是可分享、可回退的固定链接。'}
            </p>
            <form action="/search" method="get" role="search" className="flex items-center gap-2">
              {/* W4-0622-1：搜索框旁一级引擎切换（客户端岛，只复用 defaultSearchEngine
                  偏好；选站外引擎时提交拦截跳站外，选站内照常 GET 到 /search）。 */}
              <SearchEngineSwitch />
              <label htmlFor="site-search-q" className="sr-only">
                搜索关键词
              </label>
              <div className="relative min-w-0 flex-1">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                  aria-hidden
                />
                <input
                  id="site-search-q"
                  name="q"
                  type="search"
          inputMode="search"
          enterKeyHint="search"
          autoCapitalize="off"
          autoCorrect="off"
                  defaultValue={q}
                  maxLength={SEARCH_QUERY_MAX_LENGTH}
                  placeholder="搜索站点名称、简介或标签…"
                  className="min-h-11 w-full rounded-xl border border-border/70 bg-background/90 pl-9 pr-3 text-sm shadow-xs transition-colors hover:border-border focus:border-primary/50 focus:ring-2 focus:ring-primary/20"
                />
              </div>
              {/* 提交关键词时保留进行中的标签筛选；要去掉标签用输入框上方的筛选条。
                  type=hidden 不进无障碍树，按装饰性控件标注，field-names 门禁同口径。 */}
              {tagApplied ? <input type="hidden" name="tag" value={tag} aria-hidden="true" /> : null}
              {/* 重搜改词时保留分类与分面筛选；不保留 page，重搜回到第 1 页。
                  分面逐值一个 hidden input（name="f_<key>"），与 normalizeSearchFacets 口径一致。 */}
              {category ? <input type="hidden" name="category" value={category} aria-hidden="true" /> : null}
              {region ? <input type="hidden" name="region" value={region} aria-hidden="true" /> : null}
              {lang === 'en' ? <input type="hidden" name="lang" value="en" aria-hidden="true" /> : null}
              {Object.entries(facets).flatMap(([key, values]) =>
                values.map((value) => (
                  <input key={`f_${key}-${value}`} type="hidden" name={`f_${key}`} value={value} aria-hidden="true" />
                )),
              )}
              <button
                type="submit"
                className="h-11 sm:h-10 shrink-0 rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                搜索
              </button>
            </form>
            {/* 检索算子是中枢最有用却最不显眼的能力：不写出来没人会试。
                示例必须真实可点回结果（#开源 react / @开发工具 编辑器都实测有命中）。 */}
            <p className="text-[11px] text-muted-foreground">
              支持 <code className="rounded bg-muted px-1 py-0.5">#标签</code>、
              <code className="rounded bg-muted px-1 py-0.5">@分类</code> 限定范围，
              <code className="rounded bg-muted px-1 py-0.5">-词</code> 排除关键词；例如{' '}
              <code className="rounded bg-muted px-1 py-0.5">#开源 react</code>、
              <code className="rounded bg-muted px-1 py-0.5">@开发工具 编辑器</code>、
              <code className="rounded bg-muted px-1 py-0.5">笔记 -广告</code>。
            </p>
            <nav aria-label="地区排序视角" className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-[11px] text-muted-foreground">地区排序：</span>
              {(
                [
                  { id: 'cn', label: '国内优先', href: searchHref({ q, tag, category, facets, region: 'CN', lang: 'zh' }), active: lang !== 'en' && region === 'CN' },
                  { id: 'intl', label: '国际 · EN', href: searchHref({ q, tag, category, facets, region: 'GLOBAL', lang: 'en' }), active: lang === 'en' },
                  { id: 'global', label: '全球默认', href: searchHref({ q, tag, category, facets, region: 'GLOBAL', lang: 'zh' }), active: lang !== 'en' && region === 'GLOBAL' },
                ] as const
              ).map((opt) => (
                <Link
                  key={opt.id}
                  rel="nofollow"
                  href={opt.href}
                  aria-current={opt.active ? 'true' : undefined}
                  className={
                    opt.active
                      ? 'inline-flex min-h-11 sm:min-h-7 items-center rounded-full border border-primary/40 bg-primary/10 px-3 text-[11px] font-medium text-primary'
                      : 'inline-flex min-h-11 sm:min-h-7 items-center rounded-full border border-border/70 bg-background px-3 text-[11px] text-muted-foreground hover:border-primary/30 hover:text-foreground'
                  }
                >
                  {opt.label}
                </Link>
              ))}
            </nav>
          </header>

          {facetGroups && facetGroups.length > 0 ? (
            <SearchFacetBar groups={facetGroups} q={q} tag={tagApplied ? tag : null} category={category} selected={facets} />
          ) : null}

          {q && (
            /* 移动端紧凑化（P0-2）：推广卡单行横排，不再把搜索结果顶出首屏 */
            <div className="flex items-center justify-between gap-2 p-2.5 sm:gap-3 sm:p-3.5 rounded-xl border border-primary/20 bg-primary/5 text-xs text-foreground">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="hidden w-8 h-8 rounded-lg bg-primary/10 text-primary sm:flex items-center justify-center shrink-0">
                  <MonitorPlay className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="font-semibold text-foreground truncate">
                    在精选技术视频库中搜索 “{q}”
                  </div>
                  <div className="text-[11px] text-muted-foreground truncate">
                    收录 B站 &amp; YouTube 高保鲜实战课程与优质教程
                  </div>
                </div>
              </div>
              <Link
                href={`/videos?q=${encodeURIComponent(q)}`}
                className="inline-flex min-h-11 items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 font-medium text-xs shrink-0 transition-colors shadow-2xs self-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:self-auto"
              >
                <span>前往视频库</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>
          )}

          {/* U-183：生效中的筛选放一组——标签芯片与分类芯片同容器。
              分类芯片只要 category 非空就渲染（不用 tagApplied 口径：
              category 无「被放宽」的单独信号，hidden input 无论如何都
              保留它；放宽态隐藏芯片会让用户失去唯一清除入口）。 */}
          {tagApplied || category || facetChips.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {tagApplied ? (
                <>
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/20 bg-primary/10 px-2.5 py-1 font-medium text-primary">
                    标签：{tag}
                  </span>
                  <Link
                    rel="nofollow"
                    href={searchHref({ q, category, facets, ...scope })}
                    className="inline-flex items-center gap-0.5 text-muted-foreground hover:text-foreground hover:underline"
                  >
                    去掉筛选
                    <span aria-hidden>×</span>
                  </Link>
                </>
              ) : null}
              {category ? (
                <>
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/20 bg-primary/10 px-2.5 py-1 font-medium text-primary">
                    分类：{categoryName}
                  </span>
                  <Link
                    rel="nofollow"
                    href={searchHref({ q, tag, facets, ...scope })}
                    aria-label={`去掉分类「${categoryName}」筛选`}
                    className="inline-flex items-center gap-0.5 text-muted-foreground hover:text-foreground hover:underline"
                  >
                    去掉筛选
                    <span aria-hidden>×</span>
                  </Link>
                </>
              ) : null}
              {/* U-210：已选分面 chips 与标签/分类同组，只依赖 facets prop；
                  分面栏因 /api/facets 失败不渲染时仍可见、可清。点一枚 chip
                  只去掉该值；「清空分面」保留 q/tag/category，只清全部 f_*。 */}
              {facetChips.length > 0 ? (
                <>
                  {facetChips.map((chip) => (
                    <Link
                      rel="nofollow"
                      key={`${chip.key}:${chip.value}`}
                      href={searchHref({ q, tag, category, facets: removeFacetValue(facets, chip.key, chip.value), ...scope })}
                      aria-label={`去掉分面「${chip.keyLabel}：${chip.valueLabel}」`}
                      title={`去掉分面「${chip.keyLabel}：${chip.valueLabel}」`}
                      className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-primary/20 bg-primary/10 px-3 py-1 font-medium text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:min-h-8"
                    >
                      {chip.keyLabel}：{chip.valueLabel}
                      <span aria-hidden>×</span>
                    </Link>
                  ))}
                  <Link
                    rel="nofollow"
                    href={searchHref({ q, tag, category, ...scope })}
                    className="inline-flex min-h-11 items-center gap-0.5 rounded-lg px-2 text-muted-foreground hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:min-h-8"
                  >
                    清空分面
                  </Link>
                </>
              ) : null}
            </div>
          ) : null}

          {filterRelaxed ? (
            <div
              role="status"
              className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-amber-500/40 bg-amber-500/5 px-4 py-3 text-xs text-amber-700 dark:text-amber-400"
            >
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
              <span>
                {relaxedPricingNotice(result?.relaxedFacets) ??
                  (tag
                    ? `标签「${tag}」等筛选没有命中，已放宽为更宽的结果；下面的站点不保证符合该标签。`
                    : inferred.length > 0
                      ? `查询里的条件（${inferred.join('、')}）没有命中，已放宽为更宽的结果；下面的站点不保证符合这些条件。`
                      : '筛选条件没有命中，已放宽为更宽的结果；下面的站点不保证符合原条件。')}
              </span>
              {tag ? (
                <Link
                  rel="nofollow"
                  href={searchHref({ q, category, facets, ...scope })}
                  className="font-medium underline underline-offset-2 hover:no-underline"
                >
                  去掉筛选
                </Link>
              ) : null}
            </div>
          ) : null}

          {/* U-184：空态门条件须与 page.tsx 的 hasFilter 一致（q/tag/category/facets
              四类），否则纯分类/纯分面态取回的结果会被静默丢弃、只显示「输入关键词」。 */}
          {q === '' && !tag && !category && Object.keys(facets).length === 0 && lang !== 'en' ? (
            <section className="space-y-3 rounded-2xl border border-dashed border-border/70 bg-card/40 p-8 text-center">
              <p className="text-sm text-muted-foreground">输入关键词开始搜索；也可以先按分类或标签浏览。</p>
              {/* W4-0622-1 收尾③：空态热词点选直达（取数失败为空数组时整块不渲染）。 */}
              <HotwordChips hotwords={hotwords} />
              {/* U-335：空态最近搜索点选重搜（客户端岛，见 recent-search-chips.tsx 顶部注释：
                  身份只在浏览器 localStorage，服务端取不到个人历史；无历史/取数失败不渲染；
                  与热词共存、重叠词排重）。放热词之后，避免后加载的个人区把已渲染的热词顶下去。 */}
              <RecentSearchChips hotwords={hotwords} />
              <nav aria-label="浏览入口" className="flex flex-wrap justify-center gap-x-4 gap-y-2 text-xs">
                <Link className="inline-flex min-h-6 items-center py-1 text-primary hover:underline" href="/category">
                  按分类浏览
                </Link>
                <Link className="inline-flex min-h-6 items-center py-1 text-primary hover:underline" href="/tags">
                  按标签浏览
                </Link>
                <Link className="inline-flex min-h-6 items-center py-1 text-primary hover:underline" href="/sites">
                  全部站点目录
                </Link>
                <Link className="inline-flex min-h-6 items-center py-1 text-primary hover:underline" href="/collections">
                  精选专题
                </Link>
              </nav>
            </section>
          ) : (
            <>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="text-sm text-muted-foreground" role="status">
                  {failed
                    ? '检索服务本次没有响应'
                    : hits.length > 0
                      ? `${resultLabel}：第 ${page} 页 · 本页 ${hits.length} 条${semanticOnly ? '（均为语义近似，无关键词命中）' : hasSemanticNeighbors ? '（含语义近似结果，已逐条标注）' : ''}${fuzzy ? '（已放宽匹配范围）' : ''}${result?.truncated ? '，结果较多，仅展示前若干条相关结果' : hasMore ? '，还有更多' : '，已到最后一页'}。`
                      : unavailable.length > 0
                        ? `没有可直接展示的正常站点；有 ${unavailable.length} 个字面匹配的站点最近巡检打不开（见下方）`
                        : page > 1
                          ? '这一页没有更多结果'
                          : hasPlugins
                            ? `站点暂无匹配；插件市场有 ${plugins?.total ?? 0} 个相关结果。`
                            : '站内暂时没有收录匹配的站点'}
                </p>
                {semanticsOff && !failed ? (
                  <span className="text-[11px] text-muted-foreground">
                    语义检索暂不可用，当前按关键词 / 拼音匹配
                  </span>
                ) : null}
              </div>

              {failed ? <FailedNotice q={q} page={page} tag={tag} category={category} facets={facets} region={region} lang={lang} /> : null}
              {failed && q ? <EngineLinks q={q} heading={`检索服务没响应，也可以直接去外部引擎查找 “${q}”（按任务意图排序）`} /> : null}
              {!failed && semanticOnly && q ? <EngineLinks q={q} heading={`站内无关键词命中（下方为语义近似），也可以直接去外部引擎查找 “${q}”（按任务意图排序）`} /> : null}

              {!failed && !filterRelaxed && inferred.length > 0 ? (
                <p className="text-[11px] text-muted-foreground">
                  已理解查询条件：{inferred.join('、')}。
                </p>
              ) : null}

              {/* 负向过滤同样会让结果变少：不说出来用户只会觉得「怎么搜不到」 */}
              {!failed && excluded.length > 0 ? (
                <p className="text-[11px] text-muted-foreground">已排除关键词：{excluded.join('、')}。</p>
              ) : null}

              {!failed && correction ? (
                <div
                  role="status"
                  className="inline-flex flex-wrap items-center gap-1.5 rounded-lg border border-primary/20 bg-primary/10 px-3 py-1.5 text-xs text-foreground"
                >
                  <span>已替你纠正为：</span>
                  <Link
                    rel="nofollow"
                    href={searchHref({ q: correction.corrected, tag: tagApplied ? tag : null, category, facets, ...scope })}
                    className="font-bold text-primary underline hover:text-primary/80"
                  >
                    {correction.corrected}
                  </Link>
                  <span>不是这个？</span>
                  <Link
                    rel="nofollow"
                    href={searchHref({ q: correction.original, tag: tagApplied ? tag : null, category, facets, nocorrect: true, ...scope })}
                    className="font-medium text-primary underline underline-offset-2 hover:no-underline"
                  >
                    搜原来的「{correction.original}」
                  </Link>
                </div>
              ) : !failed && didYouMean ? (
                <div className="inline-flex items-center gap-1.5 rounded-lg border border-primary/20 bg-primary/10 px-3 py-1.5 text-xs text-foreground">
                  <span>您是不是想搜：</span>
                  <Link rel="nofollow" href={searchHref({ q: didYouMean, tag: tagApplied ? tag : null, category, facets, ...scope })} className="font-bold text-primary underline hover:text-primary/80">
                    {didYouMean}
                  </Link>
                  <span>？</span>
                </div>
              ) : null}

              {!failed && relatedTags.length > 0 ? (
                <SearchRelatedTags tags={relatedTags} currentTag={tag} q={q} category={category} facets={facets} region={region} lang={lang} />
              ) : null}

              {!failed && relations.length > 0 ? <RelationBand relations={relations} q={q} externalRel={externalRel} /> : null}

              {!failed && hits.length > 0 ? (
                <ul className="space-y-2">
                  {hits.map((hit) => (hit.site ? <ResultRow key={hit.siteId} hit={hit} q={q} category={category} facets={facets} externalRel={externalRel} region={region} lang={lang} /> : null))}
                </ul>
              ) : null}

              {/* P1-3：插件分区与站点结果并列——插件取数失败（plugins=null）
                  或零命中时不渲染；放在 EmptyResults 之前，站点零命中但插件
                  有命中时用户先看到插件，不会只剩「没有收录」。 */}
              {hasPlugins && plugins ? <PluginSection plugins={plugins} q={q} /> : null}

              {/* 有巡检打不开的字面命中时不说「没有找到」：下方分区就是匹配项，
                  先摆「零结果」再摆匹配行会自相矛盾。A3（方案 b）：插件有命中时
                  EmptyResults 仍渲染（标题经 hasPlugins 限定为站点，四个出口
                  保留），PluginSection 在它之前，视觉优先。 */}
              {!failed && hits.length === 0 && unavailable.length === 0 ? (
                <EmptyResults
                  q={q}
                  page={page}
                  tag={tagApplied ? tag : null}
                  category={category}
                  categoryName={categoryName}
                  facets={facets}
                  suggestions={suggestions}
                  popular={popular}
                  inferredCategory={result?.inferredCategory ?? null}
                  recommended={recommended}
                  externalRel={externalRel}
                  correction={correction}
                  hideGenericRecommendations={correctedZero}
                  hasPlugins={hasPlugins}
                  region={region}
                  lang={lang}
                />
              ) : null}

              {!failed && unavailable.length > 0 ? (
                <UnavailableSection hits={unavailable} q={q} category={category} facets={facets} region={region} lang={lang} />
              ) : null}

              {!failed && hits.length > 0 && (page > 1 || hasMore) ? (
                <Pagination q={q} page={page} tag={tagApplied ? tag : null} category={category} facets={facets} hasMore={hasMore} region={region} lang={lang} />
              ) : null}
            </>
          )}
        </div>
      </Container>
      <Footer />
    </>
  )
}
