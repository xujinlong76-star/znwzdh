'use client'

/**
 * 标签云客户端岛。
 *
 * 为什么拆：标签链接必须出现在 **SSR HTML** 里。客户端 useEffect 才取到的
 * 数据，爬虫首轮与 link-graph.mjs（SSR 口径）都看不到——这是标签页
 * 0 条 SSR 入链的根因。服务端 page 取数后经 props 传入，本岛的
 * **首帧渲染即 SSR**，369 条 <Link> 因此进入 HTML。
 *
 * 降级语义保持不变：initialTags === null = 服务端就没取到（HubDegradedNotice
 * + 重试）；此时挂载即自动客户端重取一次（服务端抖动不该逼用户点按钮），
 * 仍失败才停在降级态。重试按钮走 reloadToken，成功后 setTags。
 */

import { useEffect, useState, useMemo } from 'react'
import Link from 'next/link'
import { fetchTags } from '@/lib/navhub-api/catalog';
import type { TagCloudSummary } from '@/lib/tag-cloud-payload';
import { type HubTag } from '@/lib/navhub-api/types';
import { describeDegrade, type DegradeNotice } from '@/lib/degrade'
import { HubDegradedNotice } from '@/components/hub-degraded-notice'
import { Tags, ArrowLeft, Search, Hash, Flame, Video, ArrowRight, ChevronDown } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { EmptyState } from '@/components/ui/empty-state'
import { Button } from '@/components/ui/button'

/**
 * 为什么 1 站标签渲染成 <span> 而不是 <Link>（实测约 710 个）：
 *
 * 1. **自指绕圈**：1 站标签页的全部内容就是这一个站点。用户刚从站点卡片
 *    点进来，再点 #tag 回到「只含它一个」的列表页，原地绕圈；
 * 2. **爬虫零增益**：该页与站点详情页内容重复（薄页），不进 sitemap
 *    （MIN_SITES_FOR_TAG_INDEX=5），页面侧 noindex,follow。从标签云再链出去
 *    只是把抓取预算花在 710 个近重复页上；
 * 3. **可逆、不写死**：标签站数会变（今天 1 站、明天补到 2 站就恢复可链）。
 *    规则按 count 实时判定；页面本身保持 200 可访问——**不要改成 404/301**：
 *    301 不可逆（浏览器与爬虫缓存以月计），而站数变化后本该恢复链接。
 */
const TAG_LINK_MIN = 2

/**
 * 长尾单站档首屏最多渲染多少个 chip（2026-12-01 UI 实测 P1-2）。
 *
 * `/tags` 全量渲染时 597 个可点 chip + 1,616 个单站 span ≈ 5,200 个 DOM 节点，
 * 超过 Lighthouse「excessive DOM size」阈值 3,000 的 1.7 倍。可点 chip 是
 * **内链资产**（597 条 /tags/*），不能为了 DOM 砍掉；但「长尾单站」档渲染的
 * 全是不可点的 `<span>`（SEO 价值为零，见上方 TAG_LINK_MIN 注释），所以只
 * 在这一档做渐进揭示：先 200 个，点「显示剩余」再挂载其余。
 *
 * 默认档（核心主题 597）不变，链接覆盖与 SSR HTML 与改动前一致。
 */
const SINGLE_TIER_PAGE = 200

/** 渲染前归一化标签：部署错位/脏数据只丢坏行，绝不让整页在 filter/map 抛错。 */
function normalizeTags(value: unknown): HubTag[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return []
    const tag = entry as Partial<HubTag>
    if (typeof tag.name !== 'string' || !tag.name.trim()) return []
    if (typeof tag.slug !== 'string' || !tag.slug.trim()) return []
    if (typeof tag.count !== 'number' || !Number.isFinite(tag.count)) return []
    return [{
      id: typeof tag.id === 'string' && tag.id ? tag.id : tag.slug,
      name: tag.name,
      slug: tag.slug,
      count: Math.max(0, Math.floor(tag.count)),
    }]
  })
}

/**
 * 标签云：按标签聚合站点，支持多站 / 全部 / 单站长尾三档过滤与搜索。
 * @param initialTags 服务端直出的核心档标签（count>=2；null 时客户端拉全量）
 * @param initialSummary 全量聚合统计（长尾行不进首屏，页头数字靠它）
 * @returns 标签云
 */
export function TagCloud({
  initialTags,
  initialSummary,
}: {
  initialTags: HubTag[] | null
  initialSummary?: TagCloudSummary | null
}) {
  const safeInitialTags = useMemo(
    () => (Array.isArray(initialTags) ? normalizeTags(initialTags) : null),
    [initialTags],
  )
  const [tags, setTags] = useState<HubTag[]>(safeInitialTags ?? [])
  const [loading, setLoading] = useState(safeInitialTags === null)
  const [searchQuery, setSearchQuery] = useState('')
  /** 标签分层过滤：multi(≥2站核心标签，默认收敛长尾降噪) | all(包含689个单站长尾) | single(仅看长尾标签) */
  const [tierFilter, setTierFilter] = useState<'multi' | 'all' | 'single'>('multi')
  /** 中枢挂了时「共聚合 0 个标签」是假事实，要说清是取不到而不是没有 */
  const [notice, setNotice] = useState<DegradeNotice | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  /** 长尾单站档的渐进揭示步数（见 SINGLE_TIER_PAGE） */
  const [singleVisible, setSingleVisible] = useState(SINGLE_TIER_PAGE)
  /**
   * 首屏只带核心档行（长尾 1,909 条不进 flight，见 lib/tag-cloud-payload）；
   * 切到全部/长尾档时才按需取全量。服务端没取到（initialTags===null）时
   * 挂载即取全量，fullLoaded 随之置真。summary 在全量到手前供页头数字。
   */
  const [fullLoaded, setFullLoaded] = useState(false)
  const [summary, setSummary] = useState<TagCloudSummary | null>(initialSummary ?? null)

  // 触发标签重载：reloadToken +1
  const reload = () => setReloadToken((n) => n + 1)

  useEffect(() => {
    // 首帧有服务端数据时不取（SSR 已给）；服务端没取到（initialTags===null）
    // 或用户点了重试（reloadToken>0）才走客户端 fetch。
    const needsFull = tierFilter !== 'multi' && !fullLoaded
    if (reloadToken === 0 && safeInitialTags !== null && !needsFull) return
    let cancelled = false
    // 按需补长尾时已有核心档在屏，不整页骨架化；只有首屏无数据才 loading
    if (safeInitialTags === null || reloadToken > 0) setLoading(true)
    setNotice(null)
    void fetchTags((error) => {
      if (!cancelled) setNotice(describeDegrade(error, '标签数据'))
    }).then((t) => {
      if (cancelled) return
      const rows = normalizeTags(t)
      // 取回空数组且已有核心档数据：多半是按需取数失败（fetchTags 降级
      // 回 []），保留首屏数据与统计，不把页面清空冒充「没有标签」。
      if (rows.length > 0 || safeInitialTags === null) {
        setTags(rows)
        setSummary(null)
        setFullLoaded(true)
      }
      setLoading(false)
    })
    return () => {
      cancelled = true
    }
  }, [reloadToken, safeInitialTags, tierFilter, fullLoaded])

    const filteredTags = useMemo(() => {
    let list = tags
    if (tierFilter === 'multi') {
      list = list.filter((t) => (Number.isFinite(t.count) ? t.count : 0) >= TAG_LINK_MIN)
    } else if (tierFilter === 'single') {
      list = list.filter((t) => (Number.isFinite(t.count) ? t.count : 0) < TAG_LINK_MIN)
    }
    if (!searchQuery.trim()) return list
    const q = searchQuery.toLowerCase().trim()
    return list.filter((t) => t.name.toLowerCase().includes(q) || t.slug.toLowerCase().includes(q))
  }, [tags, searchQuery, tierFilter])

  const tagStats = useMemo(() => {
    // 全量未到手时 tags 只有核心档，统计必须用服务端聚合 summary，
    // 否则长尾数/覆盖数会被低报成核心档口径。
    if (!fullLoaded && summary) return summary
    const coveredSites = tags.reduce((sum, t) => sum + (Number.isFinite(t.count) ? t.count : 0), 0)
    const heavyTags = tags.filter((t) => t.count >= 10).length
    const multiTags = tags.filter((t) => (Number.isFinite(t.count) ? t.count : 0) >= TAG_LINK_MIN).length
    const singleTags = tags.filter((t) => (Number.isFinite(t.count) ? t.count : 0) < TAG_LINK_MIN).length
    return { total: tags.length, coveredSites, heavyTags, multiTags, singleTags }
  }, [tags, fullLoaded, summary])
  const totalTags = tagStats.total

  return (
    <>
      {/* 沉浸式 Hero 展板（对齐插件市场轮的展板语言：market-hero + 光斑 + 水印图标） */}
      <div className="relative overflow-hidden rounded-2xl border border-border/70 glass-surface market-hero subtle-mesh p-4 sm:p-8 shadow-xs">
        <div aria-hidden className="pointer-events-none absolute -right-12 -top-12 w-64 h-64 bg-indigo-500/10 rounded-full blur-3xl" />
        <div aria-hidden className="pointer-events-none absolute -left-20 bottom-0 w-48 h-48 bg-sky-400/10 rounded-full blur-3xl" />
        <Tags
          aria-hidden
          strokeWidth={1}
          className="pointer-events-none absolute right-5 bottom-5 hidden sm:block w-16 h-16 text-border/70"
        />

        <div className="relative z-10 space-y-3">
          <div className="flex items-center gap-2">
            <Link
              href="/"
              className="inline-flex relative after:absolute after:-inset-y-3.5 after:-inset-x-1.5 after:content-[''] items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors px-2.5 py-1 rounded-md bg-background/60 hover:bg-background border border-border/60"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>返回主页</span>
            </Link>
            <span className="text-border">/</span>
            <Badge variant="outline" className="text-indigo-500 border-indigo-500/30 bg-indigo-500/5 text-xs">
              技术全景索引
            </Badge>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div className="max-w-2xl">
              <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-indigo-500/10 text-indigo-500 border border-indigo-500/20 shadow-xs">
                  <Tags className="w-5 h-5 sm:w-6 sm:h-6" />
                </div>
                <span>全景技术标签索引云</span>
              </h1>
              <p className="text-xs sm:text-sm text-muted-foreground mt-1.5 leading-relaxed">
                {notice
                  ? '标签统计暂时取不回来，下方数量不代表真实收录情况。'
                  : `共聚合 ${totalTags} 个技术与生态领域标签。点击任意标签下钻查看归类工具，或在右侧实时过滤搜索。`}
              </p>
            </div>

            {/* 即时搜索框 */}
            <div className="relative w-full sm:w-64 shrink-0">
              <Search className="w-4 h-4 absolute left-3 top-2.5 text-muted-foreground" />
              <Input aria-label="搜索标签名称或技术栈"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索标签名称或技术栈..."
                className="pl-9 h-9 text-xs sm:text-sm rounded-xl border-border/70 bg-background/90"
              />
            </div>
          </div>

          <div className="mt-5 pt-4 border-t border-border/50 flex flex-col sm:flex-row sm:flex-wrap sm:items-center justify-between gap-3">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5 p-1 rounded-xl bg-background/80 border border-border/60">
              <button
                type="button"
                onClick={() => setTierFilter('multi')}
                className={`px-3 py-1 text-xs rounded-lg font-medium transition-all ${
                  tierFilter === 'multi'
                    ? 'bg-primary text-primary-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                核心主题 ({tagStats.multiTags})
              </button>
              <button
                type="button"
                onClick={() => setTierFilter('all')}
                className={`px-3 py-1 text-xs rounded-lg font-medium transition-all ${
                  tierFilter === 'all'
                    ? 'bg-primary text-primary-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                全部标签 ({totalTags})
              </button>
              <button
                type="button"
                onClick={() => setTierFilter('single')}
                className={`px-3 py-1 text-xs rounded-lg font-medium transition-all ${
                  tierFilter === 'single'
                    ? 'bg-primary text-primary-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                长尾单站 ({tagStats.singleTags})
              </button>
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-2 sm:justify-end">
            <span className="inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 px-2.5 py-1 rounded-full border border-indigo-500/25 bg-indigo-500/5 text-xs text-indigo-700 dark:text-indigo-400">
              <Tags className="w-3 h-3" />
              共 {totalTags} 个标签
            </span>
            <span className="inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 px-2.5 py-1 rounded-full border border-primary/25 bg-primary/5 text-xs text-primary">
              <Flame className="w-3 h-3" />
              热门（≥10）{tagStats.heavyTags} 个
            </span>
            <span className="inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 px-2.5 py-1 rounded-full border border-border/60 bg-background/60 text-xs text-muted-foreground">
              <Hash className="w-3 h-3 text-border" />
              覆盖 {tagStats.coveredSites} 次归类
            </span>
            </div>
          </div>
        </div>
      </div>

      {/* 跨生态技术视频联动横幅 */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-xl border border-blue-500/25 bg-blue-500/5 text-xs text-foreground">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-blue-500/10 text-blue-700 dark:text-blue-400 flex items-center justify-center shrink-0">
            <Video className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="font-semibold text-foreground truncate">
              按技术栈查找精选视频教程
            </div>
            <div className="text-[11px] text-muted-foreground truncate">
              在视频库中输入任意技术标签（如 React, Docker, Python），直达高清课程
            </div>
          </div>
        </div>
        <Button asChild size="sm" variant="outline" className="text-xs shrink-0 self-start sm:self-auto border-blue-500/30 text-blue-700 dark:text-blue-400 hover:bg-blue-500/10">
          <Link href="/videos">
            <span>浏览视频教程</span>
            <ArrowRight className="w-3.5 h-3.5 ml-1" />
          </Link>
        </Button>
      </div>

      {notice && <HubDegradedNotice notice={notice} onRetry={reload} />}

      {loading ? (
        <div
          aria-busy="true"
          aria-live="polite"
          aria-label="正在加载标签云"
          className="rounded-2xl border border-border/60 bg-card/50 p-5 sm:p-7 backdrop-blur-xs shadow-2xs"
        >
          <span className="sr-only">正在加载全景技术标签…</span>
          <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
            {Array.from({ length: 24 }).map((_, i) => (
              <div
                key={i}
                className="h-8 rounded-xl bg-muted/70 animate-pulse"
                style={{ width: `${[72, 96, 64, 120, 84, 108, 76, 132][i % 8]}px` }}
              />
            ))}
          </div>
        </div>
      ) : totalTags === 0 ? (
        <EmptyState
          icon={Tags}
          iconTone="warning"
          title={notice ? '本次未能取回标签数据' : '暂无标签数据'}
          description={
            notice
              ? '中枢暂时不可用，标签统计没有取回来；这不代表站点没有标签。'
              : '收录站点补齐标签后，这里会出现可按热度浏览的标签云。'
          }
          action={
            <Button asChild size="sm" variant="outline" className="text-xs">
              <Link href="/">去主页浏览站点</Link>
            </Button>
          }
        />
      ) : filteredTags.length === 0 ? (
        <EmptyState
          icon={Search}
          iconTone="muted"
          title={`暂未找到与 “${searchQuery}” 匹配的技术标签`}
          description={<>标签并没有丢：共有 {totalTags} 个标签，只是当前关键词没匹配到。</>}
          action={
            <Button size="sm" variant="outline" className="text-xs" onClick={() => setSearchQuery('')}>
              清除搜索
            </Button>
          }
        />
      ) : (
        <>
          {tierFilter === 'multi' && tagStats.singleTags > 0 && !searchQuery && (
            <div className="flex items-center justify-between gap-2 px-4 py-2.5 rounded-xl border border-border/60 bg-muted/20 text-xs text-muted-foreground">
              <span>
                已为您收敛 <strong>{tagStats.singleTags}</strong> 个仅被 1 站引用的长尾标签，当前展示 <strong>{filteredTags.length}</strong> 个可探索核心主题。
              </span>
              <button
                type="button"
                onClick={() => setTierFilter('all')}
                className="inline-flex min-h-6 items-center gap-1 py-1 text-primary hover:underline font-medium shrink-0"
              >
                展开全部标签
                <ChevronDown className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 sm:gap-3 p-3.5 sm:p-7 rounded-2xl border border-border/60 bg-card/60 backdrop-blur-xs shadow-2xs">
          {(tierFilter === 'single' && !searchQuery
            ? filteredTags.slice(0, singleVisible)
            : filteredTags
          ).map((t) => {
            const isHeavy = t.count >= 10
            const isMedium = t.count >= 4
            const count = Number.isFinite(t.count) ? t.count : 0
            const linkable = count >= TAG_LINK_MIN
            const chipClass = `inline-flex min-h-10 items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-xl border transition-all duration-150 ${
              linkable ? 'transform hover:scale-105 active:scale-95' : 'cursor-default'
            } ${
              isHeavy
                ? 'bg-primary/10 hover:bg-primary/15 border-primary/30 text-primary font-semibold shadow-2xs'
                : isMedium
                ? 'bg-card hover:bg-accent border-border/80 text-foreground font-medium shadow-2xs'
                : 'bg-muted/40 hover:bg-muted/80 border-border/50 text-muted-foreground hover:text-foreground text-xs'
            }`
            const chipInner = (
              <>
                {/* 2026-12-01 P1-2：原为每个 chip 内联一枚 <Hash> SVG（图标 + path
                    两个节点）。597 个 chip 就是 1,194 个纯装饰节点，改成文本井号
                    后视觉几乎一致，DOM 少一层。aria-hidden 保证读屏不念「#」。 */}
                <span aria-hidden className="text-[11px] leading-none text-muted-foreground">#</span>
                <span className="text-xs sm:text-sm">{t.name}</span>
                <span
                  className={`text-xs font-mono px-2 py-0.5 rounded-full ${
                    isHeavy
                      ? 'bg-primary text-primary-foreground font-bold'
                      : 'bg-muted text-muted-foreground border border-border/40'
                  }`}
                >
                  {count}
                </span>
              </>
            )
            // ≥2 站：真链接（slug 形态，与 sitemap / 详情页同一编码规则）
            // 1 站：<span> 断链——理由见文件顶部 TAG_LINK_MIN 注释块
            return linkable ? (
              <Link
                key={t.id}
                href={'/tags/' + encodeURIComponent(t.slug)}
                data-tag-tier="multi"
                className={chipClass}
                title={`${count} 个站点收录`}
              >
                {chipInner}
              </Link>
            ) : (
              <span
                key={t.id}
                data-tag-tier="single"
                className={chipClass}
                title={`仅 ${count} 个站点收录`}
              >
                {chipInner}
              </span>
            )
          })}
          {tierFilter === 'single' && !searchQuery && filteredTags.length > singleVisible ? (
            <button
              type="button"
              onClick={() => setSingleVisible((n) => n + SINGLE_TIER_PAGE)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-dashed border-border-strong bg-background/80 px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:border-primary/40 hover:text-primary cursor-pointer"
            >
              显示剩余 {filteredTags.length - singleVisible} 个长尾标签
            </button>
          ) : null}
        </div>
        </>
      )}
    </>
  )
}
