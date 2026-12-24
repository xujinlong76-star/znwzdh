'use client'

/**
 * SearchPalette 的懒加载包装（全站统一入口）。
 *
 * SearchPalette 本体约 3,600 行（2026-11-30 实测，含 `>` 命令模式与
 * 即输即算收敛），还拖着收藏 / 偏好 / 语义 / 对比 / 特征掩码
 * 一串依赖；它只是一个「点开才用」的搜索框，却被工具栏与各内容页静态引入，
 * 于是随 /、/hot、/collections/[slug]、/tags/[slug]、/category/[slug] 的
 * 首屏一起下发（2026-11-11 实测这 5 条路由全部超首屏预算，量级与本组件吻合）。
 * 此前只有 not-found.tsx 单独做了 dynamic，这里收成全站一份：
 * 客户端按需加载，加载期间用同高占位保持布局不跳（与 not-found 的占位同尺寸）。
 */
import { useEffect, useState } from 'react'
import dynamic from 'next/dynamic'
import type { SiteConfig } from '@/types/site'

/**
 * 加载占位（可见文案 + 超时出口）：ssr:false 下占位是 SSR 的全部，
 * chunk 一旦 404（部署资产错位）或水合被打断，旧版 sr-only 空框会永久
 * 挂在页面中部（2026-12-12 多平台实测子分类页）。8 秒未就绪切重试钮，
 * 刷新页面重新取 chunk；文案可见，不再是无字空框。
 */
function SearchPaletteLoading() {
  const [timedOut, setTimedOut] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setTimedOut(true), 8000)
    return () => window.clearTimeout(timer)
  }, [])
  if (timedOut) {
    return (
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="flex h-11 w-full items-center justify-center rounded-xl border border-dashed border-border/70 bg-muted/20 text-xs text-muted-foreground transition-colors hover:text-foreground cursor-pointer"
      >
        搜索面板加载失败，点击刷新重试
      </button>
    )
  }
  return (
    <div
      className="flex h-11 items-center rounded-xl border border-border/60 bg-muted/30 px-3 text-xs text-muted-foreground"
      aria-busy="true"
    >
      正在加载搜索面板…
    </div>
  )
}

const SearchPalette = dynamic(
  () => import('@/components/search-palette').then((m) => m.SearchPalette),
  {
    ssr: false,
    loading: () => <SearchPaletteLoading />,
  }
)

// 搜索面板懒加载入口：按 props 原样渲染 SearchPalette
export function SearchPaletteLazy(props: {
  siteConfig?: SiteConfig
  categoryId?: string
  placeholder?: string
}) {
  return <SearchPalette {...props} />
}
