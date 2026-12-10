'use client'

/**
 * 首屏瘦身 Step 5：后台能力件的客户端挂载壳。
 *
 * layout 是 Server Component，不能用 ssr:false；普通 dynamic 在服务端仍会
 * 把组件代码留在同步集（实测：PwaRegister 0 B、InstallPrompt -114 B）。
 * 故六件收进这个 'use client' 壳里，用 ssr:false 的 dynamic 导出——
 * 六件全是 effect 驱动（登录同步/偏好落地/PWA 注册/性能上报/离线横幅/
 * 安装提示），水合后挂载与原来一致，只是晚一个 chunk 加载。
 * 调用方只改 import 源，JSX 与挂载位置一字不动；UserPrefsSync 照旧留在
 * ThemeProvider 内（它用 useTheme）。
 */
import dynamic from 'next/dynamic'

export const SessionSync = dynamic(
  () => import('@/components/user-center/session-sync').then((m) => m.SessionSync),
  { ssr: false, loading: () => null },
)

export const PwaRegister = dynamic(
  () => import('@/components/pwa-register').then((m) => m.PwaRegister),
  { ssr: false, loading: () => null },
)

export const InstallPrompt = dynamic(
  () => import('@/components/install-prompt').then((m) => m.InstallPrompt),
  { ssr: false, loading: () => null },
)

export const WebVitalsReporter = dynamic(
  () => import('@/components/web-vitals-reporter').then((m) => m.WebVitalsReporter),
  { ssr: false, loading: () => null },
)

export const UserPrefsSync = dynamic(
  () => import('@/components/user-center/user-prefs-sync').then((m) => m.UserPrefsSync),
  { ssr: false, loading: () => null },
)

export const OfflineBanner = dynamic(
  () => import('@/components/offline-banner').then((m) => m.OfflineBanner),
  { ssr: false, loading: () => null },
)

// P0-2 地板瘦身：以下四件均为水合后才有意义的悬浮/感知件，移出同步集。
// UndoBar 只在有可撤销操作时出现；浮坞回顶按钮滚动 1200px 后才显；
// 小猫加载器是 effect 注入脚本；GrowthTracker 无可见 UI。SSR 无内容可丢。
export const UndoBar = dynamic(
  () => import('@/components/undo-bar').then((m) => m.UndoBar),
  { ssr: false, loading: () => null },
)

export const GlobalFloatingDock = dynamic(
  () => import('@/components/global-floating-dock').then((m) => m.GlobalFloatingDock),
  { ssr: false, loading: () => null },
)

export const XiaomaomaoLoader = dynamic(
  () => import('@/components/xiaomaomao-loader').then((m) => m.XiaomaomaoLoader),
  { ssr: false, loading: () => null },
)

export const GrowthTracker = dynamic(
  () => import('@/components/growth/growth-tracker').then((m) => m.GrowthTracker),
  { ssr: false, loading: () => null },
)

// MobileNav 读 usePathname：服务端渲染时该 hook 要求包 Suspense，否则构建期
// missing-suspense-with-csr-bailout（2026-12-07 实测：317eb97f 裸去 Suspense 后
// next build 在 /marketplace/author/[key] 预渲染直接失败）；而 Suspense 洞又会
// 让全站路由落成 compute=resuming（首响应流式 no-store）。改走 ssr:false：
// 底栏本就是水合后才有意义的固定 chrome（角标依赖客户端状态），服务端恒为 null，
// 既不要 Suspense、也不留流式洞。
export const MobileNav = dynamic(
  () => import('@/components/mobile-nav').then((m) => m.default),
  { ssr: false, loading: () => null },
)

// Radix Toaster 视口在首个 toast 触发前无可见内容；toast 状态存于
// use-toast 模块级 store，视口挂载后订阅即可呈现已排队通知。
export const Toaster = dynamic(
  () => import('@/components/ui/toaster').then((m) => m.Toaster),
  { ssr: false, loading: () => null },
)
