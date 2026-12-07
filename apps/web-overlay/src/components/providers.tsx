'use client'

import { useEffect } from 'react'
import dynamic from 'next/dynamic'
import { DensityProvider } from '@/components/density-provider'
import { SiteContext, type SiteViewModel } from '@/components/site-view-context'
import { GlobalAiGateway } from '@/components/ai/global-ai-gateway'
import { GlobalSpotlightGateway } from '@/components/search/global-spotlight-gateway'
import { VideoPlayerProvider } from '@/contexts/VideoPlayerContext'
import { VideoMiniPlayerSlot } from '@/components/video-mini-player-slot'

// 流光画布是纯装饰动效（默认关闭、开启后也只是背景）：移出根布局同步集，
// 水合后异步加载，不阻塞首屏；动效缺席时页面完整可用（P0-2 地板瘦身）。
const FluidGlassCanvas = dynamic(
  () => import('@/components/theme/fluid-glass-canvas').then((mod) => mod.FluidGlassCanvas),
  { ssr: false },
)

// 全局 Ctrl/Cmd+Z 监听只在按键后有意义：动态挂载，首屏零字节
const GlobalUndoRuntime = dynamic(
  () => import('@/components/global-undo-runtime').then((mod) => mod.GlobalUndoRuntime),
  { ssr: false },
)

// sonner 与主题试用条都不是首屏必需：把它们的 JS 从根布局公共 chunk 移到
// 水合后的独立 chunk。主题试用本身只在用户主动试用时才有内容。
const SonnerToaster = dynamic(
  () => import('sonner').then((mod) => mod.Toaster),
  { ssr: false },
)
const ThemeTryoutRibbon = dynamic(
  () => import('@/components/plugins/theme-tryout-ribbon').then((mod) => mod.ThemeTryoutRibbon),
  { ssr: false },
)

// 跨标签页 DIY 布局合并播报与轨迹预测预取都只在水合后才有意义（订阅
// layout-sync 事件 / 监听指针轨迹与场景切换事件）：动态挂载，首屏零字节。
// 历史教训：这两项曾只挂在零引用的 src/app/providers.tsx 死文件里，生产
// 从未生效（scene-switched 事件只发不收）；真实挂载点就是本文件。
const LayoutSyncAnnouncer = dynamic(
  () => import('@/components/diy/layout-sync-announcer').then((mod) => mod.LayoutSyncAnnouncer),
  { ssr: false },
)
const PredictivePrefetchProvider = dynamic(
  () =>
    import('@/components/predictive-prefetch-provider').then(
      (mod) => mod.PredictivePrefetchProvider,
    ),
  { ssr: false },
)

/**
 * 全站提供者总装：提示、密度、主题等上下文只挂一次。
 * SWR 只服务 admin 子树，SWRConfig 已下沉 AdminLayoutClient（§1.2），
 * 公开路由根 chunk 不再带 swr。
 * @param children 子树
 * @param site 当前站点视图模型
 * @returns 包裹 children 的提供者树
 */
export function Providers({
  children,
  site,
}: {
  children: React.ReactNode
  site: SiteViewModel
}) {
  useEffect(() => {
    // 插件市场主题运行时（333 行）只在有活跃主题插件时才有实际工作：
    // 动态 import 移出同步集，当前主题的 class 切换由 ThemeProvider 同步负责，
    // 插件主题恢复在水合后异步完成（无活跃主题时为空操作，语义不变）。
    let cancelled = false
    void import('@/lib/plugins/theme-runtime').then((mod) => {
      if (!cancelled) mod.initThemeRuntime()
    })
    return () => {
      cancelled = true
    }
  }, [])

  return (
    <SiteContext.Provider value={site}>
        {/* TooltipProvider 已下沉：Tooltip 自带 Provider 兜底、需延迟分组的
            子树（侧栏/工具栏）自挂作用域 Provider，无 tooltip 路由零字节 */}
        <DensityProvider>
            {/* 全局 Ctrl/Cmd+Z 监听（全站只挂一次，动态加载） */}
            <GlobalUndoRuntime />
            {/* 轨迹预测预取 + 场景切换空闲预取：只订阅事件不渲染内容，
                以叶子形式挂载（ssr:false 组件包裹 children 会让子树失去 SSR，
                故不包裹、传空 children） */}
            <PredictivePrefetchProvider>{null}</PredictivePrefetchProvider>
            {/* 动态流光毛玻璃画布背景 */}
            <FluidGlassCanvas />
            <VideoPlayerProvider>
              {children}
              {/* 只在真的有播放时挂载：迷你播放器（含 B站播放器）不进公共 chunk，
                  非视频路由的首屏不再为它付字节 */}
              <VideoMiniPlayerSlot />
            </VideoPlayerProvider>
            {/* 主题免安装即时沙箱试用悬浮横条 */}
            <ThemeTryoutRibbon />
            {/* AI Web Copilot 浮窗助手（全局 Cmd+J / 悬浮呼出；首次呼出才加载实现） */}
            <GlobalAiGateway />
            {/* Spotlight 超级搜索与控制台（全局 Cmd+K 呼出；首次呼出才加载实现） */}
            <GlobalSpotlightGateway siteLinkTarget={site.linkTarget} />
            {/* 首屏瘦身：全局悬浮搜索键已移除（深链内页搜索入口由顶栏与 ⌘K 覆盖；
                回顶见命令面板「回到页面顶部」）。 */}
            {/* 跨标签页 DIY 布局合并播报：订阅合并摘要弹 toast + aria-live 播报；
                不挂它，合并事件只发不收（通知已统一至 Sonner） */}
            <LayoutSyncAnnouncer />
            {/* 全站唯一通知通道（§1.2 统一到 Sonner，Radix toast 已退役）：
                closeButton 保键盘可关（B12）；destructive 另走下方 assertive
                播报区立即播报，其余由 Sonner 自带 polite 区域播报。 */}
            <SonnerToaster richColors position="top-center" closeButton />
            <div
              id="navhub-toast-assertive"
              aria-live="assertive"
              aria-atomic="true"
              className="sr-only"
            />
        </DensityProvider>
    </SiteContext.Provider>
  )
}

