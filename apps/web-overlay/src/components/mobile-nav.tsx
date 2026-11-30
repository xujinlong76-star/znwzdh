'use client'

/**
 * M6 移动端底部导航。
 *
 * 背景：窄屏下「我的 / 收藏」等用户中心入口只剩页脚文字链，用户要点好几屏
 * 才够得着。这里给全站补一条常驻底栏，五个入口：首页 / 分类 / 短剧 / 收藏 / 我的。
 * 短剧是 2026-11-14 第 52 轮补进的第五项：短剧观众是移动端回访主力，
 * 此前 /drama 只在首页影院区与页脚有入口，手机用户从其他页到不了。
 *
 * 与 Footer 的契约（改前必读）：
 *   components/footer.tsx 的三段底垫就是为底栏预留的空位——
 *   <640 留 5.5rem（本栏），640–1024 留 4.5rem（HalfScreenDock），≥1024 只留 pb-8。
 *   本组件**不要**再加会让那块空隙失效的
 *   负 margin（如 -mb-*），自身占地就是 h-14 + 安全区，footer 的预留即为其让位。
 *
 * 可见断点取 sm:hidden 而不是桌面布局的 md：footer 的 5.5rem 预留下方只到 sm，
 * 若底栏跟侧栏/汉堡菜单一样宽到 md，640–768px 区间它会压住 footer 的内容区
 * （该区间 footer 只留给 HalfScreenDock 的 4.5rem）。想把覆盖面对齐到 md，
 * 需先把 footer 改成 md:pb-8，超出本次授权。
 *
 * 避让 /videos：该路由不渲染 Footer（没有预留坑），/videos/player 更自带
 * 一条 fixed bottom-0 的移动端播放列表面板（components/video-player-page.tsx），
 * 全局底栏过去只会互相压盖，故在 /videos 前缀下整体不渲染。
 */
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Heart, Home, LayoutGrid, User, Clapperboard } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useIdentityReady } from '@/hooks/useIdentityReady'
import { useUnreadNotifications } from '@/hooks/useUnreadNotifications'
import { useWatchlist } from '@/hooks/useWatchlist'
import { unreadBadgeText } from '@/lib/notification-badge'
import { partitionWatchlist } from '@/lib/watchlist'
import { parseViewModeCookie } from '@/lib/modular/view-mode-cookie'

const ITEMS = [
  { href: '/', label: '首页', Icon: Home },
  // 分类总览的真实路由是 /category（app/category/page.tsx），不是 /categories
  { href: '/category', label: '分类', Icon: LayoutGrid },
  // 短剧专区是真实路由 app/drama/page.tsx；/hot 不进底栏（mobile-touch-targets
  // 锁死：底栏不放热榜，热榜走顶栏直达入口与页脚，见 M-02 修复）
  { href: '/drama', label: '短剧', Icon: Clapperboard },
  { href: '/favorites', label: '收藏', Icon: Heart },
  { href: '/me', label: '我的', Icon: User },
] as const

/** 首页内部模式重写与浏览器 / 同义；其他入口精确或前缀匹配。 */
function isActive(href: string, pathname: string): boolean {
  if (href === '/') {
    // Cookie 重写时 SSR 读到 /vm/[mode]，浏览器仍是 /；两边必须输出相同属性。
    const mode = pathname.match(/^\/vm\/([^/]+)\/?$/)?.[1]
    return pathname === '/' || Boolean(mode && parseViewModeCookie(mode))
  }
  return pathname === href || pathname.startsWith(href + '/')
}

export default function MobileNav() {
  const pathname = usePathname() || '/'
  // hooks 必须在 /videos 早退之前调用，否则路由切换时 hook 数量变化会炸 React。
  const identityState = useIdentityReady()
  const unread = useUnreadNotifications(identityState)
  const unreadText = unreadBadgeText(unread)
  // 追剧清单今日待看：与分类横幅、简报、首页影院同口径
  //（partitionWatchlist(...).due.length），不另立口径。
  // ready=false / 存储被禁时不算数——未就绪不等于「没有待看」，不渲染、不占位。
  const watchlist = useWatchlist()
  const watchlistParts =
    watchlist.ready && !watchlist.storageBlocked
      ? partitionWatchlist(watchlist.entries, new Date())
      : null
  const dueCount = watchlistParts?.due.length ?? 0
  const dueText = unreadBadgeText(dueCount)
  // /videos 与 /videos/player：无 footer 预留位，且播放器路由自带 fixed bottom-0 面板
  if (pathname.startsWith('/videos')) return null

  return (
    <nav
      aria-label="移动端主导航"
      className="market-touch fixed bottom-0 left-0 right-0 z-40 sm:hidden h-[calc(3.5rem+env(safe-area-inset-bottom,0px))] border-t border-border/40 bg-background/95 backdrop-blur pb-[env(safe-area-inset-bottom,0px)]"
    >
      <ul className="flex h-full items-center justify-around">
        {ITEMS.map(({ href, label, Icon }) => {
          const active = isActive(href, pathname)
          const showBadge = href === '/me' && unreadText !== null
          // 短剧 Tab 待看角标：与「我的」未读徽章同一条件模式（就绪且有数才挂）
          const showDramaBadge = href === '/drama' && dueText !== null
          return (
            <li key={href} className="flex-1">
              <Link
                href={href}
                aria-label={
                  href === '/me' && unread > 0
                    ? `${label}，${unread} 条未读通知`
                    : href === '/drama' && dueCount > 0
                      ? `${label}，今日待看 ${dueCount} 部`
                      : label
                }
                aria-current={active ? 'page' : undefined}
                className={cn(
                  // 触控可读性基线（F3）：标签 12px（原 10px 触控不可读）；leading 收紧防 5 项 flex-1 纵向溢出
                  'flex h-full w-full flex-col items-center justify-center gap-0.5 text-[12px] leading-[14px] font-medium transition-colors',
                  active ? 'text-primary' : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <span className="relative inline-flex">
                  <Icon className="h-5 w-5" aria-hidden />
                  {showBadge && (
                    <span
                      aria-hidden
                      // 徽章 11px（原 8px）；leading/min-w 同步到 16px 保持胶囊形，不影响 flex-1 列宽
                      className="absolute -right-2 -top-1.5 min-w-[16px] rounded-full bg-primary px-1 text-center text-[11px] font-semibold leading-[16px] text-primary-foreground tabular-nums"
                    >
                      {unreadText}
                    </span>
                  )}
                  {showDramaBadge && (
                    <span
                      aria-hidden
                      // 与「我的」未读徽章同一套尺寸与 9+ 封顶（unreadBadgeText），不另立样式
                      className="absolute -right-2 -top-1.5 min-w-[16px] rounded-full bg-primary px-1 text-center text-[11px] font-semibold leading-[16px] text-primary-foreground tabular-nums"
                    >
                      {dueText}
                    </span>
                  )}
                </span>
                <span className="whitespace-nowrap">{label}</span>
              </Link>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
