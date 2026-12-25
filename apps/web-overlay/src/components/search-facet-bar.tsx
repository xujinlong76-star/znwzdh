'use client'

import { useState } from 'react'
import Link from 'next/link'
import { ChevronDown, SlidersHorizontal, X } from 'lucide-react'
import { searchHref } from '@/lib/search-page'
import { cn } from '@/lib/utils'

/**
 * 搜索结果页的正交分面筛选栏（服务端渲染，URL 即状态）。
 *
 * 为什么必须在前台透出：底层 site_facets 早已支持「付费模式 / 运行平台 /
 * 产品形态 / 语言 / 场景」五组正交维度，但此前只存在于 API 与管理端。
 * 用户找工具的真实需求恰恰是复合维度（如「开源 + Web + 自托管」），
 * 两级分类树无法表达——这是信息组织 MECE 破裂的直接解法。
 *
 * 全部用 <Link rel="nofollow">：筛选态可分享、可回退；nofollow 断爬虫沿
 * 分面组合链接图的扩散（2026-12-24 分面爬取防御小步 2），用户点击不受影响。
 * 单选维度（pricing）
 * 点击即替换，多选维度（platform/form）点击即增删。
 *
 * 移动端（<640）默认折叠（同行设计 P0-2）：五组分面在 390 纵向堆约 300px，
 * 搜索页首屏 0 条结果。折叠只影响显隐（客户端 state），链接与 URL 语义不变；
 * 桌面端恒展开。已选计数在折叠态标题行可见，不藏已生效的筛选。
 */

interface FacetOptionWithCount {
  value: string
  label: string
  labelEn?: string
  count: number
}

export interface FacetGroup {
  key: string
  label: string
  labelEn?: string
  description?: string
  multiselect?: boolean
  options: FacetOptionWithCount[]
}

interface SearchFacetBarProps {
  groups: FacetGroup[]
  q: string
  tag: string | null
  category: string | null
  selected: Record<string, string[]>
}

/** 生成「切换某个分面值」后的 URL */
function toggleHref(
  props: Omit<SearchFacetBarProps, 'groups'>,
  key: string,
  value: string,
  multiselect: boolean,
): string {
  const current = props.selected[key] ?? []
  const has = current.includes(value)
  let next: string[]
  if (multiselect) {
    next = has ? current.filter((v) => v !== value) : [...current, value]
  } else {
    // 单选：点已选中项＝取消；点其它值＝替换
    next = has ? [] : [value]
  }
  const facets: Record<string, string[]> = { ...props.selected, [key]: next }
  return searchHref({ q: props.q, tag: props.tag, category: props.category, facets })
}

/** 清除全部分面，保留查询词/标签/分类 */
function clearHref(props: Omit<SearchFacetBarProps, 'groups'>): string {
  return searchHref({ q: props.q, tag: props.tag, category: props.category })
}

/**
 * 搜索分面栏：按维度展示筛选选项，只展示有数据的维度。
 * @param groups 分面分组
 * @param q 当前搜索词
 * @param tag 当前标签
 * @param category 当前分类
 * @param selected 已选分面
 * @returns 搜索分面栏；无可用维度返回 null
 */
export function SearchFacetBar({ groups, q, tag, category, selected }: SearchFacetBarProps) {
  const [mobileExpanded, setMobileExpanded] = useState(false)
  // 只展示有数据的维度：空维度画出来只是一排点不动的按钮。
  // 零计数选项同样隐藏（桌面深测：筛选区多项 0 计数），已选中的除外——
  // 已生效的筛选必须可见、可清，哪怕当前分布里计数为 0。
  const visible = groups
    .map((g) => ({
      ...g,
      options: g.options.filter(
        (opt) => opt.count > 0 || (selected[g.key] ?? []).includes(opt.value),
      ),
    }))
    .filter((g) => g.options.length > 0)
  if (visible.length === 0) return null

  const selectedCount = Object.values(selected).reduce((n, v) => n + v.length, 0)
  // /api/facets 给的是全站（或分类内）启用站点分布（含巡检异常站），
  // 不随查询词或已选分面收窄；带 q/tag/已选分面时标注口径，避免误读为结果内计数。
  const countsAreSiteWide = Boolean(q || tag || selectedCount > 0)
  const base = { q, tag, category, selected }
  // 高频决策快选只从真实可见（count>0 或已选）的受控词派生，零假标签/零凑数。
  const QUICK_DECISION_TARGETS: Array<{ key: string; value: string }> = [
    { key: 'pricing', value: 'free' },
    { key: 'pricing', value: 'open_source' },
    { key: 'language', value: 'zh' },
    { key: 'feature', value: 'no_login' },
  ]
  const quickPicks = QUICK_DECISION_TARGETS.flatMap(({ key, value }) => {
    const group = visible.find((g) => g.key === key)
    const opt = group?.options.find((o) => o.value === value)
    if (!group || !opt) return []
    return [{ group, opt, active: (selected[key] ?? []).includes(value) }]
  })

  return (
    <section
      aria-label="分面筛选"
      className="space-y-2 rounded-2xl border border-border/70 bg-card/50 p-2.5 sm:space-y-2.5 sm:p-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <SlidersHorizontal className="h-3.5 w-3.5 text-indigo-500" aria-hidden />
          多维筛选
          {countsAreSiteWide ? (
            <span className="font-normal text-muted-foreground">（计数为全站分布）</span>
          ) : null}
          {selectedCount > 0 ? (
            <span className="rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-mono text-primary">
              已选 {selectedCount}
            </span>
          ) : null}
        </h2>
        <span className="flex items-center gap-2">
          {selectedCount > 0 ? (
            <Link
              rel="nofollow"
              href={clearHref(base)}
              className="inline-flex min-h-11 items-center gap-0.5 rounded-lg px-2 text-[11px] text-muted-foreground hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:min-h-8"
            >
              <X className="h-3 w-3" aria-hidden />
              清空筛选
            </Link>
          ) : null}
          <button
            type="button"
            onClick={() => setMobileExpanded((v) => !v)}
            aria-expanded={mobileExpanded}
            className="inline-flex min-h-11 items-center gap-0.5 rounded-lg border border-border/60 bg-muted/40 px-3 py-1.5 text-[11px] font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer sm:hidden"
          >
            {mobileExpanded ? '收起' : '展开'}
            <ChevronDown className={cn('h-3 w-3 transition-transform', mobileExpanded && 'rotate-180')} aria-hidden />
          </button>
        </span>
      </div>

      {quickPicks.length > 0 ? (
        <div
          data-decision-quick-filters
          aria-label="高频决策筛选"
          className="flex flex-wrap items-center gap-1.5 border-b border-border/50 pb-2"
        >
          <span className="text-[11px] font-medium text-muted-foreground">高频决策</span>
          {quickPicks.map(({ group, opt, active }) => (
            <Link
              rel="nofollow"
              key={`quick:${group.key}:${opt.value}`}
              href={toggleHref(base, group.key, opt.value, group.multiselect === true)}
              aria-current={active ? true : undefined}
              className={
                active
                  ? 'inline-flex min-h-11 items-center gap-1 rounded-full border border-primary bg-primary/10 px-3 py-1 text-[11px] font-semibold text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:min-h-8'
                  : 'inline-flex min-h-11 items-center gap-1 rounded-full border border-border/70 bg-card px-3 py-1 text-[11px] font-medium text-foreground transition-colors hover:border-primary/40 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:min-h-8'
              }
            >
              <span>{opt.label}</span>
              <span className={cn('font-mono text-[10px]', active ? 'text-primary' : 'text-muted-foreground')}>
                {opt.count}
              </span>
            </Link>
          ))}
        </div>
      ) : null}

      <dl className={cn('space-y-2', mobileExpanded ? 'block' : 'hidden sm:block')}>
        {visible.map((group) => {
          const picked = selected[group.key] ?? []
          const multiselect = group.multiselect === true
          return (
            <div key={group.key} className="flex flex-col gap-1 sm:flex-row sm:items-start sm:gap-2.5">
              <dt className="shrink-0 pt-0.5 text-[11px] font-medium text-muted-foreground sm:w-16">
                {group.label}
              </dt>
              <dd className="flex flex-wrap gap-1.5">
                {group.options.map((opt) => {
                  const active = picked.includes(opt.value)
                  return (
                    <Link
                      rel="nofollow"
                      key={opt.value}
                      href={toggleHref(base, group.key, opt.value, multiselect)}
                      aria-current={active ? true : undefined}
                      title={opt.labelEn ? opt.label + ' · ' + opt.labelEn : opt.label}
                      className={
                        active
                          ? 'inline-flex min-h-11 items-center gap-1 rounded-lg border border-primary/40 bg-primary/10 px-2.5 py-1 text-[11px] font-medium text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:min-h-8'
                          : 'inline-flex min-h-11 items-center gap-1 rounded-lg border border-border/60 bg-background/60 px-2.5 py-1 text-[11px] text-muted-foreground transition-colors hover:border-primary/30 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:min-h-8'
                      }
                    >
                      <span>{opt.label}</span>
                      <span className={cn('font-mono text-[10px]', active ? 'text-primary' : 'text-muted-foreground')}>
                        {opt.count}
                      </span>
                    </Link>
                  )
                })}
              </dd>
            </div>
          )
        })}
      </dl>
    </section>
  )
}
