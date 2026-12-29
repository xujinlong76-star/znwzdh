import Link from 'next/link'

/**
 * 全局顶栏（2026-12-18 排版 P2）：此前多页只有面包屑/页内标题，
 * 没有全站顶栏，用户进深页后无品牌、无主导航、只能靠浏览器后退。
 * 本组件是轻量服务端顶栏（无客户端状态、不读会话），挂到缺顶栏的
 * 公开页与段布局；首页/用户中心/后台/登录页已有各自顶栏，不挂。
 * 图片直角（rounded-none）；导航在小屏收起，只留品牌与登录/我的，
 * 避免顶栏在 360px 下溢出换行。
 */
const NAV_LINKS = [
  { href: '/category', label: '分类' },
  { href: '/collections', label: '合集' },
  { href: '/scenes', label: '场景包' },
  { href: '/hot', label: '热榜' },
  { href: '/marketplace', label: '插件市场' },
] as const

export function GlobalTopBar() {
  return (
    <header className="sticky top-0 z-30 border-b border-border/40 bg-background/85 backdrop-blur-md">
      <div className="mx-auto flex h-14 w-full max-w-7xl items-center justify-between gap-3 px-3 sm:px-6">
        <Link href="/" className="flex min-w-0 shrink-0 items-center gap-2" aria-label="58q8首页">
          <img src="/icons/icon-192.png" alt="" width={28} height={28} className="h-7 w-7 rounded-none object-contain" />
          <span className="truncate text-sm font-bold tracking-tight text-foreground">58q8</span>
        </Link>
        <nav aria-label="主导航" className="hidden items-center gap-1 md:flex">
          {NAV_LINKS.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className="inline-flex min-h-11 items-center rounded-md px-2.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
            >
              {link.label}
            </Link>
          ))}
        </nav>
        <div className="flex shrink-0 items-center gap-1">
          <Link
            href="/auth/signin"
            className="inline-flex min-h-11 items-center rounded-md px-2.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
          >
            登录
          </Link>
          <Link
            href="/me"
            className="hidden sm:inline-flex min-h-11 items-center rounded-md px-2.5 text-sm font-medium text-foreground transition-colors hover:text-primary"
          >
            我的
          </Link>
        </div>
      </div>
    </header>
  )
}
