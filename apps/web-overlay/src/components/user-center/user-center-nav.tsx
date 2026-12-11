'use client'

/**
 * 用户中心统一子导航。
 *
 * 第二批之后用户数据分散在 /me、/favorites、/me/history、/me/data、/me/settings，
 * 各页此前只有零散的「返回用户中心」链接，入口不一致。这里用一条导航把它们收拢，
 * 当前页高亮；不改变任何既有 URL（避免旧链接失效）。
 *
 * 导航架构重构（V5）：
 * 1. 收敛为 5 大核心域胶囊（概览、内容与收藏、扩展与工作台、偏好与 AI、安全与数据），
 *    消除第 11 项「通知」在标准视口下被右边界裁切溢出的问题；
 * 2. 二级上下文切换带：当进入某个多页面核心域时，原地展开兄弟子入口（支持 1 键直达）；
 * 3. 右侧提炼独立通知铃铛入口（含未读红点计数）；
 * 4. 保留各分区既有 href 路由字符串字面量（2026-12-11 双设置面合并后
 *    /preferences 收敛为 /me/settings，me-pages.test.ts 契约随之改写并点名）；
 * 5. 动态属性严格经过 safeHref 安全闸，满足 url-hygiene 自动化扫描要求。
 */
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Bell } from 'lucide-react'
import { cn } from '@/lib/utils'
import { safeHref } from '@/lib/safe-url'
import { useIdentityReady } from '@/hooks/useIdentityReady'
import { useUnreadNotifications } from '@/hooks/useUnreadNotifications'
import { unreadBadgeText } from '@/lib/notification-badge'
import { dailyTaskStatus, GROWTH_UPDATED_EVENT, loadGrowthProfile } from '@/lib/growth'

interface SubNavItem {
  href: string
  label: string
}

interface DomainItem {
  href: string
  label: string
  shortLabel: string
  subItems?: readonly SubNavItem[]
}

const DOMAINS: readonly DomainItem[] = [
  { href: '/me', label: '概览', shortLabel: '概览' },
  // 2026-11-21 结构重构：成长系统从 /me 概览底部迁至此独立 Tab。
  { href: '/me/growth', label: '成长与任务', shortLabel: '成长' },
  {
    href: '/favorites',
    label: '内容与收藏',
    shortLabel: '收藏',
    subItems: [
      { href: '/favorites', label: '收藏与文件夹' },
      { href: '/me/watchlist', label: '追剧清单' },
      { href: '/me/sites', label: '我的站点' },
      { href: '/me/wanted', label: '我的待找' },
      { href: '/me/feedback', label: '收录反馈' },
      { href: '/me/history', label: '搜索历史' },
    ],
  },
  {
    href: '/me/plugins',
    label: '扩展与工作台',
    shortLabel: '扩展',
    subItems: [
      { href: '/me/plugins', label: '插件中心' },
      { href: '/me/workspaces', label: '工作空间' },
    ],
  },
  {
    // 2026-12-11 双设置面合并：原 /preferences（画像 + AI 配置）已迁入
    // /me/settings 页内分区，域入口与子入口都指向设置页（锚点直达分区）。
    href: '/me/settings',
    label: '偏好与 AI',
    shortLabel: '偏好',
    subItems: [
      { href: '/me/settings', label: '全局设置' },
      { href: '/me/settings#profile', label: '个性化画像' },
      { href: '/me/settings#ai', label: 'AI 配置' },
    ],
  },
  {
    href: '/me/account',
    label: '安全与数据',
    shortLabel: '安全',
    subItems: [
      { href: '/me/account', label: '账号资料' },
      { href: '/me/vault', label: '云端金库' },
      { href: '/me/data', label: '数据与导出' },
    ],
  },
] as const

const NOTIFICATION_ENTRY = {
  href: '/me/notifications',
  label: '通知',
} as const

/**
 * 个人中心导航：各分区入口，含成长小红点与未读通知数。
 * @returns 个人中心导航
 */
export function UserCenterNav() {
  const pathname = usePathname() || '/me'
  const identityState = useIdentityReady()
  const unread = useUnreadNotifications(identityState)
  const unreadText = unreadBadgeText(unread)

  // 成长 Tab 小红点：有未领宝箱或待办每日任务时显示。数据与成长系统同源
  // （lib/growth，localStorage），只在客户端 effect 里读，不碰 SSR。
  const [growthAlert, setGrowthAlert] = useState(false)
  useEffect(() => {
    // 刷新成长小红点：有未领宝箱或待办每日任务时显示
    const refresh = () => {
      try {
        const profile = loadGrowthProfile()
        const status = dailyTaskStatus(profile, new Date())
        setGrowthAlert(status.chestAvailable || status.slots.some((s) => !s.done))
      } catch {
        setGrowthAlert(false)
      }
    }
    refresh()
    window.addEventListener(GROWTH_UPDATED_EVENT, refresh)
    window.addEventListener('storage', refresh)
    return () => {
      window.removeEventListener(GROWTH_UPDATED_EVENT, refresh)
      window.removeEventListener('storage', refresh)
    }
  }, [])

  const isNotificationsActive =
    pathname === NOTIFICATION_ENTRY.href || pathname.startsWith(NOTIFICATION_ENTRY.href + '/')
  const isGrowthPage = pathname === '/me/growth' || pathname.startsWith('/me/growth/')

  // 窄屏横向滚动时，自动把激活态 Tab 滚入可见视口，避免被右端边缘遮挡
  const scrollContainerRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const container = scrollContainerRef.current
    if (!container) return
    const activeEl = container.querySelector<HTMLElement>('[aria-current="page"]')
    if (activeEl && container.scrollWidth > container.clientWidth + 2) {
      activeEl.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' })
    }
  }, [pathname])

  // 匹配当前激活的顶级领域
  const activeDomain = DOMAINS.find((item) => {
    if (pathname === item.href) return true
    if (item.subItems?.some((sub) => pathname === sub.href || pathname.startsWith(sub.href + '/'))) return true
    if (item.href !== '/me' && pathname.startsWith(item.href + '/')) return true
    return false
  })

  return (
    <div className="space-y-1.5">
      <nav
        aria-label="用户中心导航"
        className="relative flex items-center justify-between gap-1 rounded-2xl border border-border/70 bg-card/95 p-1 shadow-xs sm:gap-1.5 sm:p-1.5"
      >
        {/* 2026-11-21 结构重构：补齐全局导航闭环——顶栏最左侧固定返回首页入口，
            细竖线与用户中心子导航分隔；768–1024px 紧凑收紧为「首页」/图标+短文案，
            确保 6 枚核心域 Tab 完整呈现不裁切「安全与数据」。 */}
        <div className="flex shrink-0 items-center border-r border-border/60 pr-1 sm:pr-1.5 lg:pr-2">
          <Link
            href="/"
            aria-label="返回首页"
            title="返回首页"
            className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-xl px-1.5 sm:px-2 py-1.5 text-xs font-medium text-foreground/75 transition-all duration-200 hover:bg-muted/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            <ArrowLeft className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span className="hidden lg:inline">返回首页</span>
            <span className="inline lg:hidden">首页</span>
          </Link>
        </div>
        <div
          ref={scrollContainerRef}
          className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto pr-4 sm:gap-1 sm:pr-0 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden max-sm:[mask-image:linear-gradient(to_right,black_92%,transparent_100%)]"
        >
          {DOMAINS.map((item) => {
            const isExact = pathname === item.href
            const isSub = item.subItems?.some((sub) => pathname === sub.href || pathname.startsWith(sub.href + '/'))
            const active = item.href === '/me' ? isExact : isExact || isSub || pathname.startsWith(item.href + '/')
            // 消除当前激活页的冗余红点焦虑：用户已身处 /me/growth 时隐藏红点，
            // 仅在处于其他 /me/* 子页且存在可领宝箱/待办任务时展示轻量提示点。
            const showGrowthDot = item.href === '/me/growth' && growthAlert && !isGrowthPage

            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'relative shrink-0 whitespace-nowrap rounded-xl px-1.5 py-1.5 text-xs font-medium transition-all duration-200 sm:px-2 md:px-2.5 lg:px-3',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
                  active
                    ? 'bg-primary text-primary-foreground shadow-sm'
                    : 'text-foreground/75 hover:bg-muted/70 hover:text-foreground',
                )}
              >
                <span className="sm:hidden">{item.shortLabel}</span>
                <span className="hidden sm:inline">{item.label}</span>
                {showGrowthDot && (
                  <>
                    <span
                      aria-hidden
                      className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-rose-500 ring-2 ring-card"
                    />
                    <span className="sr-only">有未领宝箱或待办任务</span>
                  </>
                )}
              </Link>
            )
          })}
        </div>

        <div className="shrink-0 border-l border-border/60 pl-1 sm:pl-1.5">
          <Link
            href="/me/notifications"
            aria-current={isNotificationsActive ? 'page' : undefined}
            aria-label={unreadText ? `${NOTIFICATION_ENTRY.label}中心，${unread} 条未读` : `${NOTIFICATION_ENTRY.label}中心`}
            title={unreadText ? `通知中心 (${unread} 条未读)` : '通知中心'}
            className={cn(
              'relative flex h-8 w-8 items-center justify-center rounded-xl transition-all duration-200',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
              isNotificationsActive
                ? 'bg-primary text-primary-foreground shadow-sm'
                : 'text-foreground/70 hover:bg-muted/60 hover:text-foreground',
            )}
          >
            <Bell className="h-4 w-4" aria-hidden />
            {unreadText && (
              <span
                aria-hidden
                className="absolute -right-0.5 -top-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-rose-500 px-1 text-[9px] font-semibold text-white shadow-sm ring-2 ring-card"
              >
                {unreadText}
              </span>
            )}
          </Link>
        </div>
      </nav>

      {/* 二级上下文切换带：当进入某个多页面核心域时展示兄弟子入口 */}
      {activeDomain?.subItems && activeDomain.subItems.length > 1 && (
        <div
          role="navigation"
          aria-label={`${activeDomain.label}子导航`}
          className="flex items-center gap-1.5 overflow-x-auto px-1 pt-0.5 text-xs [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          <span className="text-[11px] text-muted-foreground mr-1 shrink-0 font-medium">{activeDomain.label}:</span>
          {activeDomain.subItems.map((sub) => {
            const isSubActive = pathname === sub.href || (sub.href !== '/me' && pathname.startsWith(sub.href + '/'))
            return (
              <Link
                key={sub.href}
                href={safeHref(sub.href)}
                aria-current={isSubActive ? 'page' : undefined}
                className={cn(
                  'inline-flex min-h-9 shrink-0 items-center whitespace-nowrap rounded-lg px-3 py-1 text-[11px] font-medium transition-all duration-150',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  isSubActive
                    ? 'bg-muted font-semibold text-foreground border border-border/80 shadow-2xs'
                    : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground',
                )}
              >
                {sub.label}
              </Link>
            )
          })}
        </div>
      )}
    </div>
  )
}
