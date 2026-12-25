'use client'
import dynamic from 'next/dynamic'
import type { DragEndEvent } from '@dnd-kit/react'
import type { ReactNode } from 'react'
import { DiyDragKitContext } from '@/components/diy/diy-drag-context'
// Bento 浏览态网格与三类区块只在 workbench 模式渲染（见下方 viewMode 分支），
// 标准模式访客用不到——静态 import 会让所有人首屏预付这份 JS（2026-12-02
// /vm/[mode] 首屏预算超限归因的一部分）。改动态加载：ssr 保持默认 true，
// workbench 变体的服务端 HTML 不变（Zero-CLS 口径不破），客户端 JS 在
// 真正进入 workbench 时才下载。
export const BentoStaticGrid = dynamic(
  () => import('@/components/diy/bento-static-grid').then((m) => m.BentoStaticGrid),
)
export const BentoSearchBlock = dynamic(
  () => import('@/components/diy/bento-block-widgets').then((m) => m.BentoSearchBlock),
)
export const BentoDockBlock = dynamic(
  () => import('@/components/diy/bento-block-widgets').then((m) => m.BentoDockBlock),
)
export const BentoHotlistBlock = dynamic(
  () => import('@/components/diy/bento-block-widgets').then((m) => m.BentoHotlistBlock),
)
// Footer 在页面最底部：SSR HTML 照常下发（链接可点），水合 JS 延迟到
// chunk 到达，不占首屏预算。
export const Footer = dynamic(() => import('@/components/footer').then((m) => m.Footer))
// W357 预算收口（C3 条款，总管 12-05 裁定）：副标题条是「按需出现的轻控件」，
// 静态 import 会把它钉进首页首屏 chunk，改为 ssr:false 动态加载——
// 它只在首次访问/搜索聚焦时出现，不承担首屏骨架，可以延后到 chunk 到位再画。
// （目录药丸原同列，A-04 后改为 SSR 直出，见下方 DirectoryPillToolbar。）
export const HomeSubtitleHint = dynamic(
  () => import('@/components/home-subtitle-hint').then((m) => m.HomeSubtitleHint),
  { ssr: false, loading: () => null },
)
// A-04（2026-12-11 全站深扫）：目录药丸承担首页分类内链，ssr:false 让无 JS
// 爬虫/首帧看不到分类直链（SSR 仅 2 条）且占位与多行胶囊不等高致 CLS。
// 改为 SSR 直出（组件本身只渲染链接，SSR 安全），JS 仍按 chunk 延迟水合。
export const DirectoryPillToolbar = dynamic(
  () => import('@/components/directory-pill-toolbar').then((m) => m.DirectoryPillToolbar),
  { loading: () => <span className="inline-block h-6 w-32" aria-hidden="true" /> },
)
export const BentoWorkspaceCanvas = dynamic(
  () => import('@/components/diy/bento-workspace-canvas').then((m) => m.BentoWorkspaceCanvas),
  { ssr: false, loading: () => null },
)
export const BentoBlockInspector = dynamic(
  () => import('@/components/diy/bento-block-inspector').then((m) => m.BentoBlockInspector),
  { ssr: false, loading: () => null },
)
export const BentoMarqueeOverlay = dynamic(
  () => import('@/components/diy/bento-marquee-overlay').then((m) => m.BentoMarqueeOverlay),
  { ssr: false, loading: () => null },
)
export const DiyBatchActionBar = dynamic(
  () => import('@/components/diy/diy-batch-action-bar').then((m) => m.DiyBatchActionBar),
  { ssr: false, loading: () => null },
)
export const HomeLocalPacksStrip = dynamic(
  () => import('@/components/diy/home-local-packs-strip').then((m) => m.HomeLocalPacksStrip),
  { ssr: false, loading: () => null },
)
export const TodayCenterDialog = dynamic(
  () => import('@/components/home-windows/today-center-dialog').then((m) => m.TodayCenterDialog),
  { ssr: false, loading: () => null },
)
// U-358：今日中心四区此前由 page.tsx（服务端）静态 import 后经内容槽位透传，
// 服务端每请求都渲染进 RSC payload、客户端叶子（daily-focus、
// handoff 云同步等）也随首屏 JS 下发，尽管小窗默认关闭（todayOpen=false）。
// 改为这里 ssr:false 动态加载：四区只在小窗首次打开时才下载，首屏不再付这份体积。
// 三区外壳原为服务端组件，已转为客户端组件（见各文件头注释），内容与取数口径不变。
export const TodayZoneContent = dynamic(
  () => import('@/components/home-today-zone').then((m) => m.HomeTodayZone),
  { ssr: false, loading: () => null },
)
export const BriefStripContent = dynamic(
  () => import('@/components/home-brief-strip').then((m) => m.HomeBriefStrip),
  { ssr: false, loading: () => null },
)
export const HandoffCardWithCloudContent = dynamic(
  () => import('@/components/handoff-card-with-cloud').then((m) => m.HandoffCardWithCloud),
  { ssr: false, loading: () => null },
)
export const WidgetBoxDialog = dynamic(
  () => import('@/components/home-windows/widget-box-dialog').then((m) => m.WidgetBoxDialog),
  { ssr: false, loading: () => null },
)
export const PinnedCornerWidgets = dynamic(
  () => import('@/components/home-windows/pinned-corner-widgets').then((m) => m.PinnedCornerWidgets),
  { ssr: false, loading: () => null },
)
export const AppearanceGuideDialog = dynamic(
  () => import('@/components/home-windows/appearance-guide-dialog').then((m) => m.AppearanceGuideDialog),
  { ssr: false, loading: () => null },
)
export const AiFinderDialog = dynamic(
  () => import('@/components/home-windows/ai-finder-dialog').then((m) => m.AiFinderDialog),
  { ssr: false, loading: () => null },
)
// 拖拽 provider 边界（DRAG-2 接线）：dnd-kit 约 133KB，绝不能静态进首屏。
// kit 在挂载后后台 import。P1-6：provider 只在编辑态挂载——
// 旧写法是 kit 一到就包上 provider，首屏水合后不久整片网格子树会被卸载重建一次
// （白白付一份完整渲染，还可能闪一下），而拖拽手柄只在编辑态才出现，
// 非编辑态包 provider 纯属浪费。改后：后台 chunk 到达时（非编辑态）
// 边界仍直接渲染 children，元素类型不变、零 remount；进入编辑态时才包 provider，
// 该 remount 并入编辑态切换（本来就要重渲染出拖拽手柄），不再是无意义的额外一次。
// 极少数情况（1 秒内就进编辑态、kit 尚在路上）：provider 在编辑中途到达时
// 仍会 remount 一次，属可接受的边界情形。
export function DiyGridDragBoundary({
  kit,
  enabled,
  onDragEnd,
  children,
}: {
  kit: typeof import('@/components/diy/diy-drag-kit') | null
  /** 拖拽是否激活（编辑态）。非编辑态不包 provider，避免后台 chunk 到达时整树 remount。 */
  enabled: boolean
  onDragEnd: (event: DragEndEvent) => void
  children: ReactNode
}) {
  if (!enabled || !kit) return <DiyDragKitContext.Provider value={null}>{children}</DiyDragKitContext.Provider>
  const { DiyDragProvider } = kit
  return (
    <DiyDragKitContext.Provider value={kit}>
      <DiyDragProvider onDragEnd={onDragEnd}>{children}</DiyDragProvider>
    </DiyDragKitContext.Provider>
  )
}
// 性能优化：动态懒加载大型组件，大幅缩减首屏 JS 体积与主线程阻塞时间
export const ModularCanvas = dynamic(
  () => import('@/components/modular/modular-canvas').then((m) => m.ModularCanvas),
  { ssr: false }
)
export const KeyboardShortcutsDialog = dynamic(
  () => import('@/components/keyboard-shortcuts-dialog').then((m) => m.KeyboardShortcutsDialog),
  { ssr: false }
)
export const SitePeekDialog = dynamic(
  () => import('@/components/site-peek-dialog').then((m) => m.SitePeekDialog),
  { ssr: false }
)
export const AddSiteDialog = dynamic(
  () => import('@/components/add-site-dialog').then((m) => m.AddSiteDialog),
  { ssr: false }
)
export const QuickToolsDrawer = dynamic(
  () => import('@/components/quick-tools-drawer').then((m) => m.QuickToolsDrawer),
  { ssr: false }
)
// 浮动托盘与批量操作坞：都是「交互后才出现」的 UI。
// 之前静态导入会把 1,365 行的工具栏与批量引擎一起塞进首页初始包；
// 改为客户端懒加载后，首屏只留一个同高占位（不产生 CLS）。
export const HomeDIYToolbar = dynamic(
  () => import('@/components/home-diy-toolbar').then((m) => m.HomeDIYToolbar),
  { ssr: false }
)
export const BatchOperationDock = dynamic(
  () => import('@/components/batch-operation-dock').then((m) => m.BatchOperationDock),
  { ssr: false }
)

// 方案 C（2026-12-12）：插件精选大区块移出首页，仅 DIY 排版编辑态懒加载渲染，
// 首屏 RSC payload 不再序列化该区块。
export const PluginSpotlightContent = dynamic(
  () => import('@/components/home-plugin-spotlight').then((m) => m.HomePluginSpotlight),
  { ssr: false, loading: () => null },
)

// 首屏瘦身（PR #1652 bundle-budget 收口）：纯客户端浮动快跳条与次要胶囊行延迟加载，
// 不影响 SSR 站点链接与分类骨架。
export const CategoryQuickJumpBar = dynamic(
  () => import('@/components/category-quick-jump-bar').then((m) => m.CategoryQuickJumpBar),
  { ssr: false, loading: () => null },
)
// HomeCapsuleRow 须保持 SSR（含 daypart「识别时段」占位与「切换工作区与快捷功能」入口）；
// 改将纯客户端的 HomeQuickDock（localStorage 足迹/收藏坞）懒加载以同样守住首屏预算。
export const HomeQuickDock = dynamic(
  () => import('@/components/home-quick-dock').then((m) => m.HomeQuickDock),
  { ssr: false, loading: () => null },
)
// A1 任务智能 2.0：懒加载，不进首页初始 SSR/JS 关键路径
export const TaskIntelBar = dynamic(
  () => import('@/components/task-intel-bar').then((m) => m.TaskIntelBar),
  { ssr: false, loading: () => null },
)
