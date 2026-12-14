'use client'

/**
 * /search 结果列表的网络模式客户端岛（保持 search-results.tsx 为纯 RSC）。
 *
 * 通过外层容器上的 data-cn-direct-only="true" + globals.css 规则隐藏
 * data-proxy-required="true" 的结果行：0 布局抖动、100% 保留服务端 SEO HTML，
 * 并在隐藏海外站时于列表顶部渲染防死胡同国内平替自救条。
 */
import type { ReactNode } from 'react'
import Link from 'next/link'
import { ArrowRight } from 'lucide-react'
import { useNetworkMode } from '@/lib/network-mode'
import { NetworkModeToggle } from '@/components/network-mode-toggle'

interface SearchResultsNetworkScopeProps {
  query: string
  proxyTitles: string[]
  children: ReactNode
}

export function SearchResultsNetworkScope({
  query,
  proxyTitles,
  children,
}: SearchResultsNetworkScopeProps) {
  const { isCnDirectOnly, setMode } = useNetworkMode()
  const hiddenCount = isCnDirectOnly ? proxyTitles.length : 0
  const sampleTitle = proxyTitles[0] || query.trim()

  return (
    <div
      className="space-y-2.5"
      data-cn-direct-only={isCnDirectOnly ? 'true' : undefined}
      data-testid="search-results-network-scope"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <NetworkModeToggle />
        {hiddenCount > 0 ? (
          <div
            data-testid="search-page-proxy-rescue"
            className="flex flex-wrap items-center gap-2 rounded-xl border border-success/30 bg-success/10 px-3 py-1.5 text-xs text-foreground"
          >
            <span>
              已隐藏本页 {hiddenCount} 个需海外网络站点
              {sampleTitle ? `（如 ${sampleTitle}）` : ''}
            </span>
            {sampleTitle ? (
              <Link
                href={`/similar?q=${encodeURIComponent(sampleTitle)}`}
                className="inline-flex items-center gap-0.5 font-medium text-primary hover:underline"
              >
                <span>查看国内直连平替</span>
                <ArrowRight className="h-3 w-3" aria-hidden />
              </Link>
            ) : null}
            <button
              type="button"
              onClick={() => setMode('all')}
              className="rounded-md border border-border/70 bg-background px-2 py-0.5 text-[11px] font-medium text-foreground hover:border-primary/40 cursor-pointer"
            >
              显示全部站点
            </button>
          </div>
        ) : null}
      </div>
      {children}
    </div>
  )
}
