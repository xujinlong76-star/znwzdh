'use client'

/**
 * 用户中心共用布局壳层（UserCenterShell）。
 *
 * 四段式：「固定 56px 顶栏 + 统一 max-w-6xl 容器 + 可选 Hero 插槽 +
 * 下划线二级导航」，消除 6 个一级页面（尤其是 /favorites 这类非 /me/*
 * 路由）切页时的顶栏跳动、激活态丢失与布局参差。
 *
 * renderLink 适配器设计，不强绑定路由框架：默认原生 <a>；Next.js 下
 * 由 AppUserCenterShell（本文件底部）以 next/link 接入；React Router
 * 下可传 <Link to={href} {...rest} /> 的包装。
 *
 * 关键节点均埋 data-testid，供自动化巡检使用。
 */
import { useEffect, useRef } from 'react'
import { safeHref } from '@/lib/safe-url'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import {
  USER_CENTER_NAV_ITEMS,
  resolveActiveNavKey,
  type SubTabItem,
} from '@/config/userCenterNav'

export interface RenderLinkProps {
  href: string
  children: React.ReactNode
  className?: string
  'aria-current'?: 'page' | boolean
  'data-testid'?: string
  /** 列表调和键：经 {...rest} 展开到链接元素上时由 React 提取，不会落到 DOM。 */
  key?: React.Key
}

export type RenderLink = (props: RenderLinkProps) => React.ReactNode

export interface UserCenterShellProps {
  /** 当前路由 pathname，如 useLocation().pathname / usePathname()。 */
  pathname: string
  homeHref?: string
  /** 顶栏右侧扩展槽，如全局「已保存 ✓」轻提示或用户头像。 */
  headerExtra?: React.ReactNode
  /** 位于二级 Tab 上方的紧凑概览区。 */
  hero?: React.ReactNode
  /** 下划线式二级导航。 */
  subTabs?: readonly SubTabItem[]
  activeSubTab?: string
  onSubTabChange?: (key: string) => void
  /** 自定义路由链接渲染器；不传则用原生 <a href>。 */
  renderLink?: RenderLink
  children: React.ReactNode
}

/**
 * 注意：React 19 对「把含 key 的 props 对象展开进 JSX」会报开发期警告
 * （react.dev/link/spreading-key）。key 必须从 rest 里先解出来、再显式传
 * key={key}，不能留在 {...rest} 里。
 */
function defaultRenderLink({ href, children, key, ...rest }: RenderLinkProps) {
  return (
    <a href={safeHref(href)} key={key} {...rest}>
      {children}
    </a>
  )
}

export function UserCenterShell({
  pathname,
  homeHref = '/',
  headerExtra,
  hero,
  subTabs,
  activeSubTab,
  onSubTabChange,
  renderLink = defaultRenderLink,
  children,
}: UserCenterShellProps) {
  const activeKey = resolveActiveNavKey(pathname)
  const navRef = useRef<HTMLElement | null>(null)

  // 窄屏横向滚动：切换后把激活胶囊滚入可视中央（仅在确实溢出时滚动）。
  useEffect(() => {
    const container = navRef.current
    if (!container) return
    const activeEl = container.querySelector<HTMLElement>('[aria-current="page"]')
    if (activeEl && container.scrollWidth > container.clientWidth + 2) {
      activeEl.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' })
    }
  }, [pathname])

  const renderNavLink = renderLink

  return (
    <>
      <header
        data-testid="uc-topbar"
        className="sticky top-0 z-30 h-14 border-b bg-background/95 backdrop-blur-sm"
      >
        <div className="mx-auto flex h-full max-w-6xl items-center justify-between gap-3 px-4 lg:px-6">
          {renderNavLink({
            href: homeHref,
            'data-testid': 'uc-back-home',
            className:
              'flex shrink-0 items-center gap-1 text-sm font-medium text-muted-foreground hover:text-foreground',
            children: (
              <>
                <span aria-hidden>←</span>
                <span className="hidden sm:inline">返回首页</span>
              </>
            ),
          })}
          <nav
            ref={navRef}
            aria-label="用户中心一级导航"
            className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto no-scrollbar min-[760px]:justify-center"
          >
            {USER_CENTER_NAV_ITEMS.map((item) => {
              const active = item.key === activeKey
              return renderNavLink({
                key: item.key,
                href: item.href,
                'data-testid': `uc-nav-${item.key}`,
                'aria-current': active ? 'page' : undefined,
                className: active
                  ? 'shrink-0 whitespace-nowrap rounded-full bg-foreground px-3 py-1.5 text-sm font-medium text-background shadow-xs'
                  : 'shrink-0 whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-medium text-muted-foreground hover:bg-muted',
                children: item.label,
              })
            })}
          </nav>
          <div className="flex items-center justify-end sm:min-w-[76px]">{headerExtra}</div>
        </div>
      </header>

      <main id="main-content" data-testid="uc-main-container" className="mx-auto max-w-6xl space-y-4 px-4 py-4 lg:px-6">
        {hero ? <div data-testid="uc-hero-slot">{hero}</div> : null}
        {subTabs && subTabs.length > 0 ? (
          <nav
            aria-label="页面二级导航"
            data-testid="uc-sub-tabs"
            className="flex items-center gap-1 overflow-x-auto border-b no-scrollbar"
          >
            {subTabs.map((tab) => {
              const active = tab.key === activeSubTab
              const className = active
                ? 'shrink-0 whitespace-nowrap border-b-2 border-foreground px-3 py-2 text-sm font-medium text-foreground'
                : 'shrink-0 whitespace-nowrap border-b-2 border-transparent px-3 py-2 text-sm text-muted-foreground hover:text-foreground'
              const badge =
                tab.badge === undefined ? null : (
                  <span
                    className={
                      active
                        ? 'ml-1.5 rounded-full bg-foreground/10 px-1.5 py-0.5 text-xs'
                        : 'ml-1.5 rounded-full bg-muted px-1.5 py-0.5 text-xs'
                    }
                  >
                    {tab.badge}
                  </span>
                )
              const label = (
                <>
                  {tab.label}
                  {badge}
                </>
              )
              if (tab.href) {
                return renderNavLink({
                  key: tab.key,
                  href: tab.href,
                  'data-testid': `uc-sub-tab-${tab.key}`,
                  'aria-current': active ? 'page' : undefined,
                  className,
                  children: label,
                })
              }
              return (
                <button
                  key={tab.key}
                  type="button"
                  data-testid={`uc-sub-tab-${tab.key}`}
                  aria-current={active ? 'page' : undefined}
                  className={className}
                  onClick={() => onSubTabChange?.(tab.key)}
                >
                  {label}
                </button>
              )
            })}
          </nav>
        ) : null}
        <div data-testid="uc-page-body">{children}</div>
      </main>
    </>
  )
}

/**
 * Next.js 适配：全站复用一次的轻薄包装层。
 * 内部 usePathname 取 pathname，renderLink 用 next/link。
 */
export function AppUserCenterShell(props: Omit<UserCenterShellProps, 'pathname' | 'renderLink'>) {
  const pathname = usePathname() ?? '/'
  return (
    <UserCenterShell
      {...props}
      pathname={pathname}
      renderLink={({ href, children, key, ...rest }: RenderLinkProps) => (
        <Link href={safeHref(href)} key={key} {...rest}>
          {children}
        </Link>
      )}
    />
  )
}
