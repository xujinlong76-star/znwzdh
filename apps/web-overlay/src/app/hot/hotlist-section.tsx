'use client'

/**
 * /hot trending 页签的全网热榜分源列表（2026-11-29 真实热榜轮）。
 *
 * 复用 /brief 的 SourceColumn / HotRow 模式（同结构、同空态口径、同
 * 新鲜度副行），只改两处：每源展示全部 50 条（/brief 只取前 30 条），
 * 全空态的主行动改为「先看最新入库榜」（/brief 的空态主行动是去 /hot，
 * 在 /hot 自己身上不能再指回自己）。
 *
 * 诚实口径（与 /brief 一致）：
 *  - 默认不去重、只用源内 rank，跨源不混算、不排总榜、不展示序号
 *    （各源热度口径不同，序号会暗示并不存在的统一排名）；
 *  - hotValue 为 null 的源（如百度）不编造数值，直接不显示；
 *  - 知乎 0 条按源空态如实标注；快手未覆盖走 uncovered.reason 原文；
 *  - 全源皆空时显示诚实空态，绝不编造数据。
 */
import Link from 'next/link'
import { ExternalLink, Flame, Search } from 'lucide-react'
import { safeHref } from '@/lib/safe-url'
import { Button } from '@/registry/new-york/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import {
  hotlistEmptyVariant,
  hotlistSourceEmptyCopy,
  hotlistSourceStatusLabel,
} from '@/lib/empty-states'
import { formatHotValue } from '@/lib/format-hot-value'
import { formatFreshness, formatFullTimestamp, formatHotlistSubline } from '@/lib/relative-time'
import type { HubHotlist, HubHotlistItem, HubHotlistSource } from '@/lib/server/brief'
import HotlistFreshness from '../brief/hotlist-freshness'
import { formatHotlistClock, hotlistTotalCount, sortHotlistSources } from '@/lib/hotlist-view'

function HotRow({ item }: { item: HubHotlistItem }) {
  const hot = formatHotValue(item.hotValue)
  return (
    // 标题外链与站内搜是两个并列的独立链接：站内搜绝不嵌进标题 <a> 里，
    // 标题仍是直达原平台的主链路，搜按钮只做站内跳转（同页，不开新标签）。
    // 不展示 item.rank：各源热度口径不同、部分源无数值热度，
    // 序号会暗示并不存在的统一排名；只并列展示标题与链接。
    // 热词行不做 reportClick 上报：热词是外站内容、不是本站点，
    // 点开即离站，无站内点击可统计（与 /hot 站点卡的 handleSiteClick 区分开）。
    <li className="flex items-center gap-1">
      <a
        href={safeHref(item.url)}
        target="_blank"
        rel="noopener noreferrer"
        className="flex min-w-0 flex-1 items-baseline gap-2 rounded-md px-1 py-1 hover:bg-accent transition-colors"
      >
        <span className="min-w-0 flex-1 truncate text-sm">{item.title}</span>
        {item.hotLabel ? <span className="shrink-0 text-[10px] text-orange-700 dark:text-orange-400">{item.hotLabel}</span> : null}
        {hot ? <span className="shrink-0 text-xs text-muted-foreground">{hot}</span> : null}
      </a>
      <Link
        href={`/search?q=${encodeURIComponent(item.title)}`}
        aria-label={`站内搜「${item.title}」`}
        title={`站内搜「${item.title}」`}
        className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-link"
      >
        <Search className="h-3.5 w-3.5" aria-hidden />
        <span>站内搜</span>
      </Link>
    </li>
  )
}

function HotlistSourceColumn({ source }: { source: HubHotlistSource }) {
  const clock = formatHotlistClock(source.fetchedAt)
  const subline = formatHotlistSubline(source.status, source.fetchedAt)
  return (
    <section aria-label={source.name} className="min-w-0 rounded-xl border bg-card p-4">
      <header className="mb-2 flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">{source.name}</h3>
        <a
          href={safeHref(source.homeUrl)}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          完整榜单 <ExternalLink className="h-3 w-3" aria-hidden />
        </a>
      </header>
      <HotlistFreshness
        status={source.status}
        fetchedAt={source.fetchedAt}
        clock={clock}
        ssrText={subline}
      />
      {source.items.length > 0 ? (
        <ol className="space-y-0.5">
          {source.items.map((item) => (
            <HotRow key={`${source.id}-${item.rank}`} item={item} />
          ))}
        </ol>
      ) : (
        <div className="py-4 text-center space-y-2">
          <p className="text-xs text-muted-foreground">{hotlistSourceEmptyCopy(source).why}</p>
          <a
            href={safeHref(source.homeUrl)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center gap-1 text-xs text-link hover:underline"
          >
            {hotlistSourceEmptyCopy(source).actionLabel}
            <ExternalLink className="h-3 w-3" aria-hidden />
          </a>
        </div>
      )}
    </section>
  )
}

function UncoveredNote({ uncovered }: { uncovered: HubHotlist['uncovered'] }) {
  if (uncovered.length === 0) return null
  return (
    <div className="mt-4 rounded-xl border border-dashed p-4 text-xs leading-relaxed text-muted-foreground">
      <p className="mb-1 font-medium text-foreground">暂未覆盖的平台</p>
      <ul className="list-disc space-y-1 pl-4">
        {uncovered.map((u) => (
          <li key={u.id}>
            {u.name}：{u.reason}（可先去
            <a href={safeHref(u.homeUrl)} target="_blank" rel="noopener noreferrer" className="text-link hover:underline">
              官方热榜页
            </a>
            看）
          </li>
        ))}
      </ul>
    </div>
  )
}

export default function HotlistSection({
  hotlist,
  filteredHotlist,
  filterQuery,
  onClearFilter,
  onGoNewTab,
}: {
  /** 未过滤的整榜：全空判定只看它（筛空不是全空） */
  hotlist: HubHotlist
  /** 按筛选词过滤后的整榜（空词时与 hotlist 同对象） */
  filteredHotlist: HubHotlist
  filterQuery: string
  onClearFilter: () => void
  /** 全空态主行动：切到「最新入库榜」 */
  onGoNewTab: () => void
}) {
  const variant = hotlistEmptyVariant(hotlist)
  if (variant) {
    const neverFetched = variant === 'never-fetched'
    return (
      <div className="space-y-4">
        <EmptyState
          icon={Flame}
          iconTone="warning"
          title={neverFetched ? '全网热榜还在等第一次抓取' : '全网热榜这次没能取回数据'}
          description={
            neverFetched
              ? '热榜每小时从各平台抓一次；到现在还没成功抓到过一次，第一轮抓取还没完成，所以这里暂时是空的——不是坏了，也不是你操作错了。最新入库榜一直有内容，先去那里看看；过一会儿再回来，全网热榜就有了。'
              : '各平台抓取都失败了，而且之前没有成功的缓存可以顶上，所以这里是空的——不是本站没有热榜。先看最新入库榜，稍后再回来看看。'
          }
          action={
            <Button type="button" size="sm" variant="outline" className="text-xs min-h-11" onClick={onGoNewTab}>
              先看最新入库榜
            </Button>
          }
        />
        {/* 全空态补充信息（与 /brief 同口径）：六源状态 + 上次成功抓取行。
            generatedAt 为 null 时明说「从未成功抓取过」，不留空、不编造时间。 */}
        <div className="mx-auto max-w-lg rounded-xl border bg-card p-4 text-left">
          <p className="mb-2 text-sm font-medium text-foreground">六源状态</p>
          <ul className="space-y-1.5">
            {hotlist.sources.map((source) => (
              <li key={source.id} className="flex items-center justify-between gap-2 text-sm">
                <span className="text-foreground">{source.name}</span>
                <span className="flex items-center gap-3">
                  <span className="text-muted-foreground">{hotlistSourceStatusLabel(source.status)}</span>
                  <a
                    href={safeHref(source.homeUrl)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-11 items-center gap-1 text-link hover:underline"
                  >
                    官方榜单 <ExternalLink className="h-3 w-3" aria-hidden />
                  </a>
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-3 border-t pt-2 text-sm text-muted-foreground">
            {hotlist.generatedAt === null
              ? '从未成功抓取过'
              : `上次成功抓取：${formatFreshness(hotlist.generatedAt) ?? '时间未知'}（${formatFullTimestamp(hotlist.generatedAt) ?? '时间未知'}）`}
          </p>
        </div>
        <UncoveredNote uncovered={hotlist.uncovered} />
      </div>
    )
  }

  if (hotlistTotalCount(filteredHotlist) === 0) {
    return (
      <EmptyState
        icon={Search}
        iconTone="muted"
        title="未找到匹配的热词"
        description={`未搜索到包含 “${filterQuery}” 的热词`}
        action={
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="text-xs min-h-11"
            onClick={onClearFilter}
          >
            清空筛选条件
          </Button>
        }
      />
    )
  }

  return (
    <div>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {sortHotlistSources(filteredHotlist.sources).map((source) => (
          <HotlistSourceColumn key={source.id} source={source} />
        ))}
      </div>
      <UncoveredNote uncovered={hotlist.uncovered} />
    </div>
  )
}
