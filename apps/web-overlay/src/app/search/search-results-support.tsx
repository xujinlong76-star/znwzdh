import Link from 'next/link'
import { Store } from 'lucide-react'
import { Fragment } from 'react'
import { highlightParts } from '@/lib/highlight'
import { pluginDetailHref } from '@/lib/plugins/detail-href'
import type { HubPluginSearchResponse } from '@/lib/navhub-api/plugins';

/**
 * /search 结果页 support：命中高亮与插件市场分区（自 search-results.tsx 提取，
 * 文件行数棘轮拆分；纯服务端组件，无客户端状态）。
 */

/** 字面命中高亮：复用客户端同款 highlightParts（多词 / 正则转义 / 代理对安全） */
export function Highlight({ text, query }: { text: string; query: string }) {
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
