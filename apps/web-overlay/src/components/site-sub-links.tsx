'use client'

/**
 * 详情页官网子站快捷入口（2026-12-24 谷歌样板，只增不删；设计方案线C对齐）。
 *
 * 类型决定骨架（h2 文案/分组词表/默认态）、数据决定密度（Top 条长按知名度
 * 集中度 8–16）、知名度决定顺序。两态单 DOM：甲「知名 Top 条」与乙「分组
 * 卡片墙」是同一份链接的两种排布（CSS order + 视觉收起），不重复输出链接；
 * 折叠不用 display:none 藏链接，链接全量进 SSR HTML。
 * 组数 ≥5 时乙态默认展开前 2 组（390 只展开第 1 组），余组折叠为标题行。
 * 无子站链接时整区不渲染，小站零影响。
 */

import { useState, type CSSProperties } from 'react'
import { ChevronDown, LayoutGrid } from 'lucide-react'
import { SiteOutboundLink } from '@/components/site-outbound-link'
import { safeHref } from '@/lib/safe-url'
import { cn } from '@/lib/utils'
import {
  directSubLinks,
  groupSubLinks,
  resolveSubLinkTemplate,
  sortSubLinks,
  subLinksDensityTier,
  subLinksTopCount,
  subLinkTemplateDefaultExpanded,
  SUB_LINK_TEMPLATE_TITLES,
  type SiteSubLink,
  type SiteSubLinkTemplate,
} from '@/lib/site-sub-links'

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

const VISUALLY_COLLAPSED = 'sl-collapsed'

export function SiteSubLinks({
  siteTitle,
  siteUrl,
  actions,
  externalRel,
  template,
  categoryTitle,
  tags,
  defaultExpanded,
}: {
  siteTitle: string
  siteUrl?: string | null
  actions?: SiteSubLink[]
  externalRel: string
  /** 数据显式指定的站点类型模板（人工标）；缺省按分类/标签/形态自动匹配 */
  template?: SiteSubLinkTemplate | string | null
  categoryTitle?: string | null
  tags?: readonly string[]
  /** 覆盖模板默认展开态（选型对照用） */
  defaultExpanded?: boolean
}) {
  const links = sortSubLinks(directSubLinks(actions))
  const resolvedTemplate = resolveSubLinkTemplate({ template, categoryTitle, tags, siteUrl, links })
  const groups = groupSubLinks(links, resolvedTemplate)
  const foldableGroups = groups.length >= 5
  const [expanded, setExpanded] = useState(
    defaultExpanded ?? subLinkTemplateDefaultExpanded(resolvedTemplate),
  )
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(
    () => new Set(groups.slice(0, foldableGroups ? 2 : groups.length).map((g) => g.group)),
  )
  const [touchedGroups, setTouchedGroups] = useState<ReadonlySet<string>>(new Set())
  const [query, setQuery] = useState('')
  if (links.length === 0) return null

  const topCount = subLinksTopCount(links)
  const topIds = new Set(links.slice(0, topCount).map((l) => l.id))
  const rankOf = new Map(links.map((l, i) => [l.id, i]))
  const collapsible = links.length > topCount
  const title = SUB_LINK_TEMPLATE_TITLES[resolvedTemplate]

  let sequence = 0
  const toggleGroup = (group: string) => {
    setTouchedGroups((prev) => new Set(prev).add(group))
    setOpenGroups((prev) => {
      const next = new Set(prev)
      if (next.has(group)) next.delete(group)
      else next.add(group)
      return next
    })
  }

  return (
    <section
      aria-label={`${siteTitle} ${title}`}
      data-sub-links
      data-sub-links-template={resolvedTemplate}
      data-sub-links-state={expanded ? 'wall' : 'top'}
      className="space-y-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-bold text-foreground sm:text-base">
          <LayoutGrid className="h-4 w-4 text-primary" />
          <span>{title}</span>
        </h2>
        <span className="font-mono text-xs text-muted-foreground">
          共 {links.length} 个 · 按知名度排序
        </span>
      </div>

      {subLinksDensityTier(links.length) === 'L' && expanded && (
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={`速搜 ${links.length} 个子站（名称/说明/域名）`}
          aria-label="速搜子站"
          className="min-h-11 w-full rounded-xl border border-border/70 bg-card px-3.5 py-2 text-sm text-foreground shadow-2xs placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        />
      )}

      <div
        data-sub-links-wall
        className={cn(
          'relative',
          expanded
            ? 'grid grid-cols-2 gap-2.5 sm:grid-cols-6 lg:grid-cols-12'
            : // 甲：390 横滑单行（露半个暗示可滑），桌面 6 列网格（Top12=2×6）
              'flex snap-x gap-2.5 overflow-x-auto pb-1 sm:grid sm:snap-none sm:grid-cols-6 sm:overflow-visible sm:pb-0',
        )}
      >
        {groups.map((group, groupIndex) => {
          const groupOpen = openGroups.has(group.group)
          const headerOrder = sequence++
          const groupSpanClass =
            group.links.length === 1
              ? 'sl-g1'
              : group.links.length === 2
                ? 'sl-g2'
                : group.links.length === 3
                  ? 'sl-g3'
                  : 'sl-g4'
          return [
            <h3
              key={`h-${group.group}`}
              aria-hidden={!expanded || undefined}
              style={{ order: expanded ? headerOrder : 9999 } as CSSProperties}
              className={cn(
                'col-span-full flex items-center gap-2 text-xs font-bold tracking-wide text-muted-foreground',
                groupIndex > 0 && 'mt-1.5',
                (!expanded ||
                  (query.trim() &&
                    !group.links.some((l) =>
                      `${l.label} ${l.description ?? ''} ${l.group ?? ''} ${hostOf(l.urlTemplate)}`
                        .toLowerCase()
                        .includes(query.trim().toLowerCase()),
                    ))) &&
                  VISUALLY_COLLAPSED,
              )}
            >
              <span className="inline-block h-3.5 w-1 shrink-0 bg-primary" aria-hidden />
              {foldableGroups ? (
                <button
                  type="button"
                  aria-expanded={groupOpen}
                  tabIndex={expanded ? undefined : -1}
                  onClick={() => toggleGroup(group.group)}
                  className="flex min-h-8 items-center gap-1.5 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  {group.group} {group.links.length} 个 {groupOpen ? '▾' : '▸'}
                </button>
              ) : (
                <>{group.group} {group.links.length} 个</>
              )}
            </h3>,
            ...group.links.map((link, linkIndex) => {
              const cardOrder = sequence++
              const inTop = topIds.has(link.id)
              const q = query.trim().toLowerCase()
              const matches =
                !q ||
                `${link.label} ${link.description ?? ''} ${link.group ?? ''} ${hostOf(link.urlTemplate)}`
                  .toLowerCase()
                  .includes(q)
              const visible = expanded ? (q ? matches : groupOpen) : inTop
              // 390 乙态只展开第 1 组：第 2 组未手动操作前在小屏视觉收起
              const mobileCollapsed =
                expanded && groupIndex === 1 && foldableGroups && !touchedGroups.has(group.group)
              const isOddLast =
                group.links.length >= 3 &&
                group.links.length % 2 === 1 &&
                linkIndex === group.links.length - 1
              return (
                <SiteOutboundLink
                  key={link.id}
                  href={safeHref(link.urlTemplate)}
                  title={link.label}
                  rel={externalRel}
                  style={(expanded || inTop ? { order: expanded ? cardOrder : rankOf.get(link.id) } : undefined) as CSSProperties}
                  className={cn(
                    'sl-card',
                    expanded && groupSpanClass,
                    expanded && isOddLast && 'sl-odd-last',
                    !expanded && 'w-40 sm:w-auto',
                    !visible && VISUALLY_COLLAPSED,
                    mobileCollapsed && 'sl-mobile-collapsed',
                  )}
                >
                  {/* 紧凑图标：既有图标管线解析（本地品牌图/代理 favicon），
                      不用 SiteFavicon 重标记，守 SSR 预算（§4.3） */}
                  {/* 图标走既有代理管线（与 SiteFavicon 兜底同址），紧凑标记守 SSR 预算 */}
                  <img src={`/api/hub/assets/icon?url=${encodeURIComponent(link.urlTemplate)}`} alt="" />
                  <b>{link.label}</b>
                  <small>{link.description}</small>
                  <i>{hostOf(link.urlTemplate)}</i>
                </SiteOutboundLink>
              )
            }),
          ]
        })}
      </div>

      {collapsible && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
          className="flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl border border-border/70 bg-card px-4 py-2.5 text-sm font-semibold text-foreground shadow-2xs transition-all hover:border-primary hover:bg-primary/5 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          {expanded ? `收起，只看知名 Top ${topCount}` : `展开全部 ${links.length} 个`}
          <ChevronDown className={cn('h-4 w-4 transition-transform', expanded && 'rotate-180')} />
        </button>
      )}
    </section>
  )
}
