'use client'

/**
 * /me/* 布局的客户端 chrome 分流。
 *
 * 已接入 UserCenterShell 的一级页面（概览 /me、扩展 /me/plugins、
 * 安全 /me/account，由各自 page.tsx 外层包 AppUserCenterShell）不再
 * 渲染旧版 UserCenterNav，避免双顶栏；其余 /me/* 子路由
 * （成长 /me/growth、历史、数据、金库等）仍走旧版导航，直至各自
 * 接入壳层。成长页归成长线所有，本文件刻意不把它划入壳层侧——
 * 成长线落地后由跟进任务把 'growth' 加入壳层侧并去掉其页内旧导航。
 */
import { usePathname } from 'next/navigation'
import { resolveActiveNavKey } from '@/config/userCenterNav'
import { UserCenterNav } from '@/components/user-center/user-center-nav'

/** 已由页面级 AppUserCenterShell 接管顶栏的一级导航 key。 */
const SHELL_OWNED_KEYS = new Set(['overview', 'plugins', 'account'])

export function MeLayoutChrome({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? '/me'
  const activeKey = resolveActiveNavKey(pathname)
  if (activeKey && SHELL_OWNED_KEYS.has(activeKey)) {
    return <>{children}</>
  }
  return (
    <>
      {/* 子导航与页面同宽；放在 main 之外，读屏可当作独立导航地标。
          高不透明实底 + 柔和毛玻璃 + 细底线，彻底防止滚屏时下方标题文字透字干扰。 */}
      <div className="sticky top-0 z-30 border-b border-border/50 bg-background/95 backdrop-blur-md">
        <div className="mx-auto w-full max-w-(--breakpoint-2xl) px-3 py-2 sm:px-6 sm:py-2.5 md:px-8 lg:px-10 xl:px-12">
          <UserCenterNav />
        </div>
      </div>
      {children}
    </>
  )
}
