'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import dynamic from 'next/dynamic'
import { usePathname } from 'next/navigation'
import { Button } from "@/registry/new-york/ui/button"
import { Compass, Home, FolderTree, Flame, Tags, Layers, Share2, Star, Puzzle, type LucideIcon } from 'lucide-react'
import { RECOVERY_LINKS, type RecoveryIcon } from '@/lib/recovery-links'

/**
 * not-found 边界挂在每条路由的客户端树里；静态引入检索面板会让整块
 * SearchPalette（946 行，含收藏/偏好/语义/对比等）随全站首屏一起下发。
 * 面板只在 404 真正渲染时才需要，这里与 search-palette-lazy / navigation-toolbar
 * 同口径使用 ssr: false 按需加载：404 本身无需 SEO 收录，避免 Next 16 PreloadChunks
 * 往 404 文档头注入 12 条低优先级 `<link rel="preload" as="script">` 触发浏览器未用告警；
 * 客户端补块期间的占位保持固定高度，避免 CLS 与「搜索框凭空出现」。
 */
const SearchPalette = dynamic(
  () => import('@/components/search-palette').then((m) => m.SearchPalette),
  {
    ssr: false,
    loading: () => (
      <div className="h-11 rounded-xl border border-border/60 bg-muted/30" aria-busy="true">
        <span className="sr-only">正在加载搜索面板…</span>
      </div>
    ),
  }
)

/**
 * 404 页 = 恢复入口，不是终止页。
 *
 * 改动前这里只有「返回主页」和「技术生态图谱」两个出口，但文案却写着
 * 「您可以尝试搜索」—— 页面上根本没有搜索框（说了做不到）。
 * 对导航站来说 404 是最高频的失败面：外链失效、收藏里存了旧 id、
 * 手输路径打错一个字，用户此刻最需要的就是**立刻搜到正确的东西**。
 *
 * 因此这里：
 *  - 直接嵌入真实的搜索面板（文案里的「搜索」变成真的）
 *  - 用 usePathname() 明确告诉用户是哪个路径没找到（打错字时一眼可见）
 *  - 给出成组的恢复路径（数据来自 lib/recovery-links.ts，可被测试对着真实路由表校验）
 */

const ICONS: Record<RecoveryIcon, LucideIcon> = {
  home: Home,
  categories: FolderTree,
  trending: Flame,
  tags: Tags,
  collections: Layers,
  graph: Share2,
  favorites: Star,
  marketplace: Puzzle,
}

/**
 * 全站 404 页：展示未找到路径与回首页等恢复入口。
 *
 * 挂载后才展示真实路径，避免静态预渲染的占位路径触发水合报错。
 */
export default function NotFound() {
  const rawPathname = usePathname()
  const [mounted, setMounted] = useState(false)
  useEffect(() => {
    setMounted(true)
  }, [])
  /*
    404 的标签页标题：Next 16 的 not-found.tsx 不接受 metadata 导出（试过拆服务端壳
    导出 metadata，线上 <title> 仍是站点默认值）。这里改用组件内 <title>：React 19 会
    把它提升进 <head>，且排在根布局默认 title 之前 —— 浏览器按「第一个 title」定文档标题，
    所以标签页会显示下面的文案；SSR 阶段就生效，不依赖 JS 与 hydration 时序。
    404 是 noindex，重复 title 只影响本页，不影响收录。
  */
  // 静态预渲染 _not-found.html 时 usePathname() 会返回 '/_not-found'，
  // 真实 404 路径在客户端水合时与静态 HTML 不一致会触发 React #418 水合报错；
  // 仅在客户端挂载后展示真实路径，且屏蔽内部占位 '/_not-found'。
  const pathname = mounted && rawPathname && rawPathname !== '/_not-found' ? rawPathname : null
  const home = RECOVERY_LINKS[0]
  const rest = RECOVERY_LINKS.slice(1)

  return (
    <main id="main-content" className="flex flex-col items-center justify-center min-h-[80vh] p-4 text-center">
      <title>页面不存在（404）· 山羊胡导航</title>
      <div className="max-w-2xl w-full p-6 sm:p-8 rounded-3xl border border-border/80 glass-surface shadow-xl space-y-6 animate-in fade-in zoom-in-95 duration-200">
        <div className="w-16 h-16 rounded-2xl bg-primary/10 border border-primary/20 text-primary flex items-center justify-center mx-auto shadow-xs">
          <Compass className="w-8 h-8 animate-pulse" />
        </div>

        <div className="space-y-2">
          <div className="inline-block text-xs font-mono px-2.5 py-0.5 rounded-full bg-primary/10 text-primary font-semibold border border-primary/20">
            404 NOT FOUND
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            页面未找到
          </h1>
          {pathname && pathname !== '/' && (
            <p className="text-xs text-muted-foreground leading-relaxed">
              你访问的{' '}
              <code className="px-1.5 py-0.5 rounded-md bg-muted/60 border border-border/60 font-mono break-all">
                {pathname}
              </code>{' '}
              不存在或已被移除。
            </p>
          )}
          {/*
            薄分类按 SEO 口径是 404（站内链接也不会指向它），但用户往往是
            从旧外链/旧收藏进来的：这里说清为什么没有页，并把人送到分类总览。
            不谎称「分类存在但内容不足」——已停用与从不存在在 404 这一层无法区分。
          */}
          {pathname?.startsWith('/category/') && (
            <p className="text-xs text-muted-foreground leading-relaxed">
              分类页只对站点数达标的类目开放：这个分类可能还没积累足够内容、已停用或已合并。
              可以到「分类总览」按主题换个入口，或直接搜索站点。
            </p>
          )}
        </div>

        {/* 说了「可以尝试搜索」，就必须真的能搜 */}
        <div className="pt-1">
          <SearchPalette placeholder="没找到？直接搜导航…（中文 / 拼音 / 语义）（按 / 快速搜索）" />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-left">
          {rest.map((link) => {
            const Icon = ICONS[link.icon]
            return (
              <Link
                key={link.href}
                href={link.href}
                className="group flex items-start gap-2.5 rounded-xl border border-border/60 p-3 transition-colors hover:border-primary/40 hover:bg-primary/5"
              >
                <Icon className="w-4 h-4 mt-0.5 text-primary shrink-0" />
                <span className="min-w-0">
                  <span className="block text-xs font-medium text-foreground group-hover:text-primary">
                    {link.label}
                  </span>
                  <span className="block text-xs text-muted-foreground leading-relaxed">
                    {link.description}
                  </span>
                </span>
              </Link>
            )
          })}
        </div>

        <div className="flex items-center justify-center pt-1">
          <Button asChild size="sm" className="text-xs rounded-xl gap-1.5 shadow-xs">
            <Link href={home.href}>
              <Home className="w-3.5 h-3.5" />
              <span>{home.label}</span>
            </Link>
          </Button>
        </div>
      </div>
    </main>
  )
}
